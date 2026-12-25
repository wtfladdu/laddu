/**
 * A Cloudflare Email Worker that hands mail for laddu's address to laddu, signed (docs/SETUP.md,
 * "Email"). It needs two settings: LADDU_URL (laddu's web address) and the secret
 * EMAIL_WEBHOOK_SECRET, the same as in laddu's .env.
 */
export default {
	async email(message, env) {
		const body = new Uint8Array(
			await new Response(message.raw).arrayBuffer(),
		)
		const id = `msg_${crypto.randomUUID()}`
		const timestamp = String(Math.floor(Date.now() / 1000))
		const head = new TextEncoder().encode(`${id}.${timestamp}.`)
		const signed = new Uint8Array(head.length + body.length)
		signed.set(head)
		signed.set(body, head.length)
		const secret = atob(env.EMAIL_WEBHOOK_SECRET.replace(/^whsec_/, ""))
		const key = await crypto.subtle.importKey(
			"raw",
			Uint8Array.from(secret, char => char.charCodeAt(0)),
			{ name: "HMAC", hash: "SHA-256" },
			false,
			["sign"],
		)
		const signature = new Uint8Array(
			await crypto.subtle.sign("HMAC", key, signed),
		)
		const response = await fetch(
			`${env.LADDU_URL.replace(/\/$/, "")}/email/inbound`,
			{
				method: "POST",
				headers: {
					"content-type": "message/rfc822",
					"webhook-id": id,
					"webhook-timestamp": timestamp,
					"webhook-signature": `v1,${btoa(String.fromCharCode(...signature))}`,
				},
				body,
			},
		)
		// Failing here makes Cloudflare refuse the message for now, so the sender's server retries.
		if (!response.ok) throw new Error(`laddu answered ${response.status}`)
		const { accepted } = await response.json()
		if (!accepted)
			message.setReject("This address can't take mail from you.")
	},
}
