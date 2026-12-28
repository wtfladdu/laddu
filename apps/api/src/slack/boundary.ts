/**
 * Which other Slack conversations a turn may read. In a channel or group DM: this one, and those the
 * person pointed to in their own words here (a #channel, a link, a forwarded message). Everyone here
 * sees the answer, and the reads use the person's own Slack access, so without this an agent could
 * bring their DMs into a channel. In the person's DM with laddu nobody else is listening, so what
 * they can open themselves can be read there.
 *
 * Checked by the bot for every request (agent/bot-api.ts), whatever the agent was told or decided.
 */
import { sessionKey } from "../sessions"
import {
	methods,
	object,
	type Person,
	resolveChannel,
	type SlackClient,
	SlackToolError,
} from "./api"
import { wordsFor } from "./approvals"
import { namesFor } from "./messaging"
import { userToken } from "./user-tokens"

/** What the person wrote themselves in a running turn's thread, or the task they scheduled. */
const said = new Map<string, string[]>()

type Turn = Person & { channel: string; threadTs: string; scheduled?: boolean }
const keyOf = (turn: Turn) =>
	`${sessionKey(turn.channel, turn.threadTs, turn.userId)}${turn.scheduled ? ":scheduled" : ""}`

export const heardHere = (turn: Turn, words: string[]) =>
	void said.set(keyOf(turn), words)
export const doneHere = (turn: Turn) => void said.delete(keyOf(turn))

export type Reader = {
	person: Person
	/** The conversation the answer goes to. */
	here: string
	/** Their own words there, all of them. */
	words: string
}

export const readerOf = (turn: Turn, here = turn.channel): Reader => ({
	person: { teamId: turn.teamId, userId: turn.userId },
	here,
	words: [
		...(said.get(keyOf(turn)) ?? []),
		// Added while it runs.
		...(turn.scheduled
			? []
			: wordsFor(sessionKey(turn.channel, turn.threadTs, turn.userId))),
	]
		.join("\n")
		.normalize("NFKC"),
})

type Place = {
	id?: string
	name?: string
	user?: string
	is_im?: boolean
	is_mpim?: boolean
	is_private?: boolean
}

const literal = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
const has = (words: string, name: string) =>
	new RegExp(
		`(?<![\\p{L}\\p{N}_-])${literal(name.normalize("NFKC"))}(?![\\p{L}\\p{N}_-])`,
		"iu",
	).test(words)

/** "my DM with Ana", not "DM Ana the notes". */
const A_DM =
	/\b(my|our|the) (dms?|direct messages?|chat)\b|\b(dms?|direct messages?|chats?) (with|from|between)\b/i

const isPrivate = (place: Place) =>
	!!(place.is_private || place.is_im || place.is_mpim)

const alone = (reader: Reader) => reader.here.startsWith("D")

/** Whether they pointed to it, going by its ID (a mention or a link has it) or its #name. */
const pointedTo = ({ words }: Reader, { id, name }: Place) =>
	!!(id && has(words, id)) ||
	!!(name && (has(words, `#${name}`) || has(words, `${name} channel`)))

async function lookUp(
	client: SlackClient,
	person: Person,
	id: string,
): Promise<Place | null> {
	const read = async (token?: string) =>
		(
			await client.conversations
				.info({ channel: id, ...(token ? { token } : {}) })
				.catch(() => null)
		)?.channel as Place | undefined
	const found = await read()
	if (found) return found
	const token = await userToken(person).catch(() => null)
	return (token && (await read(token))) || null
}

export async function mayRead(
	client: SlackClient,
	reader: Reader,
	id: string,
	/** Enough to see a public channel's name and topic, not what's said there. */
	aboutIt = false,
): Promise<boolean> {
	if (alone(reader) || id === reader.here || pointedTo(reader, { id }))
		return true
	if (!reader.words.trim() && !aboutIt) return false
	const place = await lookUp(client, reader.person, id)
	if (!place) return false
	if (aboutIt && !isPrivate(place)) return true
	if (place.is_im)
		return (
			!!place.user &&
			A_DM.test(reader.words) &&
			(has(reader.words, place.user) ||
				(
					await namesFor(client, reader.person.teamId, {
						id: place.user,
					}).catch(() => [] as string[])
				).some(
					name => name.trim().length > 1 && has(reader.words, name),
				))
		)
	return pointedTo(reader, { name: place.name })
}

const ELSEWHERE =
	"That's in another conversation, which they haven't pointed to here, so it stays there. Don't look for a way around it: they can name the #channel, link or forward the message here, or ask in their DM with you."
const refuse = () => new SlackToolError(ELSEWHERE, 403)

/** Methods that say something about a conversation, not what was said in it. */
const ABOUT = new Set([
	"conversations.info",
	"conversations.members",
	"chat.getPermalink",
])

/** Before a Slack call: refuses reading a conversation this turn may not. */
export async function checkRead(
	client: SlackClient,
	reader: Reader,
	method: string,
	args: unknown,
): Promise<void> {
	if (methods[method]?.write !== false || alone(reader) || !object(args))
		return
	const where = args.channel ?? args.channel_id
	if (typeof where === "string" && where) {
		const token = await userToken(reader.person).catch(() => null)
		const id = await resolveChannel(
			client,
			reader.person,
			where,
			token ?? undefined,
		)
		if (!(await mayRead(client, reader, id, ABOUT.has(method))))
			throw refuse()
	}
	const file = args.canvas_id ?? args.list_id ?? args.file
	if (typeof file === "string" && file) {
		const token = await userToken(reader.person).catch(() => null)
		const found = await client.files
			.info({ file, ...(token ? { token } : {}) })
			.catch(() => null)
		await checkFile(client, reader, { ...found?.file, id: file })
	}
}

/** Every conversation a file is in. */
function placesOf(file: Record<string, unknown>): string[] {
	const shares = object(file.shares) ? file.shares : {}
	return [
		...[file.channels, file.groups, file.ims].flatMap(ids =>
			Array.isArray(ids) ? ids : [],
		),
		...[shares.public, shares.private].flatMap(where =>
			object(where) ? Object.keys(where) : [],
		),
	].filter(id => typeof id === "string")
}

async function mayReadFile(
	client: SlackClient,
	reader: Reader,
	file: Record<string, unknown>,
) {
	if (alone(reader)) return true
	if (typeof file.id === "string" && has(reader.words, file.id)) return true
	for (const id of new Set(placesOf(file)))
		if (await mayRead(client, reader, id)) return true
	return false
}

/** Refuses a file that's only in conversations this turn may not read. */
export async function checkFile(
	client: SlackClient,
	reader: Reader,
	file: unknown,
): Promise<void> {
	if (!(await mayReadFile(client, reader, object(file) ? file : {})))
		throw refuse()
}

/** After a Slack call: takes out what's from conversations this turn may not read, and says so. */
export async function onlyReadable(
	client: SlackClient,
	reader: Reader,
	method: string,
	result: Record<string, unknown>,
): Promise<void> {
	if (methods[method]?.write !== false || alone(reader)) return
	// One answer per conversation: a page of results is often from a few.
	const known = new Map<string, Promise<boolean>>()
	const readable = (id: unknown) => {
		if (typeof id !== "string") return Promise.resolve(false)
		let answer = known.get(id)
		if (!answer) known.set(id, (answer = mayRead(client, reader, id)))
		return answer
	}
	let leftOut = 0
	const keep = async (
		list: unknown,
		allowed: (item: Record<string, unknown>) => Promise<boolean> | boolean,
	) => {
		const kept = []
		for (const item of Array.isArray(list) ? list : [])
			if (object(item) && (await allowed(item))) kept.push(item)
			else leftOut++
		return kept
	}
	const file = (item: Record<string, unknown>) =>
		mayReadFile(client, reader, item)
	if (method.startsWith("search.")) {
		if (object(result.messages))
			result.messages.matches = await keep(
				result.messages.matches,
				item =>
					readable(
						object(item.channel) ? item.channel.id : undefined,
					),
			)
		if (object(result.files))
			result.files.matches = await keep(result.files.matches, file)
		// "all" also has posts, and the totals count what was left out.
		delete result.posts
		for (const found of [result.messages, result.files])
			if (object(found)) delete found.total
	} else if (method === "files.list")
		result.files = await keep(result.files, file)
	else if (method === "reactions.list")
		result.items = await keep(result.items, item =>
			object(item.file) ? file(item.file) : readable(item.channel),
		)
	else if (method === "chat.scheduledMessages.list")
		result.scheduled_messages = await keep(
			result.scheduled_messages,
			item => readable(item.channel_id),
		)
	else if (
		method === "conversations.list" ||
		method === "users.conversations"
	)
		result.channels = await keep(
			result.channels,
			item =>
				!isPrivate(item) ||
				item.id === reader.here ||
				pointedTo(reader, item as Place),
		)
	if (leftOut) result.left_out = `${leftOut} from elsewhere. ${ELSEWHERE}`
}
