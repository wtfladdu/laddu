/**
 * Slack's code channels (Slack Code): a channel for one coding task, with the repo and branch in a bar,
 * the changes in a tab, and the whole channel as one conversation. laddu opens one when its person
 * asks, and carries on there.
 *
 * Everything else here works in threads, and a code channel has none. So its conversation goes by a
 * stand-in thread ID, `WHOLE_CHANNEL`, and every call to Slack passes `translate`, which turns that
 * into what the channel understands: no thread, and its history instead of a thread's replies.
 *
 * A code channel belongs to whoever's laddu opened it, since the checkout is in their container.
 * Only their messages are for it without a mention; anyone else who tags laddu there gets their own,
 * in a thread, as in any channel.
 */
import { type App, webApi } from "@slack/bolt"
import { paths } from "../config"
import { readJson, writeJsonPrivate } from "../files"
import { SlackToolError } from "./api"

type WebClient = App["client"]
type Person = { teamId: string; userId: string }
type CodeChannel = Person & {
	title: string
	openedAt: string
	/** Finished: archived in Slack. Someone may reopen it there, so it's still known. */
	closed?: boolean
}

/** Looks like a message's ID, and is before any. */
export const WHOLE_CHANNEL = "0000000001.000000"

const file = () => `${paths.dataDir}/code-channels.json`
let channels: Record<string, CodeChannel> | null = null

/** At startup, before any message is handled. */
export async function loadCodeChannels(): Promise<void> {
	channels = (await readJson<Record<string, CodeChannel>>(file())) ?? {}
}
const save = () => writeJsonPrivate(file(), channels ?? {})

/** Whether this channel is one laddu opened for this person. */
export const isTheirCodeChannel = (channel: string, person: Person) => {
	const found = channels?.[channel]
	return (
		!!found &&
		found.userId === person.userId &&
		found.teamId === person.teamId
	)
}

type Args = Record<string, unknown>

/** What a call means in a code channel; the same call for anything else. */
export function translate(
	method: string,
	args: Args,
): { method: string; args: Args; reverse?: boolean } {
	if (method === "conversations.replies" && args.ts === WHOLE_CHANNEL) {
		const { ts: _, ...rest } = args
		return { method: "conversations.history", args: rest, reverse: true }
	}
	if (args.thread_ts !== WHOLE_CHANNEL) return { method, args }
	const { thread_ts: _, ...rest } = args
	return { method, args: rest }
}

let translating = false
/** Makes every Slack client translate. Before the first is made: they take the method as it is then. */
export function translateCodeChannels(): void {
	if (translating) return
	translating = true
	const { prototype } = webApi.WebClient
	const { apiCall } = prototype
	prototype.apiCall = async function (method, options) {
		const call = translate(method, (options ?? {}) as Args)
		const result: webApi.WebAPICallResult & { messages?: unknown } =
			await apiCall.call(this, call.method, call.args)
		// A thread reads oldest first, a channel newest first.
		if (call.reverse && Array.isArray(result.messages))
			result.messages.reverse()
		return result
	}
}

type Start = (
	client: WebClient,
	person: Person,
	channel: string,
	/** The message that states the task there. */
	ts: string,
	task: string,
) => void
let start: Start = () => {}
/** Set by handlers.ts: begins their laddu's work in a channel it just opened. */
export const onCodeChannel = (hook: Start) => {
	start = hook
}

/** A Slack error as something the agent can act on. */
function failed(error: unknown, doing: string): never {
	const code = (error as { data?: { error?: string } })?.data?.error
	if (
		code === "feature_disabled" ||
		code === "user_not_enabled" ||
		code === "missing_scope" ||
		code === "unknown_method"
	)
		throw new SlackToolError(
			"Code channels aren't available here (the Slack app needs `code_channels` turned on; `laddu update` does that). Carry on in this conversation instead.",
			501,
		)
	throw new SlackToolError(
		`Slack couldn't ${doing}: ${code ?? (error instanceof Error ? error.message : "unknown error")}`,
		502,
	)
}

export async function openCodeChannel(
	client: WebClient,
	caller: Person & { channel: string; threadTs: string },
	input: { title?: unknown; task?: unknown },
): Promise<string> {
	const text = (value: unknown) =>
		typeof value === "string" ? value.trim() : ""
	const title = text(input.title)
	const task = text(input.task)
	if (!title || title.length > 80)
		throw new SlackToolError("Give a title of up to 80 characters.")
	if (!task || task.length > 8000)
		throw new SlackToolError(
			"Say what to do there with --task: all of it, as this conversation isn't carried over.",
		)
	if (isTheirCodeChannel(caller.channel, caller))
		throw new SlackToolError(
			"You're in a code channel already. Work on it here.",
			409,
		)
	// From a DM or group DM it's private, and there's no channel for Slack to take the people from.
	const fromChannel = caller.channel.startsWith("C")
	const opened = (await client
		.apiCall("agents.conversations.create", {
			name: title,
			session_id: crypto.randomUUID(),
			...(fromChannel
				? {
						origin_channel_id: caller.channel,
						origin_message_ts: caller.threadTs,
					}
				: { is_private: true }),
		})
		.catch(error => failed(error, "open a code channel"))) as {
		channel_id?: string
	}
	const channel = opened.channel_id
	if (!channel)
		throw new SlackToolError("Slack didn't say which channel it made.", 502)
	channels ??= {}
	channels[channel] = {
		teamId: caller.teamId,
		userId: caller.userId,
		title,
		openedAt: new Date().toISOString(),
	}
	await save()
	// Slack adds whoever wrote the first message of the thread, who may be someone else.
	await client.conversations
		.invite({ channel, users: caller.userId })
		.catch(error => {
			const code = (error as { data?: { error?: string } }).data?.error
			if (code !== "already_in_channel")
				console.warn(
					`[code channels] couldn't add ${caller.userId}`,
					code,
				)
		})
	const stated = await client.chat
		.postMessage({ channel, markdown_text: task })
		.catch(error => failed(error, "post the task there"))
	// Only who it's for: where they asked is not where this happens.
	start(
		client,
		{ teamId: caller.teamId, userId: caller.userId },
		channel,
		stated.ts!,
		task,
	)
	console.log(`[code channels] ${caller.userId} opened ${channel}`)
	return `Opened <#${channel}> and started on the task there, with what you gave in --task. Your work on it here is done: end your turn with one line that links to it.`
}

const PR_STATUS = ["open", "draft", "merged", "closed", "blocked"]
/** Slack's limit for a diff, less some room. */
const MAX_DIFF = 990_000

export async function showInCodeChannel(
	client: WebClient,
	caller: Person & { channel: string },
	input: Record<string, unknown>,
): Promise<string> {
	if (!isTheirCodeChannel(caller.channel, caller))
		throw new SlackToolError("This isn't a code channel of theirs.", 409)
	const channel_id = caller.channel
	const text = (key: string, max: number) =>
		typeof input[key] === "string" ? input[key].trim().slice(0, max) : ""
	const link = (key: string) => {
		const value = text(key, 2048)
		if (value && !URL.canParse(value))
			throw new SlackToolError(`${key} isn't a full address.`)
		if (value && new URL(value).protocol !== "https:")
			throw new SlackToolError(`${key} has to start with https://.`)
		return value
	}
	const repo = text("repo", 100)
	const repoUrl = link("repoUrl")
	const branch = text("branch", 100)
	const prUrl = link("prUrl")
	const prStatus = text("prStatus", 20) || (prUrl ? "open" : "")
	if (prStatus && !PR_STATUS.includes(prStatus))
		throw new SlackToolError(`--pr-status is ${PR_STATUS.join(", ")}.`)
	const said: string[] = []

	await client
		.apiCall("agents.conversations.setProperties", {
			channel_id,
			code_channel: {
				...(prStatus ? { pr_status: prStatus } : {}),
				context_bar_items: [
					...(repo
						? [
								{
									key: "repo",
									label: repo,
									icon: "folder",
									...(repoUrl ? { url: repoUrl } : {}),
								},
							]
						: []),
					...(branch
						? [{ key: "branch", label: branch, icon: "branch" }]
						: []),
					...(prUrl
						? [{ key: "pr", label: "Pull request", url: prUrl }]
						: []),
				],
			},
		})
		.catch(error => failed(error, "update the bar"))

	const diff = typeof input.diff === "string" ? input.diff : ""
	if (!diff.trim()) said.push("There are no changes to show yet.")
	else if (new TextEncoder().encode(diff).length > MAX_DIFF)
		said.push(
			"The changes are too big for Slack's Code tab (1 MB), so it wasn't updated. Say so, and point them to the branch.",
		)
	else {
		await client
			.apiCall("agents.conversations.setView", {
				channel_id,
				type: "diff",
				content: diff,
				...(text("base", 255)
					? { base_branch: text("base", 255) }
					: {}),
				...(branch ? { head_branch: branch } : {}),
			})
			.catch(error => failed(error, "show the changes"))
		said.push("The Code tab shows the changes.")
	}

	const pr = prUrl.match(
		/^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)/,
	)
	if (pr)
		await client
			.apiCall("agents.conversations.setView", {
				channel_id,
				type: "pull_request",
				view_key: `${pr[1]}#${pr[2]}`,
				pr_url: pr[0],
			})
			.catch(error =>
				// It's linked in the bar either way.
				console.warn(
					"[code channels] no pull request tab:",
					(error as { data?: { error?: string } }).data?.error,
				),
			)
	return said.join(" ")
}

export async function closeCodeChannel(
	client: WebClient,
	caller: Person & { channel: string },
	input: { summary?: unknown },
): Promise<string> {
	if (!isTheirCodeChannel(caller.channel, caller))
		throw new SlackToolError("This isn't a code channel of theirs.", 409)
	const summary =
		typeof input.summary === "string" ? input.summary.trim() : ""
	if (!summary)
		throw new SlackToolError("Give a short --summary of the result.")
	const { ts } = await client.chat
		.postMessage({ channel: caller.channel, markdown_text: summary })
		.catch(error => failed(error, "post the summary"))
	await client
		.apiCall("agents.conversations.archive", {
			channel_id: caller.channel,
			summary_message_ts: ts,
		})
		.catch(error => failed(error, "close the channel"))
	channels![caller.channel]!.closed = true
	await save()
	return "Closed: the channel is archived with your summary, and stays searchable. End your turn, replying with just [SKIP]."
}
