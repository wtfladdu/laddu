#!/usr/bin/env bun
/**
 * Checks npm (and GCS for agy) for newer releases of the four agent CLIs, updates
 * apps/api/src/agent/provider-manifest.json (with verified sha512/sha256 digests for amd64 and
 * arm64) and apps/api/package.json (for @openai/codex-sdk), and refreshes bun.lock when needed.
 * Prints a markdown summary of bumps to stdout (empty if up to date).
 */
import type { ArtifactSpec, ProviderManifest } from "../src/agent/providers"

const repoRoot = Bun.fileURLToPath(new URL("../../../", import.meta.url))
const manifestPath = `${repoRoot}apps/api/src/agent/provider-manifest.json`
const apiPkgPath = `${repoRoot}apps/api/package.json`

type NpmDist = {
	version: string
	tarball: string
	integrity: string
}

async function npmMeta(pkg: string, version = "latest"): Promise<NpmDist> {
	const res = await fetch(
		`https://registry.npmjs.org/${encodeURIComponent(pkg)}/${encodeURIComponent(version)}`,
		{ signal: AbortSignal.timeout(15_000) },
	)
	if (!res.ok) throw new Error(`npm ${pkg}@${version}: HTTP ${res.status}`)
	const data = (await res.json()) as {
		version?: string
		dist?: { tarball?: string; integrity?: string }
	}
	if (!data.version || !data.dist?.tarball || !data.dist?.integrity)
		throw new Error(`npm ${pkg}@${version}: incomplete dist metadata`)
	return {
		version: data.version,
		tarball: data.dist.tarball,
		integrity: data.dist.integrity,
	}
}

async function npmOptional(
	pkg: string,
	version: string,
	dep: string,
): Promise<NpmDist> {
	const res = await fetch(
		`https://registry.npmjs.org/${encodeURIComponent(pkg)}/${encodeURIComponent(version)}`,
		{ signal: AbortSignal.timeout(15_000) },
	)
	if (!res.ok) throw new Error(`npm ${pkg}@${version}: HTTP ${res.status}`)
	const data = (await res.json()) as {
		optionalDependencies?: Record<string, string>
	}
	const spec = data.optionalDependencies?.[dep]
	if (!spec) throw new Error(`npm ${pkg}@${version}: missing ${dep}`)
	const aliased = spec.match(/^npm:(.+)@([^@]+)$/)
	return aliased
		? npmMeta(aliased[1]!, aliased[2]!)
		: npmMeta(dep, spec.replace(/^[\^~]/, ""))
}

async function sha256OfUrl(url: string): Promise<string> {
	const res = await fetch(url, { signal: AbortSignal.timeout(120_000) })
	if (!res.ok) throw new Error(`GET ${url}: HTTP ${res.status}`)
	const bytes = new Uint8Array(await res.arrayBuffer())
	return new Bun.CryptoHasher("sha256").update(bytes).digest("hex")
}

async function agyLatest(): Promise<string | null> {
	const res = await fetch(
		"https://storage.googleapis.com/antigravity-public/antigravity-cli/latest",
		{ signal: AbortSignal.timeout(15_000) },
	).catch(() => null)
	if (!res?.ok) return null
	const version = (await res.text()).trim()
	if (!version || /\s/.test(version)) return null
	const checks = await Promise.all([
		fetch(
			`https://storage.googleapis.com/antigravity-public/antigravity-cli/${version}/linux-x64/cli_linux_x64.tar.gz`,
			{ method: "HEAD", signal: AbortSignal.timeout(15_000) },
		).catch(() => null),
		fetch(
			`https://storage.googleapis.com/antigravity-public/antigravity-cli/${version}/linux-arm/cli_linux_arm64.tar.gz`,
			{ method: "HEAD", signal: AbortSignal.timeout(15_000) },
		).catch(() => null),
	])
	return checks.every(r => r?.ok) ? version : null
}

const manifest = (await Bun.file(manifestPath).json()) as ProviderManifest
const [codexSdk, claudeX64, opencodeLatest, agyVer] = await Promise.all([
	npmMeta("@openai/codex-sdk"),
	npmMeta("@anthropic-ai/claude-code-linux-x64"),
	npmMeta("opencode-linux-x64"),
	agyLatest(),
])

const bumps: string[] = []
let manifestChanged = false

const toSpec = (meta: NpmDist): ArtifactSpec => ({
	url: meta.tarball,
	integrity: meta.integrity,
})

if (manifest.codex.version !== codexSdk.version) {
	const [amd64, arm64] = await Promise.all([
		npmOptional(
			"@openai/codex",
			codexSdk.version,
			"@openai/codex-linux-x64",
		),
		npmOptional(
			"@openai/codex",
			codexSdk.version,
			"@openai/codex-linux-arm64",
		),
	])
	const prev = manifest.codex.version
	manifest.codex = {
		version: codexSdk.version,
		amd64: toSpec(amd64),
		arm64: toSpec(arm64),
	}
	manifestChanged = true
	bumps.push(`- **Codex**: \`${prev}\` → \`${codexSdk.version}\``)
}

if (manifest.claude.version !== claudeX64.version) {
	const claudeArm64 = await npmMeta(
		"@anthropic-ai/claude-code-linux-arm64",
		claudeX64.version,
	).catch(() => null)
	if (claudeArm64) {
		const prev = manifest.claude.version
		manifest.claude = {
			version: claudeX64.version,
			amd64: toSpec(claudeX64),
			arm64: toSpec(claudeArm64),
		}
		manifestChanged = true
		bumps.push(`- **Claude Code**: \`${prev}\` → \`${claudeX64.version}\``)
	}
}

if (manifest.opencode.version !== opencodeLatest.version) {
	const [arm64, plugin] = await Promise.all([
		npmMeta("opencode-linux-arm64", opencodeLatest.version).catch(
			() => null,
		),
		npmMeta("@opencode-ai/plugin", opencodeLatest.version).catch(
			() => null,
		),
	])
	if (arm64 && plugin) {
		const prev = manifest.opencode.version
		manifest.opencode = {
			version: opencodeLatest.version,
			amd64: toSpec(opencodeLatest),
			arm64: toSpec(arm64),
			plugin: {
				package: "@opencode-ai/plugin",
				version: plugin.version,
				url: plugin.tarball,
				integrity: plugin.integrity,
			},
		}
		manifestChanged = true
		bumps.push(
			`- **OpenCode**: \`${prev}\` → \`${opencodeLatest.version}\``,
		)
	}
}

if (agyVer && manifest.agy.version !== agyVer) {
	const amd64Url = `https://storage.googleapis.com/antigravity-public/antigravity-cli/${agyVer}/linux-x64/cli_linux_x64.tar.gz`
	const arm64Url = `https://storage.googleapis.com/antigravity-public/antigravity-cli/${agyVer}/linux-arm/cli_linux_arm64.tar.gz`
	const [amd64Sha, arm64Sha] = await Promise.all([
		sha256OfUrl(amd64Url),
		sha256OfUrl(arm64Url),
	])
	const prev = manifest.agy.version
	manifest.agy = {
		version: agyVer,
		amd64: { url: amd64Url, sha256: amd64Sha },
		arm64: { url: arm64Url, sha256: arm64Sha },
	}
	manifestChanged = true
	bumps.push(`- **Antigravity**: \`${prev}\` → \`${agyVer}\``)
}

if (manifestChanged) {
	await Bun.write(manifestPath, `${JSON.stringify(manifest, null, "\t")}\n`)
}

const pkgText = await Bun.file(apiPkgPath).text()
const pkg = JSON.parse(pkgText) as {
	dependencies?: Record<string, string>
}
const currentCodex = pkg.dependencies?.["@openai/codex-sdk"]
const codexClean = currentCodex?.replace(/^[\^~]/, "")
if (currentCodex && codexClean !== codexSdk.version) {
	const prefix = currentCodex.match(/^[\^~]/)?.[0] ?? "^"
	const nextRange = `${prefix}${codexSdk.version}`
	await Bun.write(
		apiPkgPath,
		pkgText.replace(
			`"@openai/codex-sdk": "${currentCodex}"`,
			`"@openai/codex-sdk": "${nextRange}"`,
		),
	)
	await Bun.$`bun install`.cwd(repoRoot).quiet()
	if (!bumps.some(b => b.includes("**Codex**")))
		bumps.push(
			`- **Codex SDK**: \`${codexClean}\` → \`${codexSdk.version}\``,
		)
}

if (bumps.length) console.log(bumps.join("\n"))
