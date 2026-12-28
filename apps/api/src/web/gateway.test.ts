import { afterAll, beforeEach, expect, spyOn, test } from "bun:test"
import { UnsecuredJWT } from "jose"
import type { BotConfig } from "../config"

const { computerUrl, startDesktopGateway } = await import("../agent/desktop")
const sessions = await import("./sessions")

const teamId = "T00000001"
const person = { teamId, userId: "U00000001" }
const freePort = () => {
	const server = Bun.serve({ port: 0, fetch: () => new Response() })
	const { port } = server
	server.stop(true)
	return port!
}

let gone = false
const about = async () => ({ active: !gone, name: "Test" })
/** Two installs: one people sign in to with Slack, one without an HTTPS address. */
function install(signIn: boolean) {
	const port = freePort()
	const publicUrl = signIn
		? "https://laddu.example.com"
		: `http://localhost:${port}`
	const config = {
		desktop: true,
		allowedUsers: new Set([person.userId]),
		desktopViewer: {
			host: "127.0.0.1",
			port,
			publicUrl,
			tailnetUsers: new Map<string, string>(),
		},
		slackSignIn: signIn
			? {
					clientId: "client",
					clientSecret: "secret",
					redirectUrl: `${publicUrl}/slack/oauth`,
				}
			: null,
	} as unknown as BotConfig
	const gateway = startDesktopGateway(
		config,
		undefined,
		undefined,
		teamId,
		about,
	)!
	const visit = (path: string, init: RequestInit = {}) =>
		fetch(`http://127.0.0.1:${port}${path}`, {
			redirect: "manual",
			...init,
		})
	const post = (path: string, cookie = "", body = "{}", origin = publicUrl) =>
		visit(path, { method: "POST", headers: { origin, cookie }, body })
	return { config, gateway, visit, post }
}
const slack = install(true)
const plain = install(false)
afterAll(() => {
	slack.gateway.stop()
	plain.gateway.stop()
})
beforeEach(() => {
	gone = false
})

const cookieOf = (response: Response) =>
	response.headers.get("set-cookie")!.split(";")[0]!
const signedIn = async () =>
	`laddu_session=${await sessions.createSession(person)}`

/** Goes through Slack's sign-in, with Slack answering with these claims. */
async function throughSlack(
	claims: Record<string, unknown> = {},
	cookie?: string,
	next = "/computer",
) {
	const start = await slack.visit(`/login?next=${encodeURIComponent(next)}`)
	const to = new URL(start.headers.get("location")!)
	const real = globalThis.fetch
	const mock = spyOn(globalThis, "fetch").mockImplementation(((
		input: string,
		init?: RequestInit,
	) =>
		String(input).startsWith("https://slack.com/")
			? Promise.resolve(
					Response.json({
						ok: true,
						id_token: new UnsecuredJWT({
							nonce: to.searchParams.get("nonce"),
							"https://slack.com/user_id": person.userId,
							"https://slack.com/team_id": teamId,
							...claims,
						})
							.setIssuer("https://slack.com")
							.setAudience("client")
							.setExpirationTime("5m")
							.encode(),
					}),
				)
			: real(input, init)) as typeof fetch)
	try {
		const back = `/slack/oauth?code=abc&state=${to.searchParams.get("state")}`
		const headers = { cookie: cookie ?? cookieOf(start) }
		return { to, back, response: await slack.visit(back, { headers }) }
	} finally {
		mock.mockRestore()
	}
}

test("the Slack button's address is permanent and holds no token", () => {
	expect(computerUrl(slack.config, person)).toBe(
		"https://laddu.example.com/computer",
	)
	expect(computerUrl(plain.config, person)).toBeNull()
})

test("opening the address signed out goes through Slack and back to the page", async () => {
	const opened = await slack.visit("/computer", {
		headers: { "sec-fetch-dest": "document" },
	})
	expect(opened.status).toBe(303)
	expect(opened.headers.get("location")).toBe("/login?next=%2Fcomputer")

	const { to, response } = await throughSlack()
	expect(to.origin + to.pathname).toBe(
		"https://slack.com/openid/connect/authorize",
	)
	expect(to.searchParams.get("scope")).toBe("openid")
	expect(response.status).toBe(303)
	expect(response.headers.get("location")).toBe("/computer")
	expect(response.headers.get("set-cookie")).toMatch(
		/HttpOnly; SameSite=Lax; Max-Age=34560000; Secure$/,
	)
	const me = await slack.visit("/api/me", {
		headers: { cookie: cookieOf(response) },
	})
	expect(await me.json()).toMatchObject({ name: "Test", canSignOut: true })
})

test("Slack's answer only works once, in the browser that asked, for this workspace", async () => {
	expect((await throughSlack({}, "")).response.status).toBe(400)
	expect(
		(await throughSlack({ "https://slack.com/team_id": "T0OTHER" }))
			.response.status,
	).toBe(403)
	expect((await throughSlack({ nonce: "other" })).response.status).toBe(502)
	expect(
		(await throughSlack({ "https://slack.com/user_id": "U0STRANGER" }))
			.response.status,
	).toBe(403)
	const { back, response } = await throughSlack()
	expect(response.status).toBe(303)
	expect((await slack.visit(back)).status).toBe(400)
})

test("signing in never sends people to another site", async () => {
	for (const next of ["//evil.example", "https://evil.example", "/\\evil"])
		expect(
			(await throughSlack({}, undefined, next)).response.headers.get(
				"location",
			),
		).toBe("/computer")
})

test("a session survives a restart, and only its hash is on disk", async () => {
	const cookie = await signedIn()
	sessions.forgetLoadedSessions()
	const me = await slack.visit("/api/me", { headers: { cookie } })
	expect(me.status).toBe(200)
	const { paths } = await import("../config")
	const stored = await Bun.file(`${paths.dataDir}/web-sessions.json`).text()
	expect(stored).not.toContain(cookie.split("=")[1]!)
})

test("a session lasts 400 days from the last visit", async () => {
	const token = await sessions.createSession(person)
	const start = Date.now()
	const now = spyOn(Date, "now")
	const day = 24 * 3600_000
	try {
		now.mockReturnValue(start + 399 * day)
		expect(await sessions.readSession(token)).toEqual(person)
		expect(await sessions.renewSession(token)).toBe(true)
		now.mockReturnValue(start + 798 * day)
		expect(await sessions.readSession(token)).toEqual(person)
		now.mockReturnValue(start + 1200 * day)
		expect(await sessions.readSession(token)).toBeNull()
	} finally {
		now.mockRestore()
	}
})

test("signing out ends one session, or all of them", async () => {
	const [one, two, three] = [
		await signedIn(),
		await signedIn(),
		await signedIn(),
	]
	const status = async (cookie: string) =>
		(await slack.visit("/api/me", { headers: { cookie } })).status
	await slack.post("/api/sign-out", one)
	expect(await status(one)).toBe(401)
	expect(await status(two)).toBe(200)
	await slack.post("/api/sign-out", two, '{"everywhere":true}')
	expect(await status(two)).toBe(401)
	expect(await status(three)).toBe(401)
})

test("another site can't act with someone's session", async () => {
	const cookie = await signedIn()
	const response = await slack.post(
		"/api/sign-out",
		cookie,
		"{}",
		"https://evil.example",
	)
	expect(response.status).toBe(403)
	expect((await slack.visit("/api/me", { headers: { cookie } })).status).toBe(
		200,
	)
})

test("leaving the workspace ends access, even with a session", async () => {
	const other = install(true)
	try {
		gone = true
		const response = await other.visit("/api/me", {
			headers: { cookie: await signedIn() },
		})
		expect(response.status).toBe(401)
	} finally {
		other.gateway.stop()
	}
})

test("a one-time link survives being previewed and works once", async () => {
	const link = `/open/${sessions.createLink(person)}`
	expect((await plain.visit(link)).status).toBe(200)
	expect((await plain.visit(link)).status).toBe(200)
	const opened = await plain.post(link)
	expect(opened.status).toBe(303)
	expect(opened.headers.get("location")).toBe("/computer")
	expect(
		(
			await plain.visit("/api/me", {
				headers: { cookie: cookieOf(opened) },
			})
		).status,
	).toBe(200)
	expect((await plain.post(link)).status).toBe(403)
})

test("the app can't be framed by other sites, and its files load", async () => {
	const page = await slack.visit("/computer", {
		headers: { cookie: await signedIn() },
	})
	expect(page.headers.get("content-security-policy")).toBe(
		"frame-ancestors 'self'",
	)
	const files = [
		...(await page.text()).matchAll(/"(\/_laddu\/app-[^"]+)"/g),
	].map(match => match[1]!)
	expect(files).toHaveLength(2)
	for (const file of files) expect((await slack.visit(file)).status).toBe(200)
})

test("a disconnected frame offers a fresh Computer page without starting the desktop", async () => {
	const response = await slack.visit("/screen/disconnected.html", {
		headers: { cookie: await signedIn(), "sec-fetch-dest": "iframe" },
	})
	expect(response.status).toBe(200)
	const html = await response.text()
	expect(html).toContain("Disconnected")
	expect(html).toContain('href="/computer" target="_top">Reconnect</a>')
	expect(html).not.toContain("laddu_cursor")
})

test("the app's files travel compressed, in what the browser takes", async () => {
	const headers = { cookie: await signedIn() }
	const page = await (await slack.visit("/skills", { headers })).text()
	const script = page.match(/src="(\/_laddu\/app-[^"]+\.js)"/)![1]!
	const get = (encoding: string) =>
		slack.visit(script, {
			headers: { "accept-encoding": encoding },
			decompress: false,
		} as RequestInit)
	const plain = await (await get("identity")).bytes()
	for (const [accepts, encoding, unpack] of [
		["gzip, deflate, br, zstd", "zstd", Bun.zstdDecompressSync],
		["gzip, deflate, br", "gzip", Bun.gunzipSync],
		["zstd;q=0, gzip;q=0.5", "gzip", Bun.gunzipSync],
	] as const) {
		const response = await get(accepts)
		expect(response.headers.get("content-encoding")).toBe(encoding)
		expect(response.headers.get("vary")).toBe("Accept-Encoding")
		const bytes = new Uint8Array(await response.arrayBuffer())
		expect(bytes.length).toBeLessThan(plain.length / 2)
		expect(Bun.hash(new Uint8Array(unpack(bytes)))).toBe(Bun.hash(plain))
	}
	expect((await get("gzip;q=0")).headers.has("content-encoding")).toBe(false)
	expect((await slack.visit("/_laddu/app-gone.js")).status).not.toBe(200)
	// The editor is a file of its own, which the script asks for by its full address.
	const chunks = new TextDecoder()
		.decode(plain)
		.matchAll(/import\("(\/_laddu\/app-[^"]+\.js)"\)/g)
	for (const [, chunk] of chunks)
		expect((await slack.visit(chunk!)).status).toBe(200)
})

test("a container's desktop is only asked about again once it could have been idle long enough", async () => {
	const { nextIdleCheck } = await import("../agent/desktop")
	const minutes = (n: number) => n * 60_000
	expect(nextIdleCheck("stopped", minutes(10), 0)).toBe(minutes(10))
	expect(nextIdleCheck("running, idle -1s", minutes(10), 0)).toBe(minutes(10))
	expect(nextIdleCheck("running, idle 240s", minutes(10), 0)).toBe(minutes(6))
	expect(nextIdleCheck("running, idle 900s", minutes(10), 5)).toBe(5)
})
