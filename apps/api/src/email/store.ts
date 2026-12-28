/**
 * Mail laddu accepted, on disk: a retried webhook is answered once, a restart loses nothing, and a
 * reply by email finds its Slack thread. The messages themselves are deleted after a day.
 */
import { paths } from "../config"
import { readJson, writeJsonPrivate, writePrivate } from "../files"

export type EmailRecord = {
	id: string
	teamId: string
	userId: string
	/** Their verified address: the only one laddu answers. */
	from: string
	subject: string
	messageId: string
	references: string[]
	receivedAt: number
	/** Running or finished; a restart must not start it over. */
	started?: boolean
	finished?: boolean
	/** Set before the answer goes out, so a crash can't lead to a second one. */
	answered?: boolean
	/** Its Slack thread. */
	channel?: string
	threadTs?: string
	/** It answers an earlier message of theirs, in that message's thread. */
	continues?: boolean
}

const KEEP_MESSAGE_MS = 24 * 60 * 60_000
const KEEP_RECORD_MS = 30 * 24 * 60 * 60_000

const dir = `${paths.dataDir}/email`
const file = `${dir}/messages.json`
const rawPath = (id: string) => `${dir}/${id}.eml`

let records: Record<string, EmailRecord> | null = null
let chain: Promise<unknown> = Promise.resolve()

/** Runs one at a time and saves, so two messages arriving together don't lose each other. */
function change<T>(
	apply: (all: Record<string, EmailRecord>) => T | Promise<T>,
): Promise<T> {
	const next = chain.then(async () => {
		records ??= (await readJson<Record<string, EmailRecord>>(file)) ?? {}
		const result = await apply(records)
		await writeJsonPrivate(file, records)
		return result
	})
	chain = next.catch(() => {})
	return next
}

export async function emailRecords(): Promise<EmailRecord[]> {
	await chain
	records ??= (await readJson<Record<string, EmailRecord>>(file)) ?? {}
	return Object.values(records)
}

export const emailRecord = async (id: string) =>
	(await emailRecords()).find(record => record.id === id)

/** One ID per person and message, however often it's delivered. */
export const emailId = (userId: string, messageId: string) =>
	new Bun.CryptoHasher("sha256")
		.update(`${userId}\n${messageId}`)
		.digest("hex")
		.slice(0, 16)

/**
 * Saves a message before the webhook is answered. "duplicate" when it's already here, "limit" when
 * this person sent too many in the last hour.
 */
export const saveEmail = (
	record: EmailRecord,
	raw: Uint8Array,
	hourlyLimit: number,
) =>
	change(async all => {
		if (all[record.id]) return "duplicate" as const
		const recent = Object.values(all).filter(
			other =>
				other.userId === record.userId &&
				record.receivedAt - other.receivedAt < 60 * 60_000,
		)
		if (recent.length >= hourlyLimit) return "limit" as const
		await writePrivate(rawPath(record.id), raw)
		all[record.id] = record
		return "saved" as const
	})

export const updateEmail = (id: string, update: Partial<EmailRecord>) =>
	change(all => {
		if (all[id]) Object.assign(all[id], update)
	})

export async function rawEmail(id: string): Promise<Uint8Array> {
	const raw = Bun.file(rawPath(id))
	if (!(await raw.exists()))
		throw new Error("The email is no longer kept; it has to be sent again.")
	return raw.bytes()
}

/** The Slack thread an earlier message of theirs in this email conversation started. */
export async function threadOf(
	person: { userId: string; teamId: string },
	references: string[],
) {
	const mentioned = new Set(references)
	const earlier = (await emailRecords()).findLast(
		record =>
			record.userId === person.userId &&
			record.teamId === person.teamId &&
			record.threadTs &&
			mentioned.has(record.messageId),
	)
	return (
		earlier && {
			channel: earlier.channel!,
			threadTs: earlier.threadTs!,
			continues: true,
		}
	)
}

/** Deletes messages after a day and forgets them after a month. */
export const pruneEmails = (now = Date.now()) =>
	change(async all => {
		for (const [id, { receivedAt }] of Object.entries(all)) {
			if (now - receivedAt > KEEP_MESSAGE_MS)
				await Bun.$`rm -f ${rawPath(id)}`.quiet()
			if (now - receivedAt > KEEP_RECORD_MS) delete all[id]
		}
	})

/** Tests simulate a new process reading the durable file. */
export async function forgetEmails() {
	await chain
	records = null
}
