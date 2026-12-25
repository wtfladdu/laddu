/**
 * Email as a way to talk to laddu: people forward or write to one address, and laddu sees only
 * that mail, never an inbox. A signed webhook brings each message; once its sender is verified and
 * matched to one Slack member, it runs as their turn, in their container, in a thread of their DM.
 */
import type { App } from "@slack/bolt"
import { postAs } from "../appearance"
import { escapeMrkdwn } from "../attribution"
import type { Trigger } from "../slack/context"
import { systemName } from "../slack/system"
import { parseEmail } from "./message"
import { answerByEmail } from "./send"
import type { EmailSettings } from "./settings"
import {
	emailId,
	emailRecord,
	emailRecords,
	pruneEmails,
	saveEmail,
	threadOf,
	updateEmail,
	type EmailRecord,
} from "./store"
import { readAuthenticationResults, verifySender } from "./verify"
import {
	looksSigned,
	MAX_RAW_BYTES,
	readLimited,
	receive,
	Rejected,
	signatureValid,
} from "./webhook"

type WebClient = App["client"]

export const EMAIL_PATH = "/email/inbound"
/** Messages one person can send per hour, so a mail loop can't use up their plan. */
const HOURLY_LIMIT = 20
const MAX_REFERENCES = 20

export type EmailDeps = {
	settings: EmailSettings
	client: WebClient
	teamId: string
	isAllowed: (userId: string) => boolean
	/** Runs the turn; resolves when it's over. */
	run: (trigger: Trigger) => Promise<void>
}

const messageIds = (header: string | undefined) =>
	header?.match(/<[^<>\s]{1,300}>/g) ?? []

/** The one active member of this workspace with that confirmed address. Asked every time. */
async function memberWith(
	{ client, teamId, isAllowed }: EmailDeps,
	email: string,
): Promise<string> {
	const { user } = await client.users
		.lookupByEmail({ email })
		.catch((error: { data?: { error?: string } }) => {
			if (error.data?.error === "users_not_found")
				return { user: undefined }
			throw error
		})
	if (
		!user?.id ||
		user.deleted ||
		user.is_bot ||
		user.is_email_confirmed === false ||
		user.team_id !== teamId ||
		user.profile?.email?.toLowerCase() !== email
	)
		throw new Rejected("the sender isn't in this Slack workspace")
	if (!isAllowed(user.id)) throw new Rejected("the sender can't use laddu")
	return user.id
}

async function accept(
	deps: EmailDeps,
	body: Uint8Array<ArrayBuffer>,
): Promise<string | null> {
	const { settings, teamId } = deps
	const { raw, evidence } = await receive(settings, body)
	const mail = await parseEmail(raw).catch(() => {
		throw new Rejected("it can't be read")
	})
	const from = verifySender(
		settings,
		mail,
		evidence ?? readAuthenticationResults(mail, settings.authservId),
	)
	const userId = await memberWith(deps, from)
	const messageId =
		messageIds(mail.messageId)[0] ??
		`<${new Bun.CryptoHasher("sha256").update(raw).digest("hex")}@laddu>`
	const references = [
		...new Set([
			...messageIds(mail.references),
			...messageIds(mail.inReplyTo),
		]),
	].slice(-MAX_REFERENCES)
	const id = emailId(userId, messageId)
	const saved = await saveEmail(
		{
			id,
			teamId,
			userId,
			from,
			subject: (mail.subject ?? "")
				.replace(/\s+/g, " ")
				.trim()
				.slice(0, 300),
			messageId,
			references,
			receivedAt: Date.now(),
			...(await threadOf({ teamId, userId }, references)),
		},
		raw,
		HOURLY_LIMIT,
	)
	if (saved === "limit") throw new Rejected("too many emails this hour")
	return saved === "saved" ? id : null
}

/** Opens the message's thread in their DM (or carries on in it), and runs it there. */
async function begin(deps: EmailDeps, record: EmailRecord): Promise<void> {
	const { client, settings, run } = deps
	const { id, teamId, userId, threadTs } = record
	try {
		const channel =
			record.channel ??
			(await client.conversations.open({ users: userId })).channel!.id!
		const { ts } = await client.chat.postMessage({
			channel,
			...(threadTs ? { thread_ts: threadTs } : {}),
			text: `:email: ${threadTs ? "You answered by email" : `*${escapeMrkdwn(record.subject || "Your email")}*`}`,
			unfurl_links: false,
			...(await postAs({ teamId, userId })),
		})
		await updateEmail(id, {
			started: true,
			channel,
			threadTs: threadTs ?? ts!,
		})
		await run({
			channel,
			ts: ts!,
			...(threadTs ? { threadTs } : {}),
			isDm: true,
			teamId,
			userId,
			via: "email",
			emailId: id,
		})
	} catch (error) {
		console.error(`[email] ${id} couldn't start:`, error)
		if (settings.reply !== "slack" && !(await emailRecord(id))?.answered)
			await answerByEmail(
				settings,
				id,
				`${systemName()} couldn't start on this. Please send it again later.`,
			).catch(() => {})
	} finally {
		await updateEmail(id, { finished: true }).catch(() => {})
	}
}

const answer = (status: number, body: Record<string, unknown>) =>
	Response.json(body, { status, headers: { "cache-control": "no-store" } })

/**
 * Answers the webhook. A message laddu won't take gets a 200 with the reason, so it isn't sent
 * again and nobody at a forged address gets mail about it; only a passing problem gets a 503.
 */
export function emailWebhook(deps: EmailDeps) {
	return async (request: Request): Promise<Response> => {
		if (request.method !== "POST")
			return answer(405, { error: "POST only" })
		if (!looksSigned(request)) return answer(401, { error: "not signed" })
		const body = await readLimited(request, MAX_RAW_BYTES)
		if (!body) return answer(413, { error: "too large" })
		if (!(await signatureValid(request, body, deps.settings.webhookSecret)))
			return answer(401, { error: "not signed" })
		try {
			const id = await accept(deps, body)
			const record = id && (await emailRecord(id))
			if (record) void begin(deps, record)
			return answer(200, { accepted: true })
		} catch (error) {
			if (error instanceof Rejected) {
				console.warn(`[email] not taken: ${error.message}`)
				return answer(200, { accepted: false, reason: error.message })
			}
			console.error("[email] couldn't take a message:", error)
			return answer(503, { error: "try again" })
		}
	}
}

/**
 * After a restart: starts mail that was saved but not begun, and says so about mail it cut off,
 * which is never run again. Then keeps deleting old messages.
 */
export async function startEmail(deps: EmailDeps): Promise<void> {
	await pruneEmails()
	for (const record of await emailRecords()) {
		if (record.finished) continue
		if (!record.started) {
			if (deps.isAllowed(record.userId)) void begin(deps, record)
			continue
		}
		await updateEmail(record.id, { finished: true })
		if (deps.settings.reply !== "slack" && !record.answered)
			void answerByEmail(
				deps.settings,
				record.id,
				`${systemName()} restarted before it finished this. Check the thread in Slack for what it got done, then send it again if you still need it.`,
			).catch(error =>
				console.warn(`[email] ${record.id} couldn't say so:`, error),
			)
	}
	setInterval(() => void pruneEmails().catch(() => {}), 60 * 60_000).unref()
}
