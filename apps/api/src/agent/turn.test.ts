import { expect, test } from "bun:test"
import {
	loadMemory,
	memoryGiven,
	memoryNote,
	turnEnv,
	turnPrompt,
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

test("a conversation gets saved memory again only when it changed, or could have been summarized away", () => {
	const threadId = crypto.randomUUID()
	const prompt = (memory: string | null) =>
		turnPrompt({ threadId, memory, input: "hi", outbox: "/out" })
	const turn = (memory: string | null, summarized = false) => {
		const text = prompt(memory)
		memoryGiven(threadId, summarized ? null : memory)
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
			memory: "Prefers Punjabi.",
			input: "hi",
			outbox: "/out",
		}),
	).toContain("Prefers Punjabi.")
	expect(prompt(null)).not.toContain("memory-context")
})
