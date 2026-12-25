import { expect, spyOn, test } from "bun:test"
import type { BotConfig } from "../config"
import { AGENTS, runTurn } from "./agents"
import {
	asked,
	loadMemory,
	memoryNote,
	turnEnv,
	type Asked,
	type TurnOptions,
} from "./turn"

test("unverified turns neither load personal memory nor inherit an ambient audience", async () => {
	const show = async () => "private profile"
	for (const audience of [undefined, "unknown", "public"]) {
		expect(await loadMemory(audience, show)).toBeNull()
	}
	expect(await loadMemory("dm:D1", show)).toBe("private profile")
	expect(
		turnEnv("test", { teamId: "T1", userId: "U1" }, undefined)
			.LADDU_AUDIENCE,
	).toBe("unknown")
})

test("memory note marks saved preferences as current and keeps the Slack request authoritative", () => {
	const note = memoryNote("Prefers English and answers under 100 words.")
	if (!note) throw new Error("expected a memory note")
	expect(note).toContain("Current saved preferences and background")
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
	) => Promise<void>,
) {
	const seen = { started: [] as string[], prompted: [] as string[] }
	const codex = spyOn(AGENTS.codex, "runTurn").mockImplementation(
		async (options: TurnOptions) => {
			seen.started.push(options.audience ?? "unknown")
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
		)
	} finally {
		codex.mockRestore()
	}
}

test("an agent starts while its turn is still being read, and is asked once that's done", async () => {
	const { promise, resolve } = Promise.withResolvers<Asked>()
	await early(promise, async (turn, seen) => {
		const running = turn()
		await Bun.sleep(5)
		expect(seen).toEqual({ started: ["private-channel:C1"], prompted: [] })
		resolve({ input: "hello", audience: "private-channel:C1" })
		await running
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
			expect(turn()).rejects.toThrow("Slack is down")
			await Bun.sleep(5)
			expect(seen.prompted).toEqual([])
		},
	)
})
