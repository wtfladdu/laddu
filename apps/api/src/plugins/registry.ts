/**
 * Which plugins there are, and who has which on. The ones that ship with laddu are in
 * apps/api/plugins, a deployment's own in plugins.local/ (next to skills.local/), and those people
 * make on the Plugins page are kept here, in plugins.json. Each loads on its own: one that's broken
 * says so on its page, and the bot and the others carry on. With none on, laddu runs without them.
 *
 * On or off:
 * - A "workspace" plugin is on for everyone once an admin turns it on; each person can turn it off
 *   for themselves. Until someone decides, it's on if its environment variables are set, so bots
 *   from before plugins keep what they had.
 * - A "person" plugin is on for whoever turns it on.
 * - One an admin made for everyone is offered, not given: it can use people's keys and instructs
 *   their agent, so each person turns it on, and again after it changes.
 */
import { paths, type BotConfig } from "../config"
import { reservedKeyName } from "../agent/shared"
import { useRules } from "../agent/actions"
import { readJson, writeJsonPrivate } from "../files"
import type { Account, Person, PluginServer } from "./contract"
import {
	checkSetting,
	CUSTOM,
	parseCustom,
	parseManifest,
	PluginProblem,
	type Manifest,
	type Setting,
} from "./manifest"

export type Plugin = {
	manifest: Manifest
	from: "laddu" | "local" | "custom"
	/** Its folder; none for one made on the page. */
	dir?: string
	/** Who made it, and whether everyone can turn it on. */
	owner?: string
	everyone?: boolean
}
export type Broken = { id: string; from: "laddu" | "local"; problem: string }

type Custom = { manifest: Manifest; owner: string; everyone: boolean }
type State = {
	/** An admin's decisions. */
	workspace: Record<string, { on: boolean; by: string; at: string }>
	/** Workspace settings by name. The environment wins. */
	settings: Record<string, string>
	custom: Record<string, Custom>
	people: Record<
		string,
		{
			/** Their own choice; for one someone made, the version they agreed to. */
			on: Record<string, boolean | string>
			settings: Record<string, string>
		}
	>
}

const MAX_CUSTOM = 50
/** API resources and commands that are laddu's own. */
const RESERVED_API = new Set([
	"schedule",
	"slack",
	"appearance",
	"keys",
	"desktop",
	"share",
])

const builtIn = Bun.fileURLToPath(new URL("../../plugins", import.meta.url))
const runtime = Bun.fileURLToPath(new URL("../../runtime", import.meta.url))
const file = () => `${paths.dataDir}/plugins.json`
const personKey = ({ teamId, userId }: Person) => `${teamId}-${userId}`

const fresh = (): State => ({
	workspace: {},
	settings: {},
	custom: {},
	people: {},
})
let state = fresh()
let folders = new Map<string, Plugin>()
let broken: Broken[] = []
/** Their server.ts, running. */
const servers = new Map<string, { hooks: PluginServer<any>; settings: any }>()
/** Why one that should be running isn't. */
const problems = new Map<string, string>()

const say = (error: unknown) =>
	error instanceof PluginProblem
		? error.message
		: `It couldn’t start: ${error instanceof Error ? error.message : error}`

/** Checks what only the files around it can tell: its own exist, and its names are free. */
async function check(manifest: Manifest, dir: string, root: string) {
	for (const path of [
		...manifest.guides,
		...manifest.commands.map(command => command.file ?? command.name),
	]) {
		const full = Bun.fileURLToPath(new URL(path, `file://${dir}/`))
		if (!full.startsWith(`${root}/`))
			throw new PluginProblem(`${path} is outside the plugins folder.`)
		if (!(await Bun.file(full).exists()))
			throw new PluginProblem(`${path} is missing.`)
	}
	for (const { name } of manifest.commands)
		if (name === "bun" || (await Bun.file(`${runtime}/${name}`).exists()))
			throw new PluginProblem(`${name} is one of laddu’s own commands.`)
	for (const name of manifest.api) {
		if (RESERVED_API.has(name) || !/^[a-z][a-z0-9-]*$/.test(name))
			throw new PluginProblem(`It can’t answer /${name} on the bot API.`)
		const other = [...folders.values()].find(plugin =>
			plugin.manifest.api.includes(name),
		)
		if (other)
			throw new PluginProblem(
				`${other.manifest.name} already answers /${name}.`,
			)
	}
	if (manifest.api.length && !(await Bun.file(`${dir}/server.ts`).exists()))
		throw new PluginProblem("server.ts is missing.")
}

async function scan(root: string, from: "laddu" | "local") {
	const found = await Array.fromAsync(
		new Bun.Glob("*/plugin.json").scan({ cwd: root }),
	).catch(() => [])
	for (const path of found.sort()) {
		const id = path.split("/")[0]!
		const dir = `${root}/${id}`
		try {
			const manifest = parseManifest(
				await Bun.file(`${dir}/plugin.json`)
					.json()
					.catch(() => {
						throw new PluginProblem("plugin.json isn’t valid JSON.")
					}),
			)
			if (manifest.id !== id)
				throw new PluginProblem(
					`Its id (${manifest.id}) must be its folder’s name.`,
				)
			if (id.startsWith(CUSTOM) || folders.has(id))
				throw new PluginProblem(`The id ${id} is taken.`)
			await check(manifest, dir, root)
			folders.set(id, { manifest, from, dir })
		} catch (error) {
			broken.push({ id, from, problem: say(error) })
			console.warn(`[plugins] ${id} isn't loaded: ${say(error)}`)
		}
	}
}

/** Reads every plugin and starts the ones that are on. Again: stops them and starts over. */
export async function loadPlugins(
	config: Pick<BotConfig, "localDir">,
	{ dir = builtIn }: { dir?: string } = {},
): Promise<void> {
	for (const id of [...servers.keys()]) await stop(id)
	folders = new Map()
	broken = []
	problems.clear()
	state = { ...fresh(), ...(await readJson<Partial<State>>(file())) }
	await scan(dir, "laddu")
	await scan(`${config.localDir}/plugins.local`, "local")
	await Promise.all([...folders.keys()].map(refresh))
	const on = [...folders.keys()].filter(id => servers.has(id))
	console.log(
		`[plugins] ${folders.size} available, running: ${on.join(", ") || "none"}`,
	)
}

async function stop(id: string) {
	const running = servers.get(id)
	if (!running) return
	// Gone first, so nothing reaches it while it stops.
	servers.delete(id)
	try {
		await running.hooks.stop?.()
	} catch (error) {
		console.warn(`[plugins] ${id} didn't stop cleanly:`, error)
	}
}

const chains = new Map<string, Promise<unknown>>()
/** One after another per name, so an older change never lands on top of a newer one. */
function inTurn<T>(name: string, task: () => Promise<T>): Promise<T> {
	const run = (chains.get(name) ?? Promise.resolve())
		.catch(() => {})
		.then(task)
	chains.set(name, run)
	return run
}

/** Starts, restarts or stops its server.ts, to match whether it's on and how it's set up. */
const refresh = (id: string) =>
	inTurn(`server ${id}`, async () => {
		await stop(id)
		problems.delete(id)
		const plugin = folders.get(id)
		if (!plugin || !workspaceOn(plugin)) return
		if (missing(plugin).length) return
		const path = `${plugin.dir}/server.ts`
		if (!(await Bun.file(path).exists())) return
		try {
			const { default: create } = (await import(path)) as {
				default?: () => PluginServer
			}
			if (typeof create !== "function")
				throw new PluginProblem(
					"server.ts must export a function by default.",
				)
			const hooks = create()
			const settings = hooks.configure(values(plugin))
			for (const account of Object.keys(hooks.accounts ?? {}))
				if (accountPlugin(account))
					throw new PluginProblem(
						`Another plugin already has an account called ${account}.`,
					)
			servers.set(id, { hooks, settings })
		} catch (error) {
			problems.set(id, say(error))
			console.warn(`[plugins] ${id} isn't running:`, error)
		}
	})

/** Atomic, and in order: the file always holds the latest state. */
const save = () => inTurn("state", () => writeJsonPrivate(file(), state))

// ── Looking ───────────────────────────────────────────────────────────────────────────────────

export const find = (id: string): Plugin | undefined => {
	const folder = folders.get(id)
	if (folder) return folder
	const custom = Object.hasOwn(state.custom, id) && state.custom[id]
	return custom ? { ...custom, from: "custom" } : undefined
}

const theirs = (person: Person) => state.people[personKey(person)]

/** Every plugin this person could have. */
export const available = (person: Person): Plugin[] => [
	...folders.values(),
	...Object.keys(state.custom)
		.map(id => find(id)!)
		.filter(({ owner, everyone }) => everyone || owner === person.userId),
]

export const brokenPlugins = (): Broken[] => broken

/** Where a workspace setting comes from: the environment, else what an admin saved. */
export function valueOf(entry: Setting): {
	value: string
	from: "env" | "saved" | null
} {
	for (const name of [entry.name, ...(entry.aliases ?? [])]) {
		const value = Bun.env[name]?.trim()
		if (value) return { value, from: "env" }
	}
	const saved = !entry.hostOnly && state.settings[entry.name]
	return saved
		? { value: saved, from: "saved" }
		: { value: entry.default ?? "", from: null }
}

/** Its settings by name, for this person when one is given. */
export function values(
	{ manifest }: Plugin,
	person?: Person,
): Record<string, string> {
	const found: Record<string, string> = {}
	for (const entry of manifest.settings) {
		const value =
			entry.for === "workspace"
				? valueOf(entry).value
				: ((person && theirs(person)?.settings[entry.name]) ??
					entry.default)
		if (value) found[entry.name] = value
	}
	return found
}

/** What still has to be filled in: by an admin, or by this person. */
export function missing(plugin: Plugin, person?: Person): Setting[] {
	const has = values(plugin, person)
	return plugin.manifest.settings.filter(
		entry =>
			entry.required &&
			!has[entry.name] &&
			entry.for === (person ? "person" : "workspace"),
	)
}

/** Set up in the environment, as before there were plugins. */
const setUpInEnv = ({ manifest }: Plugin) => {
	const needed = manifest.settings.filter(
		entry => entry.for === "workspace" && entry.required,
	)
	return (
		needed.length > 0 &&
		needed.every(entry => valueOf(entry).from === "env")
	)
}

/** Whether the bot has it on at all. Always, for one people turn on themselves. */
export const workspaceOn = (plugin: Plugin): boolean =>
	plugin.manifest.scope === "person" ||
	(state.workspace[plugin.manifest.id]?.on ?? setUpInEnv(plugin))

/** What someone agrees to when they turn on a plugin another person wrote. */
const version = (manifest: Manifest) =>
	new Bun.CryptoHasher("sha256")
		.update(
			JSON.stringify([
				manifest.name,
				manifest.summary,
				manifest.instructions,
				manifest.mcp,
				manifest.keys,
			]),
		)
		.digest("hex")
		.slice(0, 16)

/** They turned it on, and whoever made it changed it since. */
export const changedSince = (plugin: Plugin, person: Person): boolean => {
	const agreed = theirs(person)?.on[plugin.manifest.id]
	return (
		plugin.from === "custom" &&
		typeof agreed === "string" &&
		agreed !== version(plugin.manifest)
	)
}

export function isOn(id: string, person: Person): boolean {
	const plugin = find(id)
	if (!plugin) return false
	const own = theirs(person)?.on[id]
	if (plugin.from === "custom")
		return (
			(plugin.owner === person.userId || !!plugin.everyone) &&
			own === version(plugin.manifest)
		)
	if (plugin.manifest.scope === "workspace")
		return workspaceOn(plugin) && own !== false
	return own === true
}

/** Why it can't be used although it's on; null when it can. */
export function problemOf(plugin: Plugin): string | null {
	const { id } = plugin.manifest
	if (problems.has(id)) return problems.get(id)!
	const unset = missing(plugin)
	return unset.length
		? `It still needs ${unset.map(entry => entry.label).join(" and ")}.`
		: null
}

/** What this person's agent gets: on, set up and working. */
export const pluginsFor = (person: Person): Plugin[] =>
	available(person).filter(
		plugin =>
			isOn(plugin.manifest.id, person) &&
			!problemOf(plugin) &&
			!missing(plugin, person).length,
	)

// ── For the rest of the bot ───────────────────────────────────────────────────────────────────

/** The plugin answering this bot API resource, whether or not it's on. */
export const apiPlugin = (resource: string): Plugin | undefined =>
	[...folders.values()].find(plugin => plugin.manifest.api.includes(resource))

export const serverOf = (id: string) => servers.get(id)

const rulesFor = (resource: string) => {
	const plugin = apiPlugin(resource)
	return plugin && servers.get(plugin.manifest.id)?.hooks.rules?.[resource]
}
useRules(rulesFor)
export const readsBody = (resource: string, action = "") =>
	rulesFor(resource)?.readsBody?.includes(action) ?? false

function accountPlugin(account: string): string | undefined {
	for (const [id, { hooks }] of servers)
		if (hooks.accounts && Object.hasOwn(hooks.accounts, account)) return id
}

type FoundAccount = Account<any> & { id: string; plugin: string; settings: any }

/** The sign-ins of the plugins this person has on. */
export const accountsFor = (person: Person): FoundAccount[] =>
	pluginsFor(person).flatMap(({ manifest }) => {
		const running = servers.get(manifest.id)
		return Object.entries(running?.hooks.accounts ?? {}).map(
			([id, account]) => ({
				...account,
				id,
				plugin: manifest.id,
				settings: running!.settings,
			}),
		)
	})

/** Those with how they stand. One that fails to answer doesn't hide the others. */
export const accountStates = (
	person: Person,
	which: (account: FoundAccount) => boolean = () => true,
) =>
	Promise.all(
		accountsFor(person)
			.filter(which)
			.map(async account => ({
				account,
				...(await account
					.status({ person, settings: account.settings })
					.catch((error: unknown) => {
						console.warn(
							`[plugins] ${account.plugin}: couldn't check ${account.id}:`,
							error,
						)
						return {
							connected: null,
							note: "Couldn’t check just now",
						}
					})),
			})),
	)

/** "Checking Outlook" for `ms mail list`; null for commands no plugin has. */
export function commandDoing(program: string, area = ""): string | null {
	for (const { manifest } of folders.values())
		for (const command of manifest.commands)
			if (command.name === program && command.doing)
				return (
					(Object.hasOwn(command.doing, area)
						? command.doing[area]
						: command.doing[""]) ?? null
				)
	return null
}

// ── Changing ──────────────────────────────────────────────────────────────────────────────────

const mustFind = (id: string, person: Person) => {
	const plugin = available(person).find(({ manifest }) => manifest.id === id)
	if (!plugin) throw new PluginProblem("That plugin isn’t there any more.")
	return plugin
}
const own = (person: Person) =>
	(state.people[personKey(person)] ??= { on: {}, settings: {} })

/** For everyone: an admin's decision, for a plugin with scope "workspace". */
export async function turnOnForAll(
	person: Person,
	id: string,
	on: boolean,
): Promise<void> {
	const plugin = mustFind(id, person)
	if (plugin.manifest.scope !== "workspace")
		throw new PluginProblem("People turn this one on for themselves.")
	const unset = missing(plugin)
	if (on && unset.length)
		throw new PluginProblem(
			unset.some(entry => entry.hostOnly)
				? `Whoever runs the bot has to set ${unset.map(entry => entry.name).join(" and ")} first.`
				: `Fill in ${unset.map(entry => entry.label).join(" and ")} first.`,
		)
	state.workspace[id] = {
		on,
		by: person.userId,
		at: new Date().toISOString(),
	}
	await save()
	await refresh(id)
	console.log(
		`[plugins] ${personKey(person)} turned ${id} ${on ? "on" : "off"} for everyone`,
	)
}

/** For themselves. */
export async function turnOn(
	person: Person,
	id: string,
	on: boolean,
): Promise<void> {
	const plugin = mustFind(id, person)
	const { on: chosen } = own(person)
	if (on) {
		if (!workspaceOn(plugin))
			throw new PluginProblem("An admin has to turn it on first.")
		const unset = missing(plugin, person)
		if (unset.length)
			throw new PluginProblem(
				`Fill in ${unset.map(entry => entry.label).join(" and ")} first.`,
			)
	}
	if (on)
		chosen[id] = plugin.from === "custom" ? version(plugin.manifest) : true
	// Remembered for one that's on by itself; otherwise the same as never having chosen.
	else if (plugin.manifest.scope === "workspace") chosen[id] = false
	else delete chosen[id]
	await save()
}

/** Saves settings by name; an empty one goes back to its default. */
export async function configure(
	person: Person,
	id: string,
	reach: "workspace" | "person",
	given: Record<string, string>,
): Promise<void> {
	const plugin = mustFind(id, person)
	const target = reach === "workspace" ? state.settings : own(person).settings
	const next = new Map<string, string>()
	for (const [name, value] of Object.entries(given)) {
		const entry = plugin.manifest.settings.find(
			entry => entry.name === name && entry.for === reach,
		)
		if (!entry) throw new PluginProblem(`It has no setting called ${name}.`)
		if (reach === "workspace") {
			if (entry.hostOnly)
				throw new PluginProblem(
					`${entry.label} is set by whoever runs the bot, in .env.`,
				)
			if (valueOf(entry).from === "env")
				throw new PluginProblem(
					`${entry.label} is set in the bot’s .env, so change it there.`,
				)
		}
		next.set(name, checkSetting(entry, value))
	}
	// Only once all of them are fine.
	for (const [name, value] of next)
		if (value) target[name] = value
		else delete target[name]
	await save()
	if (reach === "person") return
	// Another plugin can share the setting (one Microsoft app serves two).
	for (const other of folders.values())
		if (other.manifest.settings.some(entry => next.has(entry.name)))
			await refresh(other.manifest.id)
}

/** Adds a plugin someone made, or changes theirs. It's on for them; for others, only if they agree. */
export async function saveCustom(
	person: Person,
	manifest: unknown,
	{ everyone, was }: { everyone: boolean; was?: string },
): Promise<string> {
	const before = was === undefined ? undefined : state.custom[was]
	if (was !== undefined && before?.owner !== person.userId)
		throw new PluginProblem("Only whoever made it can change it.")
	const name = (manifest as { name?: unknown } | null)?.name
	const slug =
		String(name ?? "")
			.normalize("NFKD")
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, "-")
			.replace(/^-+|-+$/g, "")
			.slice(0, 32) || "plugin"
	let id = was ?? CUSTOM + slug
	for (let n = 2; was === undefined && state.custom[id]; n++)
		id = `${CUSTOM}${slug}-${n}`
	const parsed = parseCustom(manifest, id)
	const reserved = parsed.keys.find(key => reservedKeyName(key.name))
	if (reserved)
		throw new PluginProblem(
			`${reserved.name} is a name the computer itself uses. Pick another.`,
		)
	if (
		was === undefined &&
		Object.values(state.custom).filter(
			custom => custom.owner === person.userId,
		).length >= MAX_CUSTOM
	)
		throw new PluginProblem(
			`You have ${MAX_CUSTOM} plugins already. Remove one first.`,
		)
	const wasOn = was === undefined || isOn(was, person)
	state.custom[id] = { manifest: parsed, owner: person.userId, everyone }
	if (wasOn) own(person).on[id] = version(parsed)
	await save()
	return id
}

/** Gone for everyone who has it. By whoever made it, or an admin when it's offered to everyone. */
export async function removeCustom(
	person: Person,
	id: string,
	admin: boolean,
): Promise<void> {
	const plugin = mustFind(id, person)
	if (plugin.from !== "custom")
		throw new PluginProblem("It comes with laddu; turn it off instead.")
	if (plugin.owner !== person.userId && !(admin && plugin.everyone))
		throw new PluginProblem("Only whoever made it can remove it.")
	delete state.custom[id]
	for (const other of Object.values(state.people)) delete other.on[id]
	await save()
}
