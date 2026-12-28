/**
 * What reaches the inbound webhook: checks its signature, then gets the raw message and what the
 * server that received it found out about the sender. Nothing here trusts the message itself.
 */
import { secretBytes, type EmailSettings } from "./settings"

/** The largest message taken, attachments included (most mail servers stop at 25–40 MB). */
export const MAX_RAW_BYTES = 40 * 1024 * 1024
const TOLERANCE_SECONDS = 5 * 60
const RESEND = "https://api.resend.com"

/** Why a message wasn't taken. Shown to whoever runs laddu, never emailed to the sender. */
export class Rejected extends Error {}

/** SPF, DKIM and DMARC as the receiving server found them, and the domain DMARC was about. */
export type Evidence = {
	spf: string
	dkim: string
	dmarc: string
	/** The From domain or address the results are for; it has to match the one laddu reads. */
	from: string
	/** The envelope sender's domain, when the server says. */
	envelope?: string
}

export type Inbound = { raw: Uint8Array<ArrayBuffer>; evidence?: Evidence }

/** Reads at most `limit` bytes; null when there's more. */
export async function readLimited(
	source: Request | Response,
	limit: number,
): Promise<Uint8Array<ArrayBuffer> | null> {
	if (Number(source.headers.get("content-length") ?? 0) > limit) return null
	const chunks: Uint8Array[] = []
	let size = 0
	for await (const chunk of source.body ?? []) {
		size += chunk.length
		if (size > limit) return null
		chunks.push(chunk)
	}
	const all = new Uint8Array(size)
	let at = 0
	for (const chunk of chunks) {
		all.set(chunk, at)
		at += chunk.length
	}
	return all
}

const signedHeader = (request: Request, name: string) =>
	request.headers.get(`svix-${name}`) ??
	request.headers.get(`webhook-${name}`)

/** Whether the headers could be a fresh signature, so nobody can make laddu read large bodies. */
export function looksSigned(request: Request, now = Date.now()): boolean {
	const timestamp = signedHeader(request, "timestamp") ?? ""
	return (
		!!signedHeader(request, "id") &&
		!!signedHeader(request, "signature") &&
		/^\d+$/.test(timestamp) &&
		Math.abs(now / 1000 - Number(timestamp)) <= TOLERANCE_SECONDS
	)
}

/** Svix's scheme (Resend's webhooks), which is also Standard Webhooks: HMAC over id.timestamp.body. */
export async function signatureValid(
	request: Request,
	body: Uint8Array,
	secret: string,
	now = Date.now(),
): Promise<boolean> {
	const bytes = secretBytes(secret)
	if (!bytes || !looksSigned(request, now)) return false
	const head = new TextEncoder().encode(
		`${signedHeader(request, "id")}.${signedHeader(request, "timestamp")}.`,
	)
	const signed = new Uint8Array(head.length + body.length)
	signed.set(head)
	signed.set(body, head.length)
	const key = await crypto.subtle.importKey(
		"raw",
		bytes,
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["verify"],
	)
	for (const entry of signedHeader(request, "signature")!.split(" ")) {
		const [version, value] = entry.split(",")
		if (version !== "v1" || !value) continue
		try {
			const signature = Uint8Array.fromBase64(value)
			// Compares in constant time.
			if (await crypto.subtle.verify("HMAC", key, signature, signed))
				return true
		} catch {
			// Not base64: not a signature.
		}
	}
	return false
}

type ResendEvent = {
	type?: string
	data?: { email_id?: string; to?: string[]; cc?: string[]; bcc?: string[] }
}
type ResendEmail = {
	from?: string
	authentication?: { spf?: string; dkim?: string; dmarc?: string } | null
	raw?: { download_url?: string } | null
}

/**
 * Resend's webhook only announces a message; its API has it. Mail for other addresses on the
 * domain is announced too, and is never opened.
 */
async function fromResend(
	settings: EmailSettings,
	body: Uint8Array,
): Promise<Inbound> {
	let event: ResendEvent
	try {
		event = JSON.parse(new TextDecoder().decode(body)) as ResendEvent
	} catch {
		throw new Rejected("the webhook isn't JSON")
	}
	const id = event.data?.email_id ?? ""
	if (event.type !== "email.received" || !/^[\w-]{1,100}$/.test(id))
		throw new Rejected("not a received email")
	const recipients = [event.data?.to, event.data?.cc, event.data?.bcc]
		.flatMap(list => (Array.isArray(list) ? list : []))
		.map(address => String(address).toLowerCase())
	if (!recipients.some(entry => entry.includes(settings.address)))
		throw new Rejected("not addressed to laddu")
	const response = await fetch(`${RESEND}/emails/receiving/${id}`, {
		headers: { authorization: `Bearer ${settings.resendApiKey}` },
		signal: AbortSignal.timeout(20_000),
	})
	if (!response.ok)
		throw new Error(`Resend answered HTTP ${response.status} for the email`)
	const email = (await response.json()) as ResendEmail
	const url = email.raw?.download_url
	if (!url?.startsWith("https://"))
		throw new Error("Resend has no raw message yet")
	const download = await fetch(url, { signal: AbortSignal.timeout(60_000) })
	if (!download.ok)
		throw new Error(`Downloading the email failed: HTTP ${download.status}`)
	const raw = await readLimited(download, MAX_RAW_BYTES)
	if (!raw) throw new Rejected("too large")
	const { spf = "", dkim = "", dmarc = "" } = email.authentication ?? {}
	return { raw, evidence: { spf, dkim, dmarc, from: email.from ?? "" } }
}

/** The message a signed webhook is about. Throws Rejected for good, anything else to be retried. */
export async function receive(
	settings: EmailSettings,
	body: Uint8Array<ArrayBuffer>,
): Promise<Inbound> {
	return settings.inbound === "resend"
		? fromResend(settings, body)
		: { raw: body }
}
