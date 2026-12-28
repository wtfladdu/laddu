import { expect, test } from "bun:test"
import { limitsFor, readGiven } from "./options"

test("answers given up front are checked before anything is set up", () => {
	expect(
		readGiven(
			new Map([
				["bot-name", "Dot"],
				["computer", "no"],
				["for", "everyone"],
				["url", "https://bot.example.com/"],
				["providers", "codex,claude"],
			]),
		),
	).toEqual({
		botName: "Dot",
		computer: false,
		access: "all",
		url: "https://bot.example.com",
		providers: ["codex", "claude"],
	})
	expect(readGiven(new Map([["providers", "all"]]))).toEqual({
		providers: ["codex", "claude", "agy", "opencode"],
	})
	expect(readGiven(new Map())).toEqual({})
	for (const [name, value] of [
		["bot-name", "x".repeat(36)],
		["computer", "maybe"],
		["for", "team"],
		["url", "bot.example.com"],
		["url", true],
		["providers", "unknown"],
	] as const)
		expect(() => readGiven(new Map([[name, value]]))).toThrow(`--${name}`)
})

test("small machines get limits that fit; big ones get none", () => {
	// "4 GB" servers report a little less.
	expect(limitsFor(3.7, false)).toEqual({ turns: "3", memory: "1200m" })
	expect(limitsFor(1.9, false)).toEqual({ turns: "1", memory: "1200m" })
	// One container never gets more than a 1 GB server has left, with a computer or not.
	expect(limitsFor(0.94, false)).toEqual({ turns: "1", memory: "600m" })
	expect(limitsFor(0.94, true)).toEqual({ turns: "1", memory: "600m" })
	expect(limitsFor(7.8, true)).toEqual({ turns: "3", memory: null })
	expect(limitsFor(31, true)).toEqual({ turns: null, memory: null })
	expect(limitsFor(0, false)).toEqual({ turns: null, memory: null })
})
