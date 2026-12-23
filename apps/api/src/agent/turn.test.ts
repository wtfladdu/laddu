import { expect, test } from "bun:test"
import { memoryNote } from "./turn"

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
