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
	saveShares,
	scopeLabel,
	shares,
	subscriptionFor,
} from "../shares"
import { KEY_NAME, saveKey } from "../slack/keys"
import { mayUse, membership, syncPerson } from "../slack/shares"
import { reservedKeyName } from "../agent/shared"
import { answering, type Deps, namesOf, Problem } from "./api"
import { serviceIcon, siteHost } from "./icons"
import type { Person } from "./sessions"

const MAX_VALUE = 16 * 1024
const MAX_NOTE = 200

async function ownKeys({ config }: Deps, person: Person) {
	return (
		JSON.parse(await runTool(config, person, ["connections", "json"])) as {
			keys: { name: string; note: string; site?: string }[]
		}
	).keys
}

async function overview(deps: Deps, person: Person) {
	const store = await shares()
	const [own, isMember, nameOf] = await Promise.all([
		ownKeys(deps, person),
		membership(deps.client, store, person),
		namesOf(deps, person),
	])
	const state = store.people[personKey(person)]
	const mine = new Set(own.map(key => key.name))
	const keys = store.items.filter(item => item.kind === "key")
	return {
		own: own.map(({ name, note, site }) => ({
			name,
			note,
			site: site ?? "",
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
		})),
		shared: keys
			.filter(item => eligible(item, person, isMember))
			.map(item => ({
				id: item.id,
				name: item.name,
				note: item.note,
				from: nameOf(item.publisher),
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

function siteOf(input: Record<string, unknown>): string {
	const typed = typeof input.site === "string" ? input.site.trim() : ""
	const site = typed && siteHost(typed)
	if (site === null)
		throw new Problem("Give the website as something like linear.app.")
	return site
}

async function save(
	deps: Deps,
	person: Person,
	input: Record<string, unknown>,
) {
	const text = (key: string) =>
		typeof input[key] === "string" ? (input[key] as string).trim() : ""
	const name = text("name")
	const value = text("value")
	if (!KEY_NAME.test(name))
		throw new Problem(
			"Name it with capitals, digits and _, such as GITHUB_TOKEN.",
		)
	if (reservedKeyName(name))
		throw new Problem(
			`${name} is a name the computer itself uses. Pick another.`,
		)
	if (!value) throw new Problem("Paste the key.")
	if (new TextEncoder().encode(value).length > MAX_VALUE)
		throw new Problem("That’s too long for a key.")
	const site = siteOf(input)
	const existing = (await ownKeys(deps, person)).find(
		key => key.name === name,
	)
	if (existing && input.replace !== true)
		throw new Problem(`You already have ${name}. Replace that one instead.`)
	await saveKey(
		deps.config,
		person,
		name,
		(text("note") || existing?.note || "").slice(0, MAX_NOTE),
		value,
		site,
	)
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
		/** Changes only what it's for. Everyone it's shared with keeps the note it was shared with. */
		async describe(deps, person, input) {
			const name = String(input.name ?? "")
			const { value } = await reveal(deps, person, { name })
			const note = typeof input.note === "string" ? input.note.trim() : ""
			await saveKey(
				deps.config,
				person,
				name,
				note.slice(0, MAX_NOTE),
				value,
				siteOf(input),
			)
		},
		async remove(deps, person, input) {
			const name = String(input.name ?? "")
			if (!KEY_NAME.test(name)) throw new Problem("No such key.", 404)
			await runTool(deps.config, person, [
				"connections",
				"key",
				"remove",
				name,
			])
			if (name === OPENCODE_KEY) forgetOpenCode(person)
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
