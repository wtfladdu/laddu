/**
 * Scheduled tasks ("every Monday 9am, summarize #sales", "remind me tomorrow at 5"), in the spirit
 * of Hermes Agent's cron (MIT, Nous Research): each run is a fresh Codex turn for the person who set
 * it up, its answer is posted where they asked, and a run can reply [SILENT] to post nothing.
 * Jobs live in .data/schedules.json; the bot checks them every 30 seconds.
 */
import { paths } from "./config"
import { readJson, writeJsonPrivate } from "./files"
import { emptyInbox } from "./inbox"
import { localTime, MAX_WATCHES, minutesOf, type Proactive } from "./proactive"
import { runnerOf, sameSchedule, type Sharing } from "./slack/channel-sharing"

/**
 * A follow-up's condition: it only goes ahead if nobody answered a message. Read from Slack when the
 * job is due, before any agent starts (slack/no-reply.ts).
 */
export type NoReply = {
	channel: string
	/** Replies after this message count. */
	since: string
	/** The thread it's in, when it isn't the first message of one. */
	threadTs?: string
	/** Only an answer from this person counts; missing: anyone's but theirs. */
	from?: string
}

export type Job = {
	id: string
	teamId: string
	userId: string
	/** Short label, e.g. "Weekly #sales summary". */
	name: string
	/** What to do, written to stand on its own: the run starts a fresh conversation. */
	task: string
	/**
	 * Only what the person wrote, when `task` also has other people's text (an automation's event).
	 * The channels it names are the ones the run may read (slack/boundary.ts).
	 */
	said?: string
	/** Five-field cron in `timezone` (recurring), or `at` (once). */
	cron?: string
	at?: string
	timezone: string
	/** Where the answer goes: the thread it was set up in, that channel, or a DM. */
	post: "thread" | "channel" | "dm"
	channel: string
	threadTs: string
	createdAt: string
	/** UTC minute ("2026-10-16T03:30") of the last run, so a minute never runs twice. */
	lastRun?: string
	failures?: number
	/** Paused from the Home tab or `schedule pause`; missing means it runs. */
	paused?: boolean
	/** Off until then; a one-off that comes due meanwhile runs when it's over. */
	snoozedUntil?: string
	/** They pressed Run now: the next check runs it once, whatever its time. Cleared as it starts. */
	runAsked?: boolean
	/** It goes ahead only if nobody answered; once someone has, it's done with. */
	unless?: NoReply
	/** The ready-made job it was set up as (slack/ready-made.ts). */
	ready?: string
	/**
	 * A one-off on hold: a shared one nobody eligible could run (#106), or one that came due while
	 * its owner had paused all background work. Tried again from this time on, or as soon as someone
	 * opts in or takes over, and never reported as missed. Holding doesn't use its retries.
	 */
	waitUntil?: string
	/** A bounded watch, or the check of their event inbox (proactive.ts); missing: an ordinary task. */
	proactive?: Proactive
} & Sharing & {
		/** Recent runs of a shared schedule, so channel members can see its history. */
		runs?: { at: string; outcome: RunOutcome; runner: string }[]
	}

const MAX_JOBS_PER_USER = 20
const TICK_MS = 30_000
/** A one-off job missed by more than this (the bot was down) is reported, not run late. */
const LATE_LIMIT_MS = 6 * 60 * 60 * 1000
/** One-off retries after a failed run, then it's reported as failed (Hermes uses the same ladder). */
const RETRY_DELAYS_MIN = [5, 15, 30]
/** How often a held one-off checks again for someone who can run it. */
const HOLD_RECHECK_MS = 10 * 60_000

const file = `${paths.dataDir}/schedules.json`
let jobs: Job[] | null = null
/** One read, even when several ask first at the same time: they must change one copy. */
let loading: Promise<Job[]> | null = null

async function load(): Promise<Job[]> {
	if (jobs) return jobs
	loading ??= readJson<Job[]>(file).finally(
		() => (loading = null),
	) as Promise<Job[]>
	const read = await loading
	return (jobs ??= read ?? [])
}

/** Proactive runs going on now, by job: pausing or removing the job stops them, wherever it's done. */
let chain: Promise<unknown> = Promise.resolve()
const live = new Map<string, AbortController>()

/** Registers a run so it stops with its job; `end` when it's over. */
export function liveRun(id: string) {
	const run = new AbortController()
	live.set(id, run)
	return {
		signal: run.signal,
		end: () => void (live.get(id) === run && live.delete(id)),
	}
}
export const stopRun = (id: string) => live.get(id)?.abort()

/** Applies a change to the job list and saves it, one change at a time. */
function change<T>(apply: (all: Job[]) => T): Promise<T> {
	const next = chain.then(async () => {
		const all = await load()
		// Only pausing stops a run: Run now can start one that's already paused.
		const paused = new Set(all.filter(job => job.paused).map(job => job.id))
		const result = apply(all)
		await writeJsonPrivate(file, all)
		for (const [id, run] of live) {
			const job = all.find(job => job.id === id)
			if (!job || (job.paused && !paused.has(id))) run.abort()
		}
		return result
	})
	chain = next.catch(() => {})
	return next
}

// ── Time ──────────────────────────────────────────────────────────────────────────────────────

/** Making one costs far more than using it, and there are only as many as people's time zones. */
const formats = new Map<string, Intl.DateTimeFormat>()
function formatIn(timezone: string) {
	let format = formats.get(timezone)
	if (!format) {
		format = new Intl.DateTimeFormat("en-US", {
			timeZone: timezone,
			hourCycle: "h23",
			year: "numeric",
			month: "numeric",
			day: "numeric",
			hour: "numeric",
			minute: "numeric",
			weekday: "short",
		})
		formats.set(timezone, format)
	}
	return format
}

type WallClock = ReturnType<typeof zoned>

/** Wall-clock parts of `date` in `timezone`. */
function zoned(date: Date, timezone: string) {
	const parts = Object.fromEntries(
		formatIn(timezone)
			.formatToParts(date)
			.map(part => [part.type, part.value]),
	)
	const weekday = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(
		parts.weekday!,
	)
	return {
		year: Number(parts.year),
		month: Number(parts.month),
		day: Number(parts.day),
		hour: Number(parts.hour),
		minute: Number(parts.minute),
		weekday,
	}
}

export function validTimezone(timezone: string): boolean {
	try {
		new Intl.DateTimeFormat("en-US", { timeZone: timezone })
		return true
	} catch {
		return false
	}
}

/** "2026-10-16 17:00" in `timezone` → the UTC instant. */
export function zonedToUtc(local: string, timezone: string): Date | null {
	const match = local
		.trim()
		.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})$/)
	if (!match) return null
	const [, y, mo, d, h, mi] = match.map(Number) as [
		number,
		number,
		number,
		number,
		number,
		number,
	]
	// Refuse dates that don't exist ("Feb 31") rather than letting them roll over.
	if (mo < 1 || mo > 12 || d < 1 || h > 23 || mi > 59) return null
	const wanted = Date.UTC(y, mo - 1, d, h, mi)
	if (new Date(wanted).getUTCDate() !== d) return null
	// Guess, see how far off the zone's wall clock is, correct; twice covers DST edges.
	let guess = wanted
	for (let i = 0; i < 2; i++) {
		const seen = zoned(new Date(guess), timezone)
		guess +=
			wanted -
			Date.UTC(
				seen.year,
				seen.month - 1,
				seen.day,
				seen.hour,
				seen.minute,
			)
	}
	// A wall-clock time the zone skips (a DST gap) doesn't come back as asked: refuse it too.
	const seen = zoned(new Date(guess), timezone)
	if (
		Date.UTC(
			seen.year,
			seen.month - 1,
			seen.day,
			seen.hour,
			seen.minute,
		) !== wanted
	)
		return null
	return new Date(guess)
}

/** One cron field ("*", "5", "1-5", "*\/2", "1,15") against a value. */
function fieldMatches(
	field: string,
	value: number,
	min: number,
	max: number,
): boolean {
	return field.split(",").some(part => {
		const [range, stepText] = part.split("/") as [string, string?]
		const step = stepText ? Number(stepText) : 1
		const [from, to] =
			range === "*"
				? [min, max]
				: range.includes("-")
					? range.split("-").map(Number)
					: [Number(range), Number(range)]
		return value >= from! && value <= to! && (value - from!) % step === 0
	})
}

const CRON_FIELD = /^(\*|\d+(-\d+)?)(\/\d+)?(,(\*|\d+(-\d+)?)(\/\d+)?)*$/
/** Allowed values of each cron field: minute, hour, day of month, month, day of week (0 and 7 are Sunday). */
const CRON_RANGES = [
	["minute", 0, 59],
	["hour", 0, 23],
	["day of month", 1, 31],
	["month", 1, 12],
	["day of week", 0, 7],
] as const

/** Why one cron field's numbers fall outside its range, or null. */
function rangeProblem(field: string, index: number): string | null {
	const [name, min, max] = CRON_RANGES[index]!
	for (const part of field.split(",")) {
		const [range, step] = part.split("/") as [string, string?]
		if (step !== undefined && Number(step) < 1)
			return `${name} step must be at least 1`
		if (range === "*") continue
		const [from, to = from] = range.split("-").map(Number) as [
			number,
			number?,
		]
		if (from < min || to! > max || from > to!)
			return `${name} must be in the range ${min}-${max} (got ${range})`
	}
	return null
}

/** Why a cron expression is refused, or null if it's fine. Minimum recurring interval: one minute. */
export function cronProblem(cron: string): string | null {
	const fields = cron.trim().split(/\s+/)
	if (fields.length !== 5)
		return 'use five fields: "minute hour day-of-month month day-of-week"; minimum interval is one minute'
	if (!fields.every(field => CRON_FIELD.test(field)))
		return "only numbers, *, ranges (1-5), lists (1,3) and steps (*/2)"
	for (const [index, field] of fields.entries()) {
		const problem = rangeProblem(field, index)
		if (problem) return problem
	}
	return null
}

/** A cron expression, worked out once: which minutes and hours it allows, and which days. */
type Cron = {
	minutes: boolean[]
	hours: boolean[]
	onDay: (now: WallClock) => boolean
}
const crons = new Map<string, Cron>()
const MAX_CRONS = 1000

function parseCron(cron: string): Cron {
	const known = crons.get(cron)
	if (known) return known
	const [minute, hour, day, month, weekday] = cron.trim().split(/\s+/) as [
		string,
		string,
		string,
		string,
		string,
	]
	const allowed = (field: string, min: number, max: number) =>
		Array.from(
			{ length: max + 1 },
			(_, value) => value >= min && fieldMatches(field, value, min, max),
		)
	const days = allowed(day, 1, 31)
	const months = allowed(month, 1, 12)
	const weekdays = allowed(weekday.replace(/\b7\b/g, "0"), 0, 6)
	// Classic cron: if both day fields are restricted, either may match.
	const either = day !== "*" && weekday !== "*"
	const parsed: Cron = {
		minutes: allowed(minute, 0, 59),
		hours: allowed(hour, 0, 23),
		onDay: now =>
			months[now.month]! &&
			(either
				? days[now.day]! || weekdays[now.weekday]!
				: days[now.day]! && weekdays[now.weekday]!),
	}
	if (crons.size >= MAX_CRONS) crons.clear()
	crons.set(cron, parsed)
	return parsed
}

/** The wall clock in each zone at the minute last asked about: a check asks for every job at once. */
const clocks = new Map<string, { minute: number; now: WallClock }>()
function clockIn(timezone: string, date: Date): WallClock {
	const minute = Math.floor(date.getTime() / 60_000)
	const known = clocks.get(timezone)
	if (known?.minute === minute) return known.now
	const now = zoned(date, timezone)
	clocks.set(timezone, { minute, now })
	return now
}

function cronMatches(cron: string, date: Date, timezone: string): boolean {
	const { minutes, hours, onDay } = parseCron(cron)
	const now = clockIn(timezone, date)
	return minutes[now.minute]! && hours[now.hour]! && onDay(now)
}

/**
 * The next time a job runs, up to ~5 weeks ahead (enough for anything but yearly jobs). It steps over
 * days and hours that can't match, but never further than the clock can be put forward or back, so
 * it finds the same minute as trying each one.
 */
const MAX_SNOOZE_MIN = 14 * 24 * 60
export const SNOOZE_HELP =
	'Give how long to snooze, like "1h" or "3d" (14 days at most), or "tomorrow".'
/**
 * When a snooze ends: "1h", "3d" (14 days at most), or "tomorrow", which is 6:00 so that tomorrow's
 * morning jobs still run. Before 4:00 it's still tonight, so "tomorrow" is that same morning.
 */
export function snoozeEnd(
	text: string,
	timezone: string,
	now = new Date(),
): Date | null {
	if (text.trim().toLowerCase() === "tomorrow") {
		const { day, time } = localTime(now, timezone)
		const next = new Date(`${day}T00:00:00Z`)
		if (time >= "04:00") next.setUTCDate(next.getUTCDate() + 1)
		return zonedToUtc(`${next.toISOString().slice(0, 10)} 06:00`, timezone)
	}
	const minutes = minutesOf(text)
	return minutes && minutes <= MAX_SNOOZE_MIN
		? new Date(now.getTime() + minutes * 60_000)
		: null
}

/** When this one's own snooze ends, or null when it isn't snoozed. */
export function snoozed(
	{ snoozedUntil }: { snoozedUntil?: string },
	now = new Date(),
): Date | null {
	const end = snoozedUntil ? new Date(snoozedUntil) : null
	return end && end > now ? end : null
}

/** The next time a job runs, scanning up to ~5 weeks ahead (enough for anything but yearly jobs). */
export function nextRun(
	job: Pick<Job, "cron" | "at" | "timezone" | "lastRun" | "snoozedUntil">,
	from = new Date(),
): Date | null {
	const awake = snoozed(job, from)?.getTime() ?? 0
	if (job.at)
		return job.lastRun
			? null
			: new Date(Math.max(new Date(job.at).getTime(), awake))
	const { minutes, hours, onDay } = parseCron(job.cron!)
	const start = Math.ceil(Math.max(from.getTime(), awake) / 60_000) * 60_000
	const end = start + 35 * 24 * 60 * 60_000
	for (let t = start; t < end;) {
		const now = zoned(new Date(t), job.timezone)
		const restOfHour = 60 - now.minute
		if (!onDay(now)) {
			// Up to two hours before midnight, in case the day is short; then hour by hour.
			t += Math.max(restOfHour, (22 - now.hour) * 60) * 60_000
			continue
		}
		if (hours[now.hour]) {
			const minute = minutes.indexOf(true, now.minute)
			if (minute === now.minute) return new Date(t)
			if (minute > 0) {
				// Not returned yet: the clock could change within the hour.
				t += (minute - now.minute) * 60_000
				continue
			}
		}
		t += restOfHour * 60_000
	}
	return null
}

export function describeWhen(job: Job): string {
	const next = nextRun(job)
	const when = next
		? new Intl.DateTimeFormat("en-GB", {
				timeZone: job.timezone,
				weekday: "short",
				day: "numeric",
				month: "short",
				hour: "2-digit",
				minute: "2-digit",
			}).format(next)
		: "no upcoming run"
	return job.cron
		? `cron "${job.cron}" (${job.timezone}), next ${when}`
		: `once, ${when} (${job.timezone})`
}

// ── Jobs ──────────────────────────────────────────────────────────────────────────────────────

export const listJobs = async (teamId: string, userId: string) =>
	(await load()).filter(job => job.teamId === teamId && job.userId === userId)

/** Every job in a workspace (shared schedules are found through this). */
export const teamJobs = async (teamId: string) =>
	(await load()).filter(job => job.teamId === teamId)

/** Changes one job atomically; `apply` gets null when it no longer exists. */
export function editJob<T>(
	id: string,
	apply: (job: Job | null, all: Job[]) => T,
): Promise<T> {
	return change(all => apply(all.find(job => job.id === id) ?? null, all))
}

export function addJob(
	job: Omit<Job, "id" | "createdAt">,
	options: { allowDuplicate?: boolean } = {},
): Promise<Job | string> {
	return change(all => {
		const twin = options.allowDuplicate
			? undefined
			: all.find(
					other =>
						other.shared &&
						other.teamId === job.teamId &&
						other.userId !== job.userId &&
						sameSchedule(other, job),
				)
		if (twin)
			return `<#${twin.channel}> already has a shared scheduled task for this: "${twin.name}" (${twin.id}), set up by <@${twin.userId}>. Suggest using it instead of a duplicate: they can see it and pause it on their Home tab, opt in as a backup runner (\`schedule backup ${twin.id} on\`), take over as its runner, or ask <@${twin.userId}> to make them a co-maintainer to change it. Only if they still want a separate one of their own, add it again with --allow-duplicate.`
		if (
			all.filter(
				other =>
					other.teamId === job.teamId && other.userId === job.userId,
			).length >= MAX_JOBS_PER_USER
		)
			return `You already have ${MAX_JOBS_PER_USER} scheduled tasks; remove one first.`
		const { proactive, ready } = job
		// Pressing Save twice, or in Slack and the web app, sets it up once. Projects can each have one.
		if (
			ready &&
			all.some(
				other =>
					other.teamId === job.teamId &&
					other.userId === job.userId &&
					other.ready === ready &&
					(ready !== "update" || other.name === job.name),
			)
		)
			return `“${job.name}” is already set up.`
		if (proactive) {
			const same = all.filter(
				other =>
					other.teamId === job.teamId &&
					other.userId === job.userId &&
					other.proactive?.kind === proactive.kind,
			).length
			if (proactive.kind === "watch" && same >= MAX_WATCHES)
				return `You already have ${MAX_WATCHES} watches; stop one first.`
			if (proactive.kind === "inbox" && same)
				return "Their inbox is already on."
		}
		const created: Job = {
			...job,
			id: crypto.randomUUID().slice(0, 8),
			createdAt: new Date().toISOString(),
		}
		all.push(created)
		return created
	})
}

export async function removeJob(
	teamId: string,
	userId: string,
	id: string,
): Promise<boolean> {
	const removed = await change(all => {
		const index = all.findIndex(
			job =>
				job.id === id && job.teamId === teamId && job.userId === userId,
		)
		return index >= 0 ? all.splice(index, 1)[0]! : null
	})
	// Nothing collected for it is kept.
	if (removed?.proactive?.kind === "inbox")
		await emptyInbox({ teamId, userId })
	return !!removed
}

/**
 * How a run went. "held": a shared task nobody eligible could run, kept for later. "partial": it
 * hit a usage or sign-in limit after it may have done something outside, so it isn't run again;
 * "paused" means it's known to have done nothing yet. "finished": done, and it won't run again.
 */
export type RunOutcome =
	"done" | "failed" | "paused" | "held" | "partial" | "finished"

/** How a caller that isn't an ordinary scheduled task changes a run (see slack/proactive.ts). */
export type RunHooks = {
	signal?: AbortSignal
	/** What the agent is told, in place of the scheduled-task wording. */
	input?: string
	/** The small line above the answer. */
	label?: string
	/** Reads the reply before it's posted: what to post ("" for nothing) and how the run went. */
	read?: (reply: string) => { text: string; outcome: RunOutcome }
	/** Hears why it failed; the run itself then posts nothing about it. */
	onProblem?: (message: string) => void
}

/** Whether a failed run of this job will be tried again (one-offs, on the retry ladder). */
export const willRetry = (job: Job) =>
	Boolean(job.at) && (job.failures ?? 0) < RETRY_DELAYS_MIN.length

/** Whether a job is due now, or a one-off is too late to run ("missed"). */
export function dueNow(job: Job, now: Date): boolean | "missed" {
	if (job.paused || snoozed(job, now)) return false
	if (job.cron)
		return (
			job.lastRun !== now.toISOString().slice(0, 16) &&
			cronMatches(job.cron, now, job.timezone)
		)
	if (!job.at || job.lastRun) return false
	// On hold: it waits as long as it takes, so it's never "missed".
	if (job.waitUntil) return now.getTime() >= new Date(job.waitUntil).getTime()
	// Snoozed past its time: it's due when the snooze ends.
	const at = Math.max(
		new Date(job.at).getTime(),
		new Date(job.snoozedUntil ?? 0).getTime(),
	)
	if (now.getTime() - at > LATE_LIMIT_MS) return "missed"
	return now.getTime() >= at
}

/** When a job runs, as one string: a run is settled against the timing it started with. */
export const timingOf = (job: Pick<Job, "cron" | "at" | "timezone">) =>
	JSON.stringify([job.cron ?? null, job.at ?? null, job.timezone])

/**
 * Records how a run went: history, retries, and whether a one-off is done with. `timing` is the
 * job's timing when the run started (timingOf); if it was moved during the run, the run belongs to
 * the old time, so it's only recorded: the job is neither removed nor marked run at its new time.
 * `asked` is a Run now: a one-off it got done is over, and one it didn't keeps its own time.
 */
export function settleRun(
	id: string,
	outcome: RunOutcome,
	runner?: string,
	timing?: string,
	asked = false,
) {
	return change(all => {
		const index = all.findIndex(job => job.id === id)
		const current = all[index]
		if (!current) return
		const remove = () => all.splice(all.indexOf(current), 1)
		if (current.shared)
			current.runs = [
				...(current.runs ?? []),
				{
					at: new Date().toISOString(),
					outcome,
					runner: runner ?? runnerOf(current),
				},
			].slice(-10)
		if (timing !== undefined && timing !== timingOf(current)) return
		if (outcome === "finished") return void remove()
		if (asked && current.at && outcome !== "done" && outcome !== "partial")
			return void delete current.lastRun
		if (outcome === "done") {
			current.failures = 0
			delete current.waitUntil
			if (current.at) remove()
			return
		}
		if (outcome === "held") {
			// Keep the occurrence and its retries; try again later or once someone can run it.
			if (current.at) {
				current.lastRun = undefined
				current.waitUntil = new Date(
					Date.now() + HOLD_RECHECK_MS,
				).toISOString()
			}
			return
		}
		current.failures = (current.failures ?? 0) + 1
		delete current.waitUntil
		// Stopped part way: running it again could repeat what it already did.
		if (outcome === "partial") {
			if (current.at) remove()
			return
		}
		// One-off: try again on the ladder, then give up (the runner has posted why).
		const delay = RETRY_DELAYS_MIN[current.failures - 1]
		if (current.at && delay !== undefined) {
			current.at = new Date(Date.now() + delay * 60_000).toISOString()
			current.lastRun = undefined
		} else if (current.at) remove()
	})
}

/** The scheduler running in this process, so Run now doesn't wait for the next check. */
let active: { running: Set<string>; wake: () => void } | undefined

/** Runs a job once, now; its own times stay as they are. "running": it's at it already. */
export async function askRun(
	id: string,
): Promise<"asked" | "running" | "gone"> {
	if (active?.running.has(id)) return "running"
	const found = await editJob(id, job => {
		if (job) job.runAsked = true
		return !!job
	})
	if (found) active?.wake()
	return found ? "asked" : "gone"
}

/**
 * Starts the 30-second check. `run` does one job (a Codex turn plus posting) and reports how it
 * went; `asked` when someone pressed Run now. `missed` reports a one-off the bot was down for.
 */
export function startScheduler(handlers: {
	run: (job: Job, asked: boolean) => Promise<RunOutcome>
	/** Whether its owner has all their background work off: then it isn't started or used up. */
	off?: (job: Job) => Promise<boolean>
	missed: (job: Job) => Promise<void>
	/** Who actually ran a shared job's run, for its history; the stored runner may have changed. */
	ranAs?: (id: string) => string | undefined
}) {
	const running = new Set<string>()
	/** The same runs, each until its result is saved. */
	const runs = new Set<Promise<void>>()

	const check = async () => {
		const now = new Date()
		const minute = now.toISOString().slice(0, 16)
		for (const job of [...(await load())]) {
			if (running.has(job.id)) continue
			const asked = !!job.runAsked
			const due = asked || dueNow(job, now)
			if (!due) continue
			if (!asked && (await handlers.off?.(job))) {
				// A one-off isn't lost: it runs once they turn things on again.
				if (job.at && !job.waitUntil)
					await editJob(job.id, stored => {
						if (stored) stored.waitUntil = now.toISOString()
					})
				continue
			}
			if (due === "missed") {
				await change(() => void removeFrom(job.id))
				void handlers
					.missed(job)
					.catch(error =>
						console.warn("[scheduler] missed note failed:", error),
					)
				continue
			}
			const timing = timingOf(job)
			// Claimed before it starts, unless it was removed or paused a moment ago.
			const claimed = await editJob(job.id, stored => {
				if (!stored || (!asked && stored.paused)) return false
				stored.lastRun = minute
				delete stored.runAsked
				running.add(job.id)
				return true
			})
			if (!claimed) continue
			const run = handlers
				.run(job, asked)
				.catch((): RunOutcome => "failed")
				.then(outcome =>
					settleRun(
						job.id,
						outcome,
						handlers.ranAs?.(job.id),
						timing,
						asked,
					),
				)
				.catch(error =>
					console.error("[scheduler] couldn't save a run:", error),
				)
				.finally(() => {
					running.delete(job.id)
					runs.delete(run)
				})
			runs.add(run)
		}
	}
	/** One check at a time: a slow one would still go by its own, older minute after the next began. */
	let last: Promise<void> = Promise.resolve()
	const tick = () => (last = last.catch(() => {}).then(check))

	const removeFrom = (id: string) => {
		const index = jobs!.findIndex(job => job.id === id)
		if (index >= 0) jobs!.splice(index, 1)
	}

	const wake = () =>
		void tick().catch(error =>
			console.error("[scheduler] tick failed:", error),
		)
	const mine = { running, wake }
	active = mine
	const timer = setInterval(wake, TICK_MS)
	wake()
	return {
		tick,
		/** Once every run going on now has ended and is saved. */
		settled: async () => void (await Promise.all(runs)),
		stop: () => {
			clearInterval(timer)
			if (active === mine) active = undefined
		},
	}
}
