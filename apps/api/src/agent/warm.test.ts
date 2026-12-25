import { afterEach, expect, jest, test } from "bun:test"
import { keepWarm, limitWarm } from "./warm"

afterEach(() => {
	jest.useRealTimers()
	limitWarm(0)
})

test("only the people seen last are kept, and only for a while", () => {
	jest.useFakeTimers()
	limitWarm(2)
	const closed: string[] = []
	const kept = keepWarm<string>(value => closed.push(value))
	kept.set("a", "A")
	kept.set("b", "B")
	expect(kept.get("a")).toBe("A")
	kept.set("c", "C")
	// B was used longest ago.
	expect(closed).toEqual(["B"])
	jest.advanceTimersByTime(6 * 60_000)
	expect(kept.get("a")).toBe("A")
	jest.advanceTimersByTime(6 * 60_000)
	expect(closed).toEqual(["B", "C"])
	// Handed over, it's no longer this one's to close; nor is one that replaced another.
	expect(kept.drop("a", "another")).toBeUndefined()
	expect(kept.drop("a")).toBe("A")
	jest.advanceTimersByTime(20 * 60_000)
	expect(closed).toEqual(["B", "C"])
})
