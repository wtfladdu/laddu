/** The EMAIL_* settings: who may email laddu, how their mail reaches it, and where it answers. */

export type EmailSettings = {
	/** The address people write to; laddu answers from it too. */
	address: string
	/** Who may write: whole domains ("example.com", without subdomains) or single addresses. */
	allowedSenders: Set<string>
	/** Who hands mail over: Resend's webhook, or a relay that posts each signed raw message. */
	inbound: "resend" | "webhook"
	/** Signs the webhook ("whsec_…", as Resend and Standard Webhooks write it). */
	webhookSecret: string
	/** Whose Authentication-Results count for `webhook`: the server that received the mail. */
	authservId: string
	/** Where answers go. Progress and approvals are always in their Slack DM. */
	reply: "both" | "email" | "slack"
	/** Reads mail Resend received, and sends the answers. */
	resendApiKey: string
}

export const isAddress = (value: string) =>
	/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(value)
const isDomain = (value: string) => /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(value)

/** The secret's bytes, or null when it isn't one. */
export function secretBytes(secret: string): Uint8Array<ArrayBuffer> | null {
	try {
		return Uint8Array.fromBase64(secret.replace(/^whsec_/, ""))
	} catch {
		return null
	}
}

/** Null when EMAIL_ADDRESS isn't set. A half-finished setup stops the bot instead of guessing. */
export function emailSettings(
	env: Record<string, string | undefined>,
): EmailSettings | null {
	const read = (name: string) => env[name]?.trim() ?? ""
	const address = read("EMAIL_ADDRESS").toLowerCase()
	if (!address) return null
	if (!isAddress(address))
		throw new Error(
			'EMAIL_ADDRESS must be an address, like "laddu@example.com".',
		)
	const allowed = read("EMAIL_ALLOWED_SENDERS")
		.toLowerCase()
		.split(",")
		.map(entry => entry.trim())
		.filter(Boolean)
	if (!allowed.length || !allowed.every(e => isAddress(e) || isDomain(e)))
		throw new Error(
			'EMAIL_ALLOWED_SENDERS must list domains or addresses, like "example.com,sam@example.org".',
		)
	const inbound = read("EMAIL_INBOUND") || "resend"
	if (inbound !== "resend" && inbound !== "webhook")
		throw new Error('EMAIL_INBOUND must be "resend" or "webhook".')
	const reply = read("EMAIL_REPLY") || "both"
	if (reply !== "both" && reply !== "email" && reply !== "slack")
		throw new Error('EMAIL_REPLY must be "both", "email" or "slack".')
	const webhookSecret = read("EMAIL_WEBHOOK_SECRET")
	if ((secretBytes(webhookSecret)?.length ?? 0) < 16)
		throw new Error(
			'EMAIL_WEBHOOK_SECRET must be the webhook\'s signing secret, "whsec_" and at least 16 bytes in base64.',
		)
	const resendApiKey = read("EMAIL_RESEND_API_KEY")
	if (!resendApiKey && (inbound === "resend" || reply !== "slack"))
		throw new Error(
			'EMAIL_RESEND_API_KEY is needed to read mail from Resend and to answer by email (EMAIL_REPLY="slack" with EMAIL_INBOUND="webhook" works without it).',
		)
	return {
		address,
		allowedSenders: new Set(allowed),
		inbound,
		webhookSecret,
		authservId: (
			read("EMAIL_AUTHSERV_ID") || "mx.cloudflare.net"
		).toLowerCase(),
		reply,
		resendApiKey,
	}
}
