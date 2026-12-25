/** Made-up mail for the email tests. */
import { emailSettings, type EmailSettings } from "./settings"

export const secret = `whsec_${new Uint8Array(24).fill(7).toBase64()}`
export const laddu = "laddu@mail.example.com"
export const alice = "alice@example.com"

export const settingsFor = (env: Record<string, string> = {}): EmailSettings =>
	emailSettings({
		EMAIL_ADDRESS: laddu,
		EMAIL_ALLOWED_SENDERS: "example.com, sam@partner.example",
		EMAIL_INBOUND: "webhook",
		EMAIL_WEBHOOK_SECRET: secret,
		EMAIL_RESEND_API_KEY: "re_test",
		...env,
	})!

export const passing = (domain = "example.com") =>
	`mx.cloudflare.net; dkim=pass header.d=${domain} header.s=s1; dmarc=pass header.from=${domain} policy.dmarc=reject; spf=none (no record) smtp.helo=out.${domain}; spf=pass (mx.cloudflare.net: domain of x@${domain} designates 192.0.2.1 as permitted sender) smtp.mailfrom=x@${domain}`

type Part = { type: string; name?: string; body: string }

/** A raw message. `head` lines go on top, where the receiving server puts its own. */
export function message({
	head = [`Authentication-Results: ${passing()}`],
	from = `Alice <${alice}>`,
	to = laddu,
	subject = "Question",
	id = `<${crypto.randomUUID()}@example.com>`,
	date = new Date(),
	extra = [] as string[],
	text = "What is due this week?",
	parts = [] as Part[],
} = {}): string {
	const boundary = "part-boundary"
	const headers = [
		...head,
		`From: ${from}`,
		`To: ${to}`,
		`Subject: ${subject}`,
		`Message-ID: ${id}`,
		`Date: ${date.toUTCString()}`,
		"MIME-Version: 1.0",
		...extra,
	]
	if (!parts.length)
		return [
			...headers,
			"Content-Type: text/plain; charset=utf-8",
			"",
			text,
		].join("\r\n")
	return [
		...headers,
		`Content-Type: multipart/mixed; boundary="${boundary}"`,
		"",
		`--${boundary}`,
		"Content-Type: text/plain; charset=utf-8",
		"",
		text,
		...parts.flatMap(part => [
			`--${boundary}`,
			`Content-Type: ${part.type}`,
			...(part.name
				? [
						`Content-Disposition: attachment; filename="${part.name}"`,
						"Content-Transfer-Encoding: base64",
						"",
						new TextEncoder().encode(part.body).toBase64(),
					]
				: ["", part.body]),
		]),
		`--${boundary}--`,
		"",
	].join("\r\n")
}

/** A webhook request signed the way Svix and Standard Webhooks do it. */
export function signed(
	body: string,
	{
		key = secret,
		prefix = "webhook",
		at = Date.now(),
		id = "msg_1",
		url = "http://laddu.test/email/inbound",
	} = {},
): Request {
	const timestamp = String(Math.floor(at / 1000))
	const signature = new Bun.CryptoHasher(
		"sha256",
		Uint8Array.fromBase64(key.replace("whsec_", "")),
	)
		.update(`${id}.${timestamp}.${body}`)
		.digest("base64")
	return new Request(url, {
		method: "POST",
		headers: {
			[`${prefix}-id`]: id,
			[`${prefix}-timestamp`]: timestamp,
			[`${prefix}-signature`]: `v1,bm90IHRoaXMgb25l v1,${signature}`,
		},
		body,
	})
}
