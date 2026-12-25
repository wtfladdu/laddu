import { afterEach, expect, setSystemTime, test } from "bun:test"
import { AccountCache, onAccountChange } from "./account-cache"

const user = { teamId: "T1", userId: "UCACHE" }
const MINUTE = 60_000
const later = (minutes: number) =>
	setSystemTime(new Date(Date.now() + minutes * MINUTE))
afterEach(() => void setSystemTime())

test("a sign-in is shown while it's checked again, and a change is told", async () => {
	const cache = new AccountCache<string>()
	const changed: string[] = []
	onAccountChange(({ userId }) => changed.push(userId))
	let checks = 0
	const check = (answer: string | null) => async () => {
		checks++
		await Bun.sleep(5)
		return answer
	}
	expect(await cache.get(user, check("a@x"))).toBe("a@x")
	expect(await cache.get(user, check("b@x"))).toBe("a@x")
	expect(checks).toBe(1)
	later(11)
	expect(await cache.get(user, check("a@x"))).toBe("a@x")
	expect(await cache.get(user, check("a@x"))).toBe("a@x")
	expect(checks).toBe(2)
	await Bun.sleep(20)
	expect(changed).toEqual([])
	later(11)
	expect(await cache.get(user, check(null))).toBe("a@x")
	await Bun.sleep(20)
	expect(changed).toEqual(["UCACHE"])
	expect(await cache.get(user, check("c@x"))).toBeNull()
	// An old "not connected" is only for a page that hears about the change.
	later(11)
	expect(await cache.get(user, check(null), true)).toBeNull()
	await Bun.sleep(20)
	expect(changed.length).toBe(1)
	later(11)
	expect(await cache.get(user, check("c@x"), true)).toBeNull()
	await Bun.sleep(20)
	expect(changed.length).toBe(2)
	later(11)
	cache.forget(user)
	expect(await cache.get(user, check(null))).toBeNull()
	later(11)
	expect(await cache.get(user, check("c@x"))).toBe("c@x")
	// Nor is a sign-in from hours ago.
	later(7 * 60)
	expect(await cache.get(user, check("d@x"))).toBe("d@x")
})

test("a check that was running when they signed out doesn't bring the old sign-in back", async () => {
	const cache = new AccountCache<string>()
	await cache.get(user, async () => "a@x")
	later(11)
	const { promise, resolve } = Promise.withResolvers<string>()
	await cache.get(user, () => promise)
	cache.forget(user)
	expect(await cache.get(user, async () => null)).toBeNull()
	resolve("a@x")
	await Bun.sleep(5)
	expect(await cache.get(user, async () => "wrong")).toBeNull()
})

test("a failed check isn't kept", async () => {
	const cache = new AccountCache<string>()
	const failing = async () => {
		throw new Error("no container")
	}
	expect(cache.get(user, failing)).rejects.toThrow("no container")
	await Bun.sleep(1)
	expect(await cache.get(user, async () => "a@x")).toBe("a@x")
	later(11)
	expect(await cache.get(user, failing)).toBe("a@x")
	await Bun.sleep(5)
	expect(await cache.get(user, async () => "b@x")).toBe("a@x")
})
