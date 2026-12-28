import { afterEach, describe, expect, test } from "bun:test"
import {
	ensureProvider,
	ensureProviders,
	isProviderInstalled,
	listInstalledProviders,
	resetProviders,
	rollbackProvider,
	verifyArtifactBytes,
	type ProviderManifest,
} from "./providers"

const tempDirs: string[] = []
const servers: { stop: (closeActive?: boolean) => void }[] = []

async function makeTempDir(): Promise<string> {
	const dir = (await Bun.$`mktemp -d`.text()).trim()
	tempDirs.push(dir)
	return dir
}

afterEach(async () => {
	resetProviders()
	while (servers.length) servers.pop()!.stop(true)
	while (tempDirs.length) {
		const dir = tempDirs.pop()!
		await Bun.$`rm -rf ${dir}`.quiet().nothrow()
	}
})

async function makeTarball(
	files: Record<string, string>,
	executables: string[] = [],
): Promise<{ bytes: Uint8Array; integrity: string; sha256: string }> {
	const dir = await makeTempDir()
	const tar = `${dir}/archive.tgz`
	const root = `${dir}/tree`
	for (const [rel, content] of Object.entries(files)) {
		await Bun.write(`${root}/${rel}`, content, { createPath: true })
	}
	for (const rel of executables) {
		await Bun.$`chmod 755 ${root}/${rel}`.quiet()
	}
	const entries = Object.keys(files).map(rel => rel.split("/")[0]!)
	const uniqueTop = [...new Set(entries)]
	await Bun.$`tar -czf ${tar} -C ${root} ${uniqueTop}`.quiet()
	const bytes = new Uint8Array(await Bun.file(tar).arrayBuffer())
	const integrity = `sha512-${new Bun.CryptoHasher("sha512").update(bytes).digest("base64")}`
	const sha256 = new Bun.CryptoHasher("sha256").update(bytes).digest("hex")
	return { bytes, integrity, sha256 }
}

function makeFixtureServer(routes: Record<string, () => Response>) {
	const server = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		fetch(request) {
			const path = new URL(request.url).pathname
			const handler = routes[path]
			if (!handler) return new Response("not found", { status: 404 })
			return handler()
		},
	})
	servers.push(server)
	return `http://127.0.0.1:${server.port}`
}

async function buildFakeManifest(
	baseUrl: string,
	version: string,
	hashes: {
		codex: { integrity: string }
		claude: { integrity: string }
		opencode: { integrity: string }
		plugin: { integrity: string }
		agy: { sha256: string }
	},
): Promise<ProviderManifest> {
	return {
		codex: {
			version,
			amd64: {
				url: `${baseUrl}/codex-${version}.tgz`,
				integrity: hashes.codex.integrity,
			},
			arm64: {
				url: `${baseUrl}/codex-${version}.tgz`,
				integrity: hashes.codex.integrity,
			},
		},
		claude: {
			version,
			amd64: {
				url: `${baseUrl}/claude-${version}.tgz`,
				integrity: hashes.claude.integrity,
			},
			arm64: {
				url: `${baseUrl}/claude-${version}.tgz`,
				integrity: hashes.claude.integrity,
			},
		},
		opencode: {
			version,
			amd64: {
				url: `${baseUrl}/opencode-${version}.tgz`,
				integrity: hashes.opencode.integrity,
			},
			arm64: {
				url: `${baseUrl}/opencode-${version}.tgz`,
				integrity: hashes.opencode.integrity,
			},
			plugin: {
				package: "@opencode-ai/plugin",
				version,
				url: `${baseUrl}/plugin-${version}.tgz`,
				integrity: hashes.plugin.integrity,
			},
		},
		agy: {
			version,
			amd64: {
				url: `${baseUrl}/agy-${version}.tar.gz`,
				sha256: hashes.agy.sha256,
			},
			arm64: {
				url: `${baseUrl}/agy-${version}.tar.gz`,
				sha256: hashes.agy.sha256,
			},
		},
	}
}

describe("verifyArtifactBytes", () => {
	test("accepts valid sha512 SRI and sha256 hex digests and rejects mismatches", () => {
		const data = new TextEncoder().encode("hello verified artifact")
		const integrity = `sha512-${new Bun.CryptoHasher("sha512").update(data).digest("base64")}`
		const sha256 = new Bun.CryptoHasher("sha256").update(data).digest("hex")
		expect(verifyArtifactBytes(data, { integrity }, "test")).toBe(integrity)
		expect(verifyArtifactBytes(data, { sha256 }, "test")).toBe(
			`sha256:${sha256}`,
		)
		expect(() =>
			verifyArtifactBytes(
				new TextEncoder().encode("tampered"),
				{ integrity },
				"test",
			),
		).toThrow(/mismatch/)
		expect(() =>
			verifyArtifactBytes(
				new TextEncoder().encode("tampered"),
				{ sha256 },
				"test",
			),
		).toThrow(/mismatch/)
	})
})

describe("provider cache lifecycle", () => {
	test("installs only selected providers, verifies digests, deduplicates concurrent starts, and supports offline mode", async () => {
		const cacheDir = await makeTempDir()
		const codexPkg = await makeTarball(
			{
				"package/vendor/x86_64-unknown-linux-musl/bin/codex":
					"#!/bin/sh\necho codex-1.0.0\n",
			},
			["package/vendor/x86_64-unknown-linux-musl/bin/codex"],
		)
		const agyPkg = await makeTarball(
			{ antigravity: "#!/bin/sh\necho agy-1.0.0\n" },
			["antigravity"],
		)
		const claudePkg = await makeTarball(
			{ "package/claude": "#!/bin/sh\necho claude-1.0.0\n" },
			["package/claude"],
		)
		const opencodePkg = await makeTarball(
			{ "package/bin/opencode": "#!/bin/sh\necho opencode-1.0.0\n" },
			["package/bin/opencode"],
		)
		const pluginPkg = await makeTarball({
			"package/package.json": JSON.stringify({
				name: "@opencode-ai/plugin",
				version: "1.0.0",
			}),
			"package/index.js": "export const ok = true\n",
		})

		const hits = { codex: 0, claude: 0, agy: 0, opencode: 0, plugin: 0 }
		const baseUrl = makeFixtureServer({
			"/codex-1.0.0.tgz": () => {
				hits.codex++
				return new Response(codexPkg.bytes)
			},
			"/claude-1.0.0.tgz": () => {
				hits.claude++
				return new Response(claudePkg.bytes)
			},
			"/agy-1.0.0.tar.gz": () => {
				hits.agy++
				return new Response(agyPkg.bytes)
			},
			"/opencode-1.0.0.tgz": () => {
				hits.opencode++
				return new Response(opencodePkg.bytes)
			},
			"/plugin-1.0.0.tgz": () => {
				hits.plugin++
				return new Response(pluginPkg.bytes)
			},
		})
		const manifest = await buildFakeManifest(baseUrl, "1.0.0", {
			codex: codexPkg,
			claude: claudePkg,
			opencode: opencodePkg,
			plugin: pluginPkg,
			agy: agyPkg,
		})

		// Concurrent first starts of codex only download once.
		const [a, b, c] = await Promise.all([
			ensureProvider("codex", {
				cacheDir,
				arch: "amd64",
				manifest,
				allowLocalCodex: false,
			}),
			ensureProvider("codex", {
				cacheDir,
				arch: "amd64",
				manifest,
				allowLocalCodex: false,
			}),
			ensureProvider("codex", {
				cacheDir,
				arch: "amd64",
				manifest,
				allowLocalCodex: false,
			}),
		])
		expect(hits.codex).toBe(1)
		expect(hits.claude).toBe(0)
		expect(hits.agy).toBe(0)
		expect(hits.opencode).toBe(0)
		expect(a.version).toBe("1.0.0")
		expect(b.hostDir).toBe(a.hostDir)
		expect(c.containerDir).toBe("/opt/laddu/providers/codex/amd64/1.0.0")
		expect(
			await isProviderInstalled("codex", { cacheDir, arch: "amd64" }),
		).toBe(true)
		expect(
			await isProviderInstalled("claude", { cacheDir, arch: "amd64" }),
		).toBe(false)

		// Offline mode succeeds for preinstalled codex and fails clearly for uninstalled agy.
		const offlineHit = await ensureProvider("codex", {
			cacheDir,
			arch: "amd64",
			manifest,
			offline: true,
			allowLocalCodex: false,
		})
		expect(offlineHit.cached).toBe(true)
		await expect(
			ensureProvider("agy", {
				cacheDir,
				arch: "amd64",
				manifest,
				offline: true,
			}),
		).rejects.toThrow(/offline/i)

		// Adding agy and opencode later downloads only those two and installs matching OpenCode plugin.
		const added = await ensureProviders(["agy", "opencode"], {
			cacheDir,
			arch: "amd64",
			manifest,
		})
		expect(added.map(item => item.provider)).toEqual(["agy", "opencode"])
		expect(hits.agy).toBe(1)
		expect(hits.opencode).toBe(1)
		expect(hits.plugin).toBe(1)
		const ocDir = added.find(item => item.provider === "opencode")!.hostDir
		const pluginPkgJson = (await Bun.file(
			`${ocDir}/plugin/node_modules/@opencode-ai/plugin/package.json`,
		).json()) as { version: string }
		expect(pluginPkgJson.version).toBe("1.0.0")
	})

	test("rejects checksum mismatch and recovers cleanly from interrupted downloads", async () => {
		const cacheDir = await makeTempDir()
		const agyPkg = await makeTarball(
			{ antigravity: "#!/bin/sh\necho agy-good\n" },
			["antigravity"],
		)
		let attempts = 0
		const baseUrl = makeFixtureServer({
			"/agy-bad.tar.gz": () => new Response("corrupted bytes"),
			"/agy-flaky.tar.gz": () => {
				attempts++
				if (attempts === 1)
					return new Response("not ready", { status: 404 })
				return new Response(agyPkg.bytes)
			},
		})
		const badManifest = await buildFakeManifest(baseUrl, "2.0.0", {
			codex: { integrity: "sha512-x" },
			claude: { integrity: "sha512-x" },
			opencode: { integrity: "sha512-x" },
			plugin: { integrity: "sha512-x" },
			agy: agyPkg,
		})
		badManifest.agy.amd64.url = `${baseUrl}/agy-bad.tar.gz`

		await expect(
			ensureProvider("agy", {
				cacheDir,
				arch: "amd64",
				manifest: badManifest,
			}),
		).rejects.toThrow(/mismatch/)
		expect(
			await isProviderInstalled("agy", { cacheDir, arch: "amd64" }),
		).toBe(false)

		// Failed first download cleans up staging; subsequent retry succeeds cleanly.
		const flakyManifest = structuredClone(badManifest)
		flakyManifest.agy.amd64.url = `${baseUrl}/agy-flaky.tar.gz`
		await expect(
			ensureProvider("agy", {
				cacheDir,
				arch: "amd64",
				manifest: flakyManifest,
			}),
		).rejects.toThrow(/HTTP 404/)
		const leftover = (
			await Bun.$`find ${cacheDir}/providers/.staging -mindepth 1 2>/dev/null`
				.quiet()
				.nothrow()
				.text()
		).trim()
		expect(leftover).toBe("")
		const recovered = await ensureProvider("agy", {
			cacheDir,
			arch: "amd64",
			manifest: flakyManifest,
		})
		expect(recovered.cached).toBe(false)
		expect(
			await isProviderInstalled("agy", { cacheDir, arch: "amd64" }),
		).toBe(true)
	})

	test("supports upgrading and rolling back a provider to its previous verified version", async () => {
		const cacheDir = await makeTempDir()
		const v1 = await makeTarball({ antigravity: "#!/bin/sh\necho v1\n" }, [
			"antigravity",
		])
		const v2 = await makeTarball({ antigravity: "#!/bin/sh\necho v2\n" }, [
			"antigravity",
		])
		const baseUrl = makeFixtureServer({
			"/agy-1.0.0.tar.gz": () => new Response(v1.bytes),
			"/agy-2.0.0.tar.gz": () => new Response(v2.bytes),
		})
		const m1 = await buildFakeManifest(baseUrl, "1.0.0", {
			codex: { integrity: "sha512-x" },
			claude: { integrity: "sha512-x" },
			opencode: { integrity: "sha512-x" },
			plugin: { integrity: "sha512-x" },
			agy: v1,
		})
		const m2 = await buildFakeManifest(baseUrl, "2.0.0", {
			codex: { integrity: "sha512-x" },
			claude: { integrity: "sha512-x" },
			opencode: { integrity: "sha512-x" },
			plugin: { integrity: "sha512-x" },
			agy: v2,
		})

		await ensureProvider("agy", { cacheDir, arch: "amd64", manifest: m1 })
		await ensureProvider("agy", { cacheDir, arch: "amd64", manifest: m2 })

		const before = await listInstalledProviders({ cacheDir, arch: "amd64" })
		expect(before.agy.active).toBe("2.0.0")
		expect(before.agy.previous).toBe("1.0.0")

		const rolled = await rollbackProvider("agy", {
			cacheDir,
			arch: "amd64",
		})
		expect(rolled.version).toBe("1.0.0")
		const after = await listInstalledProviders({ cacheDir, arch: "amd64" })
		expect(after.agy.active).toBe("1.0.0")
		expect(after.agy.previous).toBe("2.0.0")
	})
})
