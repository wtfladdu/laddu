import { memoryGiven, turnPrompt } from "./turn"
import { spyOn } from "bun:test"
import { AGENTS, runTurn } from "./agents"
import { asked, type Asked, type TurnOptions } from "./turn"
import { afterAll, beforeAll, expect, test } from "bun:test"
import { type BotConfig, paths } from "../config"
import * as memory from "../memory"
import { loadMemory, memoryNote, turnEnv, turnScope } from "./turn"

const user = { teamId: "TTURN1111", userId: "USAM11111" }
const config = { agent: "codex" } as BotConfig
const originalDir = paths.dataDir
beforeAll(async () => {
	paths.dataDir = (await Bun.$`mktemp -d`.text()).trim()
	await memory.legacyDone(user)
	await memory.add(user, memory.GLOBAL, "Prefers short answers")
	await memory.add(user, memory.DM, "Is negotiating a raise")
	await memory.add(user, "CSALES111", "Quota is 40 deals")
})
afterAll(async () => {
	await Bun.$`rm -rf ${paths.dataDir}`.quiet()
	paths.dataDir = originalDir
})
const slack = (channel: string, answersIn?: string) => ({
	channel,
	threadTs: "1.1",
	timezone: "UTC",
	answersIn,
})

test("a turn starts with Global and its own conversation's memory, never another's", async () => {
	const loaded = async (channel: string) =>
		(await loadMemory({ config, user, slack: slack(channel) }))?.memory
	const dm = await loaded("DSAM11111")
	expect(dm).toContain("Prefers short answers")
	expect(dm).toContain("negotiating a raise")
	expect(dm).not.toContain("40 deals")

	const sales = await loaded("CSALES111")
	expect(sales).toContain("Prefers short answers")
	expect(sales).toContain("40 deals")
	expect(sales).not.toContain("raise")

	const elsewhere = await loaded("CPUBLIC11")
	expect(elsewhere).toContain("Prefers short answers")
	expect(elsewhere).not.toMatch(/raise|40 deals/)

	// Someone else's turn in the same channel.
	const other = { ...user, userId: "UPRIYA111" }
	await memory.legacyDone(other)
	expect(
		await loadMemory({ config, user: other, slack: slack("CSALES111") }),
	).toBeNull()
})

test("a task answers with the memory of where its answer goes, not where it was set up", async () => {
	const where = { slack: slack("CSALES111", "DSAM11111") }
	expect(turnScope(where)).toBe(memory.DM)
	const loaded = (await loadMemory({ config, user, ...where }))?.memory
	expect(loaded).toContain("negotiating a raise")
	expect(loaded).not.toContain("40 deals")
})

test("a turn that belongs to no conversation gets no memory and no credential", async () => {
	expect(await loadMemory({ config, user })).toBeNull()
	expect(turnEnv("test", user, undefined)).toEqual({
		LADDU_TURN: "test",
		LADDU_AUDIENCE: "unknown",
		LADDU_CONVERSATION: "other",
	})
})

test("memory note marks saved preferences as current and keeps the Slack request authoritative", () => {
	const note = memoryNote({
		memory: "Prefers English and answers under 100 words.",
		skills: "",
		save: "",
	})
	if (!note) throw new Error("expected a memory note")
	expect(note).toContain("Global, and this conversation's own")
	expect(note).toContain("Apply language, length and readability preferences")
	expect(note).toContain("The current Slack request wins")
	expect(note).toContain(
		"never change the current request's people, channel, thread or intent",
	)
})

/** Turns on a stand-in Codex that starts at once and waits for its prompt, like the real ones. */
async function early(
	reading: Promise<Asked>,
	run: (
		turn: () => ReturnType<typeof runTurn>,
		seen: { started: string[]; prompted: string[] },
		firstStart: Promise<void>,
	) => Promise<void>,
) {
	const firstStart = Promise.withResolvers<void>()
	const seen = { started: [] as string[], prompted: [] as string[] }
	const codex = spyOn(AGENTS.codex, "runTurn").mockImplementation(
		async (options: TurnOptions) => {
			seen.started.push(options.audience ?? "unknown")
			firstStart.resolve()
			const { input, audience } = await asked(options)
			seen.prompted.push(`${audience}: ${input}`)
			return { threadId: "t", text: "ok", files: [], skipped: [] }
		},
	)
	try {
		await run(
			() =>
				runTurn({
					config: { agent: "codex", maxTurns: 0 } as BotConfig,
					user: { teamId: "T1", userId: "U1" },
					input: "",
					audience: "private-channel:C1",
					reading,
				}),
			seen,
			firstStart.promise,
		)
	} finally {
		codex.mockRestore()
	}
}

test("an agent starts while its turn is still being read, and is asked once that's done", async () => {
	const { promise, resolve } = Promise.withResolvers<Asked>()
	await early(promise, async (turn, seen, firstStart) => {
		const running = turn()
		try {
			await Promise.race([firstStart, running])
			expect(seen).toEqual({
				started: ["private-channel:C1"],
				prompted: [],
			})
		} finally {
			resolve({ input: "hello", audience: "private-channel:C1" })
			await running
		}
		expect(seen.started.length).toBe(1)
		expect(seen.prompted).toEqual(["private-channel:C1: hello"])
	})
})

test.each(["public", "unknown", undefined])(
	"a channel that turned out to be %s never reaches the agent started for the private one",
	async audience => {
		await early(
			Promise.resolve({ input: "hello", audience }),
			async (turn, seen) => {
				await turn()
				expect(seen.started).toEqual([
					"private-channel:C1",
					audience ?? "unknown",
				])
				expect(seen.prompted).toEqual([`${audience}: hello`])
			},
		)
	},
)

test("without a word on the audience, the expected one isn't kept", async () => {
	await early(Promise.resolve({ input: "hello" }), async (turn, seen) => {
		await turn()
		expect(seen.started).toEqual(["private-channel:C1", "unknown"])
	})
})

test("a turn that can't be read ends with that, and nothing is asked", async () => {
	await early(
		Promise.reject(new Error("Slack is down")),
		async (turn, seen) => {
			await expect(turn()).rejects.toThrow("Slack is down")
			expect(seen.prompted).toEqual([])
		},
	)
})

test("a conversation gets saved memory again only when it changed, or could have been summarized away", () => {
	const threadId = crypto.randomUUID()
	const prompt = (memory: string | null) =>
		turnPrompt({
			threadId,
			memory: memory ? { memory, skills: "", save: "" } : null,
			input: "hi",
			outbox: "/out",
		})
	const turn = (memory: string | null, summarized = false) => {
		const text = prompt(memory)
		memoryGiven(
			threadId,
			summarized || !memory ? null : { memory, skills: "", save: "" },
		)
		return memory !== null && text.includes(memory)
	}
	expect(turn("Prefers English.")).toBe(true)
	expect(prompt("Prefers English.")).toContain("still apply to this reply")
	// A failed turn (no memoryGiven) changes nothing.
	prompt("Prefers Punjabi.")
	expect(turn("Prefers English.")).toBe(false)
	expect(turn("Prefers Punjabi.")).toBe(true)
	expect(turn("Prefers Punjabi.", true)).toBe(false)
	expect(turn("Prefers Punjabi.")).toBe(true)
	const later = Array.from({ length: 5 }, () => turn("Prefers Punjabi."))
	expect(later).toEqual([false, false, false, false, true])
	// Another conversation, and one with no memory to show, aren't told it's unchanged.
	expect(
		turnPrompt({
			threadId: "other",
			memory: { memory: "Prefers Punjabi.", skills: "", save: "" },
			input: "hi",
			outbox: "/out",
		}),
	).toContain("Prefers Punjabi.")
	expect(prompt(null)).not.toContain("memory-context")
})
