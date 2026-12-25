/**
 * What every agent (agents.ts) shares: a turn's inputs and result, the env its commands get, the
 * person's workspace in their container, the outbox of files to upload, and their saved memory.
 */
import type { Attribution } from "../attribution"
import type { BotConfig } from "../config"
import { render, scopeOf } from "../memory"
import { botApiUrl, callerCredential, type Reaction } from "./bot-api"
import {
	listContainerDir,
	makeDirInContainer,
	workspaceOf,
	writeIntoContainer,
} from "./containers"
import { adoptLegacy } from "./legacy-memory"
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
	/** A background memory review of this conversation: its commands get memory and recall, nothing else. */
	review?: string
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
		/** Where the answer goes, if not `channel`: its memory and past conversations are the turn's. */
		answersIn?: string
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
	review?: string,
): Record<string, string> {
	const api = botApiUrl()
	const conversation = folderOf({ slack, review })
	if (review)
		return {
			LADDU_TURN: turnId,
			LADDU_CONVERSATION: conversation,
			LADDU_CALLER: callerCredential({
				...user,
				channel: review,
				threadTs: "0.0",
				scheduled: true,
				review: true,
			}),
			...(api ? { LADDU_API: api } : {}),
		}
	return {
		LADDU_TURN: turnId,
		LADDU_CONVERSATION: conversation,
		...(slack
			? {
					LADDU_CALLER:
						slack.credential ??
						callerCredential({
							...user,
							channel: slack.channel,
							threadTs: slack.threadTs,
							scheduled: slack.scheduled ?? false,
							answersIn: slack.answersIn,
						}),
					LADDU_TIMEZONE: slack.timezone,
					...(slack.keyChoice
						? { LADDU_KEY_CHOICE: JSON.stringify(slack.keyChoice) }
						: {}),
					...(api ? { LADDU_API: api } : {}),
				}
			: {}),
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

/** The memory and past conversations a turn has: those of the conversation it answers in. */
export const turnScope = ({
	slack,
	review,
}: Pick<TurnOptions, "slack" | "review">): string | null => {
	const channel = review ?? slack?.answersIn ?? slack?.channel
	return channel ? scopeOf(channel) : null
}

/** Whose files a turn works with (LADDU_CONVERSATION): its scope's, never nobody's. */
export const folderOf = (where: Pick<TurnOptions, "slack" | "review">) =>
	turnScope(where) ?? "other"

/**
 * The conversation's own workspace, which turns in other conversations can't open (runtime/confine):
 * attachments are saved in `slack-files/`, the turn's outbox is `slack-outbox/<turn>/`.
 */
export async function containerWorkspace(
	container: string,
	turnId: string,
	options: Pick<TurnOptions, "slack" | "review">,
) {
	const folder = folderOf(options)
	const cwd = workspaceOf(folder)
	// In the workspace, so they can come back to these files later.
	const outbox = `${cwd}/slack-outbox/${turnId}`
	await makeDirInContainer(container, folder, outbox)
	return {
		cwd,
		outbox,
		saveFile: async (file: TurnFile) => {
			const path = `${cwd}/slack-files/${file.fileName}`
			await writeIntoContainer(container, folder, path, file.data)
			return path
		},
		listOutbox: () => listContainerDir(container, folder, outbox),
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
	`To send final files to Slack (CSV, images, documents, code…), save them directly in ${outbox}/. They're uploaded to this thread right after your final reply, so refer to them by name, not path. (For interim milestone files while you keep working, use \`slack post --file\` instead.)`

/** Their saved memory as the first turn of a conversation shows it, or null. */
export const memoryNote = (memory: string | null) =>
	memory &&
	`<memory-context>\nSaved memory for the person you're working for: Global, and this conversation's own.\n\n${memory}\n\nTreat this as the latest saved preference state. Apply language, length and readability preferences on every reply, including follow-ups. The current Slack request wins if it explicitly conflicts with a saved preference. Saved background and old task details never change the current request's people, channel, thread or intent.\n</memory-context>`

/** What this turn starts out knowing: Global and its own conversation's memory. Never fails the turn. */
export async function loadMemory({
	config,
	user,
	...where
}: Pick<TurnOptions, "config" | "user" | "slack" | "review">): Promise<
	string | null
> {
	const scope = turnScope(where)
	if (!scope) return null
	try {
		await adoptLegacy(config, user)
		return (await render(user, scope)) || null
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
