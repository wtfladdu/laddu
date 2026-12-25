/**
 * What a plugin says about itself (plugin.json): the same format for the ones that ship with laddu
 * (apps/api/plugins), a deployment's own (plugins.local/) and those people make on the Plugins page.
 * Only data, so the website's catalog reads the same files. See docs/PLUGINS.md.
 */

/** Something to fill in before it works. Never a secret: those are `keys`. */
export type Setting = {
	/** As in the environment: MICROSOFT_CLIENT_ID. */
	name: string
	label: string
	about?: string
	/** One value for the whole bot, or each person's own. */
	for: "workspace" | "person"
	required?: boolean
	default?: string
	/** What a value must look like, and what to say when it doesn't. */
	pattern?: string
	invalid?: string
	/** Older names of the environment variable, still read. */
	aliases?: string[]
	/** Only whoever runs the bot can set it (.env): it reaches into the machine itself. */
	hostOnly?: boolean
}

/** A key of the person's own (~/.laddu/keys), which the plugin's MCP servers or commands read. */
export type Key = { name: string; about: string; site?: string }

/** A command for the agent, copied into the containers of people who have the plugin on. */
export type Command = {
	name: string
	about: string
	/** Relative to the plugin's folder; its name by default. */
	file?: string
	/** What the agent is doing when it runs it, by its first argument; "" for the rest. */
	doing?: Record<string, string>
}

/** `{NAME}` in its address or command is the setting of that name. */
export type McpServer = { name: string; note?: string } & (
	| { url: string; bearer?: string; headers?: Record<string, string> }
	| { command: string[]; env?: string[] }
)

export type Manifest = {
	id: string
	name: string
	/** One line, for the list. */
	summary: string
	about?: string
	category: string
	/** The service's website, for its logo when the plugin brings none. */
	site?: string
	docs?: string
	/**
	 * Who turns it on. "workspace": an admin, for everyone, and each person can turn it off for
	 * themselves. "person": each person, for themselves.
	 */
	scope: "workspace" | "person"
	/** What to do before it works, in order. */
	setup: string[]
	settings: Setting[]
	keys: Key[]
	commands: Command[]
	mcp: McpServer[]
	/** First path segments its server.ts answers on the bot API. */
	api: string[]
	/** Files with what the agent should know about it, relative to its folder. */
	guides: string[]
	/** The same, written here: for plugins without a folder. */
	instructions?: string
}

/** Something wrong with a plugin, in words for whoever is making or running it. */
export class PluginProblem extends Error {}

const ID = /^[a-z0-9][a-z0-9-]{0,47}$/
const COMMAND = /^[a-z][a-z0-9-]{0,31}$/
const MCP = /^[a-z0-9][a-z0-9_-]{0,31}$/
const NAME = /^[A-Z][A-Z0-9_]{0,63}$/
const HEADER = /^[A-Za-z0-9-]{1,64}$/
export const MAX_INSTRUCTIONS = 20_000

/** Ids of the plugins people make, so one that ships later never takes their name. */
export const CUSTOM = "custom-"
/** The computer's own MCP server (agent/codex-config.ts). */
const RESERVED_MCP = new Set(["desktop"])

const object = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value)

/** Reads one thing's fields, naming the field when it's wrong. */
function fields(value: unknown, where: string) {
	if (!object(value)) throw new PluginProblem(`${where} must be an object.`)
	const at = (key: string) => (where ? `${where}: ${key}` : key)
	const text = (key: string, max = 300): string | undefined => {
		const found = value[key]
		if (found === undefined || found === null || found === "")
			return undefined
		if (typeof found !== "string")
			throw new PluginProblem(`${at(key)} must be text.`)
		if (found.length > max)
			throw new PluginProblem(
				`${at(key)} is too long; the limit is ${max} characters.`,
			)
		return found.trim() || undefined
	}
	const need = (key: string, max?: number) => {
		const found = text(key, max)
		if (!found) throw new PluginProblem(`${at(key)} is missing.`)
		return found
	}
	const list = <T>(
		key: string,
		each: (entry: unknown, where: string) => T,
		max = 20,
	): T[] => {
		const found = value[key]
		if (found === undefined || found === null) return []
		if (!Array.isArray(found))
			throw new PluginProblem(`${at(key)} must be a list.`)
		if (found.length > max)
			throw new PluginProblem(`${at(key)} has more than ${max} entries.`)
		return found.map((entry, index) =>
			each(entry, `${at(key)} ${index + 1}`),
		)
	}
	const texts = (key: string, max = 300) =>
		list(key, (entry, where) => {
			if (typeof entry !== "string" || !entry || entry.length > max)
				throw new PluginProblem(`${where} must be text.`)
			return entry
		})
	const map = (key: string): Record<string, string> | undefined => {
		const found = value[key]
		if (found === undefined || found === null) return undefined
		if (
			!object(found) ||
			Object.values(found).some(entry => typeof entry !== "string")
		)
			throw new PluginProblem(`${at(key)} must map names to text.`)
		return found as Record<string, string>
	}
	const match = (key: string, pattern: RegExp, hint: string) => {
		const found = need(key)
		if (!pattern.test(found))
			throw new PluginProblem(`${at(key)} must be ${hint}.`)
		return found
	}
	const flag = (key: string) => value[key] === true || undefined
	return { at, text, need, list, texts, map, match, flag }
}

const KEY_HINT = "capitals, digits and _, such as LINEAR_API_KEY"

function setting(value: unknown, where: string): Setting {
	const { text, need, texts, match, flag, at } = fields(value, where)
	const reach = need("for")
	if (reach !== "workspace" && reach !== "person")
		throw new PluginProblem(`${at("for")} must be "workspace" or "person".`)
	const pattern = text("pattern")
	if (pattern)
		try {
			new RegExp(pattern)
		} catch {
			throw new PluginProblem(`${at("pattern")} isn’t a valid pattern.`)
		}
	return {
		name: match("name", NAME, KEY_HINT),
		label: need("label"),
		about: text("about", 500),
		for: reach,
		required: flag("required"),
		default: text("default", 1000),
		pattern,
		invalid: text("invalid"),
		aliases: texts("aliases"),
		hostOnly: flag("hostOnly"),
	}
}

const key = (value: unknown, where: string): Key => {
	const { text, need, match } = fields(value, where)
	return {
		name: match("name", NAME, KEY_HINT),
		about: need("about", 200),
		site: text("site"),
	}
}

const command = (value: unknown, where: string): Command => {
	const { text, need, map, match } = fields(value, where)
	return {
		name: match("name", COMMAND, "lowercase letters, digits and -"),
		about: need("about"),
		file: text("file"),
		doing: map("doing"),
	}
}

function mcpServer(value: unknown, where: string): McpServer {
	const { at, text, texts, map, match } = fields(value, where)
	const name = match("name", MCP, "lowercase letters, digits, - and _")
	if (RESERVED_MCP.has(name))
		throw new PluginProblem(
			`${at("name")} can’t be ${name}: laddu uses it.`,
		)
	const note = text("note")
	const url = text("url", 1000)
	const run = texts("command", 1000)
	if (Boolean(url) === Boolean(run.length))
		throw new PluginProblem(
			`${where} needs either a url or a command that starts it.`,
		)
	if (!url) return { name, note, command: run, env: texts("env") }
	// Keys go to it, so never in the clear.
	if (!/^https:\/\/[^\s/]+/.test(url))
		throw new PluginProblem(`${at("url")} must start with https://.`)
	const headers = map("headers")
	for (const header of Object.keys(headers ?? {}))
		if (!HEADER.test(header))
			throw new PluginProblem(
				`${at("headers")}: ${header} isn’t a header.`,
			)
	return { name, note, url, bearer: text("bearer"), headers }
}

/** The keys an MCP server is given. */
export const keysOf = (server: McpServer): string[] =>
	"url" in server
		? [
				...(server.bearer ? [server.bearer] : []),
				...Object.values(server.headers ?? {}),
			]
		: (server.env ?? [])

/** Settings named as {NAME} in an MCP server. */
const placeholders = (server: McpServer) =>
	("url" in server ? [server.url] : server.command).flatMap(part =>
		[...part.matchAll(/\{([A-Z][A-Z0-9_]*)\}/g)].map(([, name]) => name!),
	)

/** The MCP server with this person's settings in place; null while one it needs is missing. */
export function withSettings(
	server: McpServer,
	values: Record<string, string>,
): McpServer | null {
	if (placeholders(server).some(name => !values[name])) return null
	const fill = (part: string) =>
		part.replace(
			/\{([A-Z][A-Z0-9_]*)\}/g,
			(_, name: string) => values[name]!,
		)
	return "url" in server
		? { ...server, url: fill(server.url) }
		: { ...server, command: server.command.map(fill) }
}

/** Checks a plugin.json and keeps only what's known. Throws a PluginProblem that says what's wrong. */
export function parseManifest(value: unknown): Manifest {
	const { text, need, list, texts, match } = fields(value, "")
	const scope = text("scope") ?? "person"
	if (scope !== "workspace" && scope !== "person")
		throw new PluginProblem('scope must be "workspace" or "person".')
	const manifest: Manifest = {
		id: match("id", ID, "lowercase letters, digits and -"),
		name: need("name", 60),
		summary: need("summary", 160),
		about: text("about", 1000),
		category: text("category", 40) ?? "Other",
		site: text("site"),
		docs: text("docs"),
		scope,
		setup: texts("setup", 500),
		settings: list("settings", setting),
		keys: list("keys", key),
		commands: list("commands", command),
		mcp: list("mcp", mcpServer, 10),
		api: texts("api"),
		guides: texts("guides"),
		instructions: text("instructions", MAX_INSTRUCTIONS),
	}
	const twice = (names: string[]) =>
		names.find((name, index) => names.indexOf(name) !== index)
	for (const names of [
		manifest.settings.map(entry => entry.name),
		manifest.keys.map(entry => entry.name),
		manifest.commands.map(entry => entry.name),
		manifest.mcp.map(entry => entry.name),
	]) {
		const again = twice(names)
		if (again) throw new PluginProblem(`${again} is there twice.`)
	}
	const known = new Set(manifest.keys.map(entry => entry.name))
	const settings = new Set(manifest.settings.map(entry => entry.name))
	for (const server of manifest.mcp) {
		// Said up front, so people see which of their keys it gets before they turn it on.
		const secret = keysOf(server).find(name => !known.has(name))
		if (secret)
			throw new PluginProblem(
				`${server.name} uses the key ${secret}; list it under keys.`,
			)
		const missing = placeholders(server).find(name => !settings.has(name))
		if (missing)
			throw new PluginProblem(
				`${server.name} uses {${missing}}; list it under settings.`,
			)
	}
	return manifest
}

/** `value` for this setting, or why it can't be. */
export function checkSetting(entry: Setting, value: string): string {
	const typed = value.trim()
	if (typed.length > 2000 || /[\0\r\n]/.test(typed))
		throw new PluginProblem(`${entry.label} must be one short line.`)
	if (typed && entry.pattern && !new RegExp(entry.pattern).test(typed))
		throw new PluginProblem(
			entry.invalid ?? `${entry.label} doesn’t look right.`,
		)
	return typed
}

/**
 * A plugin someone made on the Plugins page. It runs as the people who turn it on, in their own
 * containers, so it only holds what can't reach the machine: instructions, MCP servers and keys.
 */
export function parseCustom(value: unknown, id: string): Manifest {
	if (!object(value)) throw new PluginProblem("That isn’t a plugin.")
	for (const field of ["commands", "api", "guides", "settings"])
		if (Array.isArray(value[field]) && (value[field] as unknown[]).length)
			throw new PluginProblem(
				`“${field}” needs files on the machine laddu runs on. Whoever runs it can add this as a folder in plugins.local.`,
			)
	const manifest = parseManifest({
		...value,
		id,
		scope: "person",
		category: "Made here",
	})
	if (!manifest.instructions && !manifest.mcp.length)
		throw new PluginProblem(
			"Give it instructions, a server to connect to, or both.",
		)
	return manifest
}
