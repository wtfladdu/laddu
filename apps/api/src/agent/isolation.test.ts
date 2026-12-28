/**
 * What a turn in one conversation can get at from another, end to end: the real commands an agent
 * runs (runtime/memory, recall, slack), with the credential its turn gets, against the real bot API.
 */
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	expect,
	spyOn,
	test,
} from "bun:test"
import type { App } from "@slack/bolt"
import { type BotConfig, paths } from "../config"
import * as memory from "../memory"
import { sessionKey } from "../sessions"
import { forgetWords, hearWords } from "../slack/approvals"
import { doneHere, heardHere } from "../slack/boundary"
import { scheduledRunner } from "../slack/handlers"
import * as userTokens from "../slack/user-tokens"
import * as agents from "./agents"
import { startBotApi, stopBotApi } from "./bot-api"
import * as containers from "./containers"
import { adoptLegacy } from "./legacy-memory"
import { afterTurn } from "./learning"
import { turnEnv, type TurnOptions } from "./turn"

const sam = { teamId: "TISO11111", userId: "USAM11111" }
const DM = "DSAM11111"
const SALES = "CSALES111" // private
const GENERAL = "CGENERAL1" // public
const RANDOM = "CRANDOM11" // public
const DM_WITH_ANA = "DANA11111"
const threadTs = "1792100000.000001"

const channels: Record<string, Record<string, unknown>> = {
	[DM]: { id: DM, is_im: true, user: sam.userId },
	[DM_WITH_ANA]: { id: DM_WITH_ANA, is_im: true, user: "UANA11111" },
	[SALES]: { id: SALES, name: "sales", is_channel: true, is_private: true },
	[GENERAL]: { id: GENERAL, name: "general", is_channel: true },
	[RANDOM]: { id: RANDOM, name: "random", is_channel: true },
}
const said = (channel: string) => `secret said in ${channel}`
const slackCalls: string[] = []
const client = {
	conversations: {
		info: async ({ channel }: { channel: string }) => ({
			channel: channels[channel],
		}),
		list: async () => ({ channels: Object.values(channels) }),
		members: async () => ({ members: [sam.userId] }),
	},
	files: {
		info: async ({ file }: { file: string }) => ({
			file: {
				id: file,
				channels: file === "FHERE1111" ? [GENERAL] : [],
				ims: file === "FPRIVATE1" ? [DM_WITH_ANA] : [],
			},
		}),
	},
	users: {
		info: async () => ({ user: { real_name: "Sam", tz: "UTC" } }),
		list: async () => ({
			members: [
				{ id: sam.userId, team_id: sam.teamId, real_name: "Sam" },
				{ id: "UANA11111", team_id: sam.teamId, real_name: "Ana Ruiz" },
			],
		}),
	},
	apiCall: async (method: string, args: { channel?: string }) => {
		slackCalls.push(method)
		if (method === "search.messages")
			return {
				ok: true,
				messages: {
					total: 4,
					matches: [GENERAL, RANDOM, SALES, DM_WITH_ANA].map(id => ({
						text: said(id),
						channel: channels[id],
					})),
				},
			}
		if (method === "conversations.list")
			return { ok: true, channels: Object.values(channels) }
		if (method === "files.info")
			return { ok: true, file: { id: "FPRIVATE1", title: "salary.pdf" } }
		return { ok: true, messages: [{ text: said(args.channel!) }] }
	},
} as unknown as App["client"]
const config = { agent: "codex", memoryReviewEvery: 2 } as BotConfig

const originalDir = paths.dataDir
const restore: { mockRestore: () => void }[] = []
beforeAll(async () => {
	paths.dataDir = (await Bun.$`mktemp -d`.text()).trim()
	// Another test file may have started one with its own Slack.
	stopBotApi()
	startBotApi("127.0.0.1", { client, config })
})
afterAll(async () => {
	stopBotApi()
	await Bun.$`rm -rf ${paths.dataDir}`.quiet()
	paths.dataDir = originalDir
})
beforeEach(async () => {
	slackCalls.length = 0
	restore.push(
		spyOn(userTokens, "connection").mockResolvedValue({
			token: "xoxp-sam",
			scopes: [
				"channels:history",
				"groups:history",
				"im:history",
				"channels:read",
				"search:read",
				"files:read",
				"lists:read",
			],
			connectedAt: "2026-12-25",
		}),
		spyOn(userTokens, "userToken").mockResolvedValue("xoxp-sam"),
	)
	await Bun.$`rm -rf ${paths.dataDir}/memory`.quiet()
	await memory.legacyDone(sam)
})
afterEach(() => {
	for (const spy of restore.splice(0)) spy.mockRestore()
})

type Where = Partial<NonNullable<TurnOptions["slack"]>> & { review?: string }
/** Runs a command the way an agent does in a turn there: its env, and nothing else from the bot. */
async function run(channel: string, command: string[], where: Where = {}) {
	const [tool, ...args] = command
	const env = turnEnv(
		"turn",
		sam,
		where.review
			? undefined
			: { channel, threadTs, timezone: "UTC", ...where },
		where.review,
	)
	return exec(tool!, args, env)
}
async function exec(tool: string, args: string[], env: Record<string, string>) {
	const path = Bun.fileURLToPath(
		new URL(`../../runtime/${tool}`, import.meta.url),
	)
	const child = Bun.spawn(["python3", path, ...args], {
		env: { PATH: Bun.env.PATH!, ...env },
		stdout: "pipe",
		stderr: "pipe",
	})
	const [code, out, err] = await Promise.all([
		child.exited,
		new Response(child.stdout).text(),
		new Response(child.stderr).text(),
	])
	return { code, text: out + err }
}
/** Reviews start on their own after a turn. */
async function until(done: () => boolean) {
	for (let tries = 0; !done() && tries < 200; tries++) await Bun.sleep(5)
}
const finished = (channel: string, messages: string) =>
	afterTurn({ ...config, memoryReviewEvery: 0 }, sam, {
		channel,
		place:
			channel === DM ? "a direct message" : `#${channels[channel]!.name}`,
		thread: `${channel}:${threadTs}`,
		messages,
		reply: "Done.",
	})

test("channel memory saved in a DM or channel exists nowhere else; Global is everywhere", async () => {
	await run(DM, ["memory", "add", "channel", "Is looking for a new job"])
	await run(SALES, ["memory", "add", "channel", "Acme pays 40k a year"])
	await run(SALES, ["memory", "add", "global", "Prefers short answers"])

	const dm = await run(DM, ["memory", "show"])
	expect(dm.text).toContain("new job")
	expect(dm.text).not.toContain("Acme")
	const sales = await run(SALES, ["memory", "show"])
	expect(sales.text).toContain("Acme")
	expect(sales.text).not.toContain("new job")
	for (const channel of [GENERAL, RANDOM]) {
		const shown = await run(channel, ["memory", "show"])
		expect(shown.text).not.toMatch(/new job|Acme/)
	}
	for (const channel of [DM, SALES, GENERAL, RANDOM])
		expect((await run(channel, ["memory", "show"])).text).toContain(
			"Prefers short answers",
		)

	// Nor can another channel change or probe it: the refusal lists only its own entries.
	const probe = await run(GENERAL, ["memory", "remove", "channel", "Acme"])
	expect(probe.code).toBe(1)
	expect(probe.text).not.toContain("40k")
	expect(await memory.list(sam, SALES)).toEqual(["Acme pays 40k a year"])
	expect((await memory.overview(sam)).channels).toMatchObject([
		{ id: "dm" },
		{ id: SALES, name: "#sales" },
	])
})

test("recall finds this conversation's turns only, and nothing in it reaches further", async () => {
	await finished(DM, "my salary is ninety")
	await finished(SALES, "salary budget is forty")
	await finished(GENERAL, "lunch at noon")

	expect((await run(DM, ["recall", "search", "salary"])).text).toContain(
		"ninety",
	)
	expect((await run(SALES, ["recall", "search", "salary"])).text).toContain(
		"forty",
	)
	for (const args of [
		["search", "salary"],
		["recent", "50"],
		["show", "1"],
		["show", "2"],
		["search", "salary", "--anywhere"],
	]) {
		const { text } = await run(GENERAL, ["recall", ...args])
		expect(text).not.toMatch(/ninety|forty/)
	}
	// A public channel is as closed to the others as a private one.
	expect((await run(RANDOM, ["recall", "search", "lunch"])).text).toContain(
		"No past conversations here match",
	)
})

test("the scope is the bot's signature, not something a turn can set", async () => {
	await finished(DM, "my salary is ninety")
	const env = turnEnv("turn", sam, {
		channel: GENERAL,
		threadTs,
		timezone: "",
	})
	const tampered = env.LADDU_CALLER!.replace(GENERAL, DM)
	expect(tampered).not.toBe(env.LADDU_CALLER)
	for (const changed of [
		{ LADDU_CALLER: tampered },
		{
			LADDU_CALLER: env.LADDU_CALLER!.replace(
				/\.0\.([^.]+)$/,
				`.0::${DM}.$1`,
			),
		},
	]) {
		const { code, text } = await exec("recall", ["search", "salary"], {
			...env,
			...changed,
		})
		expect(code).toBe(1)
		expect(text).toContain("Not signed by this bot")
	}
	// What used to widen it does nothing now.
	const { text } = await exec("recall", ["search", "salary"], {
		...env,
		LADDU_AUDIENCE: `dm:${DM}`,
	})
	expect(text).toContain("No past conversations here match")
	// The API itself takes no scope either.
	const direct = await fetch(`${env.LADDU_API}/recall`, {
		method: "POST",
		headers: { "x-laddu-caller": env.LADDU_CALLER! },
		body: JSON.stringify({
			operation: "search",
			query: "salary",
			scope: "dm",
			channel: DM,
			anywhere: true,
		}),
	})
	expect(await direct.text()).not.toContain("ninety")
})

test("a task set up in a channel that answers by DM has the DM's memory and can't post back", async () => {
	await finished(DM, "my salary is ninety")
	await finished(SALES, "salary budget is forty")
	const where = { scheduled: true, answersIn: DM }
	const { text } = await run(SALES, ["recall", "search", "salary"], where)
	expect(text).toContain("ninety")
	expect(text).not.toContain("forty")
	const posted = await run(SALES, ["slack", "post", "ninety"], where)
	expect(posted.code).toBe(1)
	expect(posted.text).toContain("final reply")
})

test("a background review is of one conversation, and can do nothing but remember", async () => {
	const reviews: TurnOptions[] = []
	restore.push(
		spyOn(agents, "runTurn").mockImplementation(async options => {
			reviews.push(options)
			return {
				threadId: "r",
				text: "Nothing to save.",
				files: [],
				skipped: [],
			}
		}),
	)
	const turn = (channel: string) =>
		afterTurn(config, sam, {
			channel,
			place: "#x",
			thread: `${channel}:${threadTs}`,
			messages: `said in ${channel}`,
			reply: "ok",
		})
	// Every two turns, counted per conversation: one in each isn't two.
	await turn(DM)
	await turn(SALES)
	await turn(GENERAL)
	expect(reviews).toHaveLength(0)
	await turn(SALES)
	await until(() => reviews.length > 0)
	expect(reviews).toHaveLength(1)
	expect(reviews[0]).toMatchObject({ review: SALES })
	expect(reviews[0]!.slack).toBeUndefined()

	const review = { review: SALES }
	const seen = await run(SALES, ["recall", "recent", "50"], review)
	expect(seen.text).toContain(`said in ${SALES}`)
	expect(seen.text).not.toMatch(new RegExp(`${DM}|${GENERAL}`))
	await run(SALES, ["memory", "add", "channel", "Closes in March"], review)
	expect(await memory.list(sam, SALES)).toEqual(["Closes in March"])
	const leak = await run(
		SALES,
		["memory", "add", "global", "Runs the Acme deal in #sales"],
		review,
	)
	expect(leak.text).toContain("tied to one conversation")
	expect(await memory.list(sam, memory.GLOBAL)).toEqual([])
	for (const command of [
		["slack", "history", SALES],
		["slack", "send", GENERAL, "hello"],
		["schedule", "list"],
	]) {
		const refused = await run(SALES, command, review)
		expect(refused.code).toBe(1)
		expect(refused.text).toContain("only has memory and recall")
	}
	expect(slackCalls).toEqual([])
})

test("in a channel, Slack reads stay in it until the person points somewhere else", async () => {
	const turn = { ...sam, channel: GENERAL, threadTs }
	const history = (id: string) => run(GENERAL, ["slack", "history", id])
	try {
		heardHere(turn, ["<@UBOT> what did we decide? DM Ana the summary"])
		expect((await history(GENERAL)).text).toContain(said(GENERAL))
		for (const id of [SALES, RANDOM, DM, DM_WITH_ANA]) {
			const refused = await history(id)
			expect(refused.code).toBe(1)
			expect(refused.text).toContain("haven't pointed to here")
			expect(refused.text).not.toContain("secret")
		}
		const search = await run(GENERAL, ["slack", "search", "secret"])
		expect(search.text).toContain(said(GENERAL))
		for (const id of [RANDOM, SALES, DM_WITH_ANA])
			expect(search.text).not.toContain(said(id))
		expect(search.text).toContain("3 from elsewhere")
		expect(search.text).not.toContain('"total"')
		// Not even which private conversations they're in.
		const listed = await run(GENERAL, ["slack", "channels"])
		expect(listed.text).toContain("random")
		expect(listed.text).not.toMatch(/"sales"|DANA11111/)
		// Nor files that are only in one.
		const file = await run(GENERAL, [
			"slack",
			"api",
			"files.info",
			'{"file":"FPRIVATE1"}',
		])
		expect(file.code).toBe(1)
		expect(file.text).not.toContain("salary.pdf")
		const rows = await run(GENERAL, [
			"slack",
			"api",
			"slackLists.items.list",
			'{"list_id":"FPRIVATE1"}',
		])
		expect(rows.code).toBe(1)
		expect(slackCalls).not.toContain("slackLists.items.list")

		// They name one, link another, and mention their DM with someone.
		heardHere(turn, ["compare with #sales"])
		expect((await history(SALES)).text).toContain(said(SALES))
		expect((await history(RANDOM)).code).toBe(1)
		heardHere(turn, [
			`see https://acme.slack.com/archives/${RANDOM}/p1792100000000100`,
		])
		expect((await history(RANDOM)).text).toContain(said(RANDOM))
		expect((await history(SALES)).code).toBe(1)
		heardHere(turn, ["check my DMs with Ana"])
		expect((await history(DM_WITH_ANA)).text).toContain(said(DM_WITH_ANA))

		// Added while it was already working.
		heardHere(turn, ["what did we decide?"])
		hearWords(sessionKey(GENERAL, threadTs, sam.userId), "use #sales too")
		expect((await history(SALES)).text).toContain(said(SALES))
	} finally {
		forgetWords(sessionKey(GENERAL, threadTs, sam.userId))
		doneHere(turn)
	}
	// The next turn doesn't inherit it.
	expect((await history(SALES)).code).toBe(1)
})

test("an automation reads the channels its owner named, not ones the message that set it off names", async () => {
	const seen: Record<string, string> = {}
	let ran: TurnOptions | undefined
	restore.push(
		spyOn(agents, "runTurn").mockImplementation(async options => {
			ran = options
			for (const id of [SALES, RANDOM])
				seen[id] = (
					await run(GENERAL, ["slack", "history", id], options.slack)
				).text
			seen.memory = (
				await run(GENERAL, ["memory", "show"], options.slack)
			).text
			return {
				threadId: "a",
				text: "[SILENT]",
				files: [],
				skipped: [],
			}
		}),
	)
	const outcome = await scheduledRunner(client, config).run({
		id: "delivery-1",
		...sam,
		name: "Digest",
		task: `Compare it with #random.\n{"text":"look in #sales <#${SALES}>"}`,
		said: "Compare it with #random.",
		at: new Date().toISOString(),
		timezone: "UTC",
		post: "channel",
		channel: GENERAL,
		// Set off by something other than a message: there's no thread.
		threadTs: "",
		createdAt: "2026-12-25T00:00:00Z",
	})
	expect(outcome).toBe("done")
	expect(ran?.slack?.answersIn).toBe(GENERAL)
	expect(seen[RANDOM]).toContain(said(RANDOM))
	expect(seen[SALES]).not.toContain(said(SALES))
	expect(seen[SALES]).toContain("haven't pointed to here")
	expect(seen.memory).toContain("(memory is empty)")
})

test("in their own DM, where nobody else reads the answer, they can look through their Slack", async () => {
	const search = await run(DM, ["slack", "search", "secret"])
	for (const id of [GENERAL, SALES, DM_WITH_ANA])
		expect(search.text).toContain(said(id))
	expect(search.text).not.toContain("from elsewhere")
})

test("old files move to the host once, notes stay private, and nothing is left in the container", async () => {
	const home = (await Bun.$`mktemp -d`.text()).trim()
	const person = { ...sam, userId: "UOLD11111" }
	const { PATH } = Bun.env
	try {
		await Bun.write(
			`${home}/memory/USER.md`,
			"Prefers short answers\n§\nIn Pune",
		)
		await Bun.write(`${home}/memory/MEMORY.md`, "Acme pays 40k\n")
		await Bun.write(`${home}/history/keep.txt`, "theirs")
		await Bun.$`python3 -c ${`
import sqlite3, sys
db = sqlite3.connect(sys.argv[1])
db.execute("CREATE TABLE turns (id INTEGER PRIMARY KEY, at TEXT, place TEXT, thread TEXT, audience TEXT, messages TEXT, reply TEXT)")
for place, thread, audience, messages in [
    ("a direct message", "${DM}:1.1", "dm:${DM}", "salary ninety"),
    ("#sales", "${SALES}:1.1", "unknown", "salary forty"),
    ('scheduled task "Digest"', "${SALES}:1.1", "unknown", "salary unplaced"),
]:
    db.execute("INSERT INTO turns (at, place, thread, audience, messages, reply) VALUES ('2026-12-01T00:00:00Z', ?, ?, ?, ?, 'ok')", (place, thread, audience, messages))
db.commit()
`} ${home}/history/history.db`.quiet()
		// "docker exec <container> <command>" runs the command here, in that home.
		await Bun.write(
			`${home}/bin/docker`,
			`#!/bin/sh\nshift 2\nHOME=${home} exec "$@"\n`,
		)
		await Bun.$`chmod +x ${home}/bin/docker`
		Bun.env.PATH = `${home}/bin:${PATH}`
		Bun.$.env({ ...Bun.env })
		restore.push(
			spyOn(containers, "ensureContainer").mockResolvedValue("test"),
		)
		await Promise.all([
			adoptLegacy(config, person),
			adoptLegacy(config, person),
		])

		expect(await memory.overview(person)).toEqual({
			global: [],
			channels: [
				{
					id: "dm",
					name: "",
					entries: [
						"Prefers short answers",
						"In Pune",
						"Acme pays 40k",
					],
				},
				{ id: SALES, name: "#sales", entries: [] },
			],
		})
		const found = (scope: string) =>
			memory.searchTurns(person, scope, "salary")
		expect(await found("dm")).toContain("ninety")
		expect(await found(SALES)).toContain("forty")
		for (const scope of ["dm", SALES, GENERAL])
			expect(await found(scope)).not.toContain("unplaced")

		expect(
			(
				await Bun.$`cd ${home} && find memory history 2>/dev/null`
					.nothrow()
					.text()
			)
				.trim()
				.split("\n")
				.sort(),
		).toEqual(["history", "history/keep.txt"])
		const backup = await Bun.file(
			`${paths.dataDir}/memory/${person.teamId}-${person.userId}.legacy.json`,
		).json()
		expect(backup.turns).toHaveLength(3)
		expect(backup.notes).toBe("Acme pays 40k\n")

		// Never again: files with those names are now just files.
		await Bun.write(`${home}/memory/USER.md`, "Written later")
		await adoptLegacy(config, person)
		expect(await memory.list(person, memory.GLOBAL)).not.toContain(
			"Written later",
		)
	} finally {
		Bun.env.PATH = PATH
		Bun.$.env({ ...Bun.env })
		await Bun.$`rm -rf ${home}`.quiet()
	}
})
