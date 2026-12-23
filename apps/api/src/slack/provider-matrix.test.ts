import { afterEach, expect, mock, spyOn, test } from "bun:test"
import type { App } from "@slack/bolt"
import type { BotConfig } from "../config"
import * as agents from "../agent/agents"
import {
	AgyLimitError,
	ClaudeLimitError,
	CodexLimitError,
	NotSignedInError,
	OpenCodeLimitError,
	clearUsagePause,
} from "../agent/errors"
import { EVAL_PROVIDERS, evalScenario } from "../agent/evals"
import * as attachments from "./attachments"
import { scheduledRunner } from "./handlers"
import * as learning from "../agent/learning"
import * as preferences from "../preferences"

const restores: { mockRestore: () => void }[] = []
afterEach(() => {
	for (const restore of restores.splice(0)) restore.mockRestore()
})

const baseConfig = {
	agent: "codex",
	maxTurns: 1,
	memoryReviewEvery: 0,
	allowedUsers: "*",
} as unknown as BotConfig

function fixtureJob(provider: (typeof EVAL_PROVIDERS)[number], task: string) {
	return {
		id: `offline-${provider}-${crypto.randomUUID()}`,
		teamId: "T_OFFLINE_EVAL",
		userId: `U_OFFLINE_${provider}`,
		name: `${provider} offline fixture`,
		task,
		cron: "0 9 * * 1-5",
		timezone: "UTC",
		post: "thread" as const,
		channel: "C_OFFLINE",
		threadTs: "10.001",
		createdAt: "2026-12-24T00:00:00Z",
	}
}

function fixtureClient(posts: Record<string, unknown>[]) {
	return {
		users: {
			info: mock(async () => ({ user: { real_name: "Offline owner" } })),
		},
		chat: {
			postMessage: mock(async (args: Record<string, unknown>) => {
				posts.push(args)
				return { ok: true }
			}),
		},
		conversations: {
			open: mock(async () => ({ channel: { id: "D_OFFLINE" } })),
		},
	} as unknown as App["client"]
}

const postedText = (post: Record<string, unknown> | undefined) =>
	String(post?.text ?? post?.markdown_text ?? "")

test.each(EVAL_PROVIDERS)(
	"scheduled Slack task fixture completes for %s",
	async provider => {
		const posts: Record<string, unknown>[] = []
		const client = fixtureClient(posts)
		const task = evalScenario("schedule-task").prompt
		const run = spyOn(agents, "runTurn").mockResolvedValue({
			threadId: `${provider}-thread`,
			text: `${provider} completed the scheduled task.`,
			files: [],
			skipped: [],
		})
		const config = spyOn(preferences, "configFor").mockResolvedValue({
			...baseConfig,
			agent: provider,
		})
		restores.push(run, config)
		restores.push(
			spyOn(preferences, "attributionEnabled").mockResolvedValue(false),
			spyOn(attachments, "uploadFiles").mockResolvedValue(undefined),
			spyOn(learning, "afterTurn").mockResolvedValue(undefined),
		)
		const job = fixtureJob(provider, task)
		try {
			expect(await scheduledRunner(client, baseConfig).run(job)).toBe(
				"done",
			)
			expect(run).toHaveBeenCalledWith(
				expect.objectContaining({
					input: expect.stringContaining(task),
					config: expect.objectContaining({ agent: provider }),
				}),
			)
			expect(posts).toHaveLength(1)
			expect(postedText(posts[0])).toContain(`${provider} completed`)
		} finally {
			clearUsagePause(
				{ teamId: job.teamId, userId: job.userId },
				provider,
			)
		}
	},
)

test.each(EVAL_PROVIDERS)(
	"scheduled Slack task fixture handles an empty reply for %s",
	async provider => {
		const posts: Record<string, unknown>[] = []
		const client = fixtureClient(posts)
		const run = spyOn(agents, "runTurn").mockResolvedValue({
			threadId: `${provider}-empty-thread`,
			text: "",
			files: [],
			skipped: [],
		})
		const config = spyOn(preferences, "configFor").mockResolvedValue({
			...baseConfig,
			agent: provider,
		})
		restores.push(run, config)
		restores.push(
			spyOn(preferences, "attributionEnabled").mockResolvedValue(false),
			spyOn(attachments, "uploadFiles").mockResolvedValue(undefined),
			spyOn(learning, "afterTurn").mockResolvedValue(undefined),
		)
		const job = fixtureJob(provider, evalScenario("empty-reply").prompt)
		try {
			expect(await scheduledRunner(client, baseConfig).run(job)).toBe(
				"done",
			)
			expect(posts).toHaveLength(1)
			expect(postedText(posts[0])).toContain(job.name)
		} finally {
			clearUsagePause(
				{ teamId: job.teamId, userId: job.userId },
				provider,
			)
		}
	},
)

const usageFixtures = {
	codex: new CodexLimitError("Try again later."),
	claude: new ClaudeLimitError("Try again in 10 minutes."),
	agy: new AgyLimitError("Quota reached. Resets in 45m."),
	opencode: new OpenCodeLimitError("Usage limit reached."),
} as const

test.each(EVAL_PROVIDERS)(
	"scheduled Slack task fixture pauses cleanly on %s usage limits",
	async provider => {
		const posts: Record<string, unknown>[] = []
		const client = fixtureClient(posts)
		restores.push(spyOn(console, "error").mockImplementation(() => {}))
		const run = spyOn(agents, "runTurn").mockRejectedValue(
			usageFixtures[provider],
		)
		const config = spyOn(preferences, "configFor").mockResolvedValue({
			...baseConfig,
			agent: provider,
		})
		restores.push(run, config)
		const job = fixtureJob(provider, evalScenario("usage-limit").prompt)
		try {
			expect(await scheduledRunner(client, baseConfig).run(job)).toBe(
				"paused",
			)
			expect(posts).toHaveLength(1)
			expect(postedText(posts[0])).toContain("Paused scheduled tasks")
		} finally {
			clearUsagePause(
				{ teamId: job.teamId, userId: job.userId },
				provider,
			)
		}
	},
)

test.each(EVAL_PROVIDERS)(
	"scheduled Slack task fixture pauses cleanly on %s auth failures",
	async provider => {
		const posts: Record<string, unknown>[] = []
		const client = fixtureClient(posts)
		restores.push(spyOn(console, "error").mockImplementation(() => {}))
		const run = spyOn(agents, "runTurn").mockRejectedValue(
			new NotSignedInError(provider),
		)
		const config = spyOn(preferences, "configFor").mockResolvedValue({
			...baseConfig,
			agent: provider,
		})
		restores.push(run, config)
		const job = fixtureJob(provider, evalScenario("auth-failure").prompt)
		try {
			expect(await scheduledRunner(client, baseConfig).run(job)).toBe(
				"paused",
			)
			expect(posts).toHaveLength(1)
			expect(postedText(posts[0])).toContain("Paused scheduled tasks")
		} finally {
			clearUsagePause(
				{ teamId: job.teamId, userId: job.userId },
				provider,
			)
		}
	},
)
