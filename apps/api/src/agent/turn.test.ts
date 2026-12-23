import { expect, test } from "bun:test"
import { loadMemory, memoryNote, turnEnv } from "./turn"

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
