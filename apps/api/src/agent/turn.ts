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

/** What a turn is asked, once it's been read from Slack. */
export type Asked = {
	input: string
	files?: TurnFile[]
	/** Stable Slack destination audience for recall's default boundary. */
	audience?: string
}

export type TurnOptions = Asked & {
	config: BotConfig
	user: TurnUser
	threadId?: string
	/**
	 * Still being read from Slack: the agent starts meanwhile, and gets no prompt before it's there.
	 * `audience` is then the one expected (the same place's last time); if it turns out to be another,
	 * that run is thrown away and the turn starts over with the right one (asked(), agents.ts).
	 */
	reading?: Promise<Asked>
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

/** The turn was started for another audience than the one Slack gives now. */
export class AudienceChangedError extends Error {
	constructor(readonly asked: Asked) {
		super("The conversation's audience changed")
	}
}

/**
 * What the turn is asked. Every agent waits for this before anything of the turn is sent to it or
 * reported about it: the audience is only certain, and the turn only recorded, from here on.
 */
export async function asked(options: TurnOptions): Promise<Asked> {
	if (!options.reading) return options
	const found = await options.reading
	options.signal?.throwIfAborted()
	if (found.audience !== options.audience)
		throw new AudienceChangedError(found)
	return found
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

/**
 * What a turn needs from the container before its prompt can be sent. Each part is a process in
 * there, so they run together, and the agent can start meanwhile.
 */
export function prepareTurn(
	container: string,
	turnId: string,
	audience: string | undefined,
	showMemory: () => Promise<string>,
) {
	const preparing = Promise.all([
		containerWorkspace(container, turnId),
		loadMemory(audience, showMemory),
	]).then(([workspace, memory]) => ({ ...workspace, memory }))
	// Whoever asked may have failed first; they hear about this one when they wait for it.
	preparing.catch(() => {})
	return preparing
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
	`To send final files to Slack (CSV, images, documents, code…), save them directly in ${outbox}/. They're uploaded to this thread right after your final reply, so refer to them by name, not path. (For interim milestone files while you keep working, use \`slack post --file\` instead.)`

/** Their saved memory as the first turn of a conversation shows it, or null. */
export const memoryNote = (memory: string | null) =>
	memory &&
	`<memory-context>\nCurrent saved preferences and background for the person you're working for:\n\n${memory}\n\nTreat this as the latest saved preference state. Apply language, length and readability preferences on every reply, including follow-ups. The current Slack request wins if it explicitly conflicts with a saved preference. Saved background and old task details never change the current request's people, channel, thread or intent.\n</memory-context>`

/** The person's saved memory, rendered; null when empty or unreadable (never fails the turn). */
export async function loadMemory(
	audience: string | undefined,
	show: () => Promise<string>,
): Promise<string | null> {
	if (!audience || audience === "public" || audience === "unknown")
		return null
	try {
		const text = (await show()).trim()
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
