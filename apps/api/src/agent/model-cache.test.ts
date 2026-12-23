import { describe, expect, test } from "bun:test"
import { ModelCache } from "./model-cache"

describe("ModelCache", () => {
	test("returns cached value while fresh without reloading", async () => {
		let now = 1_000
		let loads = 0
		const cache = new ModelCache<string[]>(1_000, 10_000, () => now)

		expect(await cache.get("u", async () => [`v${++loads}`])).toEqual([
			"v1",
		])
		now += 500
		expect(await cache.get("u", async () => [`v${++loads}`])).toEqual([
			"v1",
		])
		expect(loads).toBe(1)
		expect(cache.peek("u")).toEqual(["v1"])
	})

	test("returns stale value immediately and refreshes in background", async () => {
		let now = 1_000
		let loads = 0
		const cache = new ModelCache<string[]>(1_000, 10_000, () => now)

		expect(await cache.get("u", async () => [`v${++loads}`])).toEqual([
			"v1",
		])
		now += 2_000 // past soft TTL, within hard TTL
		expect(await cache.get("u", async () => [`v${++loads}`])).toEqual([
			"v1",
		])
		await Bun.sleep(10)
		expect(loads).toBe(2)
		expect(await cache.get("u", async () => [`v${++loads}`])).toEqual([
			"v2",
		])
	})

	test("awaits fresh load after hard TTL or forget()", async () => {
		let now = 1_000
		let loads = 0
		const cache = new ModelCache<string[]>(1_000, 10_000, () => now)

		expect(await cache.get("u", async () => [`v${++loads}`])).toEqual([
			"v1",
		])
		cache.forget("u")
		expect(cache.peek("u")).toBeUndefined()
		expect(await cache.get("u", async () => [`v${++loads}`])).toEqual([
			"v2",
		])
		now += 20_000 // past hard TTL
		expect(await cache.get("u", async () => [`v${++loads}`])).toEqual([
			"v3",
		])
	})
})
