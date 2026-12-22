import { afterEach, beforeEach, expect, test } from "bun:test"
import { type App, webApi } from "@slack/bolt"
import { paths } from "../config"
import {
	closeCodeChannel,
	isTheirCodeChannel,
	loadCodeChannels,
	onCodeChannel,
	openCodeChannel,
	showInCodeChannel,
	translate,
	translateCodeChannels,
	WHOLE_CHANNEL,
} from "./code-channels"

const owner = { teamId: "TCODE1111", userId: "UCODE1111" }
const other = { teamId: "TCODE1111", userId: "UOTHER111" }
const calls: { method: string; args: Record<string, any> }[] = []
let refuse: string | undefined
const answer = async (method: string, args: Record<string, unknown>) => {
	calls.push({ method, args })
	if (refuse && method.startsWith("agents."))
		throw Object.assign(new Error(refuse), { data: { error: refuse } })
	return { ok: true, channel_id: "CNEW11111", ts: "1797900000.000100" }
}
const client = {
	apiCall: answer,
	chat: { postMessage: (args: any) => answer("chat.postMessage", args) },
	conversations: {
		invite: (args: any) => answer("conversations.invite", args),
	},
} as unknown as App["client"]
const from = { ...owner, channel: "CSALES333", threadTs: "1797800000.000100" }
const task = { title: "Fix the login test", task: "Fix it in acme/web." }
const started: string[] = []

let dir: string
const originalDir = paths.dataDir
beforeEach(async () => {
	dir = (await Bun.$`mktemp -d`.text()).trim()
	paths.dataDir = dir
	calls.length = started.length = 0
	refuse = undefined
	await loadCodeChannels()
	onCodeChannel((_client, person, channel, ts, task) => {
		// Nothing of the conversation it was asked in may come along.
		expect(Object.keys(person).sort()).toEqual(["teamId", "userId"])
		started.push([person.userId, channel, ts, task].join("|"))
	})
})
afterEach(async () => {
	paths.dataDir = originalDir
	await Bun.$`rm -rf ${dir}`.quiet()
})
const args = (method: string) =>
	calls.filter(call => call.method === method).map(call => call.args)

test("a code channel has no threads: replies go to the channel, and reading one reads its history", async () => {
	expect(
		translate("chat.startStream", {
			channel: "C1",
			thread_ts: WHOLE_CHANNEL,
		}),
	).toEqual({ method: "chat.startStream", args: { channel: "C1" } })
	expect(
		translate("conversations.replies", {
			channel: "C1",
			ts: WHOLE_CHANNEL,
			limit: 5,
		}),
	).toMatchObject({
		method: "conversations.history",
		args: { channel: "C1", limit: 5 },
	})
	// Any other call is untouched.
	const normal = { channel: "C1", thread_ts: "1.1", ts: "1.1" }
	expect(translate("conversations.replies", normal)).toEqual({
		method: "conversations.replies",
		args: normal,
	})

	// And it applies to every method of a real client, in a thread's order.
	const sent: string[] = []
	const server = Bun.serve({
		port: 0,
		async fetch(request) {
			sent.push(
				`${new URL(request.url).pathname}?${await request.text()}`,
			)
			return Response.json({
				ok: true,
				messages: [{ ts: "2" }, { ts: "1" }],
			})
		},
	})
	translateCodeChannels()
	const real = new webApi.WebClient("xoxb-test", {
		slackApiUrl: `http://localhost:${server.port}/`,
	})
	const read = await real.conversations.replies({
		channel: "C1",
		ts: WHOLE_CHANNEL,
	})
	expect(read.messages?.map(message => message.ts)).toEqual(["1", "2"])
	await real.chat.postMessage({
		channel: "C1",
		text: "hi",
		thread_ts: WHOLE_CHANNEL,
	})
	server.stop(true)
	expect(sent[0]).toStartWith("/conversations.history?")
	expect(sent[1]).toStartWith("/chat.postMessage?")
	expect(sent.join()).not.toContain(WHOLE_CHANNEL)
})

test("opening one brings its person in, states the task and starts on it there", async () => {
	await openCodeChannel(client, from, task)
	expect(args("agents.conversations.create")[0]).toMatchObject({
		name: "Fix the login test",
		origin_channel_id: "CSALES333",
		origin_message_ts: from.threadTs,
	})
	expect(args("conversations.invite")).toEqual([
		{ channel: "CNEW11111", users: owner.userId },
	])
	expect(started).toEqual([
		"UCODE1111|CNEW11111|1797900000.000100|Fix it in acme/web.",
	])
	// It's still theirs after a restart, and nobody else's.
	await loadCodeChannels()
	expect(isTheirCodeChannel("CNEW11111", owner)).toBe(true)
	expect(isTheirCodeChannel("CNEW11111", other)).toBe(false)
})

test("a task from a DM never opens a public channel", async () => {
	await openCodeChannel(client, { ...from, channel: "D1" }, task)
	expect(args("agents.conversations.create")[0]).toMatchObject({
		is_private: true,
	})
	expect(args("agents.conversations.create")[0]).not.toHaveProperty(
		"origin_channel_id",
	)
})

test("where Slack doesn't offer them, the work carries on in the thread", async () => {
	refuse = "feature_disabled"
	expect(openCodeChannel(client, from, task)).rejects.toThrow(
		"Carry on in this conversation",
	)
	expect(started).toEqual([])
	expect(isTheirCodeChannel("CNEW11111", owner)).toBe(false)
})

test("the changes, repo and pull request are shown, only by its own person's laddu", async () => {
	await openCodeChannel(client, from, task)
	const here = { ...owner, channel: "CNEW11111" }
	const change = {
		diff: "diff --git a/a b/a\n",
		repo: "acme/web",
		branch: "laddu/fix",
		base: "main",
		prUrl: "https://github.com/acme/web/pull/7",
	}
	expect(
		showInCodeChannel(client, { ...other, channel: "CNEW11111" }, change),
	).rejects.toThrow("isn't a code channel of theirs")
	await showInCodeChannel(client, here, change)
	expect(args("agents.conversations.setProperties")[0]).toMatchObject({
		code_channel: { pr_status: "open" },
	})
	expect(args("agents.conversations.setView")).toMatchObject([
		{ type: "diff", base_branch: "main", head_branch: "laddu/fix" },
		{ type: "pull_request", view_key: "acme/web#7" },
	])
	expect(
		showInCodeChannel(client, here, { ...change, repoUrl: "javascript:1" }),
	).rejects.toThrow("https://")
	expect(
		await showInCodeChannel(client, here, {
			...change,
			prUrl: "",
			diff: "x".repeat(1_000_000),
		}),
	).toContain("too big")
	await closeCodeChannel(client, here, { summary: "Fixed." })
	expect(args("agents.conversations.archive")).toEqual([
		{ channel_id: "CNEW11111", summary_message_ts: "1797900000.000100" },
	])
})
