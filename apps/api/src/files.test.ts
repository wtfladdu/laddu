import { afterAll, expect, test } from "bun:test"
import { readJson, sharedSave, writeJsonPrivate } from "./files"

const dir = `${Bun.env.TMPDIR ?? "/tmp"}/laddu-files-test-${crypto.randomUUID()}`
afterAll(async () => {
	await Bun.$`rm -rf ${dir}`.quiet()
})

test("writes are private and leave no temporary files", async () => {
	const path = `${dir}/a/state.json`
	await writeJsonPrivate(path, { n: 1 })
	await writeJsonPrivate(path, { n: 2 })
	expect(await readJson(path)).toEqual({ n: 2 })
	expect((await Bun.$`stat -c %a ${path}`.text()).trim()).toBe("600")
	expect((await Bun.$`ls ${dir}/a`.text()).trim()).toBe("state.json")
})

test("a file that won't parse is moved aside and read as missing", async () => {
	const path = `${dir}/broken.json`
	await Bun.write(path, '{"cut off')
	expect(await readJson(path)).toBeNull()
	expect(await Bun.file(path).exists()).toBe(false)
	expect(await Bun.$`ls ${dir}`.text()).toContain("broken.json.corrupt-")
})

test("changes made while a write runs share the next one, and none is reported early", async () => {
	const state = { n: 0 }
	const written: number[] = []
	const gates: (() => void)[] = []
	const save = sharedSave(async () => {
		const { n } = state
		await new Promise<void>(resolve => gates.push(resolve))
		written.push(n)
	})
	const change = async () => {
		const mine = ++state.n
		await save()
		// Whatever was written last by now has to include this change.
		expect(written.at(-1)).toBeGreaterThanOrEqual(mine)
	}
	const first = change()
	await Bun.sleep(1)
	const rest = Array.from({ length: 20 }, change)
	await Bun.sleep(1)
	expect(gates).toHaveLength(1)
	gates.shift()!()
	await first
	await Bun.sleep(1)
	gates.shift()!()
	await Promise.all(rest)
	expect(written).toEqual([1, 21])
})

test("a failed shared write reaches those who waited for it, not those after", async () => {
	let broken = true
	const save = sharedSave(async () => {
		if (broken) throw new Error("disk full")
	})
	const failed = [save(), save()]
	for (const one of failed) await expect(one).rejects.toThrow("disk full")
	broken = false
	await save()
})
