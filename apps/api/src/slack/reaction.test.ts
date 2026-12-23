import { expect, test } from "bun:test"
import { readReaction } from "./reaction"

test("a reply that is only a reaction is one", () => {
	expect(readReaction(" [REACT:Raised_Hands]\n")).toEqual({
		reaction: "raised_hands",
		text: "",
	})
	expect(readReaction("[REACT:+1]").reaction).toBe("+1")
})

test("a reaction next to an answer is never shown", () => {
	const answer =
		"Research on all five companies is still running. I'll post the combined results when the last one finishes."
	expect(readReaction(`${answer}\n\n[REACT:hourglass_flowing_sand]`)).toEqual(
		{
			text: answer,
		},
	)
	expect(readReaction(`[REACT:eyes]\n${answer}`)).toEqual({ text: answer })
})

test("text about reactions is left alone", () => {
	const text = "Reply with `[REACT:pray]` to thank them.\n\nThat's all."
	expect(readReaction(text)).toEqual({ text })
	expect(readReaction("")).toEqual({ text: "" })
})
