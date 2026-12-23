#!/usr/bin/env bun
/**
 * Checks npm (and GCS for agy) for newer releases of the four agent CLIs baked into laddu's
 * runtime image, updates apps/api/docker/Dockerfile and apps/api/package.json, and refreshes
 * bun.lock when needed. Prints a markdown summary of bumps to stdout (empty if up to date).
 */
const repoRoot = Bun.fileURLToPath(new URL("../../../", import.meta.url))
const dockerfilePath = `${repoRoot}apps/api/docker/Dockerfile`
const apiPkgPath = `${repoRoot}apps/api/package.json`

async function npmLatest(pkg: string): Promise<string> {
	const res = await fetch(
		`https://registry.npmjs.org/${encodeURIComponent(pkg)}/latest`,
		{ signal: AbortSignal.timeout(15_000) },
	)
	if (!res.ok) throw new Error(`npm ${pkg}: HTTP ${res.status}`)
	const data = (await res.json()) as { version?: string }
	if (!data.version) throw new Error(`npm ${pkg}: missing version`)
	return data.version
}

async function npmVersionExists(pkg: string, version: string): Promise<boolean> {
	const res = await fetch(
		`https://registry.npmjs.org/${encodeURIComponent(pkg)}/${encodeURIComponent(version)}`,
		{ method: "HEAD", signal: AbortSignal.timeout(15_000) },
	).catch(() => null)
	return !!res?.ok
}

async function agyLatest(): Promise<string | null> {
	const res = await fetch(
		"https://storage.googleapis.com/antigravity-public/antigravity-cli/latest",
		{ signal: AbortSignal.timeout(15_000) },
	).catch(() => null)
	if (!res?.ok) return null
	const version = (await res.text()).trim()
	if (!version || /\s/.test(version)) return null
	const archive = await fetch(
		`https://storage.googleapis.com/antigravity-public/antigravity-cli/${version}/linux-x64/cli_linux_x64.tar.gz`,
		{ method: "HEAD", signal: AbortSignal.timeout(15_000) },
	).catch(() => null)
	return archive?.ok ? version : null
}

function replaceArg(
	source: string,
	name: string,
	next: string,
): { text: string; prev: string | null } {
	const re = new RegExp(`^(ARG ${name}=)([^\\s]+)$`, "m")
	const match = source.match(re)
	if (!match) return { text: source, prev: null }
	const prev = match[2]!
	if (prev === next) return { text: source, prev: null }
	return { text: source.replace(re, `$1${next}`), prev }
}

const [codexLatest, claudeLatest, opencodeLatest, agyVer] = await Promise.all([
	npmLatest("@openai/codex-sdk"),
	npmLatest("@anthropic-ai/claude-code"),
	npmLatest("opencode-linux-x64"),
	agyLatest(),
])

const bumps: string[] = []
let dockerfile = await Bun.file(dockerfilePath).text()
let dockerfileChanged = false

const claude = replaceArg(dockerfile, "CLAUDE_CODE", claudeLatest)
if (claude.prev) {
	dockerfile = claude.text
	dockerfileChanged = true
	bumps.push(`- **Claude Code**: \`${claude.prev}\` → \`${claudeLatest}\``)
}

if (await npmVersionExists("@opencode-ai/plugin", opencodeLatest)) {
	const opencode = replaceArg(dockerfile, "OPENCODE", opencodeLatest)
	if (opencode.prev) {
		dockerfile = opencode.text
		dockerfileChanged = true
		bumps.push(`- **OpenCode**: \`${opencode.prev}\` → \`${opencodeLatest}\``)
	}
}

if (agyVer) {
	const agy = replaceArg(dockerfile, "AGY", agyVer)
	if (agy.prev) {
		dockerfile = agy.text
		dockerfileChanged = true
		bumps.push(`- **Antigravity**: \`${agy.prev}\` → \`${agyVer}\``)
	}
}

if (dockerfileChanged) await Bun.write(dockerfilePath, dockerfile)

const pkgText = await Bun.file(apiPkgPath).text()
const pkg = JSON.parse(pkgText) as {
	dependencies?: Record<string, string>
}
const currentCodex = pkg.dependencies?.["@openai/codex-sdk"]
const codexClean = currentCodex?.replace(/^[\^~]/, "")
if (currentCodex && codexClean !== codexLatest) {
	const prefix = currentCodex.match(/^[\^~]/)?.[0] ?? "^"
	const nextRange = `${prefix}${codexLatest}`
	await Bun.write(
		apiPkgPath,
		pkgText.replace(
			`"@openai/codex-sdk": "${currentCodex}"`,
			`"@openai/codex-sdk": "${nextRange}"`,
		),
	)
	await Bun.$`bun install`.cwd(repoRoot).quiet()
	bumps.push(`- **Codex SDK**: \`${codexClean}\` → \`${codexLatest}\``)
}

if (bumps.length) console.log(bumps.join("\n"))
