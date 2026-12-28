#!/usr/bin/env bun
/**
 * Preinstall, inspect, or roll back host-cached agent providers and specialist tool bundles
 * (including for offline deployments with LADDU_OFFLINE="true").
 *
 * Usage:
 *   bun apps/api/scripts/preinstall.ts [--cache-dir <dir>] [--providers codex,claude|all]
 *                                      [--tools charts,data|all] [--flavor light|desktop]
 *                                      [--arch amd64|arm64]
 *   bun apps/api/scripts/preinstall.ts status [--cache-dir <dir>] [--arch amd64|arm64]
 *   bun apps/api/scripts/preinstall.ts rollback <provider> [--cache-dir <dir>] [--arch amd64|arm64]
 */
import { isAgent, type AgentId } from "../src/agent/agents"
import {
	ALL_PROVIDERS,
	ensureProviders,
	listInstalledProviders,
	rollbackProvider,
} from "../src/agent/providers"
import {
	ensureRuntimeImage,
	imageArch,
	type RuntimeArch,
} from "../src/agent/runtime-image"
import {
	ALL_TOOL_BUNDLES,
	ensureToolBundles,
	isToolBundle,
	listToolBundles,
	type ToolBundleId,
} from "../src/agent/tool-bundles"

function parseArgs(argv: string[]) {
	const flags = new Map<string, string>()
	const rest: string[] = []
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i]!
		if (arg.startsWith("--")) {
			const eq = arg.indexOf("=")
			if (eq !== -1) flags.set(arg.slice(2, eq), arg.slice(eq + 1))
			else flags.set(arg.slice(2), argv[++i] ?? "")
		} else {
			rest.push(arg)
		}
	}
	return { rest, flags }
}

async function detectArch(override?: string): Promise<RuntimeArch> {
	if (override === "amd64" || override === "arm64") return override
	if (override)
		throw new Error(
			`Unsupported --arch "${override}" (use amd64 or arm64).`,
		)
	const machine = (await Bun.$`uname -m`.quiet().text()).trim()
	return machine === "aarch64" || machine === "arm64" ? "arm64" : "amd64"
}

function defaultCacheDir(): string {
	if (Bun.env.LADDU_CACHE_DIR?.trim()) return Bun.env.LADDU_CACHE_DIR.trim()
	const dataDir = Bun.env.DATA_DIR?.trim() || ".data"
	return `${dataDir}/cache`
}

function parseProviderList(raw: string): AgentId[] {
	if (raw === "all") return [...ALL_PROVIDERS]
	const items = raw
		.split(",")
		.map(s => s.trim())
		.filter(Boolean)
	const bad = items.filter(item => !isAgent(item))
	if (bad.length)
		throw new Error(
			`Unknown provider(s): ${bad.join(", ")}. Valid: ${ALL_PROVIDERS.join(", ")}.`,
		)
	return items as AgentId[]
}

function parseToolList(raw: string): ToolBundleId[] {
	if (raw === "all") return [...ALL_TOOL_BUNDLES]
	const items = raw
		.split(",")
		.map(s => s.trim())
		.filter(Boolean)
	const bad = items.filter(item => !isToolBundle(item))
	if (bad.length)
		throw new Error(
			`Unknown tool bundle(s): ${bad.join(", ")}. Valid: ${ALL_TOOL_BUNDLES.join(", ")}.`,
		)
	return items as ToolBundleId[]
}

const { rest, flags } = parseArgs(Bun.argv.slice(2))
const command = rest[0] ?? "install"
const cacheDir = flags.get("cache-dir") || defaultCacheDir()

if (command === "status") {
	const arch = await detectArch(flags.get("arch"))
	const [providers, tools] = await Promise.all([
		listInstalledProviders({ cacheDir, arch }),
		listToolBundles({ cacheDir, arch }),
	])
	console.log(`Cache: ${cacheDir} (${arch})\n`)
	console.log("Providers:")
	for (const id of ALL_PROVIDERS) {
		const p = providers[id]
		const state = p.active
			? `installed (active ${p.active}${p.previous ? `, previous ${p.previous}` : ""})`
			: `not installed (manifest ${p.pinned})`
		console.log(`  ${id.padEnd(10)} ${state}`)
	}
	console.log("\nSpecialist tools:")
	for (const t of tools) {
		console.log(
			`  ${t.id.padEnd(10)} ${t.installed ? "installed" : "on-demand"} (v${t.version})`,
		)
	}
	process.exit(0)
}

if (command === "rollback") {
	const target = rest[1]
	if (!target || !isAgent(target))
		throw new Error(
			`Usage: preinstall.ts rollback <${ALL_PROVIDERS.join("|")}>`,
		)
	const arch = await detectArch(flags.get("arch"))
	const rolled = await rollbackProvider(target, { cacheDir, arch })
	console.log(
		`Rolled back ${rolled.provider} (${rolled.arch}) to ${rolled.version}.`,
	)
	process.exit(0)
}

const providersRaw = flags.get("providers")
const toolsRaw = flags.get("tools")
const providers = providersRaw
	? parseProviderList(providersRaw)
	: toolsRaw
		? []
		: [
				...parseProviderList(
					Bun.env.LADDU_PROVIDERS || Bun.env.LADDU_AGENT || "codex",
				),
			]
const tools = toolsRaw ? parseToolList(toolsRaw) : []
const flavor =
	flags.get("flavor") === "desktop"
		? ("desktop" as const)
		: ("light" as const)

let image: string | undefined
let arch = await detectArch(flags.get("arch"))
if (tools.length > 0) {
	image = await ensureRuntimeImage(flavor, `${cacheDir}/runtime-build`)
	if (!flags.get("arch")) arch = await imageArch(image)
}

if (providers.length > 0) {
	const installed = await ensureProviders(providers, { cacheDir, arch })
	for (const item of installed) {
		console.log(
			`provider ${item.provider.padEnd(10)} ${item.version} (${item.arch})  ${item.cached ? "cached" : `installed in ${item.ms} ms`}`,
		)
	}
}

if (tools.length > 0) {
	const installed = await ensureToolBundles(tools, {
		cacheDir,
		arch,
		image,
	})
	for (const item of installed) {
		console.log(
			`tool     ${item.bundle.padEnd(10)} v${item.version} (${item.arch})  ${item.cached ? "cached" : `installed in ${item.ms} ms`}`,
		)
	}
}
