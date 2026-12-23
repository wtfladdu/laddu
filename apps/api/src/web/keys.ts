/**
 * The web app's Keys page, like a shared vault: the person's own keys, and ones shared with them.
 * A value is sent only when they ask to see it, to them alone, and is never logged.
 */
import { keyPath, personDir } from "../agent/shared"
import { forgetOpenCode, OPENCODE_KEY } from "../agent/opencode"
import { runTool } from "../agent/tools"
import {
	activeFor,
	choose,
	eligible,
	personKey,
	personState,
	placesOf,
	saveShares,
	scopeLabel,
	type SharedItem,
	shares,
	subscriptionFor,
} from "../shares"
import { KEY_NAME, saveKey } from "../slack/keys"
import {
	changeKeyShares,
	keyShares,
	mayUse,
	membership,
	syncPerson,
	targetOf,
	unpublish,
} from "../slack/shares"
import { reservedKeyName } from "../agent/shared"
import { answering, type Deps, namesOf, Problem, strings } from "./api"
import { logoFinder, moveLogo, setLogo } from "../logos"
import { serviceIcon, siteHost } from "./icons"
import { pictureOf, siteOf } from "./logos"
import type { Person } from "./sessions"

const MAX_VALUE = 16 * 1024
const MAX_NOTE = 200

async function connections({ config }: Deps, person: Person) {
	return JSON.parse(
		await runTool(config, person, ["connections", "json"]),
	) as {
		keys: { name: string; note: string; site?: string }[]
		mcp?: { name: string; keys: string[] }[]
	}
}

/** Who has a key, over all its shares, for the Share dialog to start from. */
const audienceOf = (items: SharedItem[], nameOf: (id: string) => string) => ({
	to: [
		...new Map(
			items
				.flatMap(item => placesOf(item.scope))
				.map(place => [
					targetOf(place),
					{
						id: targetOf(place),
						is: place.type,
						name:
							place.type === "everyone"
								? "Everyone"
								: place.type === "person"
									? nameOf(place.userId)
									: place.name,
					},
				]),
		).values(),
	],
	except: [
		...new Set(
			items.flatMap(({ scope }) =>
				scope.type === "audience" ? scope.except : [],
			),
		),
	].map(id => ({ id, name: nameOf(id) })),
})

async function overview(deps: Deps, person: Person) {
	const store = await shares()
	const [own, isMember, nameOf, logo] = await Promise.all([
		connections(deps, person).then(found => found.keys),
		membership(deps.client, store, person),
		namesOf(deps, person),
		logoFinder(),
	])
	const state = store.people[personKey(person)]
	const mine = new Set(own.map(key => key.name))
	const keys = store.items.filter(item => item.kind === "key")
	return {
		own: own.map(({ name, note, site }) => ({
			name,
			note,
			site: site ?? "",
			picture: logo({ kind: "key", person, name }).picture,
			shares: keys
				.filter(
					item =>
						item.name === name &&
						item.teamId === person.teamId &&
						item.publisher === person.userId,
				)
				.map(item => ({
					id: item.id,
					to: scopeLabel(item.scope, nameOf),
				})),
			...audienceOf(keyShares(store, person, name), nameOf),
		})),
		shared: keys
			.filter(item => eligible(item, person, isMember))
			.map(item => ({
				id: item.id,
				name: item.name,
				note: item.note,
				from: nameOf(item.publisher),
				picture: logo({
					kind: "key",
					person: { teamId: item.teamId, userId: item.publisher },
					name: item.name,
				}).picture,
				where:
					item.scope.type === "channel" ? `#${item.scope.name}` : "",
				removed: subscriptionFor(state, item)?.mode !== "auto",
				// Theirs is the one commands use, except in the channel this was shared in.
				own: mine.has(item.name),
			})),
	}
}

async function sharedKey({ client, config }: Deps, person: Person, id: string) {
	const store = await shares()
	const item = store.items.find(
		entry => entry.id === id && entry.kind === "key",
	)
	if (
		!item ||
		item.publisher === person.userId ||
		!(await mayUse(client, item, person, config))
	)
		throw new Problem("This key isn’t shared with you any more.", 404)
	return { store, item }
}

async function reveal(
	deps: Deps,
	person: Person,
	input: Record<string, unknown>,
) {
	if (typeof input.id === "string") {
		const { store, item } = await sharedKey(deps, person, input.id)
		await syncPerson(deps.client, person)
		const active = activeFor(store, person, () => true, "key").find(
			entry => entry.item.id === item.id,
		)
		const file =
			active &&
			Bun.file(
				`${personDir(person.teamId, person.userId)}/keys/${keyPath(item, active.version)}`,
			)
		if (!file || !(await file.exists()))
			throw new Problem("Add this key first.", 404)
		return { value: await file.text() }
	}
	const name = String(input.name ?? "")
	if (!KEY_NAME.test(name)) throw new Problem("No such key.", 404)
	return {
		value: await runTool(deps.config, person, [
			"connections",
			"key",
			"export",
			name,
		]).catch(() => {
			throw new Problem("No such key.", 404)
		}),
	}
}

/** Adds a key, or changes the one called `was`: only what's given, so its value can stay unsaid. */
async function save(
	deps: Deps,
	person: Person,
	input: Record<string, unknown>,
) {
	const text = (key: string) =>
		typeof input[key] === "string" ? (input[key] as string).trim() : ""
	const name = text("name")
	const was = text("was")
	const typed = text("value")
	if (!KEY_NAME.test(name))
		throw new Problem(
			"Name it with capitals, digits and _, such as GITHUB_TOKEN.",
		)
	if (reservedKeyName(name))
		throw new Problem(
			`${name} is a name the computer itself uses. Pick another.`,
		)
	if (!was && !typed) throw new Problem("Paste the key.")
	if (new TextEncoder().encode(typed).length > MAX_VALUE)
		throw new Problem("That’s too long for a key.")
	const site = siteOf(input)
	const picture = await pictureOf(input)
	const { keys, mcp = [] } = await connections(deps, person)
	const existing = keys.find(key => key.name === was)
	if (was && !existing) throw new Problem("This key was removed.", 409)
	if (name !== was && keys.some(key => key.name === name))
		throw new Problem(`You already have ${name}. Edit that one instead.`)
	if (was && name !== was) {
		// Whoever has it, and what's connected with it, know it by its name.
		const shared = (await shares()).items.some(
			item =>
				item.kind === "key" &&
				item.name === was &&
				item.teamId === person.teamId &&
				item.publisher === person.userId,
		)
		if (shared)
			throw new Problem(
				"People you share this with use it by its name. Stop sharing it before you rename it.",
			)
		const using = mcp.filter(server => server.keys.includes(was))
		if (using.length)
			throw new Problem(
				`${using.map(server => server.name).join(", ")} uses it by its name, so it can’t be renamed.`,
			)
	}
	const value =
		typed || (await reveal(deps, person, { name: was })).value.trim()
	await saveKey(
		deps.config,
		person,
		name,
		(typeof input.note === "string"
			? text("note")
			: (existing?.note ?? "")
		).slice(0, MAX_NOTE),
		value,
		site ?? existing?.site,
	)
	const named = (name: string) => ({ kind: "key" as const, person, name })
	// Only once the new one is there.
	if (was && was !== name) {
		await moveLogo(named(was), named(name))
		await remove(deps, person, { name: was })
	}
	if (picture !== undefined) await setLogo(named(name), { picture })
}

async function remove(
	deps: Deps,
	person: Person,
	input: Record<string, unknown>,
) {
	const name = String(input.name ?? "")
	if (!KEY_NAME.test(name)) throw new Problem("No such key.", 404)
	for (const item of keyShares(await shares(), person, name))
		await unpublish(deps.client, item)
	await runTool(deps.config, person, ["connections", "key", "remove", name])
	await setLogo({ kind: "key", person, name }, { picture: null })
	if (name === OPENCODE_KEY) forgetOpenCode(person)
}

/** Answers the app's /api/keys requests; null for anything else. */
export const keysApi = answering("keys", {
	get: {
		"": overview,
		icon: (_, __, query) =>
			serviceIcon(
				String(query.get("name") ?? ""),
				siteHost(query.get("site") ?? ""),
			),
	},
	post: {
		reveal,
		save,
		remove,
		/** Who has it from now on. Without `agreed`, only who that would be. */
		async share(deps, person, input) {
			const name = String(input.name ?? "")
			if (!KEY_NAME.test(name)) throw new Problem("No such key.", 404)
			const [found, nameOf] = await Promise.all([
				changeKeyShares(
					deps.client,
					deps.config,
					person,
					{
						name,
						to: strings(input.to),
						except: strings(input.except),
						note: String(input.note ?? ""),
					},
					Array.isArray(input.agreed)
						? strings(input.agreed)
						: undefined,
				),
				namesOf(deps, person),
			])
			return {
				done: found.done,
				ids: found.people,
				people: found.people.map(nameOf).sort(),
				lost: found.lost.map(nameOf).sort(),
			}
		},
		async choose(deps, person, input) {
			const { store, item } = await sharedKey(
				deps,
				person,
				String(input.id ?? ""),
			)
			const add = input.add === true
			if (add && item.scope.type === "everyone")
				personState(store, person).everyoneOff = false
			choose(store, person, item, add ? "auto" : "off")
			if (!(await saveShares()))
				throw new Error("couldn't save the choice")
			await syncPerson(deps.client, person)
		},
	},
})
