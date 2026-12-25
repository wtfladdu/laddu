import { expect, spyOn, test } from "bun:test"
import type { App } from "@slack/bolt"
import * as agents from "../agent/agents"
import * as learning from "../agent/learning"
import { asked, type TurnOptions } from "../agent/turn"
import { paths, type BotConfig } from "../config"
import * as inflight from "../inflight"
import { serialize } from "../sessions"
import * as masks from "./key-mask"
import * as attachments from "./attachments"
import {
	clearApprovals,
	loadApprovals,
	pendingApprovalsInThread,
	requestOk,
	resetApprovalsCache,
	wordsFor,
} from "./approvals"
import { continuationMention, missingText } from "./recovery"
import {
	registerHandlers,
	resumeInterrupted,
	scheduledRunner,
} from "./handlers"

const bot = "UBOT"
const file = Bun.file(`${paths.dataDir}/inflight.json`)
const root = "100.001"
const first = "100.002"
const channel = () => "C" + crypto.randomUUID()

function setup(id = channel()) {
	const config = { allowedUsers: "*", agent: "codex" } as BotConfig
	const messages = [{ user: "U1", ts: root, text: "The brief" }]
	const events = new Map<string, (payload: unknown) => Promise<void>>()
	const shown: string[] = []
	const notices: string[] = []
	const caller = { teamId: "T1", userId: "U1", channel: id, threadTs: root }
	const session = `${id}:${root}:U1`
	let audience: boolean | undefined = false
	let crash = false
	let posted = 0
	const chunks = async ({
		chunks = [],
	}: {
		chunks?: { type: string; text: string }[]
	}) => {
		for (const chunk of chunks)
			if (chunk.type === "markdown_text") shown.push(chunk.text)
		return { ts: "100.0025" }
	}
	const client = {
		apiCall: async () => ({}),
		chat: {
			startStream: chunks,
			postEphemeral: async ({ text }: { text: string }) => {
				notices.push(text)
			},
			appendStream: chunks,
			stopStream: chunks,
			postMessage: async ({
				markdown_text,
				blocks,
			}: {
				markdown_text?: string
				blocks?: { type: string; text: string }[]
			}) => {
				const text =
					markdown_text ??
					blocks?.find(block => block.type === "markdown")?.text
				if (text) shown.push(text)
				return { ts: `100.0026${++posted}` }
			},
			delete: async () => ({}),
		},
		conversations: {
			replies: async () => ({ messages }),
			info: async () => ({
				channel: { id, is_channel: true, is_private: audience },
			}),
		},
		users: { info: async () => ({ user: { real_name: "Tester" } }) },
		reactions: { add: async () => ({}) },
	} as unknown as App["client"]
	const app = {
		client,
		event: (name: string, listener: (payload: unknown) => Promise<void>) =>
			events.set(name, listener),
		message: (listener: (payload: unknown) => Promise<void>) =>
			events.set("message", listener),
		action: () => {},
		command: () => {},
		shortcut: () => {},
		view: () => {},
	} as unknown as App
	registerHandlers(app, config, bot)
	const calls: TurnOptions[] = []
	const run = spyOn(agents, "runTurn").mockImplementation(async options => {
		calls.push(options)
		// As every agent does: nothing is reported before the turn has been read.
		await asked(options)
		if (calls.length === 1) {
			options.onThread?.("first-provider-thread")
			options.onOutbox?.("/workspace/slack-outbox/prior")
			options.onText?.("Research completed.")
			options.onTodos?.({
				items: [{ text: "Verify remaining rows", status: "pending" }],
			})
			throw new Error("stream disconnected")
		}
		options.onText?.("Research completed.")
		return {
			threadId: "recovered",
			text: "Research completed. Here are the results.",
			files: [],
			skipped: [],
		}
	})
	const spies = [
		run,
		spyOn(learning, "afterTurn").mockResolvedValue(),
		spyOn(masks, "keyMask").mockResolvedValue(text => text),
	]
	async function send(
		ts: string,
		text: string,
		user = "U1",
		teamId = "T1",
		untagged = false,
	) {
		const message = {
			user,
			ts,
			text,
			channel: id,
			thread_ts: root,
			channel_type: "channel",
		}
		messages.push(message)
		const done = Promise.withResolvers<void>()
		const original = inflight.markDone
		const end = spyOn(inflight, "markDone").mockImplementation(
			async (...args) => {
				if (!crash) await original(...args)
				done.resolve()
			},
		)
		try {
			await events.get(untagged ? "message" : "app_mention")!({
				event: message,
				message,
				client,
				context: { teamId },
			})
			if (!text.endsWith("STOP")) await done.promise
			await serialize(`${id}:${root}:${user}`, async () => {})
		} finally {
			end.mockRestore()
		}
	}
	return {
		id,
		session,
		caller,
		notices,
		setAudience(value?: boolean) {
			audience = value
		},
		async restart() {
			crash = false
			await inflight.forgetInflight()
			await resumeInterrupted(client, config, bot)
		},
		crashBeforeCleanup() {
			crash = true
		},
		calls,
		shown,
		run,
		client,
		config,
		send,
		messages,
		cleanup: () => spies.forEach(s => s.mockRestore()),
	}
}

test("a bare re-mention resumes the failed request and posts only missing text", async () => {
	const f = setup()
	try {
		await f.send(first, "<@UBOT> Check the report")
		await f.send("100.003", "<@UBOT>")
		expect(f.calls[1]?.threadId).toBe("first-provider-thread")
		expect(f.calls[1]?.input).toContain("/workspace/slack-outbox/prior")
		expect(f.calls[1]?.input).toContain("Verify remaining rows")
		expect(f.calls[1]?.input).toContain("Check the report")
		expect(f.shown.join(" ")).toContain("Here are the results.")
		expect(f.shown.join(" ").match(/Research completed\./g)).toHaveLength(1)
		expect(await file.text()).not.toContain(f.id)
	} finally {
		f.cleanup()
	}
})

test("the first mention in a thread reads it once, and knows who can see it before the agent starts", async () => {
	const f = setup()
	const replies = spyOn(f.client.conversations, "replies")
	const info = spyOn(f.client.conversations, "info")
	try {
		f.setAudience(true)
		await f.send(first, "<@UBOT> Check the report")
		expect(replies).toHaveBeenCalledTimes(1)
		expect(info).toHaveBeenCalledTimes(1)
		expect(f.calls[0]?.audience).toBe(`private-channel:${f.id}`)
		expect(f.calls[0]?.input).toContain("The brief")
		expect(f.calls[0]?.input).toContain("Check the report")
	} finally {
		f.cleanup()
	}
})

test("two restarts park a turn once, then a nudge continues without replaying confirmed text or files", async () => {
	const f = setup()
	const delivered = { name: "report.csv", data: new Uint8Array([1]) }
	const changed = { name: "report.csv", data: new Uint8Array([2]) }
	const uploaded = spyOn(attachments, "uploadFiles").mockResolvedValue()
	try {
		f.crashBeforeCleanup()
		f.run.mockImplementationOnce(async options => {
			f.calls.push(options)
			options.onThread?.("active-thread")
			options.onStep?.({
				id: "step",
				title: "Verify the report",
				status: "in_progress",
				details: "private command",
			})
			const post = await inflight.beginPost(f.caller)
			await post.confirm("Research completed.", [delivered])
			f.shown.push("Research completed.")
			throw new Error("provider exited")
		})
		await f.send(first, "<@UBOT> Check the report")
		await f.restart()
		await f.restart()
		expect(
			f.shown.filter(text => text.includes("restarted mid-answer")),
		).toHaveLength(1)
		expect(f.calls).toHaveLength(1)
		const point = await inflight.interruptedFor({
			...f.caller,
			ts: "100.003",
			isDm: false,
		})
		expect(point?.interrupted?.reason).toBe("restart")
		expect(point?.running).toBe(false)
		expect(await file.text()).not.toContain("private command")
		expect(
			await inflight.markStarted(`${f.id}:${first}`, point!.trigger),
		).toBe(false)
		let approvalWords: string[] = []
		f.run.mockImplementationOnce(async options => {
			f.calls.push(options)
			approvalWords = wordsFor(f.session)
			options.onText?.("Resear")
			options.onText?.("ch completed.")
			return {
				threadId: "active-thread",
				text: "Research completed. Here are the results.",
				files: [{ ...delivered, name: "renamed.csv" }, changed],
				skipped: [],
			}
		})
		await f.send("100.003", "<@UBOT> please continue")
		expect(approvalWords).toEqual(["<@UBOT> please continue"])
		expect(f.calls[1]?.threadId).toBe("active-thread")
		expect(f.calls[1]?.input).toContain("Verify the report")
		expect(f.calls[1]?.input).toContain("report.csv")
		expect(f.shown.join(" ").match(/Research completed\./g)).toHaveLength(1)
		expect(f.shown.join(" ")).toContain("Here are the results.")
		expect(uploaded.mock.calls[0]?.[3]).toEqual([changed])
	} finally {
		uploaded.mockRestore()
		f.cleanup()
	}
})

test.each([
	"action",
	"unknown",
	"changed audience",
	"edit",
	"deleted",
	"unconfirmed post",
] as const)(
	"a nudge asks what to retry without invoking a provider after %s",
	async reason => {
		const f = setup()
		try {
			if (reason === "action" || reason === "unconfirmed post")
				f.run.mockImplementationOnce(async options => {
					f.calls.push(options)
					if (reason === "action")
						await inflight.markAction(
							f.session,
							"sent a private message",
						)
					else await inflight.beginPost(f.caller)
					throw new Error("stream disconnected")
				})
			await f.send(first, "<@UBOT> Check the report")
			if (reason === "unknown") f.setAudience()
			if (reason === "changed audience") f.setAudience(true)
			if (reason === "edit") f.messages[1]!.text = "A replacement request"
			if (reason === "deleted") f.messages.pop()
			await f.restart()
			await f.send("100.003", "<@UBOT> resume")
			expect(f.calls).toHaveLength(1)
			expect(f.shown.at(-1)).toMatch(
				/What should I retry|What’s left to do/,
			)
			expect(f.shown.join(" ")).not.toContain("sent a private message")
		} finally {
			f.cleanup()
		}
	},
)

test.each([
	"STOP",
	"new request",
	"other person",
	"other team",
	"group discussion",
] as const)("%s never inherits unfinished work", async reason => {
	const f = setup()
	try {
		await f.send(first, "<@UBOT> Check the report")
		if (reason === "STOP") await f.send("100.0029", "<@UBOT> STOP")
		if (reason === "group discussion")
			f.messages.push({ user: "U2", ts: "100.0028", text: "Lunch?" })
		await f.send(
			"100.003",
			reason === "new request"
				? "<@UBOT> create a new report"
				: reason === "group discussion"
					? "<@U2> sounds good"
					: "<@UBOT>",
			reason === "other person" ? "U2" : "U1",
			reason === "other team" ? "T2" : "T1",
			reason === "group discussion",
		)
		expect(f.calls).toHaveLength(2)
		expect(f.calls[1]?.input).not.toContain("Verify remaining rows")
		expect(f.calls[1]?.threadId).toBeUndefined()
		expect((await file.text()).includes(f.id)).toBe(
			reason !== "new request" && reason !== "STOP",
		)
	} finally {
		f.cleanup()
	}
})

test("a crash after the final file upload never repeats a delivered answer", async () => {
	const f = setup()
	const upload = spyOn(attachments, "uploadFiles").mockResolvedValue()
	try {
		f.crashBeforeCleanup()
		f.run.mockResolvedValue({
			threadId: "complete",
			text: "All done",
			files: [{ name: "final.csv", data: new Uint8Array([2]) }],
			skipped: [],
		})
		await f.send(first, "<@UBOT> Check the report")
		await f.restart()
		await f.send("100.003", "<@UBOT>")
		expect(f.run).toHaveBeenCalledTimes(1)
		expect(upload).toHaveBeenCalledTimes(1)
		expect(f.shown.join(" ").match(/All done/g)).toHaveLength(1)
		expect(f.shown.at(-1)).toContain("already sent")
	} finally {
		upload.mockRestore()
		f.cleanup()
	}
})

test("scheduled approvals survive restart and a colleague’s tag uses the posted cards, never the runner’s account", async () => {
	const f = setup()
	const runner = { ...f.caller, userId: "URUNNER", scheduled: true }
	const placeholder =
		"Research completed; the approval marker is set in the thread"
	try {
		await clearApprovals()
		f.run.mockImplementationOnce(async options => {
			f.calls.push(options)
			for (let i = 0; i < 6; i++)
				await requestOk(
					f.client,
					runner,
					{ label: "Send a message", detail: "private payload" },
					{
						url: "https://example.org",
						method: "POST",
						headers: [],
						caller: runner,
					},
				)
			return {
				threadId: "runner-private",
				text: placeholder,
				files: [],
				skipped: [],
			}
		})
		const outcome = await scheduledRunner(f.client, f.config).run({
			...runner,
			id: "job",
			name: "Research",
			task: "Research a prospect",
			post: "thread",
			createdAt: new Date().toISOString(),
			timezone: "UTC",
			at: new Date().toISOString(),
		})
		expect(outcome).toBe("done")
		expect(f.calls[0]?.user.userId).toBe("URUNNER")
		expect(f.shown.join(" ")).not.toContain(placeholder)
		for (let i = 1; i <= 6; i++)
			f.messages.push({
				user: bot,
				ts: `100.0026${i}`,
				text: "Needs your OK: Send a message",
			})
		resetApprovalsCache()
		await loadApprovals()
		await f.restart()
		await f.send("100.003", "<@UBOT>")
		expect(f.run).toHaveBeenCalledTimes(1)
		expect(f.notices[0]).toContain("6 requests are waiting for <@URUNNER>")
		expect(f.notices[0]).toContain("Only they can choose")
		expect(f.notices[0]).not.toContain("private payload")
		expect(pendingApprovalsInThread({ ...runner, teamId: "T2" })).toBe("")
		expect(
			pendingApprovalsInThread({ ...runner, threadTs: "another" }),
		).toBe("")
		f.messages.push({
			user: "U1",
			ts: "100.0035",
			text: "Continue the message which would have needed the approval.",
		})
		await f.send("100.004", "<@UBOT>")
		expect(f.calls[1]?.input).toContain(
			"Continue the message which would have needed the approval.",
		)
		expect(f.calls[1]?.input).toContain("This follow-up grants no approval")
		expect(f.notices).toHaveLength(1)
		expect(f.calls[1]?.input).toContain(
			"6 requests are waiting for <@URUNNER>",
		)
		expect(f.calls[1]?.input).not.toContain("private payload")
		expect(f.calls[1]?.user.userId).toBe("U1")
		expect(f.calls[1]?.threadId).toBeUndefined()
	} finally {
		await clearApprovals()
		f.cleanup()
	}
})

test("bare and simple mentions resume, new instructions and other addressees do not", () => {
	for (const [text, expected] of [
		["<@UBOT|dot>?", true],
		["<@UBOT> keep going", true],
		[
			"<@UBOT> Continue the message which would have needed the approval.",
			true,
		],
		["<@UBOT> resume what you were doing", true],
		["<@UBOT> continue with a different request", false],
		["<@UBOT> <@U2>", false],
		["<@UBOT> STOP", false],
		["<@UBOT> continue the task that deletes my files", false],
	] as const)
		expect(
			continuationMention(
				{
					text,
					channel: "C",
					ts: "3",
					threadTs: "1",
					isDm: false,
					userId: "U",
					teamId: "T",
				},
				bot,
			),
		).toBe(expected)
	expect(
		missingText(
			"Research completed.",
			"Research completed.\nResearch completed.\nResults",
		),
	).toBe("Results")
})

test("a write visible in Slack survives a crash before the local acknowledgement", async () => {
	const f = setup()
	const previous =
		"Research completed; the approval marker is set in the thread"
	try {
		f.crashBeforeCleanup()
		f.run.mockRejectedValueOnce(new Error("provider exited"))
		await f.send(first, "<@UBOT> Check the report")
		f.messages.push({ user: bot, ts: "100.0027", text: previous })
		await f.restart()
		f.run.mockImplementationOnce(async options => {
			options.onText?.(previous)
			return {
				threadId: "recovered",
				text: previous + "\nHere are the missing rows.",
				files: [],
				skipped: [],
			}
		})
		await f.send("100.003", "<@UBOT>")
		expect(f.shown.join(" ")).not.toContain(previous)
		expect(f.shown.join(" ")).toContain("Here are the missing rows.")
	} finally {
		f.cleanup()
	}
})

test("a tag revisits a missed message even after the session cursor advanced", async () => {
	const f = setup()
	try {
		f.run.mockResolvedValueOnce({
			threadId: "own",
			text: "Earlier answer",
			files: [],
			skipped: [],
		})
		await f.send(first, "<@UBOT> Explain the budget")
		f.messages.push({
			ts: "100.0028",
			user: "U1",
			text: "Which costs changed?",
		})
		await f.send("100.003", "<@UBOT>")
		expect(f.calls.at(-1)?.input).toContain("Explain the budget")
		expect(f.calls.at(-1)?.input).toContain("Which costs changed?")
		expect(f.calls.at(-1)?.threadId).toBe("own")
	} finally {
		f.cleanup()
	}
})

test("an interactive direct reply is not streamed or posted twice", async () => {
	const f = setup()
	try {
		f.run.mockImplementationOnce(async o => {
			o.onSlackPost?.(f.id, root, "Report ready")
			o.onText?.("Report ready")
			return {
				threadId: "own",
				text: "Report ready",
				files: [],
				skipped: [],
			}
		})
		await f.send(first, "<@UBOT> Report")
		expect(f.shown.join(" ")).not.toContain("Report ready")
	} finally {
		f.cleanup()
	}
})

test("scheduled replies suppress only exact posts to this run's destination", async () => {
	const f = setup()
	try {
		const job = {
			...f.caller,
			id: "job",
			name: "Research",
			task: "Research",
			post: "thread" as const,
			createdAt: new Date().toISOString(),
			timezone: "UTC",
			at: new Date().toISOString(),
		}
		const runner = scheduledRunner(f.client, f.config)
		for (const [dest, thread, prior, expected] of [
			[f.id, root, "Report", false],
			[f.id, "other", "Report", true],
			["elsewhere", root, "Report", true],
			[f.id, root, "Rep", true],
		] as const) {
			f.shown.length = 0
			f.run.mockImplementationOnce(async o => {
				o.onSlackPost?.(dest, thread, prior)
				return {
					threadId: "provider",
					text: "Report",
					files: [],
					skipped: [],
				}
			})
			expect(await runner.run(job)).toBe("done")
			expect(f.shown.join(" ").includes("Report")).toBe(expected)
		}
	} finally {
		f.cleanup()
	}
})

test("an untagged continuation from the only participant resumes their interrupted answer", async () => {
	const f = setup()
	try {
		await f.send(first, "<@UBOT> Check the report")
		f.messages.push({
			user: bot,
			ts: "100.0025",
			text: "Research completed.",
		})
		await f.send(
			"100.003",
			"Continue the message which would have needed the approval.",
			"U1",
			"T1",
			true,
		)
		expect(f.calls[1]?.threadId).toBe("first-provider-thread")
		expect(f.calls[1]?.input).toContain("Verify remaining rows")
	} finally {
		f.cleanup()
	}
})
