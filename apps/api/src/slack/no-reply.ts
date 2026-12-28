/**
 * "Remind me Thursday, only if nobody replied" (#28): whether anyone answered a message, read
 * straight from Slack when the follow-up is due. No agent is asked, so a follow-up that isn't needed
 * costs nothing.
 */
import type { NoReply } from "../scheduler"
import {
	requireMember,
	SlackToolError,
	type Person,
	type SlackClient,
} from "./api"
import { forget, userToken } from "./user-tokens"

type Message = {
	ts?: string
	user?: string
	subtype?: string
	bot_id?: string
}
type Page = {
	messages?: unknown[]
	response_metadata?: { next_cursor?: string }
}

/** Slack said they can't see it, or it's gone: asking again later won't change that. */
export const refused = (error: unknown) =>
	error instanceof SlackToolError ||
	/channel_not_found|not_in_channel|missing_scope|thread_not_found|message_not_found/.test(
		(error as { data?: { error?: string } }).data?.error ?? "",
	)

/** The message a Slack link points at, or null. */
export function linkedMessage(
	text: string,
): Pick<NoReply, "channel" | "since" | "threadTs"> | null {
	const [, channel, seconds, micros, query] =
		/^<?https:\/\/[\w.-]+\.slack\.com\/archives\/([CDG][A-Z0-9]+)\/p(\d{10})(\d{6})(?:\?([^|>\s]*))?(?:\|[^>]*)?>?$/.exec(
			text.trim().replaceAll("&amp;", "&"),
		) ?? []
	if (!channel) return null
	const since = `${seconds}.${micros}`
	const threadTs = new URLSearchParams(query ?? "").get("thread_ts")
	return {
		channel,
		since,
		...(threadTs && threadTs !== since && /^\d{10}\.\d{6}$/.test(threadTs)
			? { threadTs }
			: {}),
	}
}

/**
 * Who answered first, or null when nobody has. Answers from apps don't count, and neither do their
 * own messages. In a direct conversation an answer needn't be in the thread. Throws when it can't be
 * read; see `refused`.
 */
async function replier(
	client: SlackClient,
	person: Person,
	{ channel, since, threadTs, from }: NoReply,
	token?: string,
): Promise<string | null> {
	const as = token ? { token } : {}
	// laddu can read more than they can, so on its own account it checks that they're in there.
	const place = token
		? (await client.conversations.info({ channel, ...as })).channel
		: await requireMember(client, person, channel)
	const direct = !!place?.is_im || !!place?.is_mpim
	const isApp = async (user: string) =>
		!!(await client.users.info({ user })).user?.is_bot
	const find = async (read: (cursor?: string) => Promise<Page>) => {
		let cursor: string | undefined
		do {
			const page = await read(cursor)
			for (const message of (page.messages ?? []) as Message[]) {
				const { ts, user, subtype, bot_id } = message
				if (!ts || !user || ts <= since || user === person.userId)
					continue
				if (from && user !== from) continue
				if (
					subtype &&
					!["file_share", "thread_broadcast"].includes(subtype)
				)
					continue
				// Someone writing through an app of theirs has a bot_id too, but is still a person.
				if (bot_id && (await isApp(user))) continue
				return user
			}
			cursor = page.response_metadata?.next_cursor || undefined
		} while (cursor)
		return null
	}
	const range = { channel, oldest: since, limit: 200, ...as }
	const answered = await find(cursor =>
		client.conversations.replies({
			...range,
			ts: threadTs ?? since,
			cursor,
		}),
	)
	return answered || threadTs || !direct
		? answered
		: find(cursor => client.conversations.history({ ...range, cursor }))
}

/** The same, on laddu's own access first and then, where it isn't in the conversation, on theirs. */
export async function whoReplied(
	client: SlackClient,
	person: Person,
	condition: NoReply,
): Promise<string | null> {
	try {
		return await replier(client, person, condition)
	} catch (error) {
		const token = refused(error) && (await userToken(person))
		if (!token) throw error
		return replier(client, person, condition, token).catch(
			async problem => {
				const code = (problem as { data?: { error?: string } }).data
					?.error
				if (
					![
						"token_revoked",
						"invalid_auth",
						"account_inactive",
					].includes(code ?? "")
				)
					throw problem
				await forget(person)
				throw new SlackToolError("Their Slack account isn't connected.")
			},
		)
	}
}

/**
 * A follow-up's condition from what was asked for: a message's link, or the thread they're in. It's
 * tried once now, so one that could never be checked is refused here rather than on the day.
 */
export async function noReplyCondition(
	client: SlackClient,
	person: Person,
	place: { channel: string; threadTs: string },
	input: { message?: unknown; from?: unknown },
): Promise<NoReply> {
	const link = typeof input.message === "string" ? input.message.trim() : ""
	const linked = link ? linkedMessage(link) : null
	if (link && !linked)
		throw new SlackToolError(
			"Give --if-no-reply the link of a Slack message (Copy link), or nothing for this thread.",
		)
	if (!linked && place.channel.startsWith("D"))
		throw new SlackToolError(
			"Nobody else can reply in this conversation. Give --if-no-reply the link of the message they're waiting on.",
		)
	const from =
		typeof input.from === "string" && input.from.trim()
			? /^<?@?([UW][A-Z0-9]+)(?:\|[^>]*)?>?$/.exec(input.from.trim())?.[1]
			: null
	if (from === undefined)
		throw new SlackToolError("Give --from a Slack user ID, like U123.")
	const condition: NoReply = {
		...(linked ?? {
			channel: place.channel,
			threadTs: place.threadTs,
			// From here on: whoever asked has seen what's in the thread already.
			since: (Date.now() / 1000).toFixed(6),
		}),
		...(from ? { from } : {}),
	}
	let already: string | null
	try {
		already = await whoReplied(client, person, condition)
	} catch (error) {
		throw refused(error)
			? new SlackToolError(
					"Can't read that conversation to check for replies. The person needs to be in it, and laddu too unless they've connected their Slack account (`slack connect`).",
					403,
				)
			: error
	}
	if (already)
		throw new SlackToolError(
			`<@${already}> has already replied to that, so nothing was set up. Tell them what the reply says.`,
			409,
		)
	return condition
}
