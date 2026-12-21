import { expect, test } from "bun:test"
import { diffLines } from "./diff"

const show = (before: string, after: string) =>
	diffLines(before, after).map(
		({ is, text }) =>
			`${is === "added" ? "+" : is === "removed" ? "-" : " "}${text}`,
	)

test("shows what was kept, removed and added, in order", () => {
	expect(show("a\nb\nc\nd", "a\nx\nc\nd\ne")).toEqual([
		" a",
		"-b",
		"+x",
		" c",
		" d",
		"+e",
	])
	expect(show("same", "same")).toEqual([" same"])
})

test("both sides can always be rebuilt from it, even past the size limit", () => {
	const line = (seed: number) => `${(seed * 7919) % 13}`
	const text = (from: number, length: number) =>
		Array.from({ length }, (_, i) => line(from + i)).join("\n")
	for (const [before, after] of [
		[text(1, 40), text(5, 60)],
		["", text(3, 5)],
		[text(1, 2500), text(2, 2500).replaceAll("1", "z")],
	] as const) {
		const lines = diffLines(before, after)
		const side = (skip: string) =>
			lines
				.filter(({ is }) => is !== skip)
				.map(({ text }) => text)
				.join("\n")
		expect(side("added")).toBe(before)
		expect(side("removed")).toBe(after)
	}
})
