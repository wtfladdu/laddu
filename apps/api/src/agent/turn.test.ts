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
	expect(turnEnv("test", user, undefined)).toEqual({ LADDU_TURN: "test" })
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
