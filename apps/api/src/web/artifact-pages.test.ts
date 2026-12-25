import { afterAll, beforeAll, expect, test } from "bun:test"
import type { App } from "@slack/bolt"
import { publishArtifact } from "../artifacts"
import { type ArtifactSettings, type BotConfig, paths } from "../config"
import { startDesktopGateway } from "../agent/desktop"
import { artifactsApi } from "./artifacts"
import { createSession, type Person } from "./sessions"

const sam = { teamId: "TPUB11111", userId: "USAM11111" }
const priya = { teamId: "TPUB11111", userId: "UPRIYA111" }
const freePort = () => {
	const server = Bun.serve({ port: 0, fetch: () => new Response() })
	const { port } = server
	server.stop(true)
	return port!
}

/** The real gateway, with the web app's Artifacts API behind it. */
function install(artifacts: ArtifactSettings | null) {
	const port = freePort()
	const publicUrl = "https://laddu.example.com"
	const config = {
		desktop: false,
		allowedUsers: "*",
		artifacts,
		desktopViewer: {
			host: "127.0.0.1",
			port,
			publicUrl,
			tailnetUsers: new Map<string, string>(),
		},
		slackSignIn: null,
	} as unknown as BotConfig
	const gateway = startDesktopGateway(
		config,
		undefined,
		undefined,
		sam.teamId,
		undefined,
		(request, path, person) =>
			artifactsApi(request, path, person, {
				config,
				client: {} as App["client"],
				isAllowed: () => true,
			}),
	)!
	const visit = (path: string, init: RequestInit = {}) =>
		fetch(`http://127.0.0.1:${port}${path}`, {
			redirect: "manual",
			...init,
		})
	const as = async (person: Person, path: string, body?: object) =>
		visit(path, {
			headers: {
				cookie: `laddu_session=${await createSession(person)}`,
				origin: publicUrl,
			},
			...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
		})
	return { gateway, visit, as }
}

const settings: ArtifactSettings = {
	publicUrl: "https://laddu.example.com",
	ownHost: null,
	days: 90,
	s3: null,
}
const own = {
	...settings,
	publicUrl: "https://pages.example.net",
	ownHost: "pages.example.net",
}
let dir: string
const originalDir = paths.dataDir
const shared = install(settings)
const apart = install(own)
const off = install(null)
beforeAll(async () => {
	dir = (await Bun.$`mktemp -d`.text()).trim()
	paths.dataDir = dir
})
afterAll(async () => {
	for (const { gateway } of [shared, apart, off]) gateway.stop()
	paths.dataDir = originalDir
	await Bun.$`rm -rf ${dir}`.quiet()
})

const publish = (person: Person, files: Record<string, string>) =>
	publishArtifact(settings, person, {
		channel: "C1",
		files: Object.entries(files).map(([path, text]) => ({
			path,
			bytes: new TextEncoder().encode(text),
		})),
	})

/** What keeps a page away from the web app: checked on everything served for one. */
function shutIn(response: Response) {
	const policy = response.headers.get("content-security-policy")!
	const sandbox = policy
		.split("; ")
		.find(part => part.startsWith("sandbox "))!
	expect(sandbox).toContain("allow-scripts")
	expect(sandbox).not.toContain("allow-same-origin")
	expect(sandbox).not.toContain("allow-top-navigation")
	for (const part of [
		"default-src 'none'",
		"connect-src 'self' data: blob:",
		"form-action 'none'",
		"base-uri 'none'",
		"frame-ancestors 'none'",
	])
		expect(policy.split("; ")).toContain(part)
	expect(response.headers.get("x-content-type-options")).toBe("nosniff")
	expect(response.headers.get("referrer-policy")).toBe("no-referrer")
	expect(response.headers.get("cache-control")).toBe("no-store")
	expect(response.headers.get("set-cookie")).toBeNull()
}

test("anyone can open a page and its files, all of them shut in a sandbox", async () => {
	const { id } = await publish(sam, {
		"index.html": "<title>Sales</title>",
		"js/app.js": "1",
		"data.json": "{}",
		"é #1.svg": "<svg/>",
	})
	for (const [path, type, body] of [
		["", "text/html;charset=utf-8", "<title>Sales</title>"],
		["js/app.js", "text/javascript;charset=utf-8", "1"],
		["data.json", "application/json;charset=utf-8", "{}"],
		[encodeURIComponent("é #1.svg"), "image/svg+xml", "<svg/>"],
	] as const) {
		const response = await shared.visit(`/a/${id}/${path}`)
		expect(response.status).toBe(200)
		expect(response.headers.get("content-type")).toBe(type)
		expect(await response.text()).toBe(body)
		shutIn(response)
	}
	const slashless = await shared.visit(`/a/${id}`)
	expect(slashless.status).toBe(308)
	expect(slashless.headers.get("location")).toBe(`/a/${id}/`)
	shutIn(slashless)
	const head = await shared.visit(`/a/${id}/`, { method: "HEAD" })
	expect(head.status).toBe(200)
	shutIn(head)
	const post = await shared.visit(`/a/${id}/`, { method: "POST" })
	expect(post.status).toBe(405)
	shutIn(post)
})

test("a wrong link says the same as an old one, and never leaves the page's folder", async () => {
	const { id } = await publish(sam, { "index.html": "x" })
	await Bun.write(`${dir}/secret.txt`, "secret")
	const never = await shared.visit(`/a/${"a".repeat(26)}/`)
	const said = await never.text()
	expect(said).toContain("This page isn’t available")
	for (const path of [
		"/a",
		"/a/",
		"/a/short/",
		`/a/${id}/nope.js`,
		`/a/${id}/..%2f..%2fsecret.txt`,
		`/a/${id}/%2e%2e%2f%2e%2e%2fsecret.txt`,
		`/a/${id}/%`,
		`/a/${id}/%00`,
	]) {
		const response = await shared.visit(path)
		expect(response.status).toBe(404)
		expect(await response.text()).toBe(said)
		shutIn(response)
	}
})

test("what a page can send doesn't act as whoever opens it", async () => {
	// A sandboxed page's requests come from "null", even with the person's session on them.
	const cookie = `laddu_session=${await createSession(sam)}`
	const { id } = await publish(sam, { "index.html": "x" })
	const forged = await shared.visit("/api/artifacts/remove", {
		method: "POST",
		headers: { cookie, origin: "null" },
		body: JSON.stringify({ id }),
	})
	expect(forged.status).toBe(403)
	expect((await shared.visit(`/a/${id}/`)).status).toBe(200)
	// Nor can one read the web app's answers.
	const read = await shared.visit("/api/me", {
		headers: { cookie, origin: "null" },
	})
	expect(read.headers.get("access-control-allow-origin")).toBeNull()
})

test("an address of their own has nothing else on it", async () => {
	const { id } = await publish(sam, { "index.html": "apart" })
	const cookie = `laddu_session=${await createSession(sam)}`
	const there = (path: string) =>
		apart.visit(path, { headers: { host: "pages.example.net", cookie } })
	expect(await (await there(`/a/${id}/`)).text()).toBe("apart")
	for (const path of [
		"/",
		"/skills",
		"/api/me",
		"/login",
		"/_laddu/mascot.svg",
	]) {
		const response = await there(path)
		expect(response.status).toBe(404)
		shutIn(response)
	}
	const laddu = await apart.visit("/api/me", { headers: { cookie } })
	expect(laddu.status).toBe(200)
})

test("the web app lists someone's own pages, and deleting one ends its link", async () => {
	const theirs = await publish(priya, { "index.html": "<title>P</title>" })
	const mine = await publish(priya, { "index.html": "<title>Q</title>" })
	expect((await shared.visit("/api/artifacts")).status).toBe(401)
	const list = async (person: Person) =>
		(await (await shared.as(person, "/api/artifacts")).json()) as {
			id: string
		}[]
	expect(await list(priya)).toHaveLength(2)
	expect((await list(priya)).find(({ id }) => id === mine.id)).toEqual({
		id: mine.id,
		title: "Q",
		url: `https://laddu.example.com/a/${mine.id}/`,
		files: 1,
		size: 16,
		updatedAt: mine.updatedAt,
		expiresAt: mine.expiresAt,
	} as never)
	expect((await list(sam)).map(({ id }) => id)).not.toContain(theirs.id)

	const remove = (person: Person) =>
		shared.as(person, "/api/artifacts/remove", { id: theirs.id })
	await remove(sam)
	expect((await shared.visit(`/a/${theirs.id}/`)).status).toBe(200)
	expect((await remove(priya)).status).toBe(200)
	expect((await shared.visit(`/a/${theirs.id}/`)).status).toBe(404)
	expect(await list(priya)).toHaveLength(1)
	// Twice is fine: it's gone, as they wanted.
	expect((await remove(priya)).status).toBe(200)
})

test("turned off, there are no pages and the app doesn't offer them", async () => {
	const { id } = await publish(sam, { "index.html": "x" })
	expect((await off.visit(`/a/${id}/`)).status).toBe(401)
	expect((await off.as(sam, "/api/artifacts")).status).toBe(404)
	expect(await (await off.as(sam, "/api/me")).json()).toMatchObject({
		artifacts: false,
	})
	expect(await (await shared.as(sam, "/api/me")).json()).toMatchObject({
		artifacts: true,
	})
})
