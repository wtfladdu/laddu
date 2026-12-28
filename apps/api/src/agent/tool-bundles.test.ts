import { afterEach, describe, expect, test } from "bun:test"
import { changedOutside, needsOk } from "./actions"
import { callerCredential, startBotApi, stopBotApi } from "./bot-api"
import {
	configureToolBundles,
	ensureToolBundle,
	listToolBundles,
	resetToolBundles,
	type ToolBundleOptions,
} from "./tool-bundles"

const tempDirs: string[] = []

async function makeTempDir(): Promise<string> {
	const dir = (await Bun.$`mktemp -d`.text()).trim()
	tempDirs.push(dir)
	return dir
}

afterEach(async () => {
	stopBotApi()
	resetToolBundles()
	while (tempDirs.length) {
		const dir = tempDirs.pop()!
		await Bun.$`rm -rf ${dir}`.quiet().nothrow()
	}
})

describe("specialist tool bundles", () => {
	test("installs on first use, reuses cached bundle, and deduplicates concurrent installs", async () => {
		const cacheDir = await makeTempDir()
		let builds = 0
		const builder: NonNullable<ToolBundleOptions["builder"]> = async ({
			stagingDir,
		}) => {
			builds++
			await Bun.sleep(40)
			await Bun.write(
				`${stagingDir}/bin/pandoc`,
				"#!/bin/sh\necho ok\n",
				{
					createPath: true,
				},
			)
		}

		// Three concurrent first uses trigger exactly one build.
		const [a, b, c] = await Promise.all([
			ensureToolBundle("documents", { cacheDir, arch: "amd64", builder }),
			ensureToolBundle("documents", { cacheDir, arch: "amd64", builder }),
			ensureToolBundle("documents", { cacheDir, arch: "amd64", builder }),
		])
		expect(builds).toBe(1)
		expect(a.cached).toBe(false)
		expect(b.hostDir).toBe(a.hostDir)
		expect(c.containerDir).toBe(a.containerDir)

		// Subsequent use is a fast cache hit without calling builder again.
		const hit = await ensureToolBundle("documents", {
			cacheDir,
			arch: "amd64",
			builder,
		})
		expect(hit.cached).toBe(true)
		expect(builds).toBe(1)

		const listed = await listToolBundles({ cacheDir, arch: "amd64" })
		expect(listed.find(item => item.id === "documents")?.installed).toBe(
			true,
		)
		expect(listed.find(item => item.id === "charts")?.installed).toBe(false)
	})

	test("cleans up staging on failure and succeeds cleanly on retry", async () => {
		const cacheDir = await makeTempDir()
		let tries = 0
		const flakyBuilder: NonNullable<ToolBundleOptions["builder"]> = async ({
			stagingDir,
		}) => {
			tries++
			await Bun.write(`${stagingDir}/partial`, "halfway", {
				createPath: true,
			})
			if (tries === 1) throw new Error("network dropped mid-download")
			await Bun.write(`${stagingDir}/ok`, "done", { createPath: true })
		}

		await expect(
			ensureToolBundle("charts", {
				cacheDir,
				arch: "amd64",
				builder: flakyBuilder,
			}),
		).rejects.toThrow(/network dropped/)
		const leftover = (
			await Bun.$`find ${cacheDir}/tools/.staging -mindepth 1 2>/dev/null`
				.quiet()
				.nothrow()
				.text()
		).trim()
		expect(leftover).toBe("")

		const recovered = await ensureToolBundle("charts", {
			cacheDir,
			arch: "amd64",
			builder: flakyBuilder,
		})
		expect(recovered.cached).toBe(false)
		expect(await Bun.file(`${recovered.hostDir}/ok`).text()).toBe("done")
	})

	test("supports offline mode after preinstall and rejects missing bundles offline", async () => {
		const cacheDir = await makeTempDir()
		await ensureToolBundle("pdf", {
			cacheDir,
			arch: "amd64",
			builder: async ({ stagingDir }) => {
				await Bun.write(
					`${stagingDir}/bin/qpdf`,
					"#!/bin/sh\necho ok\n",
					{
						createPath: true,
					},
				)
			},
		})

		const hit = await ensureToolBundle("pdf", {
			cacheDir,
			arch: "amd64",
			offline: true,
		})
		expect(hit.cached).toBe(true)
		await expect(
			ensureToolBundle("media", {
				cacheDir,
				arch: "amd64",
				offline: true,
			}),
		).rejects.toThrow(/offline/i)
	})

	test("bot API /tools endpoints serve list/ensure and never require approval or block turn retries", async () => {
		const req = {
			resource: "tools",
			action: "ensure",
			method: "POST",
			path: "/tools/ensure",
			body: { bundles: ["charts"] },
			asPerson: false,
			slackWrite: false,
		}
		expect(needsOk(req)).toBeNull()
		expect(changedOutside(req)).toBeNull()

		const cacheDir = await makeTempDir()
		await ensureToolBundle("charts", {
			cacheDir,
			arch: "amd64",
			builder: async ({ stagingDir }) => {
				await Bun.write(`${stagingDir}/marker`, "1", {
					createPath: true,
				})
			},
		})
		configureToolBundles({
			cacheDir,
			arch: "amd64",
			image: "laddu-runtime:test",
			offline: true,
		})

		const api = startBotApi("127.0.0.1", {
			config: {} as never,
			client: {} as never,
		})
		const caller = callerCredential({
			teamId: "T1",
			userId: "U1",
			channel: "D1",
			threadTs: "1700000000.000100",
			scheduled: false,
		})
		const headers = {
			"x-laddu-caller": caller,
			"content-type": "application/json",
		}

		const listRes = await fetch(`${api.url}/tools`, { headers })
		expect(listRes.status).toBe(200)
		const listJson = (await listRes.json()) as {
			ok: boolean
			bundles: { id: string; installed: boolean }[]
		}
		expect(listJson.ok).toBe(true)
		expect(listJson.bundles.find(b => b.id === "charts")?.installed).toBe(
			true,
		)

		// Cached bundle succeeds even in offline mode.
		const okRes = await fetch(`${api.url}/tools/ensure`, {
			method: "POST",
			headers,
			body: JSON.stringify({ bundles: ["charts"] }),
		})
		expect(okRes.status).toBe(200)

		// Unknown bundle returns 400.
		const badRes = await fetch(`${api.url}/tools/ensure`, {
			method: "POST",
			headers,
			body: JSON.stringify({ bundles: ["not-a-bundle"] }),
		})
		expect(badRes.status).toBe(400)

		// Missing bundle in offline mode returns retryable 502 with clear guidance.
		const missRes = await fetch(`${api.url}/tools/ensure`, {
			method: "POST",
			headers,
			body: JSON.stringify({ bundles: ["media"] }),
		})
		expect(missRes.status).toBe(502)
		const missJson = (await missRes.json()) as { text: string }
		expect(missJson.text).toMatch(/retry/i)
	})
})
