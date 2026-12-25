/**
 * What every agent (agents.ts) shares: a turn's inputs and result, the env its commands get, the
 * person's workspace in their container, the outbox of files to upload, and their saved memory.
 */
import type { Attribution } from "../attribution"
import type { BotConfig } from "../config"
import { botApiUrl, callerCredential, type Reaction } from "./bot-api"
import {
	CONTAINER_WORKDIR,
	listContainerDir,
	makeDirInContainer,
	writeIntoContainer,
} from "./containers"
import type { KeyChoice } from "./shared"
import type { Step, Todos } from "./steps"

/** The Slack user a turn runs for; picks their container. */
export type TurnUser = { teamId: string; userId: string }

/** A file attached in Slack; images are also shown to the model. */
export type TurnFile = {
	fileName: string
	title: string
	data: Uint8Array
	image: boolean
}

/** A file the agent left in the turn's outbox, to upload to Slack. */
export type OutFile = { name: string; data: Uint8Array }

/** What a turn's outbox holds, read lazily. */
export type OutboxEntry = {
	name: string
	size: number
	read: () => Promise<Uint8Array>
}

export type ModelOption = {
	id: string
	name: string
	description: string
	efforts: { id: string; description: string }[]
	defaultEffort: string
	/** Offers Codex's fast tier (quicker, uses more of the plan). */
	fast: boolean
	/** Takes images as input; otherwise attached images are only saved as files. */
	images: boolean
	/** The agent's own default, used when neither the person nor the bot picked a model. */
	isDefault?: boolean
}

export type TurnResult = {
	/** The agent's own conversation, to continue in the next turn. */
	threadId: string
	text: string
	files: OutFile[]
	skipped: string[]
	/** The harness, model, effort and speed that actually ran this turn. */
	attribution?: Attribution
	reaction?: Reaction
}

/**
 * Adds a message to a turn while it runs (the agent sees it at its next step); false when the
 * turn has already ended, or couldn't take it, so the message should start its own turn instead.
 */
export type Steer = (input: string, files?: TurnFile[]) => Promise<boolean>

export type TurnOptions = {
	config: BotConfig
	user: TurnUser
	/** Stable Slack destination audience for recall's default boundary. */
	audience?: string
	threadId?: string
	input: string
	files?: TurnFile[]
	/** Cancels the turn (STOP, or the owner's Stop button). */
	signal?: AbortSignal
	/** The Slack conversation the turn is for, so commands like `schedule` can act on it. */
	slack?: {
		channel: string
		threadTs: string
		timezone: string
		scheduled?: boolean
		credential?: string
		keyChoice?: KeyChoice
	}
	/** Saved before the first answer, even if the provider never returns a result. */
	onSlackPost?: (
		channel: string,
		threadTs: string | undefined,
		text: string,
	) => void
	onThread?: (threadId: string) => void
	onOutbox?: (path: string) => void
	onStep?: (step: Step) => void
	/** Incremental text of the agent's reply, as tokens arrive. */
	onText?: (delta: string) => void
	/** The agent's to-do list, each time it changes. */
	onTodos?: (todos: Todos) => void
	/** Called with a way to steer the turn once it runs, and with null once it can't be any more. */
	onSteerable?: (steer: Steer | null) => void
	/** Called once the agent resolves the model, effort and speed this turn runs on. */
	onAttribution?: (attribution: Attribution) => void
}

const MAX_OUT_FILES = 10
const MAX_OUT_BYTES = 50 * 1024 * 1024

/** Names this turn's outbox and its process (so Stop ends exactly this run). */
export const newTurnId = () =>
	new Date().toISOString().slice(0, 19).replace(/[T:]/g, "-").toLowerCase() +
	`-${crypto.randomUUID().slice(0, 4)}`

/** Env for laddu's commands in this turn (`slack`, `schedule`…): who it's for and where. */
export function turnEnv(
	turnId: string,
	user: TurnUser,
	slack: TurnOptions["slack"],
	audience?: string,
): Record<string, string> {
	const api = botApiUrl()
	return {
		LADDU_TURN: turnId,
		...(slack
			? {
					LADDU_CALLER:
						slack.credential ??
						callerCredential({
							...user,
							channel: slack.channel,
							threadTs: slack.threadTs,
							scheduled: slack.scheduled ?? false,
						}),
					LADDU_TIMEZONE: slack.timezone,
					...(slack.keyChoice
						? { LADDU_KEY_CHOICE: JSON.stringify(slack.keyChoice) }
						: {}),
					...(api ? { LADDU_API: api } : {}),
				}
			: {}),
		LADDU_AUDIENCE: audience || "unknown",
	}
}

/** Env for an agent's process (or its docker wrapper): this process's env minus Slack secrets. */
export function childEnv(
	extra: Record<string, string>,
): Record<string, string> {
	const env: Record<string, string> = {}
	for (const [key, value] of Object.entries(Bun.env)) {
		if (value !== undefined && !key.startsWith("SLACK_")) env[key] = value
	}
	return { ...env, ...extra }
}

/** Attachments are saved under `slack-files/`, the turn's outbox is `slack-outbox/<turn>/`. */
export async function containerWorkspace(container: string, turnId: string) {
	// In the user's workspace, so they can come back to these files later.
	const outbox = `${CONTAINER_WORKDIR}/slack-outbox/${turnId}`
	await makeDirInContainer(container, outbox)
	return {
		outbox,
		saveFile: async (file: TurnFile) => {
			const path = `${CONTAINER_WORKDIR}/slack-files/${file.fileName}`
			await writeIntoContainer(container, path, file.data)
			return path
		},
		listOutbox: () => listContainerDir(container, outbox),
	}
}

/** The note listing a turn's attachments, and the images among them (with where they're saved). */
export async function saveAttachments(
	files: TurnFile[],
	saveFile: (file: TurnFile) => Promise<string>,
	showImages: boolean,
) {
	const attached = await Promise.all(
		files.map(async file => ({ file, path: await saveFile(file) })),
	)
	const images = showImages ? attached.filter(({ file }) => file.image) : []
	const note =
		attached.length > 0 &&
		`Files attached in these messages, saved for you${images.length ? " (images are also shown below, in order)" : ""}:\n` +
			attached
				.map(({ file, path }) => `- ${file.title}: ${path}`)
				.join("\n")
	return { note: note || null, images }
}

export const outboxNote = (outbox: string) =>
	`Outbox (files saved directly here are uploaded with your final reply): ${outbox}/`

/** Their saved memory as a conversation's first turn shows it, or null. */
export const memoryNote = (memory: string | null) =>
	memory &&
	`<memory-context>\nCurrent saved preferences and background for the person you're working for:\n\n${memory}\n\nThis replaces any earlier saved memory. Apply language, length and readability preferences to every reply. The current Slack request wins over a saved preference it conflicts with. Saved background and old tasks never change the current request's people, channel, thread or intent.\n</memory-context>`

const MEMORY_UNCHANGED =
	"<memory-context>\nUnchanged: the saved preferences and background given earlier in this conversation still apply to this reply.\n</memory-context>"

/**
 * What each agent conversation was last given as memory, and for how many turns since. Memory is read
 * again every turn, so a change always reaches the next one; the same text isn't sent again until it
 * may have been summarized away. Only in this process: after a restart it's simply sent once more.
 */
const memoryIn = new Map<string, { hash: string; turns: number }>()
/** Agents over ACP don't say when they summarize a conversation, so it's sent again this often anyway. */
const MEMORY_EVERY = 5
const memoryHash = (memory: string) => Bun.hash(memory).toString(36)
const alreadyHas = (threadId: string | undefined, memory: string) => {
	const last = threadId ? memoryIn.get(threadId) : undefined
	return last?.hash === memoryHash(memory) && last.turns + 1 < MEMORY_EVERY
}

/**
 * After a turn that worked: its conversation now holds this memory. Null when that can't be relied on
 * (there was none, or the agent summarized the conversation), so the next turn gives all of it.
 */
export function memoryGiven(threadId: string, memory: string | null) {
	const turns =
		memory && alreadyHas(threadId, memory)
			? memoryIn.get(threadId)!.turns + 1
			: 0
	// Last in the map is the latest used; the oldest go first.
	memoryIn.delete(threadId)
	if (!memory) return
	memoryIn.set(threadId, { hash: memoryHash(memory), turns })
	if (memoryIn.size > 5000) memoryIn.delete(memoryIn.keys().next().value!)
}

/**
 * The text of a turn's message, the same for every agent. All of it is new each turn, so it only
 * ever goes after the fixed instructions (persona.ts) and the conversation so far.
 */
export const turnPrompt = (turn: {
	/** The agent's conversation this continues, if any. */
	threadId?: string
	memory: string | null
	input: string
	/** The note listing attached files (saveAttachments). */
	files?: string | null
	outbox: string
}) =>
	[
		turn.memory && alreadyHas(turn.threadId, turn.memory)
			? MEMORY_UNCHANGED
			: memoryNote(turn.memory),
		turn.input,
		turn.files,
		outboxNote(turn.outbox),
	]
		.filter(Boolean)
		.join("\n\n")

/** The person's saved memory, rendered; null when empty or unreadable (never fails the turn). */
export async function loadMemory(
	audience: string | undefined,
	show: () => Promise<string>,
): Promise<string | null> {
	if (!audience || audience === "public" || audience === "unknown")
		return null
	try {
		// `memory show` draws rules around its headings for reading in a terminal.
		const text = (await show()).replace(/^═+\n/gm, "").trim()
		return text && text !== "(memory is empty)" ? text : null
	} catch (error) {
		console.warn("[memory] couldn't load:", error)
		return null
	}
}

/** The outbox's files to upload, and the names of ones skipped for count or size. */
export async function collectOutbox(
	entries: OutboxEntry[],
): Promise<{ files: OutFile[]; skipped: string[] }> {
	const sorted = entries.toSorted((a, b) => a.name.localeCompare(b.name))
	const kept = sorted
		.filter(entry => entry.size > 0 && entry.size <= MAX_OUT_BYTES)
		.slice(0, MAX_OUT_FILES)
	const files = await Promise.all(
		kept.map(async entry => ({
			name: entry.name,
			data: await entry.read(),
		})),
	)
	return {
		files,
		skipped: sorted
			.filter(entry => !kept.includes(entry))
			.map(entry => entry.name),
	}
}
