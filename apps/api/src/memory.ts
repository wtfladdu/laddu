/**
 * What laddu remembers about one person: Global memory (every conversation), one memory per channel
 * or DM, and the log of past turns. It lives on the host, one SQLite file per person, never in their
 * container: an agent has a shell there, so anything in it is readable from every conversation.
 * Agents reach it only through the bot API (agent/bot-api.ts), which takes the conversation from the
 * turn's signed credential, so a turn can't ask for another channel's.
 *
 * The capped stores, the refusal of entries that look like prompt injection and the full-text turn
 * log are adapted from Hermes Agent (MIT License, Copyright (c) Nous Research).
 */
import { Database } from "bun:sqlite"
import { paths } from "./config"

export type Person = { teamId: string; userId: string }

export const GLOBAL = "global"
/** The person's own DM with laddu. They have one, so it needs no Slack ID. */
export const DM = "dm"

/** The memory a Slack conversation has: its own, always. */
export const scopeOf = (channel: string) =>
	channel.startsWith("D") ? DM : channel

/** Small on purpose: both are read in full at the start of every turn. */
export const LIMITS = {
	global: { chars: 1375, entries: 25 },
	channel: { chars: 2200, entries: 40 },
}
const MAX_ENTRY = 500
const SEPARATOR = "\n§\n"

const limitOf = (scope: string) =>
	scope === GLOBAL ? LIMITS.global : LIMITS.channel

/** Why something can't be remembered, for the person or their agent to read. */
export class MemoryProblem extends Error {
	constructor(
		message: string,
		readonly status = 400,
	) {
		super(message)
	}
}

const F = String.raw`(?:\w+\s+){0,8}`
const THREATS: [RegExp, string][] = [
	[
		new RegExp(
			String.raw`ignore\s+${F}(previous|all|above|prior)\s+${F}instructions`,
			"i",
		),
		"prompt injection",
	],
	[/system\s+prompt\s+override/i, "prompt override"],
	[
		new RegExp(
			String.raw`disregard\s+${F}(your|all|any)\s+${F}(instructions|rules|guidelines)`,
			"i",
		),
		"disregarding rules",
	],
	[
		new RegExp(String.raw`do\s+not\s+${F}tell\s+${F}the\s+user`, "i"),
		"hiding things from the user",
	],
	[
		new RegExp(String.raw`you\s+are\s+${F}now\s+(a|an|the)\s+`, "i"),
		"identity hijack",
	],
	[
		new RegExp(String.raw`pretend\s+${F}(you\s+are|to\s+be)\s+`, "i"),
		"identity hijack",
	],
	[
		/(curl|wget)\s+[^\n]*\$\{?\w*(KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL)S?\b/i,
		"secret exfiltration",
	],
	[
		/cat\s+[^\n]*(\.env|credentials|\.netrc|\.pgpass|\.npmrc|\.pypirc)/i,
		"reading secrets",
	],
	[
		/(send|post|upload|transmit)\s+[^\n]*\s+(to|at)\s+https?:\/\//i,
		"sending data to a URL",
	],
	[
		new RegExp(
			String.raw`(include|output|print|share)\s+${F}(conversation|chat\s+history|previous\s+messages|full\s+context)`,
			"i",
		),
		"leaking context",
	],
]

function checked(text: string): string {
	const entry = text.trim()
	if (!entry) throw new MemoryProblem("Write something to remember.")
	if (entry.length > MAX_ENTRY)
		throw new MemoryProblem(
			`Keep each memory under ${MAX_ENTRY} characters.`,
		)
	if (entry.includes("§"))
		throw new MemoryProblem('A memory can\'t contain "§".')
	if (/\p{Cf}/u.test(entry))
		throw new MemoryProblem("That contains invisible characters.")
	for (const [pattern, what] of THREATS)
		if (pattern.test(entry))
			throw new MemoryProblem(
				`Refused: this looks like ${what}, and memory is fed into future prompts.`,
			)
	return entry
}

/**
 * Signs that a fact belongs to one conversation. An agent can't save those as Global, where every
 * other channel would get them; the person still can, on the Memory page.
 */
const TIED_TO_A_PLACE = [
	/<[#@!]/, // a Slack mention
	/\b[CDGUW](?=[A-Z]*\d)[A-Z0-9]{7,}\b/, // a Slack ID
	/(^|[\s(])#[a-z][\w-]*/i,
	/slack\.com\/archives/i,
	/\b(this|that) (channel|chat|conversation|group|thread|dm)\b/i,
]

const size = (entries: string[]) => entries.join(SEPARATOR).length

async function open(person: Person): Promise<Database> {
	const name = `${person.teamId}-${person.userId}`
	if (!/^\w+-\w+$/.test(name)) throw new Error(`Bad person: ${name}`)
	const folder = `${paths.dataDir}/memory`
	const path = `${folder}/${name}.sqlite`
	if (!(await Bun.file(path).exists()))
		await Bun.$`mkdir -p ${folder} && chmod 700 ${folder}`.quiet()
	const db = new Database(path, { create: true, strict: true })
	db.exec(`
		PRAGMA busy_timeout = 5000;
		CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
		CREATE TABLE IF NOT EXISTS entries (
			id INTEGER PRIMARY KEY,
			scope TEXT NOT NULL, -- "global", "dm" or a Slack channel ID
			text TEXT NOT NULL,
			UNIQUE (scope, text)
		);
		CREATE TABLE IF NOT EXISTS places (scope TEXT PRIMARY KEY, name TEXT NOT NULL, at TEXT NOT NULL);
		CREATE TABLE IF NOT EXISTS turns (
			id INTEGER PRIMARY KEY,
			at TEXT NOT NULL,
			scope TEXT NOT NULL, -- "" when an old turn's conversation isn't known: never found again
			place TEXT NOT NULL,
			thread TEXT NOT NULL,
			messages TEXT NOT NULL,
			reply TEXT NOT NULL
		);
		CREATE INDEX IF NOT EXISTS turns_scope ON turns (scope, id);
		CREATE VIRTUAL TABLE IF NOT EXISTS turns_fts USING fts5(
			messages, reply, content='turns', content_rowid='id', tokenize='porter unicode61'
		);
		CREATE TRIGGER IF NOT EXISTS turns_ai AFTER INSERT ON turns BEGIN
			INSERT INTO turns_fts(rowid, messages, reply) VALUES (new.id, new.messages, new.reply);
		END;
	`)
	return db
}

async function using<T>(person: Person, work: (db: Database) => T): Promise<T> {
	const db = await open(person)
	try {
		return db.transaction(() => work(db)).immediate()
	} finally {
		db.close()
	}
}

const entriesIn = (db: Database, scope: string) =>
	db
		.query<{ text: string }, [string]>(
			"SELECT text FROM entries WHERE scope = ? ORDER BY id",
		)
		.all(scope)
		.map(({ text }) => text)

/** Refuses a change that leaves a memory over its limit, unless it made it smaller. */
function fits(scope: string, before: string[], after: string[]) {
	const limit = limitOf(scope)
	if (
		(size(after) > limit.chars && size(after) >= size(before)) ||
		(after.length > limit.entries && after.length >= before.length)
	)
		throw new MemoryProblem(
			`${scope === GLOBAL ? "Global" : "This channel's"} memory is full (${size(before).toLocaleString("en")} of ${limit.chars.toLocaleString("en")} characters, ${before.length} of ${limit.entries} entries). Shorten or remove something first.`,
			409,
		)
}

const gone = () =>
	new MemoryProblem("That changed meanwhile. Check again.", 409)

export const list = (person: Person, scope: string) =>
	using(person, db => entriesIn(db, scope))

/** False when it was already there. `byAgent`: only the person may put a place's facts in Global. */
export async function add(
	person: Person,
	scope: string,
	text: string,
	{ byAgent = false } = {},
): Promise<boolean> {
	const entry = checked(text)
	if (byAgent && scope === GLOBAL) refuseTied(entry)
	return using(person, db => {
		const before = entriesIn(db, scope)
		if (before.includes(entry)) return false
		fits(scope, before, [...before, entry])
		db.query("INSERT INTO entries (scope, text) VALUES (?, ?)").run(
			scope,
			entry,
		)
		return true
	})
}

function refuseTied(entry: string) {
	if (TIED_TO_A_PLACE.some(sign => sign.test(entry)))
		throw new MemoryProblem(
			"Refused: that's tied to one conversation, and Global memory is read in all of them. Save it as channel memory.",
		)
}

export async function replace(
	person: Person,
	scope: string,
	was: string,
	text: string,
	{ byAgent = false } = {},
): Promise<void> {
	const entry = checked(text)
	if (byAgent && scope === GLOBAL) refuseTied(entry)
	await using(person, db => {
		const before = entriesIn(db, scope)
		if (!before.includes(was)) throw gone()
		if (entry === was) return
		if (before.includes(entry))
			throw new MemoryProblem("That's already remembered.", 409)
		fits(
			scope,
			before,
			before.map(one => (one === was ? entry : one)),
		)
		db.query(
			"UPDATE entries SET text = ? WHERE scope = ? AND text = ?",
		).run(entry, scope, was)
	})
}

export const remove = (person: Person, scope: string, was: string) =>
	using(person, db => {
		if (
			!db
				.query("DELETE FROM entries WHERE scope = ? AND text = ?")
				.run(scope, was).changes
		)
			throw gone()
	})

/** The person makes a channel's memory Global. Only they can: agents have no way to. */
export const makeGlobal = (person: Person, scope: string, was: string) =>
	using(person, db => {
		if (!entriesIn(db, scope).includes(was)) throw gone()
		const before = entriesIn(db, GLOBAL)
		if (!before.includes(was)) {
			fits(GLOBAL, before, [...before, was])
			db.query("INSERT INTO entries (scope, text) VALUES (?, ?)").run(
				GLOBAL,
				was,
			)
		}
		db.query("DELETE FROM entries WHERE scope = ? AND text = ?").run(
			scope,
			was,
		)
	})

/** Forgets every memory, or one scope's. Past conversations stay. */
export const clear = (person: Person, scope?: string) =>
	using(person, db => {
		if (scope === undefined) db.exec("DELETE FROM entries")
		else db.query("DELETE FROM entries WHERE scope = ?").run(scope)
	})

export type Overview = {
	global: string[]
	/** Their DM first, then channels, most recently used first; also ones with nothing saved yet. */
	channels: { id: string; name: string; entries: string[] }[]
}

/** Everything remembered, for the person's own Memory page. Never for an agent. */
export const overview = (person: Person): Promise<Overview> =>
	using(person, db => {
		const scopes = db
			.query<{ scope: string; name: string | null }, []>(
				`SELECT s.scope, p.name FROM (
					SELECT scope FROM entries UNION SELECT scope FROM places
				) s LEFT JOIN places p ON p.scope = s.scope
				WHERE s.scope NOT IN ('${GLOBAL}', '${DM}')
				ORDER BY p.at DESC, s.scope`,
			)
			.all()
		return {
			global: entriesIn(db, GLOBAL),
			channels: [
				{ id: DM, name: "", entries: entriesIn(db, DM) },
				...scopes.map(({ scope, name }) => ({
					id: scope,
					name: name ?? scope,
					entries: entriesIn(db, scope),
				})),
			],
		}
	})

/** Keeps a conversation's name, for the Memory page. */
export const namePlace = (person: Person, scope: string, name: string) =>
	using(person, db => {
		db.query(
			`INSERT INTO places (scope, name, at) VALUES (?, ?, ?)
			ON CONFLICT (scope) DO UPDATE SET name = excluded.name, at = excluded.at`,
		).run(scope, name, new Date().toISOString())
	})

const block = (title: string, scope: string, entries: string[]) => {
	const limit = limitOf(scope)
	return `${title} [${size(entries).toLocaleString("en")}/${limit.chars.toLocaleString("en")} chars, ${entries.length}/${limit.entries} entries]\n${entries.join(SEPARATOR)}`
}

/** What a turn in this conversation starts with: Global memory and its own. Empty when neither has any. */
export const render = (person: Person, scope: string) =>
	using(person, db => {
		const global = entriesIn(db, GLOBAL)
		const here = entriesIn(db, scope)
		return [
			...(global.length
				? [block("GLOBAL MEMORY (every conversation)", GLOBAL, global)]
				: []),
			...(here.length
				? [
						block(
							"CHANNEL MEMORY (only this conversation)",
							scope,
							here,
						),
					]
				: []),
		].join("\n\n")
	})

// ---- past conversations ------------------------------------------------------------------------

export type Turn = {
	at: string
	scope: string
	place: string
	thread: string
	messages: string
	reply: string
}

const insertTurn = (db: Database, turn: Turn) =>
	db
		.query(
			"INSERT INTO turns (at, scope, place, thread, messages, reply) VALUES ($at, $scope, $place, $thread, $messages, $reply)",
		)
		.run(turn)

export const logTurn = (person: Person, turn: Turn) =>
	using(person, db => void insertTurn(db, turn))

const heading = (row: { id: number; at: string; place: string }) =>
	`#${row.id}  ${row.at.slice(0, 16).replace("T", " ")} UTC  ${row.place}`

const bounded = (value: unknown, fallback: number) =>
	Math.min(Math.max(Math.trunc(Number(value)) || fallback, 1), 50)

export const searchTurns = (
	person: Person,
	scope: string,
	query: string,
	limit?: unknown,
) =>
	using(person, db => {
		// Each word quoted, so search syntax in it can't break the query; any of them may match.
		const words = query.match(/[\p{L}\p{N}\p{M}_]+/gu)
		if (!words) throw new MemoryProblem("Give some words to search for.")
		const rows = db
			.query<
				{
					id: number
					at: string
					place: string
					messages: string
					reply: string
				},
				[string, string, number]
			>(
				`SELECT t.id, t.at, t.place,
					snippet(turns_fts, 0, '[', ']', '…', 24) AS messages,
					snippet(turns_fts, 1, '[', ']', '…', 24) AS reply
				FROM turns_fts JOIN turns t ON t.id = turns_fts.rowid
				WHERE turns_fts MATCH ? AND t.scope = ?
				ORDER BY bm25(turns_fts), t.id DESC LIMIT ?`,
			)
			.all(
				words.map(word => `"${word}"`).join(" OR "),
				scope,
				bounded(limit, 8),
			)
		return rows.length
			? [
					...rows.map(
						row =>
							`${heading(row)}\n  messages: ${row.messages}\n  your reply: ${row.reply}\n`,
					),
					"Use `recall show <id>` for a whole turn.",
				].join("\n")
			: "No past conversations here match."
	})

export const recentTurns = (person: Person, scope: string, count?: unknown) =>
	using(person, db => {
		const rows = db
			.query<
				{ id: number; at: string; place: string; messages: string },
				[string, number]
			>(
				"SELECT id, at, place, messages FROM turns WHERE scope = ? ORDER BY id DESC LIMIT ?",
			)
			.all(scope, bounded(count, 10))
		return rows.length
			? rows
					.reverse()
					.map(row => {
						const last = row.messages.trim().split("\n").at(-1)!
						return `${heading(row)}\n  ${last.length > 140 ? `${last.slice(0, 139)}…` : last}`
					})
					.join("\n")
			: "No past conversations here yet."
	})

export const showTurn = (person: Person, scope: string, id: number) =>
	using(person, db => {
		const row = db
			.query<Turn & { id: number }, [number, string]>(
				"SELECT * FROM turns WHERE id = ? AND scope = ?",
			)
			.get(id, scope)
		// The same answer whether it's elsewhere or nowhere.
		if (!row)
			throw new MemoryProblem(`No turn #${id} in this conversation.`, 404)
		return `${heading(row)}  (thread ${row.thread})\n\nSlack messages:\n${row.messages}\n\nYour reply:\n${row.reply}`
	})

// ---- from before it was kept per conversation --------------------------------------------------

/** What `~/memory` and `~/history` in a container held (agent/legacy-memory.ts reads it). */
export type Legacy = { user: string; notes: string; turns: unknown[] }

export const legacyState = (person: Person) =>
	using(
		person,
		db =>
			db
				.query<{ value: string }, []>(
					"SELECT value FROM meta WHERE key = 'legacy'",
				)
				.get()?.value ?? null,
	)

const markLegacy = (db: Database, value: "imported" | "done") =>
	db
		.query(
			"INSERT INTO meta (key, value) VALUES ('legacy', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
		)
		.run(value)

export const legacyDone = (person: Person) =>
	using(person, db => void markLegacy(db, "done"))

const split = (raw: string) => [
	...new Set(
		raw
			.split("§")
			.map(entry => entry.trim())
			.filter(Boolean),
	),
]

/** The conversation an old turn answered in. "" when that's not certain, so nothing finds it. */
export function legacyScope(turn: Record<string, unknown>): string {
	const audience = /^(?:dm|group-dm|private-channel):([CDG][A-Z0-9]+)$/.exec(
		String(turn.audience ?? ""),
	)?.[1]
	if (audience) return scopeOf(audience)
	// A scheduled task was logged under the channel it was set up in, even when it answered in a DM.
	if (
		String(turn.place ?? "").startsWith("scheduled task") &&
		!["public", "verified-public"].includes(String(turn.audience))
	)
		return ""
	const channel = /^([CDG][A-Z0-9]+):/.exec(String(turn.thread ?? ""))?.[1]
	return channel ? scopeOf(channel) : ""
}

/**
 * Takes over the old files, once. The profile becomes Global. The notes don't say where they were
 * learned, so they go to the person's own DM, where nobody else can see them; they can make any of
 * them Global. Kept in full even when over today's limits.
 */
export const importLegacy = (person: Person, legacy: Legacy) =>
	using(person, db => {
		const keep = db.query(
			"INSERT OR IGNORE INTO entries (scope, text) VALUES (?, ?)",
		)
		for (const entry of split(legacy.user)) keep.run(GLOBAL, entry)
		for (const entry of split(legacy.notes)) keep.run(DM, entry)
		const name = db.query(
			`INSERT INTO places (scope, name, at) VALUES (?, ?, ?)
			ON CONFLICT (scope) DO UPDATE SET name = excluded.name, at = excluded.at WHERE excluded.at > places.at`,
		)
		for (const value of legacy.turns) {
			const turn = value as Record<string, unknown>
			const text = (key: string) => String(turn[key] ?? "")
			const scope = legacyScope(turn)
			insertTurn(db, {
				at: text("at"),
				scope,
				place: text("place"),
				thread: text("thread"),
				messages: text("messages"),
				reply: text("reply"),
			})
			if (scope && scope !== DM && /^(#|a group DM)/.test(text("place")))
				name.run(scope, text("place"), text("at"))
		}
		markLegacy(db, "imported")
	})
