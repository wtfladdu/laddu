/**
 * Each person's event inbox (#78): Slack messages that may need them, kept until the next check
 * looks at them together, instead of a turn for each one. Only people who turned it on have one.
 * Messages live in .data/inbox.json for three days at most, and leave as soon as they're looked at,
 * answered or deleted.
 */
import { paths } from "./config"
import { readJson, writeJsonPrivate } from "./files"

type Person = { teamId: string; userId: string }
export type InboxItem = {
	channel: string
	ts: string
	threadTs?: string
	/** Who wrote it. */
	user: string
	text: string
	/** It mentions them, or it's in a channel they asked laddu to follow. */
	why: "mention" | "channel"
	at: number
	/** Checks that started on it and never finished (the bot stopped part way). */
	attempts?: number
}
type Box = {
	items: InboxItem[]
	/** Messages already dealt with, so Slack delivering one again doesn't bring it back. */
	seen: string[]
}

export const MAX_ITEMS = 50
const MAX_SEEN = 200
const MAX_TEXT = 1000
const KEEP_MS = 3 * 24 * 60 * 60_000
/** A message that keeps stopping the check is let go after this many tries. */
const MAX_ATTEMPTS = 3

const file = () => `${paths.dataDir}/inbox.json`
let chain: Promise<unknown> = Promise.resolve()
const personKey = (person: Person) => `${person.teamId}-${person.userId}`
export const itemKey = (item: Pick<InboxItem, "channel" | "ts">) =>
	`${item.channel}:${item.ts}`

function change<T>(apply: (all: Record<string, Box>) => T): Promise<T> {
	const next = chain.then(async () => {
		const all = (await readJson<Record<string, Box>>(file())) ?? {}
		const before = JSON.stringify(all)
		const result = apply(all)
		if (JSON.stringify(all) !== before) await writeJsonPrivate(file(), all)
		return result
	})
	chain = next.catch(() => {})
	return next
}

const drop = (box: Box, gone: (item: InboxItem) => boolean) => {
	const dropped = box.items.filter(gone)
	if (!dropped.length) return
	box.items = box.items.filter(item => !dropped.includes(item))
	box.seen = [...box.seen, ...dropped.map(itemKey)].slice(-MAX_SEEN)
}

/** Puts a message in their inbox, once. When it's full the oldest make room. */
export const addItem = (person: Person, item: Omit<InboxItem, "at">) =>
	change(all => {
		const box = (all[personKey(person)] ??= { items: [], seen: [] })
		const key = itemKey(item)
		if (
			box.seen.includes(key) ||
			box.items.some(old => itemKey(old) === key)
		)
			return false
		box.items.push({
			...item,
			text: item.text.slice(0, MAX_TEXT),
			at: Date.now(),
		})
		const extra = new Set(box.items.slice(0, -MAX_ITEMS))
		drop(box, old => extra.has(old))
		return true
	})

/** They wrote there themselves, so they've seen what came before it in that conversation. */
export const clearAnswered = (
	person: Person,
	channel: string,
	threadTs: string | undefined,
) =>
	change(all => {
		const box = all[personKey(person)]
		if (box)
			drop(
				box,
				item =>
					item.channel === channel &&
					(threadTs
						? (item.threadTs ?? item.ts) === threadTs
						: !item.threadTs),
			)
	})

/** A deleted message leaves every inbox. */
export const forgetMessage = (teamId: string, channel: string, ts: string) =>
	change(all => {
		for (const [key, box] of Object.entries(all))
			if (key.startsWith(`${teamId}-`))
				drop(box, item => item.channel === channel && item.ts === ts)
	})

/** What's waiting, oldest first. */
export async function waiting(person: Person): Promise<InboxItem[]> {
	await chain
	const box = ((await readJson<Record<string, Box>>(file())) ?? {})[
		personKey(person)
	]
	return (box?.items ?? []).filter(item => item.at > Date.now() - KEEP_MS)
}

/**
 * Hands over what's waiting to a check that's about to start. They stay in the inbox until it
 * settles them, so a restart part way loses nothing; ones that already stopped it several times go.
 */
export const takeItems = (person: Person) =>
	change(all => {
		const box = all[personKey(person)]
		if (!box) return []
		drop(
			box,
			item =>
				item.at <= Date.now() - KEEP_MS ||
				(item.attempts ?? 0) >= MAX_ATTEMPTS,
		)
		for (const item of box.items) item.attempts = (item.attempts ?? 0) + 1
		return structuredClone(box.items)
	})

/** The check looked at these: they leave the inbox for good. */
export const settleItems = (person: Person, items: InboxItem[]) =>
	change(all => {
		const box = all[personKey(person)]
		const keys = new Set(items.map(itemKey))
		if (box) drop(box, item => keys.has(itemKey(item)))
	})

/** The check couldn't look at these (a limit, an outage): they wait for the next one. */
export const returnItems = (person: Person, items: InboxItem[]) =>
	change(all => {
		const box = (all[personKey(person)] ??= { items: [], seen: [] })
		const keys = new Set(items.map(itemKey))
		box.seen = box.seen.filter(key => !keys.has(key))
		box.items = [
			...items.map(({ attempts, ...item }) => item),
			...box.items.filter(item => !keys.has(itemKey(item))),
		].slice(-MAX_ITEMS)
	})

/** Turned off: nothing of theirs is kept. */
export const emptyInbox = (person: Person) =>
	change(all => void delete all[personKey(person)])
