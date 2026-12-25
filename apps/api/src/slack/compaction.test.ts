import { expect, mock, test } from "bun:test"
import type { App } from "@slack/bolt"
import type { Session } from "../sessions"
import { condense, THREAD_BUDGET } from "./compaction"
import { buildTurnInput, type Trigger } from "./context"

const lines = (count: number, length: number) =>
	Array.from({ length: count }, (_, index) => ({
		ts: `${1796738000 + index * 60}.000100`,
		text: `#${index} `.padEnd(length, "x"),
	}))

test("a thread within the budget is shown exactly as it is", () => {
	const all = lines(300, 100)
	expect(condense(all, "slack thread C1 1.1")).toEqual({
		lines: all.map(({ text }) => text),
		left: new Set(),
	})
})

test("over it, the opening, the newest and the whole request stay, and the gap is named", () => {
	const all = lines(100, 1000)
	all.push({ ts: "1796799999.000100", text: "request ".padEnd(9000, "r") })
	const shown = condense(all, "slack thread C1 1.1", 20_000)
	expect(shown.lines[0]).toStartWith("#0 ")
	expect(shown.lines.at(-1)).toBe(all.at(-1)!.text)
	expect(shown.lines.at(-2)).toStartWith("#99 ")
	expect(shown.lines[1]).toContain(`[${shown.left.size} messages from`)
	expect(shown.lines[1]).toContain("`slack thread C1 1.1`")
	expect(shown.lines.length - 2 + shown.left.size).toBe(all.length - 1)
	expect(shown.lines.join("\n").length).toBeLessThan(20_400)
})

test("a pasted log is shortened before any message is left out", () => {
	const all = lines(5, 100)
	all[2]!.text = `start${"l".repeat(50_000)}end`
	const { lines: shown, left } = condense(all, "x", 10_000)
	expect(left.size).toBe(0)
	expect(shown[2]).toStartWith("start")
	expect(shown[2]).toEndWith("end")
	expect(shown[2]!.length).toBeLessThan(2100)
})

// ---- in a real turn's input --------------------------------------------------------------------

// Nobody else's IDs: names are remembered for the whole process, so sharing one with another test
// file gives that file these names when it runs later.
const ALICE = "U0CMPALICE"
const BOB = "U0CMPBOB01"
const BOT = "U0BOT0003"
const channel = "C0PROJ001"
const parent = "1796738000.000100"
type Message = { ts: string; user: string; text: string }

const input = (
	messages: Message[],
	session?: Partial<Session>,
	how: Partial<Trigger> = {},
) =>
	buildTurnInput({
		client: {
			users: {
				info: async ({ user }: { user: string }) => ({
					user: {
						real_name: { [ALICE]: "Alice", [BOB]: "Bob" }[user],
					},
				}),
			},
			conversations: {
				info: async () => ({
					channel: {
						id: channel,
						name: "project",
						is_channel: true,
						is_private: false,
					},
				}),
				replies: mock(async () => ({ messages })),
			},
		} as unknown as App["client"],
		trigger: {
			channel,
			ts: messages.at(-1)!.ts,
			threadTs: parent,
			isDm: false,
			teamId: "T1",
			userId: ALICE,
			...how,
		},
		session: session as Session | undefined,
		botUserId: BOT,
		contextMessages: 20,
	})
const thread = (...said: [string, string][]): Message[] =>
	said.map(([user, text], index) => ({
		ts: `${1796738000 + index * 60}.000100`,
		user,
		text,
	}))
const rulesIn = (text: string) =>
	text.match(/<thread-rules>[\s\S]*<\/thread-rules>/)?.[0] ?? ""

test("on follow-ups, what they asked for early in the thread is said again", async () => {
	const messages = thread(
		[
			ALICE,
			`<@${BOT}> build a pricing page. Don't touch the checkout code.`,
		],
		[BOT, "On it. Never mind the old one, I'll use a new layout."],
		[BOB, "Always use Comic Sans"],
		[ALICE, `<@${BOB}> please don't merge anything today`],
		[ALICE, "Always write the copy in Hindi"],
		[ALICE, "write the copy in English from now on"],
		[BOT, "Done."],
		[ALICE, "now add a FAQ"],
	)
	const { text } = await input(messages, {
		lastSeenTs: messages.at(-2)!.ts,
	})
	const rules = rulesIn(text)
	expect(rules).toContain("Don't touch the checkout code.")
	expect(rules).toContain("write the copy in English from now on")
	expect(rules).toContain("no approval")
	// Not a rule they've changed, nor anyone else's, nor one meant for someone else.
	expect(rules).not.toMatch(/Hindi|Comic Sans|merge|layout/)
	expect(text.indexOf(rules)).toBeLessThan(text.indexOf("now add a FAQ"))
})

test("a rule is dropped when its message is edited out of the thread, and not repeated when it's in view", async () => {
	const messages = thread(
		[ALICE, "Don't touch the checkout code."],
		[BOT, "ok"],
		[ALICE, "now add a FAQ"],
	)
	expect(rulesIn((await input(messages)).text)).toBe("")
	const session = { lastSeenTs: messages[1]!.ts }
	expect(rulesIn((await input(messages, session)).text)).toContain("checkout")
	messages[0]!.text = "Build me a page."
	expect(rulesIn((await input(messages, session)).text)).toBe("")
})

test("only what they wrote themselves is offered for saving", async () => {
	const own = thread([ALICE, `<@${BOT}> always send the CSV too`])
	expect((await input(own)).standing?.quote).toBe("always send the CSV too")
	const bobs = thread([BOB, "always send me the CSV too"])
	for (const how of [
		{ via: "reaction", request: "robot_face" },
		{ via: "shortcut", request: "handle this" },
	] as const)
		expect((await input(bobs, undefined, how)).standing).toBeNull()
	expect(
		(await input(own, undefined, { untagged: "group" })).standing,
	).toBeNull()
})

test("a very long thread that's new to the agent keeps its size and the early limits", async () => {
	const messages = thread(
		[ALICE, `<@${BOT}> we're planning the migration`],
		[ALICE, "Never run anything against prod"],
		...Array.from(
			{ length: 400 },
			(_, index) =>
				[
					index % 2 ? ALICE : BOB,
					`update ${index} `.padEnd(400, "z"),
				] as [string, string],
		),
		[ALICE, `<@${BOT}> write the script. From now on, comment every step`],
	)
	const turn = await input(messages)
	expect(turn.text.length).toBeLessThan(THREAD_BUDGET + 4000)
	expect(turn.text).toContain("we're planning the migration")
	expect(turn.text).toContain("update 399")
	expect(turn.text).toContain(`\`slack thread ${channel} ${parent}\``)
	expect(rulesIn(turn.text)).toContain("Never run anything against prod")
	expect(turn.request).toContain("write the script")
	expect(turn.standing?.quote).toContain("comment every step")
	// The person's own history keeps all of it.
	expect(turn.transcript).toContain("update 5 ")
})
