/**
 * Plugins' settings in an instance's .env, asked for as their plugin.json says. The Plugins page of
 * the web app sets most of them too; the ones that reach into this machine are only set here.
 */
import type { Env } from "./env"
import { botRoot } from "./paths"
import { ask, dim, say } from "./terminal"

type Setting = {
	name: string
	label: string
	about?: string
	for: "workspace" | "person"
	required?: boolean
	default?: string
	pattern?: string
	invalid?: string
	aliases?: string[]
}
export type Plugin = {
	id: string
	name: string
	setup?: string[]
	docs?: string
	settings?: Setting[]
}

const forBot = ({ settings = [] }: Plugin) =>
	settings.filter(entry => entry.for === "workspace")

/** What the bot reads: its name, or an older one. */
const current = ({ name, aliases = [] }: Setting, env: Env) =>
	[name, ...aliases].map(key => env[key]).find(Boolean)

/** The bot's plugins that have something to set for everyone, by name. */
export async function configurablePlugins(
	dir = `${botRoot}/plugins`,
): Promise<Plugin[]> {
	const paths = await Array.fromAsync(
		new Bun.Glob("*/plugin.json").scan({ cwd: dir }),
	)
	const plugins = await Promise.all(
		paths.map(path => Bun.file(`${dir}/${path}`).json() as Promise<Plugin>),
	)
	return plugins
		.filter(plugin => forBot(plugin).length)
		.sort((a, b) => a.name.localeCompare(b.name))
}

export const isSetUp = (plugin: Plugin, env: Env) =>
	forBot(plugin).every(entry => !entry.required || !!current(entry, env))

const isOff = (value: string) => !value || value.toLowerCase() === "off"

/** Why a value can't be, or undefined. */
export const problemWith = (entry: Setting, value: string) =>
	value && entry.pattern && !new RegExp(entry.pattern).test(value)
		? (entry.invalid ?? `${entry.label} doesn't look right.`)
		: undefined

/** What to write for these answers: empty and default ones are left out, and older names go. */
export function changesFor(
	plugin: Plugin,
	answers: Record<string, string>,
): Record<string, string | null> {
	const changes: Record<string, string | null> = {}
	for (const entry of forBot(plugin)) {
		const value = answers[entry.name]?.trim() ?? ""
		changes[entry.name] = value && value !== entry.default ? value : null
		for (const name of entry.aliases ?? []) changes[name] = null
	}
	return changes
}

/** Asks for each setting. "off" at a required one turns the plugin off; the rest stay for later. */
export async function askSettings(
	plugin: Plugin,
	env: Env,
): Promise<Record<string, string | null>> {
	for (const [index, line] of (plugin.setup ?? []).entries())
		say(dim(`  ${index + 1}. ${line}`))
	if (plugin.docs) say(dim(`  ${plugin.docs}`))
	const answers: Record<string, string> = {}
	for (const entry of forBot(plugin)) {
		if (entry.about) say("", dim(`  ${entry.about}`))
		const value = await ask(
			`${entry.label}${entry.required ? ' ("off" turns the plugin off)' : ""}`,
			{
				default: current(entry, env) ?? entry.default,
				check: value =>
					entry.required && isOff(value)
						? undefined
						: problemWith(entry, value),
			},
		)
		if (entry.required && isOff(value))
			return changesFor({ ...plugin, settings: [entry] }, {})
		answers[entry.name] = value
	}
	return changesFor(plugin, answers)
}
