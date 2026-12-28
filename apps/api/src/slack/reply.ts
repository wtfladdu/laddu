/**
 * The bot's reply after a tool action starts. Uses Slack's streaming messages: each step is a native task card
 * (spinner, then done or failed) with its command tucked into the card's details, and the answer
 * lands in the same message. Falls back to editing a plain placeholder if streaming is unavailable.
 * Once the agent writes a to-do list, that goes above the steps: one plain message, edited as it
 * goes, with the steps (and the answer) moved below it whenever it's posted anew.
 */
import type { Presentation } from "./presentation"
import type { App } from "@slack/bolt"
import { postAs } from "../appearance"
import {
	contextFooterBlock,
	escapeMrkdwn,
	rawContextFooterBlock,
} from "../attribution"
import type { Step, Todos } from "../agent/steps"

type WebClient = App["client"]
type Chunk = NonNullable<
	Parameters<WebClient["chat"]["appendStream"]>[0]["chunks"]
>[number]
type TaskChunk = Extract<Chunk, { type: "task_update" }>

export type ReplyTarget = {
	/** Only acknowledged stream chunks count as already delivered. */
	onStreamed?: (text: string) => Promise<void>
	onTodos?: (todos: Todos) => void
	onStep?: (step: Step) => void
	channel: string
	threadTs: string
	userId: string
	teamId: string
	/** The name and picture they gave laddu (appearance.ts); edits keep them. */
	as?: { username?: string; icon_url?: string }
}

/** Reads one message of a thread back (to see what a stream left behind). */
async function readMessage(
	client: WebClient,
	channel: string,
	threadTs: string,
	ts: string,
) {
	const page = await client.conversations
		.replies({
			channel,
			ts: threadTs,
			oldest: ts,
			latest: ts,
			inclusive: true,
			limit: 1,
		})
		.catch(() => null)
	return page?.messages?.find(candidate => candidate.ts === ts)
}

export type Reply = {
	step(step: Step): void
	/** Incremental answer text, streamed live as Slack `markdown_text` chunks. */
	text?(delta: string): void
	/** The agent's to-do list, shown above the steps. */
	todos(todos: Todos): void
	/** Latest to-do list shown for this reply (from `slack todo` or agent plan), if any. */
	latestTodos?: () => Todos | undefined
	/** Posts the answer; an empty answer (files only) just closes the progress. */
	finish(text: string, footer?: string, view?: Presentation): Promise<void>
	fail(message: string): Promise<void>
	/** Confirms native Stop, including when Slack already stopped the stream. */
	cancel(): Promise<void>
	/** Removes the reply altogether (the answer was only a reaction). */
	discard(): Promise<void>
}

/** A message of the reply; `list` marks the to-do list, which a restart leaves as it is. */
type ReplyMessage = { ts: string; streaming: boolean; list?: boolean }
type PostedReply = Omit<Reply, "todos"> & ReplyMessage

/** Slack's limit for `markdown_text`. */
const MAX_MARKDOWN = 12_000
/** Headroom under Slack's `markdown_text` cap so streamed answers and follow-ups fit cleanly. */
const MAX_STREAM_MARKDOWN = MAX_MARKDOWN - 500
/** Slack's limit for task and plan chunk fields. */
const MAX_TASK_TEXT = 256
const STREAM_FLUSH_MS = 800
/** Batching window for live text deltas (snappy typing without hitting Slack's appendStream limit). */
const TEXT_FLUSH_MS = 300
/**
 * The running clock in the progress title ticks every second, sharing Slack's budget for stream
 * updates (chat.appendStream, ~100 a minute per app) across every reply in progress: with several
 * at once, each ticks a bit slower. A tick is skipped while an update is still in flight.
 */
const CLOCK_TICK_MS = 1_000
const CLOCK_UPDATES_PER_MINUTE = 80
let liveStreams = 0
const clockInterval = () =>
	Math.max(
		CLOCK_TICK_MS,
		Math.ceil((liveStreams * 60_000) / CLOCK_UPDATES_PER_MINUTE),
	)
const PLACEHOLDER_INTERVAL_MS = 2_500
/**
 * Slack ends a streaming message 10 minutes after it starts and rejects every update after that,
 * and caps unique tasks at 50 per streaming message, so a long turn's progress moves to a fresh
 * message (in the same thread) before either limit is hit.
 */
const STREAM_LIFETIME_MS = 9 * 60_000
const MAX_STREAM_TASKS = 50
const slackCode = (error: unknown) =>
	(error as { data?: { error?: string } })?.data?.error ?? ""
const streamEnded = (error: unknown) =>
	["message_not_in_streaming_state", "message_not_found"].includes(
		slackCode(error),
	)

/** Split on paragraph, then line, boundaries so each part fits in one Slack message. */
export function chunkMarkdown(
	text: string,
	max = MAX_MARKDOWN - 500,
): string[] {
	const chunks: string[] = []
	let rest = text
	while (rest.length > max) {
		const window = rest.slice(0, max)
		const cut = Math.max(
			window.lastIndexOf("\n\n"),
			window.lastIndexOf("\n"),
		)
		// A Slack <url|label> must live entirely in one section.
		const open = window.lastIndexOf("<")
		const link =
			open > window.lastIndexOf(">") &&
			/^<https?:\/\//i.test(rest.slice(open, open + 9))
		const at = cut > max / 2 ? cut : link && open > 0 ? open : max
		chunks.push(rest.slice(0, at))
		rest = rest.slice(at).replace(/^\n+/, "")
	}
	chunks.push(rest)
	return chunks
}

/** What's left of an answer after the part already streamed; undefined if that was other text. */
function unstreamed(answer: string, streamed: string): string | undefined {
	const shown = streamed.trimStart()
	const full = answer.trimStart()
	if (!shown) return undefined
	if (full.startsWith(shown)) return full.slice(shown.length)
	return full.trimEnd() === shown.trimEnd() ? "" : undefined
}

const clip = (text: string, max: number) =>
	text.length > max ? `${text.slice(0, max - 1)}…` : text

function taskChunk(step: Step, failed = false): TaskChunk {
	// Slack derives the plan's warning icon from any task with status=error. A failed tool
	// attempt is still a finished step while Codex recovers; only a failed turn gets that icon.
	const attemptFailed = step.status === "error" && !failed
	const chunk: TaskChunk = {
		type: "task_update",
		id: step.id,
		title: clip(
			attemptFailed ? `Attempt failed: ${step.title}` : step.title,
			MAX_TASK_TEXT,
		),
		status: attemptFailed ? "complete" : step.status,
	}
	// Code fence around the command; clipped inside so the fence always closes.
	if (step.details)
		chunk.details = `\`\`\`\n${clip(step.details, MAX_TASK_TEXT - 8)}\n\`\`\``
	return chunk
}

/** Replies in progress, by person and thread, so `slack todo` reaches the one it was run for. */
const live = new Map<string, (todos: Todos) => void>()
const liveKey = (target: Omit<ReplyTarget, "as">) =>
	[target.teamId, target.userId, target.channel, target.threadTs].join(":")

/** Shows a to-do list in their reply in progress there; false if none is. */
export function showTodos(
	target: Omit<ReplyTarget, "as">,
	todos: Todos,
): boolean {
	const show = live.get(liveKey(target))
	show?.(todos)
	return !!show
}

/** Slack's fallback `text` limit when `blocks` carries the full Markdown (up to 12,000 chars). */
const MAX_FALLBACK_TEXT = 3_500

function accessible(text: string, view?: Presentation) {
	return view
		? [text, escapeMrkdwn(view.fallback)].filter(Boolean).join("\n\n")
		: text
}
function rejectedBlocks(error: unknown) {
	const code = (error as { data?: { error?: string } })?.data?.error
	return (
		code === "invalid_blocks" ||
		code === "msg_too_long" ||
		code === "invalid_blocks_format"
	)
}
export async function postMarkdownMessage(
	client: WebClient,
	args: {
		channel: string
		thread_ts?: string
		text: string
		footer?: string
		view?: Presentation
		/** Footer already formatted as Slack mrkdwn (e.g. containing `<@U123>` mentions). */
		rawFooter?: string
		token?: string
		username?: string
		icon_url?: string
	},
) {
	const { text, footer, rawFooter, view, ...base } = args
	const block = rawFooter
		? rawContextFooterBlock(rawFooter)
		: footer
			? contextFooterBlock(footer)
			: null
	if (!block && !view)
		return client.chat.postMessage({ ...base, markdown_text: text })
	try {
		return await client.chat.postMessage({
			...base,
			text: clip(accessible(text, view), MAX_FALLBACK_TEXT),
			blocks: [
				{ type: "markdown", text },
				...(view?.blocks ?? []),
				...(block ? [block] : []),
			],
		})
	} catch (error) {
		if (!rejectedBlocks(error)) throw error
		if (view) {
			const parts = chunkMarkdown(accessible(text, view))
			for (const part of parts.slice(0, -1))
				await client.chat.postMessage({ ...base, markdown_text: part })
			return postMarkdownMessage(client, {
				...base,
				text: parts.at(-1)!,
				footer,
				rawFooter,
			})
		}
		const note = rawFooter ?? escapeMrkdwn(footer!)
		return client.chat.postMessage({
			...base,
			markdown_text: `${text}\n\n_${note}_`,
		})
	}
}

const sameAs = (a: ReplyTarget["as"], b: ReplyTarget["as"]) =>
	(a?.username ?? undefined) === (b?.username ?? undefined) &&
	(a?.icon_url ?? undefined) === (b?.icon_url ?? undefined)

export async function openReply(
	client: WebClient,
	target: ReplyTarget,
	onPosted: (message: ReplyMessage) => Promise<void> = async () => {},
	resolveAs: () => Promise<ReplyTarget["as"]> = () => postAs(target),
): Promise<Reply> {
	const started = Date.now()
	let posted: Promise<PostedReply> | undefined
	let board: TodoBoard | undefined
	let currentTodos: Todos | undefined
	/** Every step so far, to start the steps again below a newly posted list. */
	const steps = new Map<string, Step>()
	let hasStreamedText = false
	// Slack auto-links incomplete URLs even while a stream is open. Keep only
	// the trailing URL (including a split scheme) until a delimiter or finish.
	let pendingUrl = ""
	let chain: Promise<void> = Promise.resolve()
	let closed = false
	const remember = (message: ReplyMessage) =>
		onPosted(message).catch(error =>
			console.warn("[reply] couldn't save message:", error),
		)
	const show = async (initial: { step: Step } | { text: string }) => {
		let reply: PostedReply
		try {
			reply = await openStream(client, target, initial, started, remember)
		} catch (error) {
			console.warn(
				"[reply] streaming unavailable, using a placeholder:",
				(error as { data?: { error?: string } })?.data?.error ?? error,
			)
			reply = await openPlaceholder(client, target, initial)
		}
		await remember({ ts: reply.ts, streaming: reply.streaming })
		return reply
	}
	const postText = async (
		text: string,
		footer?: string,
		as: ReplyTarget["as"] = target.as,
		view?: Presentation,
	) => {
		const parts = text ? chunkMarkdown(text) : []
		for (let i = 0; i < parts.length; i++) {
			const message = await postMarkdown(client, {
				channel: target.channel,
				thread_ts: target.threadTs,
				text: parts[i]!,
				footer: i === parts.length - 1 ? footer : undefined,
				view: i === parts.length - 1 ? view : undefined,
				...as,
			})
			if (i === 0 && message.ts)
				await remember({ ts: message.ts, streaming: false })
		}
	}
	const settle = async () => {
		closed = true
		if (live.get(liveKey(target)) === todos) live.delete(liveKey(target))
		await board?.settle()
		await chain
		return posted?.catch(() => undefined)
	}
	/** The list was just posted below the steps: they start again under it, all of them. */
	const restack = () => {
		if (hasStreamedText) return
		const old = posted
		const [first, ...rest] = steps.values()
		if (!old || !first) return
		posted = (async () => {
			await (
				await old.catch(() => undefined)
			)
				?.discard()
				.catch(error =>
					console.warn("[reply] couldn't move the steps:", error),
				)
			const reply = await show({ step: first })
			for (const step of rest) reply.step(step)
			return reply
		})()
		chain = chain
			.then(() => posted)
			.then(
				() => {},
				error => console.warn("[reply] progress unavailable:", error),
			)
	}
	const todos = (list: Todos) => {
		if (closed) return
		currentTodos = list
		target.onTodos?.(list)
		board ??= todoBoard(client, target, remember, restack)
		board.show(list)
	}
	live.set(liveKey(target), todos)
	return {
		todos,
		latestTodos: () => currentTodos,
		step(step) {
			if (closed) return
			pendingUrl = ""
			steps.set(step.id, step)
			if (!step.notice) target.onStep?.(step)
			// The native agent status covers the time before the first real action.
			if (!posted) {
				posted = show({ step })
				chain = posted.then(() => {})
			} else {
				const opening = posted
				chain = chain.then(async () => (await opening).step(step))
			}
			chain = chain.catch(error =>
				console.warn("[reply] progress unavailable:", error),
			)
		},
		text(delta) {
			if (!delta || closed) return
			const combined = pendingUrl + delta
			pendingUrl =
				combined.match(
					/\b(?:https?:\/\/[^\s<>]*|https?:\/?|https?|htt?|h)$/i,
				)?.[0] ?? ""
			delta = combined.slice(0, combined.length - pendingUrl.length)
			if (!delta) return
			hasStreamedText = true
			if (!posted) {
				posted = show({ text: delta })
				chain = posted.then(() => {})
			} else {
				const opening = posted
				chain = chain.then(async () => (await opening).text?.(delta))
			}
			chain = chain.catch(error =>
				console.warn("[reply] progress unavailable:", error),
			)
		},
		async finish(text, footer, view) {
			if (view && !text) text = "Results"
			const reply = await settle()
			const latestAs = await resolveAs().catch(() => target.as)
			if (
				reply &&
				(!text || sameAs(target.as, latestAs) || hasStreamedText)
			) {
				await reply.finish(text, footer, view)
				return
			}
			// Slack locks username/icon_url on message creation, so a mid-turn appearance change
			// closes the existing progress stream/placeholder cleanly and posts the answer fresh.
			if (reply) await reply.finish("")
			await postText(text, footer, latestAs, view)
		},
		async fail(message) {
			const reply = await settle()
			if (reply) await reply.fail(message)
			else await postText(`:warning: ${message}`)
		},
		async cancel() {
			const reply = await settle()
			if (reply) await reply.cancel()
			else await postText("_Stopped._")
		},
		async discard() {
			await (await settle())?.discard()
			await board?.remove()
		},
	}
}

const TODO_FLUSH_MS = 1_000
const TODO_MARKS = {
	completed: ":heavy_check_mark:",
	in_progress: ":loading:",
	pending: ":white_circle:",
} as const
const escape = (text: string) =>
	text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")

/** The to-do list as a message: a check for done, a spinner for the one it's on, a circle for the rest. */
export function todoMessage(todos: Todos, now = Date.now()) {
	const lines = todos.items.map(item => {
		const text = escape(clip(item.text.trim(), 150))
		return `${TODO_MARKS[item.status]} ${item.status === "in_progress" ? `*${text}*` : text}`
	})
	const done = todos.items.filter(item => item.status === "completed").length
	const seconds = Math.floor(now / 1000)
	const section = (text: string) => ({
		type: "section" as const,
		text: { type: "mrkdwn" as const, text },
	})
	return {
		text: `To-dos: ${done} of ${todos.items.length} done`,
		blocks: [
			section(clip(lines.join("\n"), 3000)),
			...(todos.title ? [section(escape(clip(todos.title, 300)))] : []),
			{
				type: "context" as const,
				elements: [
					{
						type: "mrkdwn" as const,
						text: `_todos as of <!date^${seconds}^{time} ({ago})|${new Date(now).toUTCString()}>_`,
					},
				],
			},
		],
	}
}

/**
 * Recent messages replies posted (progress, answers, to-do lists), by channel and ts (a ts is only
 * unique in its channel). When several people ask at once, another person's reply landing below
 * this one's progress doesn't push its answer out of it.
 */
const replyPosts = new Set<string>()
const MAX_REPLY_POSTS = 2_000
const postKey = (channel: string, ts: string) => `${channel}:${ts}`
function tracked<T extends { ts?: string }>(channel: string, posted: T) {
	if (posted.ts) {
		replyPosts.add(postKey(channel, posted.ts))
		if (replyPosts.size > MAX_REPLY_POSTS)
			replyPosts.delete(replyPosts.values().next().value!)
	}
	return posted
}
const post = async (
	client: WebClient,
	args: Parameters<WebClient["chat"]["postMessage"]>[0],
) => tracked(args.channel, await client.chat.postMessage(args))
const postMarkdown = async (
	client: WebClient,
	args: Parameters<typeof postMarkdownMessage>[1],
) => tracked(args.channel, await postMarkdownMessage(client, args))
const stream = async (
	client: WebClient,
	args: Parameters<WebClient["chat"]["startStream"]>[0],
) => tracked(args.channel, await client.chat.startStream(args))

/**
 * Whether the thread has moved on since this message: anyone posted, or (`people`) a person did.
 * Other replies don't count, so it reads on past them.
 */
async function buried(
	client: WebClient,
	target: ReplyTarget,
	ts: string,
	people = false,
) {
	try {
		let cursor: string | undefined
		do {
			const page = await client.conversations.replies({
				channel: target.channel,
				ts: target.threadTs,
				oldest: ts,
				limit: 20,
				cursor,
			})
			if (
				page.messages?.some(
					message =>
						Number(message.ts) > Number(ts) &&
						!replyPosts.has(postKey(target.channel, message.ts!)) &&
						!(people && message.bot_id),
				)
			)
				return true
			cursor = page.response_metadata?.next_cursor || undefined
		} while (cursor)
		return false
	} catch {
		return false
	}
}

type TodoBoard = ReturnType<typeof todoBoard>

/** Each thread's to-do list message, so a later turn there updates it instead of adding another. */
const lists = new Map<string, string>()

/** A list a turn cut off by a restart left in the thread: the retried turn carries it on. */
export function keepList(
	target: { channel: string; threadTs: string },
	ts: string,
) {
	lists.set(`${target.channel}:${target.threadTs}`, ts)
}

/**
 * The thread's to-do list message, picked up from an earlier turn there if there was one. Changes
 * are batched into one edit; if someone has posted in the thread since (a question, a change of
 * plan), the list is posted again at the bottom, where people look, and the old one removed.
 */
function todoBoard(
	client: WebClient,
	target: ReplyTarget,
	remember: (message: ReplyMessage) => Promise<void>,
	onPosted: () => void,
) {
	const { channel } = target
	const thread = `${channel}:${target.threadTs}`
	let ts = lists.get(thread)
	let latest: Todos | undefined
	let timer: Timer | undefined
	let chain: Promise<unknown> = Promise.resolve()
	const send = async (todos: Todos) => {
		const message = todoMessage(todos)
		// Its own posts (parts sent as they're ready) don't count: each move is a new message,
		// and a notification.
		// Edited in place unless the thread moved on, or the old one is gone (deleted by someone).
		if (
			ts &&
			!(await buried(client, target, ts, true)) &&
			(await client.chat.update({ channel, ts, ...message }).then(
				() => true,
				() => false,
			))
		)
			return
		const old = ts
		const posted = await post(client, {
			channel,
			thread_ts: target.threadTs,
			...message,
			...target.as,
		})
		ts = posted.ts
		if (ts) {
			lists.set(thread, ts)
			await remember({ ts, streaming: false, list: true })
		}
		if (old) await client.chat.delete({ channel, ts: old }).catch(() => {})
		onPosted()
	}
	const flush = () => {
		timer = undefined
		const todos = latest
		latest = undefined
		if (todos)
			chain = chain
				.then(() => send(todos))
				.catch(error =>
					console.warn("[reply] couldn't show the to-dos:", error),
				)
	}
	const settle = async () => {
		clearTimeout(timer)
		flush()
		await chain
	}
	return {
		show(todos: Todos) {
			latest = todos
			timer ??= setTimeout(flush, TODO_FLUSH_MS)
		},
		settle,
		async remove() {
			await settle()
			if (!ts) return
			if (lists.get(thread) === ts) lists.delete(thread)
			await client.chat.delete({ channel, ts }).catch(() => {})
		},
	}
}

async function openStream(
	client: WebClient,
	target: ReplyTarget,
	initial: { step: Step } | { text: string },
	started: number,
	onRolled: (message: ReplyMessage) => Promise<void>,
): Promise<PostedReply> {
	const { channel } = target
	let hasPlan = "step" in initial
	let title = "step" in initial ? initial.step.title : ""
	const begin = async (tasks: Step[]) => {
		const { ts } = await stream(client, {
			channel,
			thread_ts: target.threadTs,
			recipient_user_id: target.userId,
			recipient_team_id: target.teamId,
			task_display_mode: "plan",
			...target.as,
			chunks: [
				{ type: "plan_update", title: clip(title, MAX_TASK_TEXT) },
				...tasks.map(step => taskChunk(step)),
			],
		})
		if (!ts) throw new Error("chat.startStream returned no ts")
		return ts
	}
	const beginText = async (initialText: string) => {
		const { ts } = await stream(client, {
			channel,
			thread_ts: target.threadTs,
			recipient_user_id: target.userId,
			recipient_team_id: target.teamId,
			task_display_mode: "plan",
			...target.as,
			chunks: [{ type: "markdown_text", text: initialText }],
		})
		if (!ts) throw new Error("chat.startStream returned no ts")
		return ts
	}
	let streamedChars = 0
	// What Slack accepted of the current answer, across messages it rolled over to: `finish` sends
	// only what follows it, so it must never have a gap.
	let streamedSegment = ""
	// Slack refused part of the answer: the rest waits for `finish`, which keeps it in order.
	let textHeld = false
	// Counts the texts a turn writes between its steps; an update still on its way when a step
	// arrives belongs to the one before, not to the answer.
	let segment = 0
	let separatorPending = false
	let ts: string
	if ("step" in initial) {
		ts = await begin([initial.step])
	} else {
		const piece = initial.text.slice(0, MAX_STREAM_MARKDOWN)
		ts = await beginText(piece)
		streamedChars = piece.length
		streamedSegment = piece
		textHeld = piece.length < initial.text.length
		await target.onStreamed?.(piece)
	}
	let opened = Date.now()
	// Whether this message has taken an update since it opened.
	let accepting = false

	// Latest state per step, sent in batches. Slack updates a task in place by id but appends its
	// details on every update, so they're sent once. `steps` holds this message's steps, `sent`
	// tracks unique task ids already sent to the current stream (capped at 50 by Slack), and
	// `total` counts every step across the messages a long turn rolled over to.
	let steps = new Map<string, Step>(
		"step" in initial ? [[initial.step.id, initial.step]] : [],
	)
	let sent = new Set<string>("step" in initial ? [initial.step.id] : [])
	let detailed = new Set<string>(
		"step" in initial && initial.step.details ? [initial.step.id] : [],
	)
	let earlier = 0
	const total = () => earlier + steps.size
	const toChunks = (batch: Map<string, Step>, failed = false) =>
		[...batch.values()].map(step => {
			const chunk = taskChunk(
				detailed.has(step.id) ? { ...step, details: undefined } : step,
				failed,
			)
			if (step.details) detailed.add(step.id)
			return chunk
		})
	const wouldExceedTaskLimit = (batch: Map<string, Step>) => {
		let fresh = 0
		for (const id of batch.keys()) if (!sent.has(id)) fresh++
		return sent.size + fresh > MAX_STREAM_TASKS
	}
	let pending = new Map<string, Step>()
	let pendingText = ""
	let timer: Timer | undefined
	let timerDelay = 0
	let chain: Promise<unknown> = Promise.resolve()
	let inFlight = 0
	let streamBroken = false

	/** Closes the current plan stream without a trailing markdown body, retrying smaller payloads if Slack rejects it. */
	const closePlan = async (tasks: Chunk[], planTitle: string) => {
		const header: Chunk = {
			type: "plan_update",
			title: clip(planTitle, MAX_TASK_TEXT),
		}
		try {
			await client.chat.stopStream({
				channel,
				ts,
				chunks: [...tasks, header],
			})
		} catch {
			await client.chat
				.stopStream({ channel, ts, chunks: [header] })
				.catch(() => client.chat.stopStream({ channel, ts }))
				.catch(() => {})
		}
	}

	/**
	 * Closes this message (its running steps carry on in the next) and opens a fresh stream below it
	 * with the steps still running (and any unsent steps), before Slack's time or 50-task limit, or
	 * right away if Slack already ended it.
	 */
	const rollOver = async () => {
		const done = new Map<string, Step>()
		for (const id of sent) {
			const step = steps.get(id)
			if (!step) continue
			done.set(
				id,
				step.status === "in_progress"
					? { ...step, status: "complete" as const }
					: step,
			)
		}
		await closePlan(toChunks(done), `${title} · continued below`)
		const oldSent = sent
		const allCarried = [...steps.values()].filter(
			step => step.status === "in_progress" || !oldSent.has(step.id),
		)
		const carriedIds = new Set(allCarried.map(step => step.id))
		earlier += [...oldSent].filter(id => !carriedIds.has(id)).length

		let queue = allCarried
		const sentExact = new Map<string, Step>()
		const closedPages = new Set<string>()
		while (queue.length > MAX_STREAM_TASKS) {
			const page = queue.slice(0, MAX_STREAM_TASKS)
			const rest = queue.slice(MAX_STREAM_TASKS)
			const pageTs = await begin(page)
			ts = pageTs
			opened = Date.now()
			await onRolled({ ts: pageTs, streaming: true })
			const pageDone = new Map<string, Step>()
			for (const step of page) {
				sentExact.set(step.id, step)
				pageDone.set(
					step.id,
					step.status === "in_progress"
						? { ...step, status: "complete" as const }
						: step,
				)
			}
			// Details were just sent in `begin(page)`, so omit them when closing this overflow page.
			detailed = new Set(
				page.filter(step => step.details).map(step => step.id),
			)
			await closePlan(toChunks(pageDone), `${title} · continued below`)
			const pageRunning = page.filter(
				step => step.status === "in_progress",
			)
			if (pageRunning.length >= MAX_STREAM_TASKS) {
				// Pathological case: 50+ steps all simultaneously in_progress; keep the newest window.
				const kept = [...pageRunning, ...rest].slice(-MAX_STREAM_TASKS)
				const keptIds = new Set(kept.map(step => step.id))
				for (const step of page)
					if (!keptIds.has(step.id)) closedPages.add(step.id)
				earlier += pageRunning.length + rest.length - kept.length
				queue = kept
				break
			}
			for (const step of page)
				if (step.status !== "in_progress") closedPages.add(step.id)
			earlier += page.length - pageRunning.length
			queue = [...pageRunning, ...rest]
		}

		const left = steps
		ts = await begin(queue)
		opened = Date.now()
		sent = new Set(queue.map(step => step.id))
		for (const step of queue) sentExact.set(step.id, step)
		// Restore each carried step's latest state from `left` (updates may have arrived and even
		// flushed while `begin` awaited), and preserve any newer steps added meanwhile.
		const nextSteps = new Map<string, Step>()
		for (const step of queue)
			nextSteps.set(step.id, left.get(step.id) ?? step)
		for (const [id, step] of left)
			if (!oldSent.has(id) && !closedPages.has(id) && !nextSteps.has(id))
				nextSteps.set(id, step)
		for (const [id, step] of pending) {
			if (sentExact.get(id) === step) pending.delete(id)
			else nextSteps.set(id, step)
		}
		steps = nextSteps
		detailed = new Set(
			queue.filter(step => step.details).map(step => step.id),
		)
		streamedChars = 0
		separatorPending = false
		accepting = false
		await onRolled({ ts, streaming: true })
	}
	const elapsed = () => {
		const seconds = Math.max(1, Math.round((Date.now() - started) / 1000))
		return seconds < 60
			? `${seconds}s`
			: `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`
	}
	/** Sends an update; if the message had to roll over, the new one already shows it. */
	const append = async (
		batch: Map<string, Step>,
		textBatch: string,
		from: number,
	) => {
		if (streamBroken) return
		if (textHeld && from === segment) textBatch = ""
		if (
			hasPlan &&
			(Date.now() - opened > STREAM_LIFETIME_MS ||
				wouldExceedTaskLimit(batch))
		) {
			await rollOver()
			if (!textBatch) return
		}
		const chunks: Chunk[] = []
		// Slack starts a new rich_text block after every plan/task chunk. Keep all
		// deltas in one segment adjacent, even across clock ticks and stopStream.
		if (hasPlan && (batch.size || !streamedSegment)) {
			chunks.push(
				{
					type: "plan_update",
					title: clip(`${title} · ${elapsed()}`, MAX_TASK_TEXT),
				},
				...toChunks(batch),
			)
		}
		let sentPiece = ""
		let sentSep = false
		if (textBatch) {
			const sep = separatorPending && streamedChars > 0 ? "\n\n" : ""
			const room = Math.max(0, MAX_STREAM_MARKDOWN - streamedChars)
			if (room > sep.length) {
				sentPiece = textBatch.slice(0, room - sep.length)
				sentSep = sep.length > 0
				chunks.push({
					type: "markdown_text",
					text: `${sep}${sentPiece}`,
				})
			}
		}
		if (!chunks.length) return
		try {
			await client.chat.appendStream({ channel, ts, chunks })
			accepting = true
			for (const id of batch.keys()) sent.add(id)
			if (sentPiece) {
				streamedChars += sentPiece.length + (sentSep ? 2 : 0)
				if (from === segment) streamedSegment += sentPiece
				await target.onStreamed?.((sentSep ? "\n\n" : "") + sentPiece)
				if (from !== segment) separatorPending = true
				else if (sentSep) separatorPending = false
			}
			if (from === segment && sentPiece.length < textBatch.length)
				textHeld = true
		} catch (error) {
			if (textBatch && from === segment) textHeld = true
			// Slack also limits a message's text and steps together. Once it's full, every later step
			// is refused too, so those go on in a new message. Not for text alone, which `finish`
			// posts, nor when a new message is refused from the start: that would only post more.
			const full =
				slackCode(error) === "msg_too_long" &&
				hasPlan &&
				accepting &&
				(batch.size > 0 || !textBatch)
			if (!full && !streamEnded(error)) throw error
			if (hasPlan) await rollOver()
			else streamBroken = true
		}
	}

	// Every update also refreshes the running clock in the title.
	const flush = () => {
		timer = undefined
		timerDelay = 0
		const batch = pending
		pending = new Map()
		const textBatch = pendingText
		pendingText = ""
		const from = segment
		inFlight++
		chain = chain
			.then(() => append(batch, textBatch, from))
			.catch(error => console.warn("[reply] append failed:", error))
			.finally(() => inFlight--)
	}
	const scheduleFlush = (delay: number) => {
		if (timer && timerDelay <= delay) return
		clearTimeout(timer)
		timerDelay = delay
		timer = setTimeout(flush, delay)
	}
	liveStreams++
	let stopped = false
	let clock: Timer | undefined
	const tick = () => {
		if (stopped) return
		if (hasPlan && !streamedSegment && !inFlight && !timer) flush()
		clock = setTimeout(tick, clockInterval())
	}
	if (hasPlan) clock = setTimeout(tick, clockInterval())
	const update = (step: Step) => {
		if (stopped) return
		if (!hasPlan) {
			hasPlan = true
			if (!clock) clock = setTimeout(tick, clockInterval())
		}
		// A tool step after earlier text means that text was interim commentary; start a fresh
		// segment for the final answer once this step finishes.
		pendingText = ""
		streamedSegment = ""
		textHeld = false
		segment++
		if (streamedChars > 0) separatorPending = true
		title = step.title
		steps.set(step.id, step)
		pending.set(step.id, step)
		scheduleFlush(STREAM_FLUSH_MS)
	}
	const addText = (delta: string) => {
		if (stopped || !delta) return
		pendingText += delta
		scheduleFlush(TEXT_FLUSH_MS)
	}
	/** Settles every step still running and waits for queued updates. */
	const settle = async (status: Step["status"]) => {
		if (!stopped) liveStreams--
		stopped = true
		clearTimeout(clock)
		clearTimeout(timer)
		timer = undefined
		timerDelay = 0
		pendingText = ""
		await chain
		if (
			hasPlan &&
			// With the answer already in this message, a fresh one would hold only its progress.
			((!streamedSegment && Date.now() - opened > STREAM_LIFETIME_MS) ||
				wouldExceedTaskLimit(pending))
		)
			await rollOver().catch(error =>
				console.warn("[reply] couldn't continue the progress:", error),
			)
		for (const step of steps.values())
			if (step.status === "in_progress")
				pending.set(step.id, { ...step, status })
		const chunks = toChunks(pending, status === "error")
		pending = new Map()
		return chunks
	}
	return {
		ts,
		streaming: true,
		step(step) {
			update(step)
		},
		text(delta) {
			addText(delta)
		},
		async finish(text, footer, view) {
			const tasks = await settle("complete")
			let inline: string | undefined
			let rest: string[] = []
			const remaining = unstreamed(text, streamedSegment)
			if (streamBroken) {
				// Stream ended early without rollover: post the full answer fresh below.
				rest = text ? chunkMarkdown(text) : []
			} else if (remaining !== undefined) {
				if (remaining) {
					const room = Math.max(
						0,
						MAX_STREAM_MARKDOWN - streamedChars,
					)
					if (remaining.length <= room) {
						inline = remaining
					} else if (room > 0) {
						const parts = chunkMarkdown(remaining, room)
						inline = parts.shift()
						rest = parts.flatMap(part => chunkMarkdown(part))
					} else {
						rest = chunkMarkdown(remaining)
					}
				}
			} else {
				rest = text ? chunkMarkdown(text) : []
				// Parts it posted on its own (`slack post`) came after this message: the answer goes
				// below them.
				const below =
					rest.length > 0 &&
					streamedChars === 0 &&
					(await buried(client, target, ts))
				inline = below ? undefined : rest.shift()
				if (inline && streamedChars > 0) {
					const sep = "\n\n"
					const room = Math.max(
						0,
						MAX_STREAM_MARKDOWN - streamedChars,
					)
					if (inline.length + sep.length <= room) {
						inline = `${sep}${inline}`
					} else {
						rest.unshift(inline)
						inline = undefined
					}
				}
			}
			const doneTitle = `Done · ${total()} step${total() === 1 ? "" : "s"} · ${elapsed()}`
			const stopChunks: Chunk[] = hasPlan
				? [
						...tasks,
						{
							type: "plan_update",
							title: doneTitle,
						},
					]
				: []
			if (inline) {
				const tail: Chunk = { type: "markdown_text", text: inline }
				if (streamedSegment) stopChunks.unshift(tail)
				else stopChunks.push(tail)
			}
			const inlineFooter = rest.length
				? []
				: [
						...(view?.blocks ?? []),
						...(footer ? [contextFooterBlock(footer)] : []),
					]
			if (!streamBroken) {
				try {
					await client.chat.stopStream({
						channel,
						ts,
						...(stopChunks.length ? { chunks: stopChunks } : {}),
						...(inlineFooter.length
							? { blocks: inlineFooter }
							: {}),
					})
				} catch (error) {
					if (view && !rest.length) {
						// Only a definitive rejection is safe to retry. Leave acknowledged text alone.
						if (!rejectedBlocks(error)) throw error
						const fallback = accessible(inline ?? "", view)
						const retry: Chunk[] = stopChunks.filter(
							c => c.type !== "markdown_text",
						)
						const tail: Chunk = {
							type: "markdown_text",
							text: (streamedSegment ? "\n\n" : "") + fallback,
						}
						if (streamedSegment) retry.unshift(tail)
						else retry.push(tail)
						if (
							streamedChars + tail.text.length <=
							MAX_STREAM_MARKDOWN
						) {
							try {
								await client.chat.stopStream({
									channel,
									ts,
									chunks: retry,
									...(footer
										? {
												blocks: [
													contextFooterBlock(footer),
												],
											}
										: {}),
								})
								return
							} catch (retryError) {
								if (!rejectedBlocks(retryError))
									throw retryError
							}
						}
						inline = undefined
						rest = chunkMarkdown(tail.text)
						view = undefined
					}
					// Some Markdown (e.g. tables) or large plans (msg_too_long) may not stream: close the progress, post the answer on its own.
					console.warn(
						"[reply] answer didn't fit the stream, posting separately:",
						error,
					)
					if (hasPlan) await closePlan(tasks, doneTitle)
					else
						await client.chat
							.stopStream({ channel, ts })
							.catch(() => {})
					if (inline) rest.unshift(inline)
				}
			}
			for (let i = 0; i < rest.length; i++)
				await postMarkdown(client, {
					channel,
					thread_ts: target.threadTs,
					text: rest[i]!,
					footer: i === rest.length - 1 ? footer : undefined,
					view: i === rest.length - 1 ? view : undefined,
					...target.as,
				})
		},
		async fail(message) {
			const tasks = await settle("error")
			const rest = chunkMarkdown(`:warning: ${message}`)
			const below =
				streamBroken ||
				(streamedChars === 0 && (await buried(client, target, ts)))
			let inline = below ? undefined : rest.shift()
			if (inline && streamedChars > 0) inline = `\n\n${inline}`
			const failedTitle = `Failed after ${elapsed()}`
			const failedPlan: Chunk[] = hasPlan
				? [
						...tasks,
						{
							type: "plan_update",
							title: failedTitle,
						},
					]
				: []
			if (!streamBroken) {
				try {
					const chunks = inline
						? [
								...failedPlan,
								{
									type: "markdown_text" as const,
									text: inline,
								},
							]
						: failedPlan
					await client.chat.stopStream({
						channel,
						ts,
						...(chunks.length ? { chunks } : {}),
					})
				} catch (error) {
					console.warn(
						"[reply] failure didn't fit the stream, posting separately:",
						error,
					)
					if (hasPlan) await closePlan(tasks, failedTitle)
					else
						await client.chat
							.stopStream({ channel, ts })
							.catch(() => {})
					if (inline) rest.unshift(inline.trimStart())
				}
			}
			for (const part of rest)
				await postMarkdown(client, {
					channel,
					thread_ts: target.threadTs,
					text: part,
					...target.as,
				})
		},
		async cancel() {
			const tasks = await settle("complete")
			const stoppedText =
				streamedChars > 0 ? "\n\n_Stopped._" : "_Stopped._"
			const cancelChunks: Chunk[] = [
				...(hasPlan
					? [
							...tasks,
							{ type: "plan_update" as const, title: "Stopped" },
						]
					: []),
				{ type: "markdown_text", text: stoppedText },
			]
			if (!streamBroken) {
				try {
					await client.chat.stopStream({
						channel,
						ts,
						chunks: cancelChunks,
					})
					return
				} catch {
					if (hasPlan) await closePlan(tasks, "Stopped")
					else
						await client.chat
							.stopStream({ channel, ts })
							.catch(() => {})
				}
			}
			await post(client, {
				channel,
				thread_ts: target.threadTs,
				markdown_text: "_Stopped._",
				...target.as,
			})
		},
		async discard() {
			await settle("complete")
			await client.chat.stopStream({ channel, ts }).catch(() => {})
			await client.chat
				.delete({ channel, ts })
				.catch(error =>
					console.warn("[reply] couldn't remove the reply:", error),
				)
		},
	}
}

/** If streaming is unavailable, show the actual action or text and edit it as it updates. */
async function openPlaceholder(
	client: WebClient,
	target: ReplyTarget,
	initial: { step: Step } | { text: string },
): Promise<PostedReply> {
	const { channel, threadTs } = target
	let streamedText = "text" in initial ? initial.text : ""
	const placeholder = await post(client, {
		channel,
		thread_ts: threadTs,
		markdown_text:
			"step" in initial
				? initial.step.title
				: clip(initial.text, MAX_STREAM_MARKDOWN),
		...target.as,
	})
	const ts = placeholder.ts!

	let latest: string | null = null
	let lastSent = 0
	let timer: Timer | undefined
	let closed = false
	let chain: Promise<unknown> = Promise.resolve()
	const flush = () => {
		timer = undefined
		if (closed || latest === null) return
		const status = latest
		latest = null
		lastSent = Date.now()
		chain = chain
			.then(() =>
				client.chat.update({
					channel,
					ts,
					markdown_text: status,
				}),
			)
			.catch(() => {})
	}
	/** Stops updates and waits for any in-flight edit, so it can't overwrite the final message. */
	const close = async () => {
		closed = true
		clearTimeout(timer)
		await chain
	}

	return {
		ts,
		streaming: false,
		async cancel() {
			await close()
			await client.chat
				.update({
					channel,
					ts,
					markdown_text: "_Stopped._",
				})
				.catch(async () => {
					await post(client, {
						channel,
						thread_ts: threadTs,
						markdown_text: "_Stopped._",
						...target.as,
					})
					await client.chat.delete({ channel, ts }).catch(() => {})
				})
		},
		step(step) {
			if (closed) return
			streamedText = ""
			latest = step.title
			timer ??= setTimeout(
				flush,
				Math.max(0, lastSent + PLACEHOLDER_INTERVAL_MS - Date.now()),
			)
		},
		text(delta) {
			if (closed || !delta) return
			streamedText += delta
			latest = clip(streamedText, MAX_STREAM_MARKDOWN)
			timer ??= setTimeout(
				flush,
				Math.max(0, lastSent + PLACEHOLDER_INTERVAL_MS - Date.now()),
			)
		},
		async finish(text, footer, view) {
			await close()
			if (!text) {
				await client.chat.delete({ channel, ts }).catch(() => {})
				return
			}
			const [first, ...rest] = chunkMarkdown(text)
			const firstFooter = rest.length === 0 ? footer : undefined
			await (
				firstFooter || (view && !rest.length)
					? client.chat.update({
							channel,
							ts,
							text: clip(
								accessible(
									first!,
									rest.length ? undefined : view,
								),
								MAX_FALLBACK_TEXT,
							),
							blocks: [
								{ type: "markdown", text: first! },
								...(!rest.length && view ? view.blocks : []),
								...(firstFooter
									? [contextFooterBlock(firstFooter)]
									: []),
							],
						})
					: client.chat.update({
							channel,
							ts,
							markdown_text: first!,
						})
			).catch(async error => {
				// Slack won't edit a message into different block types (e.g. a Markdown table or context block) or past its edit limit: post it fresh.
				const code = (error as { data?: { error?: string } })?.data
					?.error
				if (
					code !== "block_mismatch" &&
					code !== "invalid_blocks" &&
					code !== "msg_too_long"
				)
					throw error
				await postMarkdown(client, {
					channel,
					thread_ts: threadTs,
					text: first!,
					footer: firstFooter,
					view: rest.length ? undefined : view,
					...target.as,
				})
				await client.chat.delete({ channel, ts }).catch(() => {})
			})
			for (let i = 0; i < rest.length; i++)
				await postMarkdown(client, {
					channel,
					thread_ts: threadTs,
					text: rest[i]!,
					footer: i === rest.length - 1 ? footer : undefined,
					view: i === rest.length - 1 ? view : undefined,
					...target.as,
				})
		},
		async fail(message) {
			await close()
			const [first, ...rest] = chunkMarkdown(`:warning: ${message}`)
			await client.chat
				.update({
					channel,
					ts,
					markdown_text: first!,
				})
				.catch(async () => {
					await postMarkdown(client, {
						channel,
						thread_ts: threadTs,
						text: first!,
						...target.as,
					})
					await client.chat.delete({ channel, ts }).catch(() => {})
				})
			for (const part of rest)
				await postMarkdown(client, {
					channel,
					thread_ts: threadTs,
					text: part,
					...target.as,
				})
		},
		async discard() {
			await close()
			await client.chat.delete({ channel, ts }).catch(() => {})
		},
	}
}

/** Closes a reply left open by a previous bot process (it was restarted mid-turn). */
export async function closeInterrupted(
	client: WebClient,
	target: { channel: string; threadTs: string },
	reply: { ts: string; streaming: boolean },
	note: string,
) {
	const { channel } = target
	if (!reply.streaming) {
		await client.chat.update({ channel, ts: reply.ts, markdown_text: note })
		return
	}
	// This process never saw the steps; read the ones still spinning off the message itself.
	const message = await readMessage(
		client,
		channel,
		target.threadTs,
		reply.ts,
	)
	// The SDK's block types predate plan blocks.
	type PlanBlock = {
		type: string
		tasks?: { task_id: string; title: string; status: string }[]
	}
	const plan = (message?.blocks as PlanBlock[] | undefined)?.find(
		block => block.type === "plan",
	)
	const stuck: Chunk[] = (plan?.tasks ?? [])
		.filter(task => task.status === "in_progress")
		.map(task => ({
			type: "task_update",
			id: task.task_id,
			title: task.title,
			status: "error",
		}))
	try {
		await client.chat.stopStream({
			channel,
			ts: reply.ts,
			chunks: [
				...stuck,
				{ type: "plan_update", title: "Interrupted" },
				{ type: "markdown_text", text: note },
			],
		})
	} catch {
		await client.chat
			.stopStream({
				channel,
				ts: reply.ts,
				chunks: [
					...stuck,
					{ type: "plan_update", title: "Interrupted" },
				],
			})
			.catch(() =>
				client.chat.stopStream({
					channel,
					ts: reply.ts,
					chunks: [{ type: "plan_update", title: "Interrupted" }],
				}),
			)
			.catch(() => client.chat.stopStream({ channel, ts: reply.ts }))
			.catch(() => {})
		await postMarkdown(client, {
			channel,
			thread_ts: target.threadTs,
			text: note,
		})
	}
}
