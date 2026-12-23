/**
 * The web app's Skills page: the person's own skills, what others shared with them, and what they
 * share. Everything runs as the signed-in person the gateway passes in; which share a request is
 * about is checked against them again here, live, like a click in Slack.
 */
import {
	dropStaged,
	type ExportedFile,
	sharedFiles,
	validSkillName,
} from "../agent/shared"
import { runTool } from "../agent/tools"
import {
	activeFor,
	choose,
	eligible,
	type PendingShare,
	personKey,
	personState,
	resolveNames,
	saveShares,
	scopeLabel,
	type SharedItem,
	shares,
	subscriptionFor,
} from "../shares"
import { logoFinder, moveLogo, setLogo } from "../logos"
import { object } from "../slack/api"
import { skillText, splitSkill } from "../slack/home"
import { people } from "../slack/messaging"
import {
	approve,
	AudienceChanged,
	changeGroup,
	draftShare,
	isAdmin,
	mayUse,
	membership,
	resolveScope,
	sharesOf,
	ShareError,
	syncPerson,
	unpublish,
} from "../slack/shares"
import { type Deps, failed, json, namesOf, Problem, strings } from "./api"
import { audienceOf, changeAudience } from "./audience"
import { diffLines, type Line } from "./diff"
import type { Person } from "./sessions"

const MAX_TEXT = 200_000
const DRAFT_MS = 10 * 60_000
/** Shares being confirmed on the page. In memory: a restart just means pressing Share again. */
const drafts = new Map<string, PendingShare>()

/** The description in a SKILL.md, on one line. */
function describe(text: string): string {
	const { front } = splitSkill(text)
	const at = front.findIndex(line => line.startsWith("description:"))
	if (at < 0) return ""
	const first = front[at]!.slice("description:".length).trim()
	const rest: string[] = []
	for (const line of front.slice(at + 1)) {
		if (!/^\s/.test(line)) break
		rest.push(line.trim())
	}
	const whole = [/^[>|]-?$/.test(first) ? "" : first, ...rest]
		.join(" ")
		.trim()
	if (whole.startsWith('"'))
		try {
			return String(JSON.parse(whole))
		} catch {}
	return whole.replace(/^(["'])(.*)\1$/, "$2")
}

const bytesOf = (file: ExportedFile) => Uint8Array.fromBase64(file.data)

/** A file's text, or null when it isn't text or is too long to show. */
function textOf(file: ExportedFile): string | null {
	const bytes = bytesOf(file)
	if (bytes.length > MAX_TEXT || bytes.includes(0)) return null
	try {
		return new TextDecoder("utf-8", { fatal: true }).decode(bytes)
	} catch {
		return null
	}
}

type ShownFile = {
	path: string
	is: "same" | "added" | "changed" | "removed"
	/** It can be run, which is worth knowing before adding it. */
	script: boolean
	/** Null: not text, or too long to show. */
	lines: Line[] | null
}

const isScript = (file: ExportedFile) =>
	!!file.executable ||
	/\.(py|sh|bash|js|mjs|cjs|ts|rb|pl|php|ps1)$/i.test(file.path)

/** SKILL.md first, then whatever changed, then the rest. */
function show(before: ExportedFile[] | null, after: ExportedFile[]) {
	const old = new Map((before ?? []).map(file => [file.path, file]))
	const now = new Map(after.map(file => [file.path, file]))
	const files = [...new Set([...now.keys(), ...old.keys()])].map(
		(path): ShownFile => {
			const a = old.get(path)
			const b = now.get(path)
			const file = (b ?? a)!
			const is = !before
				? "same"
				: !a
					? "added"
					: !b
						? "removed"
						: a.data === b.data && !!a.executable === !!b.executable
							? "same"
							: "changed"
			const was = a && textOf(a)
			const text = b && textOf(b)
			const lines =
				is === "changed"
					? typeof was === "string" && typeof text === "string"
						? diffLines(was, text)
						: null
					: (textOf(file)
							?.split("\n")
							.map(text => ({ is, text }) as Line) ?? null)
			return { path, is, script: isScript(file), lines }
		},
	)
	const rank = (file: ShownFile) =>
		file.path === "SKILL.md" ? 0 : file.is === "same" ? 2 : 1
	return files.sort((a, b) => rank(a) - rank(b))
}

async function ownSkills({ config }: Deps, person: Person) {
	return JSON.parse(await runTool(config, person, ["skills", "json"])) as {
		name: string
		description: string
		linked: boolean
	}[]
}

const versionOf = (
	store: Awaited<ReturnType<typeof shares>>,
	person: Person,
	item: SharedItem,
) => {
	const sub = subscriptionFor(store.people[personKey(person)], item)
	return sub && sub.mode !== "off"
		? sub.mode === "auto"
			? item.version
			: sub.version
		: null
}

async function overview(deps: Deps, person: Person) {
	const store = await shares()
	const [own, isMember, nameOf, logo] = await Promise.all([
		ownSkills(deps, person),
		membership(deps.client, store, person),
		namesOf(deps, person),
		logoFinder(),
	])
	const state = store.people[personKey(person)]
	const active = activeFor(store, person, isMember, "skill")
	const { used } = resolveNames(
		active,
		own.map(skill => skill.name),
	)
	const inUse = new Set(used.map(entry => entry.item.id))
	const shared = await Promise.all(
		store.items
			.filter(
				item =>
					item.kind === "skill" &&
					eligible(item, person, isMember) &&
					(!item.stopped || versionOf(store, person, item) !== null),
			)
			.map(async item => {
				const have = versionOf(store, person, item)
				const files = await sharedFiles(item.id, have ?? item.version)
				const main = files.find(file => file.path === "SKILL.md")
				return {
					id: item.id,
					name: item.name,
					description: main ? describe(textOf(main) ?? "") : "",
					note: item.note,
					from: nameOf(item.publisher),
					where:
						item.scope.type === "person" ||
						item.scope.type === "audience"
							? ""
							: scopeLabel(item.scope),
					stopped: !!item.stopped,
					version: item.version,
					have,
					declined: state?.subs[item.id]?.mode === "off",
					// Another skill of this name is the one used by name.
					shadowed: have !== null && !inUse.has(item.id),
					files: files.length,
					scripts: files.filter(isScript).length,
				}
			}),
	)
	return {
		own: own.map(skill => ({
			...skill,
			logo: logo({ kind: "skill", person, name: skill.name }),
			...audienceOf(sharesOf(store, person, "skill", skill.name), nameOf),
			/** People who added it. */
			using: new Set(
				sharesOf(store, person, "skill", skill.name).flatMap(item =>
					Object.entries(store.people).flatMap(([key, { subs }]) =>
						["auto", "pinned"].includes(subs[item.id]?.mode ?? "")
							? [key]
							: [],
					),
				),
			).size,
		})),
		shared: shared.sort((a, b) => a.name.localeCompare(b.name)),
	}
}

/** The share a request is about, if it's theirs to see right now. */
async function sharedWith(
	{ client, config }: Deps,
	person: Person,
	id: string,
) {
	const store = await shares()
	const item = store.items.find(
		entry => entry.id === id && entry.kind === "skill",
	)
	if (
		!item ||
		(item.stopped && versionOf(store, person, item) === null) ||
		!(await mayUse(client, item, person, config))
	)
		throw new Problem("This skill isn’t shared with you any more.", 404)
	return { store, item }
}

/** Closes the card they have open in Slack for it, so it can't be answered twice. */
async function closeOffer(
	{ client }: Deps,
	person: Person,
	item: SharedItem,
	text: string,
) {
	const store = await shares()
	const open = store.offers.filter(
		offer =>
			offer.itemId === item.id &&
			offer.userId === person.userId &&
			offer.teamId === person.teamId,
	)
	store.offers = store.offers.filter(offer => !open.includes(offer))
	for (const { channel, ts } of open)
		void client.chat
			.update({
				channel,
				ts,
				text,
				blocks: [{ type: "section", text: { type: "mrkdwn", text } }],
			})
			.catch(() => {})
}

async function answer(
	deps: Deps,
	person: Person,
	id: string,
	add: boolean,
	version: unknown,
) {
	const { store, item } = await sharedWith(deps, person, id)
	if (item.publisher === person.userId)
		throw new Problem("This one is yours already.")
	// They agreed to what the page showed them, not to something newer.
	if (add && version !== item.version)
		throw new Problem(
			"There’s a newer version than the one you looked at. Check it again.",
			409,
		)
	if (add && item.scope.type === "everyone")
		personState(store, person).everyoneOff = false
	choose(store, person, item, add ? "pinned" : "off")
	await closeOffer(
		deps,
		person,
		item,
		add
			? `:white_check_mark:  You have *${item.name}* v${item.version} from <@${item.publisher}>.`
			: `Removed *${item.name}*.`,
	)
	if (!(await saveShares())) throw new Error("couldn't save the choice")
	await syncPerson(deps.client, person)
}

async function save(
	{ config }: Deps,
	person: Person,
	input: Record<string, unknown>,
) {
	const text = (key: string) =>
		typeof input[key] === "string" ? (input[key] as string) : ""
	const name = text("name")
		.trim()
		.toLowerCase()
		.replace(/[\s_]+/g, "-")
	if (!validSkillName(name))
		throw new Problem("Use lowercase letters, digits and hyphens.")
	if (!text("steps").trim()) throw new Problem("Write at least one step.")
	const own = await ownSkills({ config } as Deps, person)
	const has = (one: string) => own.some(skill => skill.name === one)
	const was = text("was") || name
	const exists = has(was)
	let front: string[] = []
	let described = ""
	if (input.before === undefined) {
		if (exists)
			throw new Problem(`You already have a skill called ${name}.`)
	} else {
		if (!exists) throw new Problem("This skill was removed meanwhile.", 409)
		const now = await runTool(config, person, ["skills", "show", was])
		// Their agent edits skills too.
		if (now !== input.before)
			throw new Problem(
				"This skill changed while you were editing it. Copy your text, then open it again.",
				409,
			)
		if (was !== name) {
			if (has(name))
				throw new Problem(`You already have a skill called ${name}.`)
			// People it's shared with know it by its name, and updates are matched by it.
			const shared = (await shares()).items.some(
				item =>
					item.kind === "skill" &&
					item.name === was &&
					item.publisher === person.userId &&
					item.teamId === person.teamId &&
					!item.stopped,
			)
			if (shared)
				throw new Problem(
					"People you share this with know it by its name. Stop sharing it before you rename it.",
				)
			await runTool(
				config,
				person,
				["skills", "import", name],
				await runTool(config, person, ["skills", "export", was]),
			)
		}
		front = splitSkill(now).front.filter(
			line => was === name || !/^name:/.test(line),
		)
		described = describe(now)
	}
	await runTool(
		config,
		person,
		["skills", "save", name],
		// An unchanged description keeps its exact wording, so an update shows only real changes.
		front.length && was === name && text("description").trim() === described
			? `---\n${front.join("\n")}\n---\n\n${text("steps").trim()}\n`
			: skillText(name, text("description"), text("steps"), front),
	)
	// Only once the new one is complete.
	if (was !== name) {
		await moveLogo(
			{ kind: "skill", person, name: was },
			{ kind: "skill", person, name },
		)
		await runTool(config, person, ["skills", "remove", was])
	}
	return { name }
}

async function copy(deps: Deps, person: Person, id: string) {
	const { store, item } = await sharedWith(deps, person, id)
	const taken = new Set(
		(await ownSkills(deps, person)).map(skill => skill.name),
	)
	const free = [item.name, `${item.name.slice(0, 58)}-copy`].find(
		name => !taken.has(name),
	)
	if (!free) throw new Problem("You already have your own copy.")
	const files = await sharedFiles(
		item.id,
		versionOf(store, person, item) ?? item.version,
	)
	await runTool(
		deps.config,
		person,
		["skills", "import", free],
		JSON.stringify({ files }),
	)
	return { name: free }
}

/** Who they could share with: people who use the bot, and channels they and the bot are in. */
async function targets({ config, client }: Deps, person: Person) {
	const channels: { id: string; name: string }[] = []
	let cursor: string | undefined
	do {
		const page = await client.users.conversations({
			user: person.userId,
			types: "public_channel,private_channel",
			exclude_archived: true,
			limit: 200,
			cursor,
		})
		for (const { id, name } of page.channels ?? [])
			if (id && name) channels.push({ id, name })
		cursor = page.response_metadata?.next_cursor || undefined
	} while (cursor)
	const { allowedUsers } = config
	return {
		groups: (await shares()).groups
			.filter(
				group =>
					group.teamId === person.teamId &&
					group.owner === person.userId,
			)
			.map(({ id, name, members }) => ({ id, name, members })),
		everyone: isAdmin(config, person.userId),
		people: (await people(client, person.teamId))
			.filter(
				({ id }) =>
					id !== person.userId &&
					(allowedUsers === "*" || allowedUsers.has(id)),
			)
			.map(({ id, name, realName, picture }) => ({
				id,
				name: realName || name,
				picture: picture ?? null,
			}))
			.sort((a, b) => a.name.localeCompare(b.name)),
		channels: channels.sort((a, b) => a.name.localeCompare(b.name)),
	}
}

async function draft(
	deps: Deps,
	person: Person,
	input: Record<string, unknown>,
) {
	for (const [id, waiting] of drafts)
		if (waiting.askedAt + DRAFT_MS < Date.now()) {
			drafts.delete(id)
			await dropStaged(id)
		}
	const scope = await resolveScope(
		deps.client,
		deps.config,
		person,
		strings(input.to).join(","),
		strings(input.except).join(","),
	)
	// Only to show who it reaches, as they choose: nothing is kept that could be confirmed.
	const look = input.look === true
	const { pending, current } = await draftShare(
		deps.client,
		deps.config,
		{ ...person, channel: "", threadTs: "" },
		{
			kind: input.kind === "key" ? "key" : "skill",
			name: String(input.name ?? ""),
			scope,
			note: String(input.note ?? ""),
		},
		true,
		look,
	)
	if (look) await dropStaged(pending.id)
	else drafts.set(pending.id, pending)
	return preview(deps, pending, current?.version)
}

async function preview(deps: Deps, pending: PendingShare, current?: number) {
	const nameOf = await namesOf(deps, pending)
	return {
		id: pending.id,
		to: scopeLabel(pending.scope, nameOf),
		files: pending.files,
		people: pending.recipients.map(nameOf).sort(),
		version: (current ?? pending.base) + 1,
	}
}

async function confirm(deps: Deps, person: Person, id: string) {
	const pending = drafts.get(id)
	if (
		!pending ||
		pending.userId !== person.userId ||
		pending.teamId !== person.teamId ||
		pending.askedAt + DRAFT_MS < Date.now()
	)
		throw new Problem("That took too long. Press Share again.", 409)
	drafts.delete(id)
	try {
		await approve(deps.client, deps.config, pending)
		return { done: true }
	} catch (error) {
		if (error instanceof AudienceChanged) {
			// Same files, different people: they confirm who it reaches now.
			pending.recipients = error.recipients
			drafts.set(id, pending)
			return { changed: await preview(deps, pending) }
		}
		await dropStaged(id)
		throw error
	}
}

/** Answers the app's /api/skills requests; null for anything else. */
export async function skillsApi(
	request: Request,
	path: string,
	person: Person,
	deps: Deps,
): Promise<Response | null> {
	const what = path.match(/^\/api\/skills(?:\/([a-z-]+))?$/)
	if (!what) return null
	const get = request.method === "GET"
	const query = new URL(request.url).searchParams
	try {
		if (get)
			switch (what[1]) {
				case undefined:
					return json(await overview(deps, person))
				case "targets":
					return json(await targets(deps, person))
				case "own": {
					const name = query.get("name") ?? ""
					if (!validSkillName(name))
						throw new Problem("No such skill.", 404)
					const text = await runTool(deps.config, person, [
						"skills",
						"show",
						name,
					]).catch(() => {
						throw new Problem("No such skill.", 404)
					})
					return json({
						text,
						description: describe(text),
						steps: splitSkill(text).body.trim(),
					})
				}
				case "shared": {
					const { store, item } = await sharedWith(
						deps,
						person,
						query.get("id") ?? "",
					)
					const have = versionOf(store, person, item)
					return json({
						version: item.version,
						files: show(
							have !== null && have < item.version
								? await sharedFiles(item.id, have)
								: null,
							await sharedFiles(item.id, item.version),
						),
					})
				}
				default:
					return null
			}
		if (request.method !== "POST") return null
		const input = await request.json().catch(() => null)
		if (!object(input)) throw new Problem("Something was missing.")
		const id = String(input.id ?? "")
		switch (what[1]) {
			case "save":
				return json(await save(deps, person, input))
			case "remove": {
				const name = String(input.name ?? "")
				if (!validSkillName(name))
					throw new Problem("No such skill.", 404)
				await runTool(deps.config, person, ["skills", "remove", name])
				await setLogo(
					{ kind: "skill", person, name },
					{ picture: null, site: null },
				)
				break
			}
			case "add":
				await answer(deps, person, id, true, input.version)
				break
			case "drop":
				await answer(deps, person, id, false, undefined)
				break
			case "group":
				await changeGroup(
					deps.client,
					deps.config,
					person,
					typeof input.remove === "string"
						? { remove: input.remove }
						: {
								...(id ? { id } : {}),
								name: String(input.name ?? ""),
								members: strings(input.members),
							},
				)
				break
			case "copy":
				return json(await copy(deps, person, id))
			case "share":
				return json(await draft(deps, person, input))
			case "change": {
				const name = String(input.name ?? "")
				if (!validSkillName(name))
					throw new Problem("No such skill.", 404)
				return json(
					await changeAudience(deps, person, "skill", name, input),
				)
			}
			case "confirm":
				return json(await confirm(deps, person, id))
			case "stop": {
				const item = (await shares()).items.find(
					entry =>
						entry.id === id &&
						entry.teamId === person.teamId &&
						entry.publisher === person.userId,
				)
				if (item)
					await unpublish(
						deps.client,
						item,
						item.kind === "key" || input.recall === true,
					)
				break
			}
			default:
				return null
		}
		return json({ done: true })
	} catch (error) {
		return failed(request, path, error)
	}
}
