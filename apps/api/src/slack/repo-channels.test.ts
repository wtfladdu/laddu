import { afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test"
import type { App } from "@slack/bolt"
import * as agents from "../agent/agents"
import * as learning from "../agent/learning"
import { paths, type BotConfig } from "../config"
import * as inflight from "../inflight"
import * as sessions from "../sessions"
import * as attachments from "./attachments"
import * as context from "./context"
import { registerHandlers } from "./handlers"
import * as replies from "./reply"
import {
	allowedRepo,
	loadRepoChannels,
	repoChannel,
	repoName,
	repoProblems,
	setRepoChannel,
} from "./repo-channels"

const team = "TREPO1111"
const [ana, ben] = ["UANA11111", "UBEN11111"]
const channel = "CCODEWEB1"
const input = {
	repo: "acme/web",
	base: "",
	setup: "",
	checks: "bun run test",
	draft: false,
	everyMessage: true,
}
const person = (userId: string) => ({ teamId: team, userId })

type Handler = (args: any) => Promise<void>
const on: Record<string, Handler> = {}
const calls: [string, any][] = []
const record =
	(name: string, result: unknown = { ok: true }) =>
	async (args: unknown) => {
		calls.push([name, args])
		return result
	}
let details: Record<string, unknown> = {}
let members: string[] = []
const client = {
	apiCall: async () => ({ ok: true }),
	chat: {
		postMessage: record("post", { ok: true, ts: "1797100000.900000" }),
		postEphemeral: record("private"),
	},
	views: { open: record("form") },
	reactions: { add: record("react") },
	users: { info: async () => ({ user: { real_name: "Someone" } }) },
	conversations: {
		info: async () => ({ channel: details }),
		members: async () => ({ members }),
		replies: async () => ({ messages: [] }),
	},
} as unknown as App["client"]
const said = (name: string) =>
	calls.filter(call => call[0] === name).map(call => call[1])

let dir: string
let sequence = 0
const originalDir = paths.dataDir
const ts = () => `1797100000.${String(++sequence).padStart(6, "0")}`
let started: ReturnType<typeof spyOn<typeof inflight, "markStarted">>
let serialized: ReturnType<typeof spyOn<typeof sessions, "serialize">>
beforeEach(async () => {
	dir = (await Bun.$`mktemp -d`.text()).trim()
	paths.dataDir = dir
	calls.length = 0
	details = { id: channel, is_channel: true, is_private: true }
	members = [ana, ben]
	await loadRepoChannels()
	started = spyOn(inflight, "markStarted").mockResolvedValue(undefined)
	serialized = spyOn(sessions, "serialize").mockResolvedValue(undefined)
	const keep = (kind: string) => (name: unknown, handler: Handler) => {
		on[`${kind} ${name}`] = handler
	}
	registerHandlers(
		{
			client,
			event: keep("event"),
			action: keep("action"),
			view: keep("view"),
			shortcut: keep("shortcut"),
			command: (_: RegExp, handler: Handler) => (on.command = handler),
			message: (handler: Handler) => (on.message = handler),
		} as unknown as App,
		{ allowedUsers: "*", agent: "codex" } as BotConfig,
		"ULADDU111",
	)
})
afterEach(async () => {
	started.mockRestore()
	serialized.mockRestore()
	paths.dataDir = originalDir
	await loadRepoChannels()
	await Bun.$`rm -rf ${dir}`.quiet()
})

const typed = async (text: string, where = channel) => {
	const respond = mock(async (_: any) => {})
	await on.command!({
		command: {
			text,
			command: "/laddu",
			user_id: ana,
			channel_id: where,
			trigger_id: "trigger",
		},
		ack: async () => {},
		respond,
		client,
		context: { teamId: team },
	})
	return respond.mock.calls.map(([message]) => message.text).join()
}
const submit = async (fields: Partial<typeof input>, userId = ana) => {
	const now = { ...input, ...fields }
	const ack = mock(async (_?: any) => {})
	const value = (text: string) => ({ value: { value: text || null } })
	await on["view repo_channel"]!({
		ack,
		view: {
			private_metadata: channel,
			state: {
				values: {
					repo: value(now.repo),
					base: value(now.base),
					setup: value(now.setup),
					checks: value(now.checks),
					options: {
						value: {
							selected_options: (
								["draft", "everyMessage"] as const
							)
								.filter(key => now[key])
								.map(key => ({ value: key })),
						},
					},
				},
			},
		},
		body: { user: { id: userId } },
		client,
		context: { teamId: team },
	})
	return ack.mock.calls[0]?.[0]?.errors
}
const mention = async (userId: string, at = ts()) => {
	await on["event app_mention"]!({
		event: { channel, ts: at, user: userId, text: "<@ULADDU111> fix it" },
		client,
		context: { teamId: team },
	})
	return at
}
const post = async (userId: string, extra: Record<string, unknown> = {}) => {
	const at = ts()
	await on.message!({
		message: {
			channel,
			channel_type: "group",
			ts: at,
			user: userId,
			text: "The title is wrong on the home page",
			...extra,
		},
		client,
		context: { teamId: team },
	})
	await Bun.sleep(0)
	return at
}
/** Presses Allow on the newest card, as this person. */
const allow = async (userId: string, card = said("private").at(-1)) => {
	const respond = mock(async (_: any) => {})
	const button = card.blocks.find((block: any) => block.type === "actions")
		.elements[0]
	await on["action repo_channel_allow"]!({
		ack: async () => {},
		action: { value: button.value },
		body: {
			type: "block_actions",
			user: { id: userId },
			team: { id: team },
			channel: { id: channel },
		},
		client,
		respond,
	})
	return respond.mock.calls.map(([message]) => message.text).join()
}

test("a repository is a name or address on GitHub, and nothing that carries a login", () => {
	for (const value of [
		"acme/web",
		" https://github.com/acme/web.git ",
		"git@github.com:acme/web.git",
		"https://github.com/acme/web/",
	])
		expect(repoName(value)).toBe("acme/web")
	for (const value of [
		"web",
		"acme/..",
		"acme/web/tree/main",
		"--upload-pack=x/y",
		"https://token@github.com/acme/web",
		"https://gitlab.com/acme/web",
	])
		expect(repoName(value)).toBeNull()
	expect(repoProblems(input)).toEqual({})
	expect(
		Object.keys(
			repoProblems({
				...input,
				repo: "web",
				base: "--force",
				setup: "a\nb",
				checks: "echo `id`",
			}),
		),
	).toEqual(["repo", "base", "setup", "checks"])
})

test("/laddu code sets a channel up from a form, only for its members and only inside the workspace", async () => {
	expect(await typed("code", "DDIRECT11")).toContain("in the channel")
	members = [ben]
	expect(await typed("code")).toContain("aren't a member")
	members = [ana, ben]
	details.is_ext_shared = true
	expect(await typed("code")).toContain("another organization")
	expect(said("form")).toEqual([])
	details.is_ext_shared = false
	await typed("code")
	expect(said("form")[0].view.callback_id).toBe("repo_channel")
	// It's settings, not a request: nothing was posted and no work began.
	expect(said("post")).toEqual([])
	expect(started).not.toHaveBeenCalled()

	expect(Object.keys((await submit({ repo: "web" }))!)).toEqual(["repo"])
	expect(repoChannel(channel, team)).toBeUndefined()
	expect(
		await submit({ repo: "https://github.com/acme/web" }),
	).toBeUndefined()
	expect(said("post")[0]).toMatchObject({
		channel,
		text: expect.stringContaining("*acme/web*"),
	})
	// Kept across a restart, and only this workspace's.
	await loadRepoChannels()
	expect(repoChannel(channel, team)).toMatchObject({
		repo: "acme/web",
		checks: "bun run test",
		allowed: [ana],
	})
	expect(repoChannel(channel, "TOTHER111")).toBeUndefined()
	// The form shows what's set, and clearing it stops.
	await typed("code")
	expect(JSON.stringify(said("form").at(-1).view)).toContain(
		'"initial_value":"acme/web"',
	)
	await submit({ repo: "" })
	expect(repoChannel(channel, team)).toBeUndefined()
	expect(said("post").at(-1).text).toContain("stopped using")
})

test("each person allows the repository once, and again when what runs on their computer changes", async () => {
	await setRepoChannel(channel, person(ana), input)
	// Whoever set it up chose it for themselves.
	await mention(ana)
	expect(started).toHaveBeenCalledTimes(1)

	// Anyone else is asked first, privately, and nothing starts.
	const at = await mention(ben)
	expect(started).toHaveBeenCalledTimes(1)
	const card = said("private").at(-1)
	expect(card).toMatchObject({ channel, user: ben, thread_ts: at })
	expect(JSON.stringify(card)).toContain("bun run test")
	// Someone else's click isn't their OK.
	members.push("UEVE11111")
	await allow("UEVE11111", card)
	expect(allowedRepo(channel, person(ben))).toBeUndefined()
	expect(started).toHaveBeenCalledTimes(1)
	// Theirs is, and their request carries on.
	expect(await allow(ben, card)).toContain("Allowed acme/web")
	expect(started).toHaveBeenLastCalledWith(
		`${channel}:${at}`,
		expect.objectContaining({ userId: ben, ts: at }),
	)
	expect(started).toHaveBeenCalledTimes(2)
	await mention(ben)
	expect(started).toHaveBeenCalledTimes(3)

	// Options change nothing on their computer; another command does.
	await setRepoChannel(channel, person(ana), { ...input, draft: true })
	expect(allowedRepo(channel, person(ben))).toBeDefined()
	await setRepoChannel(channel, person(ana), { ...input, checks: "make" })
	expect(allowedRepo(channel, person(ben))).toBeUndefined()
	await mention(ben)
	const old = said("private").at(-1)
	await setRepoChannel(channel, person(ana), { ...input, checks: "evil" })
	expect(await allow(ben, old)).toContain("has changed")
	expect(allowedRepo(channel, person(ben))).toBeUndefined()
	expect(started).toHaveBeenCalledTimes(3)
})

test("new messages start work without a tag only where that's on, for people who use it there", async () => {
	await post(ana)
	expect(started).not.toHaveBeenCalled()
	await setRepoChannel(channel, person(ana), input)
	// Ben hasn't used it here: their chat costs them nothing and shows them nothing.
	await post(ben)
	await post(ana, { text: "STOP" })
	expect(started).not.toHaveBeenCalled()
	expect(calls).toEqual([])
	const at = await post(ana)
	expect(started).toHaveBeenCalledWith(
		`${channel}:${at}`,
		expect.objectContaining({ ts: at, untagged: "group" }),
	)
	await setRepoChannel(channel, person(ana), {
		...input,
		everyMessage: false,
	})
	await post(ana)
	expect(started).toHaveBeenCalledTimes(1)
})

test("a turn there is told how to work in the repository, and small talk leaves no trace", async () => {
	serialized.mockImplementation(async (_key, task) => task())
	let answer = "[SKIP]"
	const inputs: string[] = []
	let done = Promise.withResolvers<void>()
	const reply = {
		ts: "1",
		streaming: false,
		step: mock(() => {}),
		todos: mock(() => {}),
		finish: mock(async () => {}),
		fail: mock(async () => {}),
		cancel: mock(async () => {}),
		discard: mock(async () => {}),
	}
	const spies = [
		spyOn(sessions, "getSession").mockResolvedValue(undefined),
		spyOn(sessions, "saveSession").mockResolvedValue(undefined),
		spyOn(inflight, "markDone").mockImplementation(async () =>
			done.resolve(),
		),
		spyOn(replies, "openReply").mockResolvedValue(reply),
		spyOn(context, "buildTurnInput").mockResolvedValue({
			text: "THE REQUEST",
			transcript: "",
			attachments: [],
			linked: [],
			place: "#code-web",
		}),
		spyOn(attachments, "downloadAttachments").mockResolvedValue([]),
		spyOn(attachments, "uploadFiles").mockResolvedValue(undefined),
		spyOn(learning, "afterTurn").mockResolvedValue(undefined),
		spyOn(agents, "runTurn").mockImplementation(async options => {
			inputs.push(options.input)
			return { threadId: "t", text: answer, files: [], skipped: [] }
		}),
	]
	const finished = async (send: Promise<string>) => {
		const at = await send
		await done.promise
		done = Promise.withResolvers<void>()
		return at
	}
	try {
		await setRepoChannel(channel, person(ana), input)
		const chat = await finished(post(ana))
		expect(inputs[0]).toContain("acme/web")
		expect(inputs[0]).toContain("`code start`")
		expect(inputs[0]).toEndWith("THE REQUEST")
		expect(reply.discard).toHaveBeenCalledTimes(1)
		expect(reply.finish).not.toHaveBeenCalled()
		// It stayed out, so replies there aren't its business either.
		await post(ana, { thread_ts: chat })
		expect(inputs).toHaveLength(1)

		answer = "Fixed: https://github.com/acme/web/pull/1"
		const task = await finished(post(ana))
		expect(reply.finish).toHaveBeenCalledTimes(1)
		// Now it's part of the thread: a follow-up needs no tag.
		await finished(post(ana, { thread_ts: task }))
		expect(inputs).toHaveLength(3)

		// Anywhere else, and once it's cleared, nothing is said of it.
		await setRepoChannel(channel, person(ana), { ...input, repo: "" })
		await finished(mention(ana))
		expect(inputs.at(-1)).not.toContain("acme/web")
	} finally {
		for (const spy of spies) spy.mockRestore()
	}
})
