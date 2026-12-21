/**
 * Hands clicks and form submissions that belong to another service over to it.
 *
 * Slack sends every interaction with an app's messages to that app's one Socket Mode connection.
 * A service that posts its own buttons with this bot's token never hears about them otherwise.
 * Requests look like Slack's own (form-encoded `payload`, v0 signature), so any Slack request
 * handler can receive them, with the forwarding secret in place of the signing secret.
 */
import type { App } from "@slack/bolt"
import type { BotConfig } from "../config"

type Forwarding = NonNullable<BotConfig["interactionForwarding"]>

/** Slack gives up after three seconds; stop first. */
const TIMEOUT_MS = 2_500

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

export function registerForwarding(
	app: App,
	{ routes, secret }: Forwarding,
	fetcher: (url: string, init: RequestInit) => Promise<Response> = fetch,
) {
	const send = async (url: string, interaction: unknown) => {
		const body = new URLSearchParams({
			payload: JSON.stringify(interaction),
		}).toString()
		const timestamp = String(Math.floor(Date.now() / 1000))
		const signature = new Bun.CryptoHasher("sha256", secret)
			.update(`v0:${timestamp}:${body}`)
			.digest("hex")
		const response = await fetcher(url, {
			method: "POST",
			headers: {
				"content-type": "application/x-www-form-urlencoded",
				"x-slack-request-timestamp": timestamp,
				"x-slack-signature": `v0=${signature}`,
			},
			body,
			redirect: "error",
			signal: AbortSignal.timeout(TIMEOUT_MS),
		})
		if (!response.ok) throw new Error(`HTTP ${response.status}`)
		return (await response.text()).trim()
	}

	for (const { prefix, url } of routes) {
		const mine = new RegExp(`^${escaped(prefix)}`)
		// Acknowledge only what the service accepted. Without it Slack shows its own error, and a
		// form stays open with what the person typed.
		app.action(mine, async ({ ack, body }) => {
			try {
				await send(url, body)
			} catch (error) {
				console.warn(`[forwarding] ${prefix} click failed`, error)
				return
			}
			await ack()
		})
		app.view(mine, async ({ ack, body }) => {
			let answer: string
			try {
				answer = await send(url, body)
				// The service may answer with a response_action, e.g. field errors.
				if (answer) JSON.parse(answer)
			} catch (error) {
				console.warn(`[forwarding] ${prefix} form failed`, error)
				return
			}
			if (answer) await ack(JSON.parse(answer))
			else await ack()
		})
	}
}
