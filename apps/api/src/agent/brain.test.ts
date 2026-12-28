/**
 * Whether what someone says sticks, end to end: the real `memory` command an agent runs, against the
 * real bot API, and the brief the next turn starts with. No containers: skills are listed by the
 * real command, on this machine.
 */
import { Database } from "bun:sqlite"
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
import { standingIn } from "../memory-text"
import * as agents from "./agents"
import { startBotApi, stopBotApi } from "./bot-api"
import { MEMORY_BUDGET, pickMemory } from "./brief"
import { afterTurn } from "./learning"
import * as tools from "./tools"
import { loadMemory, memoryNote, turnEnv, type TurnOptions } from "./turn"

const config = { agent: "codex", memoryReviewEvery: 3 } as BotConfig
const DM = "DSAM11111"
const SALES = "CSALES111"
const originalDir = paths.dataDir
const restore: { mockRestore: () => void }[] = []
let people = 0
let sam: memory.Person
let logged: string[] = []

beforeAll(async () => {
	paths.dataDir = (await Bun.$`mktemp -d`.text()).trim()
	stopBotApi()
	startBotApi("127.0.0.1", {
		client: {
			conversations: {
				info: async ({ channel }: { channel: string }) => ({
					channel: { id: channel, name: "sales", is_channel: true },
				}),
			},
		} as unknown as App["client"],
		config,
	})
})
afterAll(async () => {
	stopBotApi()
	await Bun.$`rm -rf ${paths.dataDir}`.quiet()
	paths.dataDir = originalDir
})
beforeEach(async () => {
	// Someone new each time: skills are remembered per person.
	sam = { teamId: "TBRAIN111", userId: `USAM${++people}` }
	await memory.legacyDone(sam)
	logged = []
	restore.push(
		spyOn(console, "log").mockImplementation((...args) => {
			logged.push(args.join(" "))
		}),
		spyOn(tools, "runTool").mockImplementation(async (_, __, args) => {
			if (args[0] !== "skills") throw new Error(`unexpected ${args}`)
			return "[]"
		}),
	)
})
afterEach(() => {
	for (const spy of restore.splice(0)) spy.mockRestore()
})

const where = (channel: string) => ({
	channel,
	threadTs: "1792100000.000001",
	timezone: "UTC",
})
async function cli(
	channel: string,
	args: string[],
	{ review = false, stdin = "" } = {},
) {
	const env = turnEnv(
		"turn",
		sam,
		review ? undefined : where(channel),
		review ? channel : undefined,
	)
	const child = Bun.spawn(
		["python3", `${import.meta.dir}/../../runtime/memory`, ...args],
		{
			env: { PATH: Bun.env.PATH!, ...env },
			stdin: new Blob([stdin]),
			stdout: "pipe",
			stderr: "pipe",
		},
	)
	const [code, out, err] = await Promise.all([
		child.exited,
		new Response(child.stdout).text(),
		new Response(child.stderr).text(),
	])
	return { code, text: out + err }
}
/** What a turn there is shown ahead of the request. */
const note = async (channel: string, request?: string) =>
	memoryNote(
		await loadMemory({
			config,
			user: sam,
			slack: where(channel),
			request,
			standing: request ? standingIn(request) : null,
		}),
	) ?? ""
const file = () =>
	new Database(`${paths.dataDir}/memory/${sam.teamId}-${sam.userId}.sqlite`)
const texts = (scope: string) => memory.list(sam, scope)
async function until(done: () => boolean) {
	for (let tries = 0; !done() && tries < 200; tries++) await Bun.sleep(5)
}

test("said once, a rule is in every later turn everywhere, however much else is saved", async () => {
	const first = await note(DM, "From now on, always CC Priya on invoices")
	expect(first).toContain("<save-check>")
	expect(first).toContain("always CC Priya on invoices")

	await cli(DM, ["memory", "add"]) // a mistyped command changes nothing
	const saved = await cli(DM, [
		"add",
		"global",
		"Always CC Priya on invoices",
		"--rule",
	])
	expect(saved.text).toContain("Saved in Global memory")

	// Many turns later: the channel's memory has filled and turned over several times.
	for (let day = 0; day < 60; day++)
		await memory.apply(
			sam,
			[
				{
					op: "add",
					scope: SALES,
					text: `Standup topic${day} moved to room${day} because of visitor${day} from company${day}`,
					kind: "note",
				},
			],
			"agent",
		)
	for (const channel of [DM, SALES, "CPUBLIC11"])
		for (const request of ["hello", "draft the March invoice"]) {
			const shown = await note(channel, request)
			expect(shown).toContain("RULES, everywhere")
			expect(shown).toContain("- Always CC Priya on invoices")
			// It's saved: nobody is asked to save it again.
			expect(shown).not.toContain("<save-check>")
		}
})

test("saying it again is counted, not stored twice, and they're heard when they say so", async () => {
	await cli(DM, ["add", "global", "Never use tables", "--rule"])
	const again = await cli(DM, ["add", "global", "never use tables."])
	expect(again.text).toContain("Already saved")
	await cli(DM, ["add", "global", "Never use tables"])
	expect(await texts(memory.GLOBAL)).toEqual(["Never use tables"])
	const shown = await note(DM, "I already told you, no tables!")
	expect(shown).toContain("- Never use tables (said 3 times)")
	expect(shown).toContain("They say they've told you before")
})

test("the newest of two contradicting rules is the only one left, and the change can be traced", async () => {
	await cli(DM, ["add", "global", "Reply in Hindi"])
	await cli(DM, ["add", "global", "Lives in Pune"])
	const changed = await cli(DM, ["add", "global", "Always answer in English"])
	expect(changed.text).toContain(
		"Replaced “Reply in Hindi” (newer reply language)",
	)
	expect(await texts(memory.GLOBAL)).toEqual([
		"Always answer in English",
		"Lives in Pune",
	])
	const shown = await note(SALES, "hi")
	expect(shown).toContain("Always answer in English")
	expect(shown).not.toContain("Hindi")

	// A topic they name works for what plain rules can't tell.
	await cli(SALES, [
		...["add", "channel", "Priya signs off releases"],
		...["--about", "release approver"],
	])
	await cli(SALES, [
		...["add", "channel", "Ask Amit before shipping"],
		...["--about", "Release approver"],
	])
	expect(await texts(SALES)).toEqual(["Ask Amit before shipping"])
	const history = (await cli(SALES, ["history"])).text
	expect(history).toContain(
		"replaced (newer release approver; you)  was “Priya signs off releases”  now “Ask Amit before shipping”",
	)
	expect(history).toContain("was “Reply in Hindi”")
})

test("a channel's own rule wins there, and only there", async () => {
	await cli(DM, ["add", "global", "Reply in English"])
	await cli(SALES, ["add", "channel", "Reply in Hindi"])
	const sales = await note(SALES, "hi")
	expect(sales).toContain("Reply in Hindi")
	expect(sales).not.toContain("Reply in English")
	expect(await note("COTHER111", "hi")).toContain("Reply in English")
	expect((await cli(SALES, ["why", "1"])).text).toMatch(
		/Left out:\n {2}- “Reply in English”: this conversation has its own/,
	)
})

test("over budget, old notes go first; rules and facts never go by themselves", async () => {
	const long = (text: string) => `${text} `.padEnd(180, `${text}pad `)
	await cli(SALES, ["add", "channel", "Never mention Acme by name", "--rule"])
	await cli(SALES, ["add", "channel", long("quota"), "--fact"])
	for (let index = 0; index < 20; index++) {
		const saved = await cli(SALES, [
			...["add", "channel", long(`week${index}`), "--note"],
		])
		expect(saved.code).toBe(0)
	}
	const kept = await texts(SALES)
	expect(kept.join("\n§\n").length).toBeLessThanOrEqual(
		memory.LIMITS.channel.chars,
	)
	expect(kept[0]).toBe("Never mention Acme by name")
	expect(kept[1]).toStartWith("quota")
	expect(kept.at(-1)).toStartWith("week19")
	expect(kept.some(text => text.startsWith("week0 "))).toBe(false)

	// Nothing that lasts is dropped to fit more: it says so instead, and changes nothing.
	await memory.clear(sam, SALES)
	let index = 0
	let refused = await cli(SALES, ["show"])
	while (refused.code === 0 && index < 30)
		refused = await cli(SALES, [
			...["add", "channel", long(`fact${index++}`), "--fact"],
		])
	expect(refused.text).toContain("memory is full")
	expect((await texts(SALES))[0]).toStartWith("fact0")
	expect(
		(await cli(DM, ["add", "global", "Lunch at 1", "--note"])).text,
	).toContain("only has what lasts")
})

test("a batch is all or nothing, and its limit counts at the end", async () => {
	await cli(SALES, ["add", "channel", "x".repeat(490)])
	for (const letter of ["a", "b", "c"])
		await cli(SALES, ["add", "channel", letter.repeat(490)])
	const batch = (changes: object[]) =>
		cli(SALES, ["batch", "-"], { stdin: JSON.stringify(changes) })
	const before = await texts(SALES)
	const failed = await batch([
		{ op: "remove", scope: "channel", was: "xxx" },
		{ op: "add", scope: "channel", entry: "y".repeat(501) },
	])
	expect(failed.code).toBe(1)
	expect(failed.text).toContain("Nothing in the batch was changed")
	expect(await texts(SALES)).toEqual(before)
	// Adding first would be over the limit on its own.
	const done = await batch([
		{ op: "add", scope: "channel", entry: "y".repeat(490) },
		{ op: "remove", scope: "channel", was: "xxx" },
	])
	expect(done.code).toBe(0)
	expect(await texts(SALES)).toHaveLength(4)
	expect((await cli(SALES, ["batch", "{nope"])).text).toContain("isn't JSON")
})

test("a review can merge what they asked for, never drop it", async () => {
	await cli(SALES, ["add", "channel", "Never email Acme on weekends"])
	await cli(SALES, ["add", "channel", "Never email Zeus on weekends"])
	await cli(SALES, ["add", "channel", "Quota is 40 deals"])
	const review = (args: string[]) => cli(SALES, args, { review: true })
	const refused = await review(["remove", "channel", "email Acme"])
	expect(refused.code).toBe(1)
	expect(refused.text).toContain("can't drop something they asked for")
	const emptied = await review([
		...["replace", "channel", "email Acme", "Likes tea"],
	])
	expect(emptied.code).toBe(1)
	const merged = await review([
		"batch",
		JSON.stringify([
			{
				op: "replace",
				scope: "channel",
				was: "email Acme",
				entry: "Never email Acme or Zeus on weekends",
			},
			{ op: "remove", scope: "channel", was: "email Zeus" },
			{ op: "remove", scope: "channel", was: "Quota" },
		]),
	])
	expect(merged.code).toBe(0)
	expect(await texts(SALES)).toEqual(["Never email Acme or Zeus on weekends"])
	// In a turn with them, they decide.
	expect((await cli(SALES, ["remove", "channel", "Acme"])).code).toBe(0)
	expect(await texts(SALES)).toEqual([])
})

test("notes expire, and old contradictions are settled before a review", async () => {
	await cli(SALES, ["add", "channel", "Launch moved to Friday", "--note"])
	await cli(SALES, ["add", "channel", "Deals live in Attio"])
	const db = file()
	db.exec("UPDATE entries SET at = '2026-01-01T00:00:00.000Z'")
	// As they'd be from before new entries replaced old ones.
	db.exec(
		`INSERT INTO entries (scope, text) VALUES ('${SALES}', 'Reply in Hindi'), ('${SALES}', 'Reply in English')`,
	)
	db.close()
	expect(await note(SALES, "when is launch?")).not.toContain("Friday")
	expect(await memory.tidy(sam, SALES)).toBe(1)
	expect(await texts(SALES)).toEqual([
		"Deals live in Attio",
		"Reply in English",
	])
})

test("forgetting leaves no copy in what changed or why", async () => {
	await cli(DM, ["add", "channel", "Salary is ninety", "--about", "salary"])
	await cli(DM, [
		"add",
		"channel",
		"Salary is a hundred",
		"--about",
		"salary",
	])
	await note(DM, "hi")
	expect((await cli(DM, ["history"])).text).toContain("ninety")
	await memory.remove(sam, memory.DM, "Salary is a hundred")
	for (const command of ["history", "why", "show"])
		expect((await cli(DM, [command])).text).not.toMatch(/ninety|hundred/)
	const raw = file()
	const left = JSON.stringify([
		raw.query("SELECT * FROM changes").all(),
		raw.query("SELECT * FROM briefs").all(),
		raw.query("SELECT * FROM entries").all(),
	])
	raw.close()
	expect(left).not.toMatch(/ninety|hundred/)
})

test("history and why show this conversation and Global, never another's", async () => {
	await cli(DM, ["add", "channel", "Is looking for a new job"])
	await note(DM, "what about the new job?")
	for (const command of ["history", "why"]) {
		expect((await cli(DM, [command])).text).toContain("new job")
		expect((await cli(SALES, [command])).text).not.toContain("job")
	}
})

test("a turn's memory and skills are explained, and the bot's log has no words in it", async () => {
	const home = (await Bun.$`mktemp -d`.text()).trim()
	try {
		const skill = (path: string, description: string) =>
			Bun.write(
				`${home}/${path}/SKILL.md`,
				`---\nname: x\ndescription: ${description}\n---\nsteps`,
				{ createPath: true },
			)
		await skill("own/invoice-report", "Monthly invoice report from Stripe")
		await skill("persona/skills/remote-tools", "Commands on their machine")
		await skill("persona/skills/invoice-report", "The built-in one")
		await skill("local/skills.local/standup", "Post the standup summary")
		await skill("shared/s1/refunds", "Refund a Stripe invoice")
		await Bun.write(
			`${home}/shared/index.json`,
			JSON.stringify({
				items: [
					{
						kind: "skill",
						name: "refunds",
						path: `${home}/shared/s1/refunds`,
					},
					{ kind: "key", name: "STRIPE", path: "/x" },
				],
			}),
		)
		restore.push(
			spyOn(tools, "runTool").mockImplementation((_, __, args) =>
				Bun.$`python3 ${import.meta.dir}/../../runtime/skills ${args.slice(1)}`
					.env({
						PATH: Bun.env.PATH!,
						LADDU_SKILLS_DIR: `${home}/own`,
						LADDU_PERSONA_DIR: `${home}/persona`,
						LADDU_PERSONA_LOCAL_DIR: `${home}/local`,
						LADDU_SHARED_DIR: `${home}/shared`,
					})
					.text(),
			),
		)
		await cli(SALES, ["add", "channel", "Invoices go out on the 5th"])
		await cli(SALES, [
			"add",
			"channel",
			"Office plants need water",
			"--note",
		])
		const raw = file()
		raw.exec(
			"UPDATE entries SET at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-3 days')",
		)
		raw.close()

		const shown = await note(SALES, "make the March invoice report please")
		expect(shown).toContain(
			"<matching-skills>\nThese of your skills look like they fit",
		)
		expect(shown).toContain(
			"- invoice-report: Monthly invoice report from Stripe",
		)
		expect(shown).not.toMatch(/remote-tools|standup|built-in one/)
		expect(shown).toContain("Invoices go out on the 5th")
		expect(shown).not.toContain("plants")
		expect(shown).toContain("1 more left out here")

		const why = (await cli(SALES, ["why"])).text
		expect(why).toContain("“Invoices go out on the 5th”: about invoice")
		expect(why).toContain(
			"“Office plants need water”: a note about something else",
		)
		expect(why).toMatch(/invoice-report: score [\d.]+, for invoice, report/)

		const line = logged.find(one => one.startsWith("[brain] "))!
		const parsed = JSON.parse(line.slice("[brain] ".length))
		expect(parsed).toMatchObject({
			scope: SALES,
			given: [expect.stringMatching(/^fact#\d+$/)],
			left: [expect.stringMatching(/^note#\d+: a note about something/)],
			skills: [expect.stringMatching(/^invoice-report: /)],
		})
		expect(line).not.toMatch(/5th|plants|March/)
	} finally {
		await Bun.$`rm -rf ${home}`.quiet()
	}
})

test("a turn goes ahead without skills it can't list", async () => {
	restore.push(
		spyOn(tools, "runTool").mockRejectedValue(new Error("no container")),
		spyOn(console, "warn").mockImplementation(() => {}),
	)
	await cli(DM, ["add", "global", "Prefers short answers"])
	expect(await note(DM, "make the report")).toContain("short answers")
})

test("what a turn is given fits the budget, rules before the rest, the same each time", () => {
	const entry = (id: number, kind: memory.Entry["kind"], text: string) => ({
		id,
		scope: SALES,
		kind,
		text,
		topic: null,
		at: "2026-12-01T00:00:00.000Z",
		said: 1,
	})
	// More than the limits allow, as memory from before them can be.
	const here = [
		...Array.from({ length: 20 }, (_, index) =>
			entry(index + 1, "fact", `Fact${index} `.padEnd(300, "x")),
		),
		entry(30, "rule", "Never mention Acme"),
		entry(31, "fact", `The invoice template ${"y".repeat(280)}`),
	]
	const pick = () => pickMemory([], here, "send the invoice", 1000)
	const { given, left } = pick()
	expect(given.slice(0, 2).map(({ entry }) => entry.id)).toEqual([30, 31])
	expect(
		given.reduce((sum, { entry }) => sum + entry.text.length + 3, 0),
	).toBeLessThanOrEqual(1000)
	expect(given.length + left.length).toBe(here.length)
	expect(left.every(({ why }) => why === "no room")).toBe(true)
	expect(pick()).toEqual({ given, left })
	// Both memories full always fit.
	expect(MEMORY_BUDGET).toBeGreaterThan(
		memory.LIMITS.global.chars + memory.LIMITS.channel.chars,
	)
})

test("an instruction the turn didn't save is reviewed at once; a saved one isn't", async () => {
	const reviews: TurnOptions[] = []
	restore.push(
		spyOn(agents, "runTurn").mockImplementation(async options => {
			reviews.push(options)
			return { threadId: "r", text: "ok", files: [], skipped: [] }
		}),
	)
	const turn = (messages: string, startedAt: number) =>
		afterTurn(config, sam, {
			channel: SALES,
			place: "#sales",
			thread: `${SALES}:1.1`,
			messages,
			reply: "ok",
			standing: standingIn(messages),
			startedAt,
		})
	await turn("draft the invoice", Date.now())
	await Bun.sleep(30)
	expect(reviews).toHaveLength(0)

	await turn("I told you, never tag the whole channel", Date.now())
	await until(() => reviews.length > 0)
	expect(reviews).toHaveLength(1)
	expect(reviews[0]!.review).toBe(SALES)
	expect(reviews[0]!.input).toContain(
		"“I told you, never tag the whole channel”. They say they've told you before.",
	)

	const started = Date.now()
	await cli(SALES, ["add", "channel", "Never tag the whole channel"])
	await turn("never tag the whole channel", started)
	await Bun.sleep(30)
	expect(reviews).toHaveLength(1)
})

test("a nearly full memory makes the next review free up room", async () => {
	const reviews: TurnOptions[] = []
	restore.push(
		spyOn(agents, "runTurn").mockImplementation(async options => {
			reviews.push(options)
			return { threadId: "r", text: "ok", files: [], skipped: [] }
		}),
	)
	for (const letter of ["a", "b", "c", "d"])
		await memory.add(sam, SALES, letter.repeat(450))
	for (let turn = 0; turn < 3; turn++)
		await afterTurn(config, sam, {
			channel: SALES,
			place: "#sales",
			thread: `${SALES}:1.1`,
			messages: "hi",
			reply: "ok",
		})
	await until(() => reviews.length > 0)
	expect(reviews[0]!.input).toContain("The channel memory is nearly full")
})

test("memory saved before entries had kinds keeps working", async () => {
	const person = { ...sam, userId: "UOLD22222" }
	const path = `${paths.dataDir}/memory/${person.teamId}-${person.userId}.sqlite`
	const old = new Database(path, { create: true })
	old.exec(`
		CREATE TABLE entries (id INTEGER PRIMARY KEY, scope TEXT NOT NULL, text TEXT NOT NULL, UNIQUE (scope, text));
		INSERT INTO entries (scope, text) VALUES ('global', 'Reply in Hindi'), ('global', 'Lives in Pune');
	`)
	old.close()
	expect(await memory.entries(person, memory.GLOBAL)).toMatchObject([
		{ text: "Reply in Hindi", kind: "rule", topic: "reply language" },
		{ text: "Lives in Pune", kind: "fact", topic: "location", said: 1 },
	])
	await memory.add(person, memory.GLOBAL, "Reply in English")
	expect(await memory.list(person, memory.GLOBAL)).toEqual([
		"Reply in English",
		"Lives in Pune",
	])
})
