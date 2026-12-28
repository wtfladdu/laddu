/**
 * The web app's Plugins page: what there is, what's on for this person and for everyone, how each is
 * set up, and the ones people make. Admins (ADMIN_SLACK_USER_IDS) decide for everyone.
 */
import {
	accountStates,
	available,
	brokenPlugins,
	changedSince,
	configure,
	find,
	isOn,
	missing,
	problemOf,
	removeCustom,
	saveCustom,
	turnOn,
	turnOnForAll,
	valueOf,
	values,
	workspaceOn,
	type Plugin,
} from "../plugins/registry"
import { keysOf, PluginProblem, type McpServer } from "../plugins/manifest"
import { answering, type Deps, namesOf, Problem } from "./api"
import type { Person } from "./sessions"

const isAdmin = ({ config }: Deps, person: Person) =>
	config.adminUserIds.has(person.userId)

const targetOf = (server: McpServer) =>
	"url" in server
		? server.url
		: server.command
				.join(" ")
				.replace(/^\/opt\/laddu\/shared\/plugins\/bin\//, "")

/** What it tells the agent. */
const guidesOf = async ({ manifest, dir }: Plugin) =>
	manifest.instructions ??
	(
		await Promise.all(
			manifest.guides.map(path =>
				Bun.file(
					Bun.fileURLToPath(new URL(path, `file://${dir}/`)),
				).text(),
			),
		)
	).join("\n\n")

async function overview(deps: Deps, person: Person) {
	const admin = isAdmin(deps, person)
	const [states, nameOf] = await Promise.all([
		accountStates(person),
		namesOf(deps, person),
	])
	return {
		admin,
		/** Only for who can fix them. */
		broken: admin ? brokenPlugins() : [],
		plugins: await Promise.all(
			available(person).map(async plugin => {
				const { manifest, from, owner } = plugin
				const { id } = manifest
				const mine = owner === person.userId
				const set = values(plugin, person)
				const problem = problemOf(plugin)
				return {
					id,
					name: manifest.name,
					summary: manifest.summary,
					about: manifest.about ?? "",
					category: manifest.category,
					site: manifest.site ?? "",
					docs: manifest.docs ?? "",
					icon:
						!!plugin.dir &&
						(await Bun.file(`${plugin.dir}/icon.svg`).exists()),
					from,
					scope: manifest.scope,
					mine,
					by: owner && !mine ? nameOf(owner) : "",
					everyone: !!plugin.everyone,
					on: isOn(id, person),
					/** It's on for the bot: what an admin turned on, or anything people turn on themselves. */
					forAll: workspaceOn(plugin),
					changed: changedSince(plugin, person),
					problem: workspaceOn(plugin) ? problem : null,
					needs: [...missing(plugin), ...missing(plugin, person)].map(
						entry => entry.name,
					),
					settings: manifest.settings
						.filter(entry => entry.for === "person" || admin)
						.map(entry => {
							const shared = entry.for === "workspace"
							const { value, from } = shared
								? valueOf(entry)
								: {
										value: set[entry.name] ?? "",
										from: null,
									}
							return {
								name: entry.name,
								label: entry.label,
								about: entry.about ?? "",
								for: entry.for,
								required: !!entry.required,
								pattern: entry.pattern ?? "",
								invalid: entry.invalid ?? "",
								placeholder: entry.default ?? "",
								value: value === entry.default ? "" : value,
								/** Why it can't be changed here. */
								fixed: !shared
									? ""
									: from === "env"
										? "Set in the bot’s .env"
										: entry.hostOnly
											? "Set by whoever runs the bot, in .env"
											: "",
							}
						}),
					keys: manifest.keys,
					commands: manifest.commands.map(({ name, about }) => ({
						name,
						about,
					})),
					servers: manifest.mcp.map(server => ({
						name: server.name,
						target: targetOf(server),
						keys: keysOf(server),
					})),
					setup: manifest.setup,
					instructions: await guidesOf(plugin),
					accounts: states
						.filter(({ account }) => account.plugin === id)
						.map(({ account, connected, note }) => ({
							id: account.id,
							name: account.name,
							about: account.about,
							connected,
							note: note ?? "",
							canConnect: !!account.connect,
							warning: account.warning ?? "",
						})),
					/** To edit it, or copy it for someone else. */
					manifest: from === "custom" && mine ? manifest : null,
				}
			}),
		),
	}
}

/** What's wrong is written for people; anything else stays vague. */
const said = async <T>(task: Promise<T>): Promise<T> => {
	try {
		return await task
	} catch (error) {
		throw error instanceof PluginProblem
			? new Problem(error.message)
			: error
	}
}
const idOf = (input: Record<string, unknown>) => String(input.id ?? "")
const adminOnly = (deps: Deps, person: Person) => {
	if (!isAdmin(deps, person))
		throw new Problem("Only an admin can change this for everyone.", 403)
}

/** Answers the app's /api/plugins requests; null for anything else. */
export const pluginsApi = answering("plugins", {
	get: {
		"": overview,
		async icon(_, __, query) {
			const plugin = find(query.get("id") ?? "")
			const icon = plugin?.dir && Bun.file(`${plugin.dir}/icon.svg`)
			if (!icon || !(await icon.exists()))
				throw new Problem("No icon.", 404)
			return new Response(icon, {
				headers: {
					"content-type": "image/svg+xml",
					"cache-control": "private, max-age=86400",
					// Only ever a picture, even when opened on its own.
					"content-security-policy":
						"default-src 'none'; style-src 'unsafe-inline'; sandbox",
				},
			})
		},
	},
	post: {
		/** For themselves. */
		async turn(_, person, input) {
			await said(turnOn(person, idOf(input), input.on === true))
		},
		/** For everyone. */
		async install(deps, person, input) {
			adminOnly(deps, person)
			await said(turnOnForAll(person, idOf(input), input.on === true))
		},
		async configure(deps, person, input) {
			const reach = input.for === "workspace" ? "workspace" : "person"
			if (reach === "workspace") adminOnly(deps, person)
			const given = input.values
			if (
				typeof given !== "object" ||
				given === null ||
				Object.values(given).some(value => typeof value !== "string")
			)
				throw new Problem("Something was missing.")
			await said(
				configure(
					person,
					idOf(input),
					reach,
					given as Record<string, string>,
				),
			)
		},
		async save(deps, person, input) {
			const everyone = input.everyone === true
			if (everyone) adminOnly(deps, person)
			const id = await said(
				saveCustom(person, input.manifest, {
					everyone,
					...(typeof input.was === "string"
						? { was: input.was }
						: {}),
				}),
			)
			return { id }
		},
		async remove(deps, person, input) {
			await said(removeCustom(person, idOf(input), isAdmin(deps, person)))
		},
	},
})
