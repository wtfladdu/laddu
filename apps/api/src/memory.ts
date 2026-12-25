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
import { coverage, type Kind, kindOf, relate, topicOf } from "./memory-text"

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

/** How long a note lasts after it was last saved. */
export const NOTE_DAYS = 30
const DAY = 24 * 60 * 60 * 1000
/** Kept per person, to explain a turn or a change afterwards. */
const KEEP_CHANGES = 200
const KEEP_BRIEFS = 50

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
			kind TEXT, -- "rule", "fact" or "note"; NULL (from before): what its words say
			topic TEXT, -- the one-value thing it's about: a newer entry on it replaces this one
			at TEXT, -- when it was last saved or said again
			said INTEGER NOT NULL DEFAULT 1, -- how many times they've said it
			UNIQUE (scope, text)
		);
		CREATE TABLE IF NOT EXISTS changes (
			id INTEGER PRIMARY KEY,
			at TEXT NOT NULL,
			scope TEXT NOT NULL,
			entry INTEGER NOT NULL, -- the entry it's about or that took its place; 0 when neither is left
			what TEXT NOT NULL,
			was TEXT, -- the text that went, if any
			why TEXT NOT NULL,
			by TEXT NOT NULL -- "agent", "review", "person" or "laddu"
		);
		CREATE TABLE IF NOT EXISTS briefs (
			id INTEGER PRIMARY KEY,
			at TEXT NOT NULL,
			scope TEXT NOT NULL,
			brief TEXT NOT NULL -- what a turn was given and why, as JSON (agent/brief.ts)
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
	const columns = new Set(
		db
			.query<{ name: string }, []>("PRAGMA table_info(entries)")
			.all()
			.map(({ name }) => name),
	)
	for (const column of [
		"kind TEXT",
		"topic TEXT",
		"at TEXT",
		"said INTEGER NOT NULL DEFAULT 1",
	])
		if (!columns.has(column.split(" ")[0]!))
			db.exec(`ALTER TABLE entries ADD COLUMN ${column}`)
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

export type Entry = {
	id: number
	scope: string
	text: string
	kind: Kind
	topic: string | null
	/** ISO time; "" for entries from before it was kept. */
	at: string
	said: number
}

const rowsIn = (db: Database, scope: string): Entry[] =>
	db
		.query<
			Omit<Entry, "kind" | "at"> & {
				kind: Kind | null
				at: string | null
			},
			[string]
		>(
			"SELECT id, scope, text, kind, topic, at, said FROM entries WHERE scope = ? ORDER BY id",
		)
		.all(scope)
		.map(row => ({
			...row,
			kind: row.kind ?? kindOf(row.text),
			topic: row.topic ?? topicOf(row.text),
			at: row.at ?? "",
		}))

const entriesIn = (db: Database, scope: string) =>
	rowsIn(db, scope).map(({ text }) => text)

const over = (scope: string, entries: string[]) => {
	const limit = limitOf(scope)
	return size(entries) > limit.chars || entries.length > limit.entries
}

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

/** Who's changing it. "review": the background review, which no person is watching. */
export type By = "agent" | "review" | "person"

function note(
	db: Database,
	change: {
		scope: string
		entry: number
		what: string
		was?: string
		why: string
		by: By | "laddu"
	},
) {
	db.query(
		"INSERT INTO changes (at, scope, entry, what, was, why, by) VALUES ($at, $scope, $entry, $what, $was, $why, $by)",
	).run({ at: new Date().toISOString(), was: null, ...change })
	db.query(
		"DELETE FROM changes WHERE id <= (SELECT MAX(id) FROM changes) - ?",
	).run(KEEP_CHANGES)
}

/** Takes an entry out, and what it once said: forgetting something leaves no copy. */
function forget(db: Database, scope: string, { id, text }: Entry) {
	db.query("DELETE FROM entries WHERE id = ?").run(id)
	db.query(
		"DELETE FROM changes WHERE scope = ? AND (entry = ? OR was = ?)",
	).run(scope, id, text)
}

/** Drops an entry that made way for `by` (0: nothing did), and keeps what it said in the changes. */
function drop(
	db: Database,
	entry: Entry,
	what: string,
	why: string,
	by: By | "laddu",
	successor = 0,
) {
	db.query("DELETE FROM entries WHERE id = ?").run(entry.id)
	db.query("UPDATE changes SET entry = ? WHERE entry = ?").run(
		successor,
		entry.id,
	)
	note(db, {
		scope: entry.scope,
		entry: successor,
		what,
		was: entry.text,
		why,
		by,
	})
}

function expire(db: Database, scope: string) {
	const before = new Date(Date.now() - NOTE_DAYS * DAY).toISOString()
	const old = rowsIn(db, scope).filter(
		({ kind, at }) => kind === "note" && at < before,
	)
	for (const entry of old)
		drop(db, entry, "expired", `note older than ${NOTE_DAYS} days`, "laddu")
	return old.length
}

export type Change =
	| {
			op: "add"
			scope: string
			text: string
			kind?: Kind
			topic?: string
	  }
	| {
			op: "replace"
			scope: string
			/** The whole entry as it is now. */
			was: string
			text: string
			kind?: Kind
			topic?: string
	  }
	| { op: "remove"; scope: string; was: string }

export type Changed = {
	scope: string
	text: string
	/** kept: it was there already, and now counts as said once more. */
	did: "added" | "kept" | "replaced" | "removed"
	/** What it took the place of. */
	instead: { text: string; why: string }[]
	/** Notes dropped to make room for it. */
	dropped: string[]
	/** Other entries that may be about the same thing, for the agent to sort out. */
	related: string[]
}

/** A note never takes the place of something lasting. */
const comparable = (old: Kind, next: Kind) =>
	(old === "note") === (next === "note")

function put(
	db: Database,
	op: Extract<Change, { op: "add" | "replace" }>,
	by: By,
): Changed {
	const { scope } = op
	const text = checked(op.text)
	if (by !== "person" && scope === GLOBAL) refuseTied(text)
	const topic = op.topic
		? checked(op.topic).toLowerCase().slice(0, 40)
		: topicOf(text)
	const rows = rowsIn(db, scope)
	const at = new Date().toISOString()
	const result: Changed = {
		scope,
		text,
		did: "added",
		instead: [],
		dropped: [],
		related: [],
	}

	let target =
		op.op === "replace" ? rows.find(row => row.text === op.was) : undefined
	if (op.op === "replace" && !target) throw gone()
	if (
		op.op === "replace" &&
		text !== op.was &&
		rows.some(row => row.text === text)
	)
		throw new MemoryProblem("That's already remembered.", 409)
	const kind = op.kind ?? target?.kind ?? kindOf(text)
	if (kind === "note" && scope === GLOBAL)
		throw new MemoryProblem(
			"Global memory only has what lasts. Save a note as channel memory.",
		)

	let said = target?.said ?? 1
	const replaced: Entry[] = []
	// Editing one entry on the Memory page changes that one, whatever the others say.
	if (op.op === "add" || by !== "person")
		for (const row of rows) {
			if (row === target) continue
			if (row.text !== text && !comparable(row.kind, kind)) continue
			const relation = relate(row, { text, topic, kind })
			if (!relation) continue
			if (relation.as === "related") result.related.push(row.text)
			else if (
				relation.as === "replaces" ||
				(relation.as === "same" && op.op === "replace")
			) {
				result.instead.push({ text: row.text, why: relation.why })
				replaced.push(row)
				if (["reworded", "says more"].includes(relation.why))
					said = Math.max(said, row.said + 1)
			} else if (!target) {
				target = row
				result.did = "kept"
				said = row.said + 1
			}
		}

	if (result.did === "kept") {
		db.query(
			"UPDATE entries SET at = ?, said = ?, kind = ? WHERE id = ?",
		).run(
			at,
			said,
			// Saying it again can make it last longer, never less.
			target!.kind === "rule" || !op.kind || op.kind === "note"
				? target!.kind
				: op.kind,
			target!.id,
		)
		note(db, {
			scope,
			entry: target!.id,
			what: "said again",
			why: `${said} times`,
			by,
		})
		return { ...result, instead: [], text: target!.text }
	}

	// The oldest entry it replaces becomes it, so it keeps its place.
	const place = target ?? replaced[0]
	for (const row of replaced)
		if (row !== place)
			drop(
				db,
				row,
				"replaced",
				result.instead.find(one => one.text === row.text)!.why,
				by,
				place!.id,
			)
	if (!place) {
		const { lastInsertRowid } = db
			.query(
				"INSERT INTO entries (scope, text, kind, topic, at) VALUES (?, ?, ?, ?, ?)",
			)
			.run(scope, text, kind, topic, at)
		note(db, {
			scope,
			entry: Number(lastInsertRowid),
			what: "added",
			why: kind,
			by,
		})
		return result
	}
	db.query(
		"UPDATE entries SET text = ?, kind = ?, topic = ?, at = ?, said = ? WHERE id = ?",
	).run(text, kind, topic, at, said, place.id)
	if (place.text !== text)
		note(db, {
			scope,
			entry: place.id,
			what: "replaced",
			was: place.text,
			why:
				result.instead.find(one => one.text === place.text)?.why ??
				"edited",
			by,
		})
	return { ...result, did: "replaced" }
}

/**
 * All of it or none of it. Limits only count at the end, so one batch can shorten and add; over
 * the limit, the oldest notes go first, and rules and facts never go by themselves.
 */
function change(db: Database, ops: Change[], by: By): Changed[] {
	const scopes = [...new Set(ops.map(({ scope }) => scope))]
	const before = new Map(
		scopes.map(scope => {
			expire(db, scope)
			return [scope, rowsIn(db, scope)] as const
		}),
	)
	const done = ops.map((op): Changed => {
		if (op.op !== "remove") return put(db, op, by)
		const row = rowsIn(db, op.scope).find(({ text }) => text === op.was)
		if (!row) throw gone()
		forget(db, op.scope, row)
		return {
			scope: op.scope,
			text: op.was,
			did: "removed",
			instead: [],
			dropped: [],
			related: [],
		}
	})
	if (by === "review") keepRules(db, before, ops, done)
	for (const scope of scopes) {
		const written = new Set(
			done.filter(one => one.scope === scope).map(({ text }) => text),
		)
		const notes = rowsIn(db, scope)
			.filter(({ kind, text }) => kind === "note" && !written.has(text))
			.sort((a, b) => a.at.localeCompare(b.at))
		while (notes.length && over(scope, entriesIn(db, scope))) {
			const oldest = notes.shift()!
			drop(db, oldest, "dropped", "made room", "laddu")
			done.findLast(one => one.scope === scope)!.dropped.push(oldest.text)
		}
		fits(
			scope,
			before.get(scope)!.map(({ text }) => text),
			entriesIn(db, scope),
		)
	}
	return done
}

/** A review tidies: it can merge and reword what they asked for, not decide it no longer holds. */
function keepRules(
	db: Database,
	before: Map<string, Entry[]>,
	ops: Change[],
	done: Changed[],
) {
	const replaced = new Set(
		done.flatMap(({ instead }) => instead.map(({ text }) => text)),
	)
	for (const [scope, rows] of before) {
		const now = rowsIn(db, scope)
		for (const rule of rows) {
			if (
				rule.kind !== "rule" ||
				replaced.has(rule.text) ||
				now.some(({ text }) => text === rule.text)
			)
				continue
			const reworded = ops.find(
				op =>
					op.op === "replace" &&
					op.scope === scope &&
					op.was === rule.text,
			)
			// Its own new wording may differ; another rule has to say all of it, or "never email Acme"
			// would pass for "never email Zeus".
			const kept = now.some(
				next =>
					next.kind === "rule" &&
					(coverage(rule.text, next.text) >=
						(reworded &&
						"text" in reworded &&
						reworded.text.trim() === next.text
							? 0.5
							: 1) ||
						(rule.topic !== null && rule.topic === next.topic)),
			)
			if (!kept)
				throw new MemoryProblem(
					`Refused: a review can't drop something they asked for ("${rule.text}"). Merge it into another rule that says all of it, or leave it.`,
				)
		}
	}
}

export const list = (person: Person, scope: string) =>
	using(person, db => entriesIn(db, scope))

/** What a turn can be given: everything there, once notes past their time are gone. */
export const entries = (person: Person, scope: string) =>
	using(person, db => {
		expire(db, scope)
		return rowsIn(db, scope)
	})

/** Makes several changes at once: either all of them, or none and the reason. */
export const apply = (person: Person, ops: Change[], by: By) =>
	using(person, db => change(db, ops, by))

/** False when it was already there. `byAgent`: only the person may put a place's facts in Global. */
export async function add(
	person: Person,
	scope: string,
	text: string,
	{ byAgent = false } = {},
): Promise<boolean> {
	const [done] = await apply(
		person,
		[{ op: "add", scope, text }],
		byAgent ? "agent" : "person",
	)
	return done!.did !== "kept"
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
	await apply(
		person,
		[{ op: "replace", scope, was, text }],
		byAgent ? "agent" : "person",
	)
}

export const remove = (person: Person, scope: string, was: string) =>
	apply(person, [{ op: "remove", scope, was }], "person")

/**
 * Before a review: expires old notes, and settles entries saved before newer ones replaced older
 * ones (or edited since). Returns how many went.
 */
export const tidy = (person: Person, scope: string) =>
	using(person, db => {
		let went = expire(db, scope)
		const rows = rowsIn(db, scope).sort(
			(a, b) => a.at.localeCompare(b.at) || a.id - b.id,
		)
		rows.forEach((old, index) => {
			for (const next of rows.slice(index + 1)) {
				if (!comparable(old.kind, next.kind)) continue
				const relation = relate(old, next)
				if (!relation || relation.as === "related") continue
				drop(db, old, "replaced", relation.why, "laddu", next.id)
				went++
				return
			}
		})
		return went
	})

/** How full a memory is, 0 to 1 (more for one from before there were limits). */
export const fullness = (person: Person, scope: string) =>
	using(person, db => {
		const saved = entriesIn(db, scope)
		const limit = limitOf(scope)
		return Math.max(size(saved) / limit.chars, saved.length / limit.entries)
	})

/** Whether an agent has saved or changed anything in these memories since then. */
export const changedSince = (person: Person, scopes: string[], at: string) =>
	using(person, db =>
		db
			.query<{ scope: string }, [string]>(
				"SELECT scope FROM changes WHERE at >= ? AND by IN ('agent', 'review')",
			)
			.all(at)
			.some(({ scope }) => scopes.includes(scope)),
	)

/** The person makes a channel's memory Global. Only they can: agents have no way to. */
export const makeGlobal = (person: Person, scope: string, was: string) =>
	using(person, db => {
		if (!entriesIn(db, scope).includes(was)) throw gone()
		const before = entriesIn(db, GLOBAL)
		const entry = rowsIn(db, scope).find(({ text }) => text === was)!
		if (!before.includes(was)) {
			// Global has no notes: making one Global is saying that it lasts.
			const kind = entry.kind === "note" ? undefined : entry.kind
			change(
				db,
				[{ op: "add", scope: GLOBAL, text: was, kind }],
				"person",
			)
		}
		forget(db, scope, entry)
	})

/** Forgets every memory, or one scope's. Past conversations stay. */
export const clear = (person: Person, scope?: string) =>
	using(person, db => {
		for (const table of ["entries", "changes", "briefs"])
			if (scope === undefined) db.exec(`DELETE FROM ${table}`)
			else db.query(`DELETE FROM ${table} WHERE scope = ?`).run(scope)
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

const KINDS: [Kind, string][] = [
	["rule", "Rules (they asked for these)"],
	["fact", "Facts"],
	["note", `Notes (each goes ${NOTE_DAYS} days after it was last saved)`],
]

/** An entry on one line, with how often they've had to say it. */
export const line = ({ text, said }: Pick<Entry, "text" | "said">) =>
	`- ${text.replace(/\s*\n\s*/g, " / ")}${said > 1 ? ` (said ${said} times)` : ""}`

const block = (title: string, scope: string, rows: Entry[]) => {
	const limit = limitOf(scope)
	const used = size(rows.map(({ text }) => text))
	return [
		`${title} [${used.toLocaleString("en")}/${limit.chars.toLocaleString("en")} chars, ${rows.length}/${limit.entries} entries]`,
		...KINDS.flatMap(([kind, heading]) => {
			const found = rows.filter(row => row.kind === kind)
			return found.length ? [`${heading}:`, ...found.map(line)] : []
		}),
	].join("\n")
}

/** Everything this conversation can read, for `memory show`. Empty when there's nothing. */
export const render = (person: Person, scope: string) =>
	using(person, db => {
		const global = rowsIn(db, GLOBAL)
		const here = rowsIn(db, scope)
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

// ---- why it did what it did ---------------------------------------------------------------------

/** What a turn was given from memory and skills, and why. Texts stay in the entries. */
export type Brief = {
	thread: string
	given: { id: number; mark: string; why: string }[]
	left: { id: number; mark: string; why: string }[]
	skills: { name: string; score: number; words: string[] }[]
	/** Characters of memory it was given. */
	chars: number
}

/** Tells an entry that changed since from the one a brief was about. */
export const mark = (text: string) => Bun.hash(text).toString(36)

export const saveBrief = (person: Person, scope: string, brief: Brief) =>
	using(person, db => {
		db.query("INSERT INTO briefs (at, scope, brief) VALUES (?, ?, ?)").run(
			new Date().toISOString(),
			scope,
			JSON.stringify(brief),
		)
		db.query(
			"DELETE FROM briefs WHERE id <= (SELECT MAX(id) FROM briefs) - ?",
		).run(KEEP_BRIEFS)
	})

/** What this conversation's last turns were given, for `memory why`. */
export const why = (person: Person, scope: string, count?: unknown) =>
	using(person, db => {
		const now = new Map(
			[...rowsIn(db, GLOBAL), ...rowsIn(db, scope)].map(row => [
				row.id,
				row,
			]),
		)
		const said = ({ id, mark: then, why }: Brief["given"][number]) => {
			const entry = now.get(id)
			return `  - ${entry && mark(entry.text) === then ? `“${entry.text}”` : "(an entry that has changed or gone since)"}: ${why}`
		}
		const rows = db
			.query<{ at: string; brief: string }, [string, number]>(
				"SELECT at, brief FROM briefs WHERE scope = ? ORDER BY id DESC LIMIT ?",
			)
			.all(scope, bounded(count, 3))
		return rows.length
			? rows
					.map(({ at, brief }) => {
						const { thread, given, left, skills, chars } =
							JSON.parse(brief) as Brief
						return [
							`${at.slice(0, 19).replace("T", " ")} UTC  thread ${thread}  (${chars} characters of memory)`,
							given.length ? " Given:" : " Given nothing.",
							...given.map(said),
							...(left.length ? [" Left out:"] : []),
							...left.map(said),
							...(skills.length ? [" Skills pointed out:"] : []),
							...skills.map(
								({ name, score, words }) =>
									`  - ${name}: score ${score}, for ${words.join(", ")}`,
							),
						].join("\n")
					})
					.join("\n\n")
			: "No turns here yet."
	})

/** What changed in the memory this conversation reads, newest first, for `memory history`. */
export const history = (person: Person, scope: string, count?: unknown) =>
	using(person, db => {
		const now = new Map(
			[...rowsIn(db, GLOBAL), ...rowsIn(db, scope)].map(row => [
				row.id,
				row.text,
			]),
		)
		const who = {
			agent: "you",
			review: "background review",
			person: "them",
			laddu: "automatic",
		}
		const rows = db
			.query<
				{
					at: string
					scope: string
					entry: number
					what: string
					was: string | null
					why: string
					by: keyof typeof who
				},
				[string, number]
			>(
				`SELECT * FROM changes WHERE scope IN ('${GLOBAL}', ?) ORDER BY id DESC LIMIT ?`,
			)
			.all(scope, bounded(count, 20))
		return rows.length
			? rows
					.map(row => {
						const text = now.get(row.entry)
						return `${row.at.slice(0, 16).replace("T", " ")} UTC  ${row.scope === GLOBAL ? "global" : "channel"}  ${row.what} (${row.why}; ${who[row.by]})${row.was ? `  was “${row.was}”` : ""}${text ? `  now “${text}”` : ""}`
					})
					.join("\n")
			: "Nothing has changed yet."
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
