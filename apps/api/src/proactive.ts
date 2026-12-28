/**
 * Work laddu does without being asked each time (#78), kept small on purpose: bounded watches
 * ("tell me when the deploy finishes") and the check of a person's event inbox (inbox.ts). Both are
 * scheduled jobs (scheduler.ts), so they're listed, paused and removed like any other. This file has
 * what's theirs alone (the limits, how many checks were used today, the log of what laddu did) and
 * each person's one switch for all background work, scheduled tasks and automations included (#28).
 * slack/proactive.ts runs them.
 */
import { paths } from "./config"
import { readJson, writeJsonPrivate } from "./files"

type Person = { teamId: string; userId: string }

/** What makes a scheduled job proactive work, and where it is with it. */
export type Proactive = Watch | InboxCheck
export type Watch = {
	kind: "watch"
	/** It ends at this time, or after this many checks, whatever it has found. */
	until: string
	maxChecks: number
	/** Counted before each check starts, so one that crashes the bot still uses it up. */
	checks: number
	/** Progress messages posted so far. */
	updates: number
	/** What the last check saw, so the next one (a fresh conversation) can tell what changed. */
	note?: string
	retryAt?: string
}
export type InboxCheck = {
	kind: "inbox"
	/** Channels where every message counts; elsewhere only messages that mention them. */
	channels: string[]
	retryAt?: string
}

export const MAX_WATCHES = 5
export const MAX_CHECKS = 200
const DEFAULT_CHECKS = 100
/** Progress messages one watch may post before its last one. */
export const MAX_UPDATES = 10
/** Checks in a row that may fail before it's paused and they're told. */
export const MAX_FAILURES = 3
const MAX_WATCH_MS = 14 * 24 * 60 * 60_000
const DEFAULT_WATCH_MS = 24 * 60 * 60_000
const LOG_LENGTH = 50

/** After each failure it waits longer, so a short outage doesn't use up its chances. */
export const retryDelay = (failures: number) => failures * 30 * 60_000

// ── Timing ────────────────────────────────────────────────────────────────────────────────────

const UNITS: Record<string, number> = { m: 1, h: 60, d: 24 * 60 }
/** "10m", "2h" or "3d" as minutes, or null. */
export function minutesOf(text: string): number | null {
	const [, amount, unit] = /^(\d{1,5})\s*([mhd])$/i.exec(text.trim()) ?? []
	return amount ? Number(amount) * UNITS[unit!.toLowerCase()]! : null
}

/** Intervals that divide an hour or a day evenly, so cron can say them. */
const INTERVALS = [
	...[5, 10, 15, 20, 30],
	...[1, 2, 3, 4, 6, 8, 12, 24].map(hours => hours * 60),
]
export const INTERVALS_TEXT =
	"5m, 10m, 15m, 20m, 30m, 1h, 2h, 3h, 4h, 6h, 8h, 12h or 24h"

/** Wall-clock day ("2026-12-25") and time ("09:05") in a time zone. */
export function localTime(date: Date, timezone: string) {
	const parts = Object.fromEntries(
		new Intl.DateTimeFormat("en-US", {
			timeZone: timezone,
			hourCycle: "h23",
			year: "numeric",
			month: "2-digit",
			day: "2-digit",
			hour: "2-digit",
			minute: "2-digit",
		})
			.formatToParts(date)
			.map(part => [part.type, part.value]),
	)
	return {
		day: `${parts.year}-${parts.month}-${parts.day}`,
		time: `${parts.hour}:${parts.minute}`,
	}
}

/**
 * Every `minutes`, counted from now, as cron: people who start at different minutes are checked at
 * different minutes, rather than everyone on the hour. Null for an interval it doesn't take.
 */
export function everyAsCron(
	minutes: number,
	timezone: string,
	now = new Date(),
): string | null {
	if (!INTERVALS.includes(minutes)) return null
	const [hour, minute] = localTime(now, timezone)
		.time.split(":")
		.map(Number) as [number, number]
	if (minutes < 60) return `${minute % minutes}-59/${minutes} * * * *`
	const hours = minutes / 60
	if (hours === 1) return `${minute} * * * *`
	if (hours === 24) return `${minute} ${hour} * * *`
	return `${minute} ${hour % hours}-23/${hours} * * *`
}

/** A watch's bounds from what was asked for, or why they're refused. */
export function watchBounds(
	input: { every?: unknown; for?: unknown; checks?: unknown },
	timezone: string,
	now = new Date(),
): { cron: string; watch: Watch } | string {
	const every = minutesOf(String(input.every ?? "15m"))
	const cron = every && everyAsCron(every, timezone, now)
	if (!cron) return `Give --every as ${INTERVALS_TEXT}.`
	const asked = input.for === undefined ? null : minutesOf(String(input.for))
	if (input.for !== undefined && !asked)
		return 'Give --for as how long to keep watching, like "90m", "6h" or "3d".'
	const lasts = asked ? asked * 60_000 : DEFAULT_WATCH_MS
	if (lasts > MAX_WATCH_MS) return "A watch can last at most 14 days."
	if (lasts < every * 60_000)
		return "It would end before its first check: watch for longer, or check more often."
	const checks = input.checks === undefined ? null : Number(input.checks)
	if (
		checks !== null &&
		!(Number.isInteger(checks) && checks >= 1 && checks <= MAX_CHECKS)
	)
		return `--checks must be a whole number from 1 to ${MAX_CHECKS}.`
	return {
		cron,
		watch: {
			kind: "watch",
			until: new Date(now.getTime() + lasts).toISOString(),
			maxChecks:
				checks ??
				Math.min(DEFAULT_CHECKS, Math.floor(lasts / (every * 60_000))),
			checks: 0,
			updates: 0,
		},
	}
}

// ── What a check answered ─────────────────────────────────────────────────────────────────────

/**
 * A watch check's reply: `[SILENT]` for nothing new, `[DONE]` in front of the last message, or a
 * progress message; any of them with a closing `[NOTE] …` line for the next check.
 */
export function readCheck(reply: string): {
	done: boolean
	text: string
	note?: string
} {
	let text = reply.trim()
	const note = /(?:^|\n)[ \t]*\[NOTE\][ \t]*([^\n]*)$/i.exec(text)
	if (note) text = text.slice(0, note.index).trim()
	const done = /^\[DONE\]/i.test(text)
	if (done) text = text.slice("[DONE]".length).trim()
	if (/^\[SILENT\]$/i.test(text)) text = ""
	const kept = note?.[1]?.trim().slice(0, 500)
	return { done, text, ...(kept ? { note: kept } : {}) }
}

// ── Each person's switch, quiet hours, count and log ──────────────────────────────────────────

export type Quiet = { from: string; to: string }
export type LogEntry = {
	at: string
	/** The watch or inbox check it's about. */
	name: string
	what: string
}
export type Controls = {
	/** All their background work is off until they turn it back on. */
	paused?: boolean
	/** Or off until then. */
	snoozedUntil?: string
	quiet?: Quiet
	/** The local day `runs` counts. */
	day?: string
	runs?: number
	log?: LogEntry[]
}

const file = () => `${paths.dataDir}/proactive.json`
let chain: Promise<unknown> = Promise.resolve()
const personKey = (person: Person) => `${person.teamId}-${person.userId}`
type Store = Record<string, Controls>

/** Applies a change to one person's controls and saves it, one change at a time. */
function change<T>(person: Person, apply: (mine: Controls) => T): Promise<T> {
	const next = chain.then(async () => {
		const all = (await readJson<Store>(file())) ?? {}
		const mine = (all[personKey(person)] ??= {})
		const result = apply(mine)
		await writeJsonPrivate(file(), all)
		return result
	})
	chain = next.catch(() => {})
	return next
}

export async function controls(person: Person): Promise<Controls> {
	await chain
	return ((await readJson<Store>(file())) ?? {})[personKey(person)] ?? {}
}

/** Turns all their background work off, for good or until a time, or on again (null). */
export const setOff = (person: Person, off: "paused" | Date | null) =>
	change(person, mine => {
		delete mine.paused
		delete mine.snoozedUntil
		if (off === "paused") mine.paused = true
		else if (off) mine.snoozedUntil = off.toISOString()
	})

/** Whether all their background work is off now, and until when ("paused" has no end). */
export function offNow(
	mine: Controls,
	now = new Date(),
): "paused" | Date | null {
	if (mine.paused) return "paused"
	const end = mine.snoozedUntil ? new Date(mine.snoozedUntil) : null
	return end && end > now ? end : null
}
export const backgroundOff = async (person: Person, now = new Date()) =>
	offNow(await controls(person), now)

export const setQuiet = (person: Person, quiet: Quiet | null) =>
	change(person, mine => {
		if (quiet) mine.quiet = quiet
		else delete mine.quiet
	})

/** "22:00-08:00" as quiet hours; null when it isn't two different times. */
export function quietOf(text: string): Quiet | null {
	const [, from, to] =
		/^([01]\d|2[0-3]):([0-5]\d)-([01]\d|2[0-3]):([0-5]\d)$/.test(
			text.trim(),
		)
			? /^(.{5})-(.{5})$/.exec(text.trim())!
			: []
	return from && to && from !== to ? { from, to } : null
}

/** Whether it's quiet now; hours can run past midnight. */
export function isQuiet(
	quiet: Quiet | undefined,
	timezone: string,
	now = new Date(),
): boolean {
	if (!quiet) return false
	const { time } = localTime(now, timezone)
	return quiet.from < quiet.to
		? time >= quiet.from && time < quiet.to
		: time >= quiet.from || time < quiet.to
}

/**
 * Counts one agent run against their day before it starts. "full" when the day's are used up, and
 * "just-full" the first time that happens, so it's logged once.
 */
export const countRun = (
	person: Person,
	timezone: string,
	limit: number,
	now = new Date(),
): Promise<"ok" | "full" | "just-full"> =>
	change(person, mine => {
		const { day } = localTime(now, timezone)
		if (mine.day !== day) {
			mine.day = day
			mine.runs = 0
		}
		const runs = (mine.runs = (mine.runs ?? 0) + 1)
		if (runs <= limit) return "ok"
		mine.runs = limit + 1
		return runs === limit + 1 ? "just-full" : "full"
	})

/** How many they've used today. */
export const runsToday = (
	mine: Controls,
	timezone: string,
	limit: number,
	now = new Date(),
) =>
	mine.day === localTime(now, timezone).day
		? Math.min(mine.runs ?? 0, limit)
		: 0

/** Adds a line to their activity log. */
export const record = (person: Person, name: string, what: string) =>
	change(person, mine => {
		mine.log = [
			...(mine.log ?? []),
			{ at: new Date().toISOString(), name, what: what.slice(0, 300) },
		].slice(-LOG_LENGTH)
	})
