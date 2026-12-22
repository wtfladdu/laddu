import { expect, test } from "bun:test"
import { withSlot } from "./slots"

/** A turn that runs until it's told to finish. */
function turn(
	name: string,
	log: string[],
	options: { background?: boolean; signal?: AbortSignal } = {},
) {
	const { promise, resolve, reject } = Promise.withResolvers<void>()
	const done = withSlot(
		2,
		{
			background: options.background ?? false,
			signal: options.signal,
			onWait: ahead => void log.push(`${name}:${ahead ?? "go"}`),
		},
		async () => {
			log.push(name)
			await promise
		},
	)
	done.catch(() => {})
	return { done, finish: resolve, fail: reject }
}
const settle = () => Bun.sleep(1)

test("only so many run at once; the rest wait in order, people before background work", async () => {
	const log: string[] = []
	const a = turn("a", log)
	const b = turn("b", log)
	const review = turn("review", log, { background: true })
	const c = turn("c", log)
	await settle()
	expect(log).toEqual(
		["a", "b", "review:0", "c:0", "review:1"].sort(
			(x, y) => log.indexOf(x) - log.indexOf(y),
		),
	)
	expect(log).not.toContain("c")
	a.finish()
	await settle()
	expect(log.slice(-3)).toContain("c")
	expect(log).not.toContain("review")
	// A turn that fails makes room like any other.
	b.fail(new Error("broke"))
	await settle()
	expect(log.at(-1)).toBe("review")
	c.finish()
	review.finish()
	await Promise.all([a.done, c.done, review.done])
})

test("stopping a waiting turn takes it out of the line, and it never starts", async () => {
	const log: string[] = []
	const a = turn("a", log)
	const b = turn("b", log)
	const stop = new AbortController()
	const stopped = turn("stopped", log, { signal: stop.signal })
	const last = turn("last", log)
	await settle()
	stop.abort(new Error("stopped"))
	expect(stopped.done).rejects.toThrow("stopped")
	await settle()
	expect(log.at(-1)).toBe("last:0")
	a.finish()
	b.finish()
	last.finish()
	await last.done
	expect(log).not.toContain("stopped")
	// Nothing leaked: two can run again at once.
	const again = [turn("x", log), turn("y", log)]
	await settle()
	expect(log.slice(-2)).toEqual(["x", "y"])
	for (const each of again) each.finish()
	await Promise.all(again.map(each => each.done))
})

test("no limit runs everything", async () => {
	expect(await withSlot(0, { background: true }, async () => 1)).toBe(1)
})
