/**
 * Turns in progress, on disk, so a restart can pick up what it cut off (idea from Hermes Agent's
 * gateway). An entry is written when a turn starts, gets its reply message once posted, and is
 * kept after an interruption until the requester resumes, supersedes or cancels it.
 */
import type { AgentId } from "./agent/agents"
import type { Failure } from "./agent/errors"
import type { OutFile } from "./agent/turn"
import type { Step, Todos } from "./agent/steps"
import { paths } from "./config"
import { readJson, writeJsonPrivate } from "./files"
import { sessionKey } from "./sessions"
import type { Trigger } from "./slack/context"

export type Checkpoint = {
	agent: AgentId
	audience: string
	sourceTs: string
	sourceVersion?: string
	threadId?: string
	/** Only text Slack acknowledged, after key masking. */
	shown?: string
	todos?: Todos
	steps?: Pick<Step, "id" | "title" | "status">[]
	files?: string[]
	outboxes?: string[]
	/** Interim slack post messages, acknowledged separately from the final answer. */
	posting?: number
	posted?: { name: string; digest: string }[]
	postedText?: string[]
	/** A crash during delivery leaves an ambiguous result. Never resend it automatically. */
	delivery?: "sending" | "sent"
}

export type Interruption = Failure["kind"] | "restart"

export type Inflight = {
	checkpoint?: Checkpoint
	interrupted?: { at: number; reason: Interruption }
	trigger: Trigger
	startedAt: number
	/** The reply message, once posted; `streaming` says whether it's a Slack stream. */
	reply?: { ts: string; streaming: boolean }
	/** Its to-do list message, if it wrote one. */
	list?: string
	/** Set once it's this session's running turn (queued ones wait for it). */
	running?: boolean
	/** What it already changed outside the conversation: a restart won't start it over. */
	actions?: string[]
	/** Explicit one-time retries are never started again during restart recovery. */
	retryOnRestart?: false
}

const file = `${paths.dataDir}/inflight.json`
let entries: Record<string, Inflight> | null = null
let chain: Promise<unknown> = Promise.resolve()
const scheduledPosts = new Map<string, string[]>()

/** Applies a change and saves, one at a time so concurrent turns don't lose each other's writes. */
function change(apply: (all: Record<string, Inflight>) => void): Promise<void> {
	const next = chain.then(async () => {
		entries ??= (await readJson<Record<string, Inflight>>(file)) ?? {}
		apply(entries)
		await writeJsonPrivate(file, entries)
	})
	chain = next.catch(error =>
		console.error("[inflight] couldn't save:", error),
	)
	return next
}

type Destination = Pick<Trigger, "teamId" | "channel" | "userId"> & {
	threadTs: string
}
const sameSession = (a: Trigger, b: Destination) =>
	a.teamId === b.teamId &&
	a.userId === b.userId &&
	a.channel === b.channel &&
	(a.threadTs ?? a.ts) === b.threadTs

const destination = (trigger: Trigger) => ({
	...trigger,
	threadTs: trigger.threadTs ?? trigger.ts,
})

/** Records a direct Slack post made by a scheduled turn so its final answer cannot repeat it. */
export function recordScheduledPost(target: Destination, text: string) {
	if (!text.trim()) return
	const key = sessionKey(target.channel, target.threadTs, target.userId)
	scheduledPosts.set(
		key,
		[...(scheduledPosts.get(key) ?? []), text.slice(0, 12_000)].slice(-10),
	)
}

/** Takes direct posts made by this scheduled turn before the scheduler publishes its final reply. */
export function takeScheduledPosts(target: Destination) {
	const key = sessionKey(target.channel, target.threadTs, target.userId)
	const posts = scheduledPosts.get(key) ?? []
	scheduledPosts.delete(key)
	return posts
}

const RETENTION_MS = 24 * 60 * 60_000

export async function markStarted(
	key: string,
	trigger: Trigger,
	retryOnRestart?: false,
): Promise<false | void> {
	let duplicate = false
	await change(all => {
		for (const [id, entry] of Object.entries(all)) {
			if (
				entry.interrupted &&
				Date.now() - entry.interrupted.at > RETENTION_MS
			) {
				delete all[id]
				continue
			}
			// A socket reconnect can redeliver the interrupted event before the user replies.
			if (
				id === key ||
				(!trigger.via &&
					retryOnRestart !== false &&
					sameSession(entry.trigger, destination(trigger)) &&
					entry.checkpoint?.sourceTs === trigger.ts)
			) {
				duplicate = true
				return
			}
		}
		all[key] = { trigger, startedAt: Date.now(), retryOnRestart }
	})
	if (duplicate) return false
}

/** Called inside serialize, after earlier requests in this session have settled. */
export async function interruptedFor(trigger: Trigger) {
	await chain
	return Object.values(entries ?? {})
		.filter(
			entry =>
				entry.interrupted &&
				sameSession(entry.trigger, destination(trigger)) &&
				Number(entry.trigger.ts) < Number(trigger.ts),
		)
		.sort((a, b) => Number(b.trigger.ts) - Number(a.trigger.ts))[0]
}

/** Accept the next request and replace any previous checkpoint in ONE durable write. */
export const beginCheckpoint = (key: string, checkpoint: Checkpoint) =>
	change(all => {
		const entry = all[key]
		if (!entry) return
		entry.checkpoint = structuredClone(checkpoint)
		if (entry.trigger.untagged === "group") return
		for (const [id, prior] of Object.entries(all))
			if (
				prior.interrupted &&
				sameSession(prior.trigger, destination(entry.trigger)) &&
				Number(prior.trigger.ts) <= Number(entry.trigger.ts)
			)
				delete all[id]
	})

export const updateCheckpoint = (
	key: string,
	update: (point: Checkpoint) => void,
) =>
	change(all => {
		const point = all[key]?.checkpoint
		if (point) update(point)
	})

/** Queue removal before any later markStarted, without delaying the Stop acknowledgement. */
export function cancelInterrupted(teamId: string, session: string) {
	const matches = ({ trigger }: Inflight) =>
		trigger.teamId === teamId &&
		sessionKey(
			trigger.channel,
			trigger.threadTs ?? trigger.ts,
			trigger.userId,
		) === session
	const cancelled = Object.values(entries ?? {}).some(matches)
	if (cancelled)
		void change(all => {
			for (const [id, entry] of Object.entries(all))
				if (matches(entry)) delete all[id]
		}).catch(() => {})
	return cancelled
}

export const markReply = (
	key: string,
	{ ts, streaming, list }: { ts: string; streaming: boolean; list?: boolean },
) =>
	change(all => {
		const entry = all[key]
		if (!entry) return
		if (list) entry.list = ts
		else entry.reply = { ts, streaming }
	})

export const markRunning = (key: string) =>
	change(all => void (all[key] && (all[key].running = true)))

/** Notes what the running turn of this session (channel:thread:user) just did outside it. */
export const markAction = (session: string, action: string) =>
	change(all => {
		for (const entry of Object.values(all)) {
			const { channel, threadTs, ts, userId } = entry.trigger
			if (
				entry.running &&
				sessionKey(channel, threadTs ?? ts, userId) === session
			)
				(entry.actions ??= []).push(action)
		}
	})

const digest = (file: OutFile) =>
	new Bun.CryptoHasher("sha256").update(file.data).digest("hex")

export function unsentFiles(files: OutFile[], point?: Checkpoint) {
	if (!point?.posted?.length) return files
	const sent = new Set(point.posted.map(file => file.digest))
	return files.filter(file => !sent.has(digest(file)))
}

/** Count a post as uncertain until Slack has acknowledged both text and files. */
export async function beginPost(target: Destination) {
	let point: Checkpoint | undefined
	await change(all => {
		const entry = Object.values(all).find(
			({ running, trigger }) => running && sameSession(trigger, target),
		)
		point = entry?.checkpoint
		if (point) point.posting = (point.posting ?? 0) + 1
	})
	return {
		point,
		confirm: (text: string, files: OutFile[]) =>
			change(() => {
				if (!point) return
				point.posting = (point.posting ?? 1) - 1
				if (text)
					point.postedText = [
						...(point.postedText ?? []),
						text.slice(0, 12000),
					].slice(-10)
				for (const file of files)
					(point.posted ??= []).push({
						name: file.name,
						digest: digest(file),
					})
			}),
	}
}

function interrupt(entry: Inflight, reason: Interruption) {
	entry.running = false
	entry.interrupted = { at: Date.now(), reason }
}

export const markDone = (key: string, reason?: Interruption) =>
	change(all => {
		const entry = all[key]
		if (entry && reason) interrupt(entry, reason)
		else delete all[key]
	})

function hasEffects(entry: Inflight) {
	return Boolean(
		entry.actions?.length ||
		entry.checkpoint?.posting ||
		entry.checkpoint?.posted?.length ||
		entry.checkpoint?.postedText?.length,
	)
}

export async function currentTurn(key: string) {
	await chain
	return entries?.[key]
}

export async function recordedEffects(key: string) {
	const entry = await currentTurn(key)
	return Boolean(entry && hasEffects(entry))
}

/** Retry only when this turn is tracked and has recorded no writes outside the conversation. */
export async function recordedNoActions(key: string): Promise<boolean> {
	const entry = await currentTurn(key)
	return Boolean(entry?.running && !hasEffects(entry))
}

/** Park unfinished requests before accepting new events. A second restart must not reopen them. */
export async function takeInterrupted(): Promise<Inflight[]> {
	const taken: Inflight[] = []
	await change(all => {
		for (const [id, entry] of Object.entries(all)) {
			if (entry.interrupted) continue
			taken.push(entry)
			if (
				entry.retryOnRestart === false ||
				entry.trigger.via ||
				entry.trigger.untagged === "group"
			)
				delete all[id]
			else interrupt(entry, "restart")
		}
	})
	return taken
}

/** Tests simulate a new process reading the durable file. */
export async function forgetInflight() {
	await chain
	entries = null
}

/**
 * What scheduled runs and automation tasks running now did outside, by session. They aren't
 * resumed after a restart, so this lives in memory: it only tells a run that hit a usage limit
 * part way whether starting it again (as someone else) could repeat something.
 */
const scheduledRuns = new Map<string, Set<string[]>>()

/** Starts recording a scheduled run's outside actions; `stop` when the run ends. */
export function watchScheduled(session: string) {
	const actions: string[] = []
	const watching = scheduledRuns.get(session) ?? new Set<string[]>()
	watching.add(actions)
	scheduledRuns.set(session, watching)
	return {
		actions,
		stop: () => {
			watching.delete(actions)
			if (!watching.size) scheduledRuns.delete(session)
		},
	}
}

/** Notes what a scheduled run in this session (channel:thread:runner) just did outside it. */
export function markScheduledAction(session: string, action: string) {
	// Two runs sharing a session can't be told apart: both count it, which errs on not repeating.
	for (const actions of scheduledRuns.get(session) ?? []) actions.push(action)
}
