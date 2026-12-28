/**
 * What a conversation costs before anyone has asked for anything, and that providers can cache it. Run
 * `bun scripts/bench/tokens.ts` to see where the tokens are. If a budget fails, first move how to use a
 * tool into its guide (agent-home/guides); raise the number only for something every turn needs.
 */
import { expect, test } from "bun:test"
import {
	conversation,
	desktopTools,
	persona,
	SETUPS,
	size,
	skillsIndex,
} from "../../scripts/bench/prompts"

const tokens = (text: string) => size(text).tokens

test("the instructions every conversation starts with stay within budget", async () => {
	const budget: Record<string, number> = {
		light: 3_000,
		default: 3_150,
		everything: 3_400,
	}
	for (const [setup, extras] of Object.entries(SETUPS))
		expect(tokens(await persona(extras))).toBeLessThanOrEqual(
			budget[setup]!,
		)
	expect(tokens(await skillsIndex())).toBeLessThanOrEqual(100)
	expect(tokens(await desktopTools())).toBeLessThanOrEqual(850)
})

test("each guide stays short enough to read in one go", async () => {
	const home = new URL("../../agent-home/guides/", import.meta.url)
	for await (const name of new Bun.Glob("*.md").scan(Bun.fileURLToPath(home)))
		expect([
			name,
			tokens(await Bun.file(new URL(name, home)).text()) <= 1_200,
		]).toEqual([name, true])
})

test("turn messages stay within budget", async () => {
	const [dm] = await conversation("dm")
	const [mention] = await conversation("mention")
	const thread = await conversation("thread", 5)
	expect(tokens(dm!)).toBeLessThanOrEqual(600)
	expect(tokens(mention!)).toBeLessThanOrEqual(1_200)
	expect(tokens(thread[0]!)).toBeLessThanOrEqual(1_200)
	for (const followUp of thread.slice(1))
		expect(tokens(followUp)).toBeLessThanOrEqual(300)
	// However long the thread, there's a limit.
	const [long] = await conversation("long-thread")
	expect(tokens(long!)).toBeLessThanOrEqual(14_000)
})

test("nothing that changes between turns, people or threads is in the fixed part", async () => {
	const setup = SETUPS.everything!
	const fixed = await persona(setup)
	expect(await persona(setup)).toBe(fixed)
	// No date, clock time, Slack ID (but the made-up example) or message timestamp to go stale.
	expect(fixed).not.toMatch(/\b20\d\d-\d\d-\d\d\b|\b\d{10}\.\d{6}\b/)
	expect(fixed.match(/\b[UCDTW]0[A-Z0-9]{6,}\b/g)).toEqual(["U0123ABCD"])
	expect(fixed).not.toMatch(/\$\{|\{\{/)
	// Those are in the turn's message, which comes after it.
	for (const turn of await conversation("thread", 2)) {
		expect(turn).toContain("T0BENCH01")
		expect(turn).toContain("U0BENCHASH")
		expect(turn).not.toContain("# You are laddu")
	}
})

test("a follow-up brings only what's new", async () => {
	const [first, second] = await conversation("thread", 2)
	expect(first).toContain("Prefers short answers in plain English")
	expect(first).toContain("Morning all, the staging deploy")
	expect(second).toContain("Make it a bit shorter")
	expect(second).not.toContain("Prefers short answers in plain English")
	expect(second).not.toContain("Morning all, the staging deploy")
	expect(second).not.toContain("Here's the note for Northwind")
})
