/**
 * Sign in with Slack (OpenID Connect) for the web app. It only learns who someone is: the token
 * Slack returns is dropped, not kept and not revoked (revoking it could also end the connection
 * they made for sending messages as themselves, user-tokens.ts).
 *
 * Slack sends people back to /slack/oauth, the same address as that connection, so apps created
 * before this need no new redirect URL. `isSignIn` tells the two apart.
 */
import { decodeJwt } from "jose"
import type { BotConfig } from "../config"
import { hash, type Person, randomToken } from "./sessions"

type Settings = NonNullable<BotConfig["slackSignIn"]>

const MINUTES = 10
/** Anyone can start a sign-in, so there's a limit to how many are remembered. */
const MAX_PENDING = 1000
const STATE = "web."

type Pending = { next: string; nonce: string; browser: string; expires: number }
const pending = new Map<string, Pending>()

/** Slack only sends people back to an HTTPS address. */
export const canSignIn = (config: BotConfig): boolean =>
	!!config.slackSignIn?.redirectUrl.startsWith("https://")

/** A page of the app to go back to; anything else (another site, say) becomes the first page. */
export const safeNext = (next: string | null): string =>
	next && /^\/[a-z][a-z-]*$/.test(next) ? next : "/computer"

/** Each sign-in has its own cookie, so two tabs signing in at once don't break each other. */
const cookieName = (state: string) =>
	`laddu_login_${state.slice(STATE.length, STATE.length + 12)}`

export const isSignIn = (request: Request) =>
	new URL(request.url).searchParams.get("state")?.startsWith(STATE) ?? false

/** Sends them to Slack. The cookie ties the answer to this browser. */
export function startSignIn(
	settings: Settings,
	teamId: string,
	next: string,
): Response {
	for (const [state, waiting] of pending)
		if (waiting.expires < Date.now() || pending.size >= MAX_PENDING)
			pending.delete(state)
	const state = `${STATE}${randomToken()}`
	const nonce = randomToken()
	const browser = randomToken()
	pending.set(state, {
		next,
		nonce,
		browser: hash(browser),
		expires: Date.now() + MINUTES * 60_000,
	})
	return new Response(null, {
		status: 303,
		headers: {
			location: `https://slack.com/openid/connect/authorize?${new URLSearchParams(
				{
					response_type: "code",
					scope: "openid",
					client_id: settings.clientId,
					redirect_uri: settings.redirectUrl,
					state,
					nonce,
					team: teamId,
				},
			)}`,
			"set-cookie": `${cookieName(state)}=${browser}; Path=/slack/oauth; HttpOnly; Secure; SameSite=Lax; Max-Age=${MINUTES * 60}`,
			"cache-control": "no-store",
		},
	})
}

export type SignInResult =
	| { person: Person; next: string }
	| { problem: "expired" | "cancelled" | "workspace" | "slack" }

/** Slack's answer: who they are, once it's checked to be for this browser, app and workspace. */
export async function finishSignIn(
	request: Request,
	settings: Settings,
	teamId: string,
	cookie: (name: string) => string | undefined,
): Promise<SignInResult> {
	const params = new URL(request.url).searchParams
	const state = params.get("state") ?? ""
	const waiting = pending.get(state)
	const browser = cookie(cookieName(state))
	if (
		!waiting ||
		waiting.expires < Date.now() ||
		!browser ||
		hash(browser) !== waiting.browser
	)
		return { problem: "expired" }
	pending.delete(state)
	const code = params.get("code")
	if (!code) return { problem: "cancelled" }

	try {
		const response = await fetch(
			"https://slack.com/api/openid.connect.token",
			{
				method: "POST",
				body: new URLSearchParams({
					client_id: settings.clientId,
					client_secret: settings.clientSecret,
					code,
					redirect_uri: settings.redirectUrl,
				}),
			},
		)
		const result = (await response.json()) as {
			ok?: boolean
			error?: string
			id_token?: string
		}
		if (!result.ok || !result.id_token)
			throw new Error(result.error ?? "no id_token")
		// Straight from Slack over TLS, so its claims are checked but its signature needn't be.
		const claims = decodeJwt(result.id_token)
		const audience = [claims.aud].flat()
		if (
			claims.iss !== "https://slack.com" ||
			!audience.includes(settings.clientId) ||
			claims.nonce !== waiting.nonce ||
			!claims.exp ||
			claims.exp * 1000 < Date.now()
		)
			throw new Error("the answer isn't for this sign-in")
		if (claims["https://slack.com/team_id"] !== teamId)
			return { problem: "workspace" }
		const userId = claims["https://slack.com/user_id"]
		if (typeof userId !== "string" || !userId) throw new Error("no user ID")
		return { person: { teamId, userId }, next: waiting.next }
	} catch (error) {
		console.warn(
			"[web] Slack sign-in failed:",
			error instanceof Error ? error.message : error,
		)
		return { problem: "slack" }
	}
}
