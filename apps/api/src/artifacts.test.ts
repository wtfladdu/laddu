import { afterEach, beforeEach, expect, spyOn, test } from "bun:test"
import {
	ArtifactError,
	artifactUrl,
	forgetLoadedArtifacts,
	listArtifacts,
	MAX_BYTES,
	MAX_EACH,
	openArtifact,
	publishArtifact,
	removeArtifact,
	sweepArtifacts,
} from "./artifacts"
import { type ArtifactSettings, artifactSettings, paths } from "./config"

const sam = { teamId: "TART11111", userId: "USAM11111" }
const priya = { teamId: "TART11111", userId: "UPRIYA111" }
const local: ArtifactSettings = {
	publicUrl: "https://laddu.example.com",
	ownHost: null,
	days: 90,
	s3: null,
}
const DAY = 24 * 3600_000

let dir: string
const originalDir = paths.dataDir
beforeEach(async () => {
	dir = (await Bun.$`mktemp -d`.text()).trim()
	paths.dataDir = dir
})
afterEach(async () => {
	paths.dataDir = originalDir
	await Bun.$`rm -rf ${dir}`.quiet()
})

const file = (path: string, text = "x") => ({
	path,
	bytes: new TextEncoder().encode(text),
})
const page = (text = "<title>Sales</title>hi") => [file("index.html", text)]
const publish = (
	files = page(),
	more: Partial<Parameters<typeof publishArtifact>[2]> = {},
	settings = local,
	person = sam,
) => publishArtifact(settings, person, { files, channel: "C1", ...more })
const read = async (id: string, path = "", settings = local) =>
	(await openArtifact(settings, id, path))?.body.text() ?? null
const onDisk = async () =>
	(await Bun.$`find ${dir}/artifacts -type f`.quiet().nothrow().text())
		.split("\n")
		.filter(Boolean)
const refused = async (doing: Promise<unknown>, why: RegExp | string) => {
	const error = await doing.then(
		() => null,
		(problem: unknown) => problem,
	)
	expect(error).toBeInstanceOf(ArtifactError)
	expect((error as Error).message).toMatch(why)
}

test("links can't be guessed, and pages survive a restart", async () => {
	const made = await Promise.all(Array.from({ length: 20 }, () => publish()))
	expect(new Set(made.map(({ id }) => id)).size).toBe(20)
	for (const { id } of made) expect(id).toMatch(/^[a-z2-7]{26}$/)
	expect(artifactUrl(local, made[0]!)).toBe(
		`https://laddu.example.com/a/${made[0]!.id}/`,
	)
	forgetLoadedArtifacts()
	expect(await read(made[0]!.id)).toContain("hi")
	expect(await listArtifacts(sam)).toHaveLength(20)
})

test("a page is named by its title, and a drawing's title isn't the page's", async () => {
	const titled = async (html: string, title?: string) =>
		(await publish(page(html), { title })).title
	expect(await titled("<title> Q3 &amp;\n Q4 </title>")).toBe("Q3 & Q4")
	expect(
		await titled("<title>One</title><svg><title>Two</title></svg>"),
	).toBe("One")
	expect(await titled("<title>One</title>", "Mine")).toBe("Mine")
	expect(await titled("<p>no title")).toBe("Untitled page")
})

test("files can't be put or read outside their page", async () => {
	for (const path of [
		"../index.html",
		"/etc/x.html",
		"a/../../b.html",
		"a//b.html",
		"./a.html",
		".env",
		"a/.git/config",
		"a\\b.html",
		"a\0.html",
		"",
	])
		await refused(publish([...page(), file(path)]), "Can’t publish a file")
	await refused(publish([...page(), file("a"), file("a/b")]), "inside")
	await refused(publish([...page(), ...page()]), "same name")
	expect(await onDisk()).toEqual([])

	const { id } = await publish()
	await Bun.write(`${dir}/secret.txt`, "secret")
	for (const path of ["../../secret.txt", "../../artifacts.json", "nope.js"])
		expect(await read(id, path)).toBeNull()
})

test("what opens first is index.html, or the only page", async () => {
	const { id } = await publish([
		file("report.html", "report"),
		file("sub/index.html", "sub"),
		file("data.json", "{}"),
	])
	expect(await read(id)).toBe("report")
	expect(await read(id, "report.html")).toBe("report")
	expect(await read(id, "sub/")).toBe("sub")
	await refused(publish([file("a.html"), file("b.html")]), "opens first")
	await refused(publish([file("a.png")]), "no HTML page")
	await refused(publish([]), "Give an HTML file")
})

test("size, number and time are limited", async () => {
	const big = { path: "big.bin", bytes: new Uint8Array(MAX_BYTES) }
	await refused(publish([...page(), big]), "over 20 MB")
	for (const days of [0, -1, 1.5, 4000, "7" as unknown as number])
		await refused(publish(page(), { days }), "1 to 3650 days")
	for (let i = 0; i < MAX_EACH; i++) await publish()
	await refused(publish(), `${MAX_EACH} published pages`)
	// Changing one they have isn't one more, and other people have their own room.
	const [one] = await listArtifacts(sam)
	await publish(page(), { update: one!.id })
	await publish(page(), {}, local, priya)
})

test("only its owner can see, change or remove a page", async () => {
	const { id } = await publish()
	expect(await listArtifacts(priya)).toEqual([])
	const elsewhere = { teamId: "TOTHER111", userId: sam.userId }
	for (const other of [priya, elsewhere]) {
		await refused(removeArtifact(local, other, id), "no published page")
		await refused(
			publish(page("theirs"), { update: id }, local, other),
			"no published page",
		)
	}
	expect(await read(id)).toContain("hi")
})

test("an update keeps the link and leaves nothing of the old page", async () => {
	const { id } = await publish([...page("old"), file("old.js")], {
		days: null,
	})
	const updated = await publish(page("new"), { update: id, channel: "C2" })
	expect(updated).toMatchObject({ id, days: null, channel: "C1" })
	expect(await read(id)).toBe("new")
	expect(await read(id, "old.js")).toBeNull()
	await sweepArtifacts(local)
	expect(await onDisk()).toHaveLength(1)
	expect(await listArtifacts(sam)).toHaveLength(1)
})

test("a removed page is gone at once, with its files", async () => {
	const { id } = await publish()
	await removeArtifact(local, sam, id)
	expect(await read(id)).toBeNull()
	await refused(removeArtifact(local, sam, id), "no published page")
	await sweepArtifacts(local)
	expect(await onDisk()).toEqual([])
	expect(await Bun.file(`${dir}/artifacts.json`).json()).toEqual({
		artifacts: {},
		trash: [],
	})
})

test("a page ends on time, and publishing it again starts the time over", async () => {
	const week = await publish(page(), { days: 7 })
	const kept = await publish(page(), { days: null })
	const start = week.updatedAt
	const now = spyOn(Date, "now")
	try {
		now.mockReturnValue(start + 6 * DAY)
		await publish(page(), { update: week.id })
		now.mockReturnValue(start + 12 * DAY)
		expect(await read(week.id)).toContain("hi")
		now.mockReturnValue(start + 14 * DAY)
		// Before the sweep gets to it, too.
		expect(await read(week.id)).toBeNull()
		expect((await listArtifacts(sam)).map(({ id }) => id)).toEqual([
			kept.id,
		])
		await refused(publish(page(), { update: week.id }), "no published page")
		await sweepArtifacts(local)
		expect(await onDisk()).toHaveLength(1)
		expect(await read(kept.id)).toContain("hi")
	} finally {
		now.mockRestore()
	}
})

// ---- S3 ------------------------------------------------------------------------------------

/** Enough of S3's HTTP API for Bun's own client to talk to. */
function fakeS3() {
	const objects = new Map<string, { body: string; type: string | null }>()
	const state = { failing: "" }
	const server = Bun.serve({
		port: 0,
		async fetch(request) {
			const key = decodeURIComponent(new URL(request.url).pathname)
			const signed = request.headers
				.get("authorization")
				?.includes("Credential=test-key/")
			if (!signed || state.failing.includes(request.method))
				return new Response(
					"<Error><Code>AccessDenied</Code><Message>No</Message></Error>",
					{ status: 403 },
				)
			if (request.method === "PUT") {
				objects.set(key, {
					body: await request.text(),
					type: request.headers.get("content-type"),
				})
				return new Response()
			}
			if (request.method === "DELETE") {
				objects.delete(key)
				return new Response(null, { status: 204 })
			}
			const found = objects.get(key)
			return found
				? new Response(found.body)
				: new Response(
						"<Error><Code>NoSuchKey</Code><Message>No</Message></Error>",
						{ status: 404 },
					)
		},
	})
	const settings = (publicUrl?: string): ArtifactSettings => ({
		...local,
		s3: {
			bucket: "pages",
			accessKeyId: "test-key",
			secretAccessKey: "test-secret",
			endpoint: `http://127.0.0.1:${server.port}`,
			region: "auto",
			publicUrl,
		},
	})
	return { objects, state, settings, server }
}

test("a private bucket keeps the files, and links still go through laddu", async () => {
	const s3 = fakeS3()
	const settings = s3.settings()
	try {
		const made = await publish(
			[...page("in s3"), file("a b/data.json", "{}")],
			{},
			settings,
		)
		expect(artifactUrl(settings, made)).toBe(
			`https://laddu.example.com/a/${made.id}/`,
		)
		expect([...s3.objects.keys()].sort()).toEqual([
			`/pages/a/${made.root}/a b/data.json`,
			`/pages/a/${made.root}/index.html`,
		])
		expect(await onDisk()).toEqual([])
		expect(await read(made.id, "", settings)).toBe("in s3")
		expect(await read(made.id, "a b/data.json", settings)).toBe("{}")

		// The link dies even while the bucket won't delete; the files go once it will.
		s3.state.failing = "DELETE"
		await removeArtifact(settings, sam, made.id)
		expect(await read(made.id, "", settings)).toBeNull()
		await sweepArtifacts(settings)
		expect(s3.objects.size).toBe(2)
		s3.state.failing = ""
		await sweepArtifacts(settings)
		expect(s3.objects.size).toBe(0)
	} finally {
		s3.server.stop(true)
	}
})

test("a public bucket's links go straight there, with the policy in the page", async () => {
	const s3 = fakeS3()
	const settings = s3.settings("https://s3.laddu.wtf")
	try {
		const made = await publish(
			[...page("<!doctype html><title>T</title>one"), file("old.js")],
			{},
			settings,
		)
		expect(artifactUrl(settings, made)).toBe(
			`https://s3.laddu.wtf/a/${made.id}/index.html`,
		)
		const key = `/pages/a/${made.id}/index.html`
		expect(s3.objects.get(key)!.type).toBe("text/html;charset=utf-8")
		expect(s3.objects.get(key)!.body).toMatch(
			/^<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none';[^"]+"><meta[^>]+no-referrer[^>]+><meta[^>]+><title>T<\/title>one$/,
		)

		// Whatever its page is called, the link is the same.
		const renamed = await publish(
			[file("report.html", "r")],
			{ update: made.id },
			settings,
		)
		expect(artifactUrl(settings, renamed)).toBe(artifactUrl(settings, made))

		// The address is the folder, so an update has to stay in it and clear out the rest.
		const updated = await publish(
			page("two"),
			{ update: made.id },
			settings,
		)
		expect(artifactUrl(settings, updated)).toBe(artifactUrl(settings, made))
		await sweepArtifacts(settings)
		expect([...s3.objects.keys()]).toEqual([key])
		expect(s3.objects.get(key)!.body).toEndWith("two")

		// Here the file is the link: it isn't called removed until it is.
		s3.state.failing = "DELETE"
		await expect(removeArtifact(settings, sam, made.id)).rejects.toThrow()
		expect(await listArtifacts(sam)).toHaveLength(1)
		s3.state.failing = ""
		await removeArtifact(settings, sam, made.id)
		expect(s3.objects.size).toBe(0)
	} finally {
		s3.server.stop(true)
	}
})

test("a file an update brings back isn't deleted by an earlier cleanup", async () => {
	const s3 = fakeS3()
	const settings = s3.settings("https://s3.laddu.wtf")
	try {
		const { id } = await publish(
			[...page(), file("a.js", "1")],
			{},
			settings,
		)
		s3.state.failing = "DELETE"
		await publish(page(), { update: id }, settings)
		await publish([...page(), file("a.js", "2")], { update: id }, settings)
		s3.state.failing = ""
		await sweepArtifacts(settings)
		expect(s3.objects.get(`/pages/a/${id}/a.js`)?.body).toBe("2")
	} finally {
		s3.server.stop(true)
	}
})

test("a page the bucket refuses isn't listed, and leaves nothing behind", async () => {
	const s3 = fakeS3()
	const settings = s3.settings()
	try {
		s3.state.failing = "PUT"
		await refused(publish(page(), {}, settings), "Couldn’t store the page")
		expect(await listArtifacts(sam)).toEqual([])
	} finally {
		s3.server.stop(true)
	}
})

// ---- settings ------------------------------------------------------------------------------

const dashboard = "https://laddu.example.com"

test("with nothing set, pages are kept here and served at the web app's address", () => {
	expect(artifactSettings({}, dashboard)).toEqual(local)
	expect(artifactSettings({ ARTIFACTS: "false" }, dashboard)).toBeNull()
})

test("an address of their own and a bucket come from the environment", () => {
	const s3 = {
		ARTIFACTS_S3_BUCKET: "pages",
		ARTIFACTS_S3_ACCESS_KEY_ID: "id",
		ARTIFACTS_S3_SECRET_ACCESS_KEY: "secret",
	}
	expect(
		artifactSettings(
			{
				...s3,
				ARTIFACTS_PUBLIC_URL: "https://pages.example.net/",
				ARTIFACTS_EXPIRE_DAYS: "0",
				ARTIFACTS_S3_PUBLIC_URL: "https://s3.laddu.wtf/",
			},
			dashboard,
		),
	).toMatchObject({
		publicUrl: "https://pages.example.net",
		ownHost: "pages.example.net",
		days: 0,
		s3: { bucket: "pages", publicUrl: "https://s3.laddu.wtf" },
	})
	for (const [wrong, why] of [
		[{ ARTIFACTS_S3_BUCKET: "pages" }, "ACCESS_KEY_ID"],
		[{ ARTIFACTS_PUBLIC_URL: "pages.example.net" }, "http(s)"],
		[{ ARTIFACTS_PUBLIC_URL: "https://x.example/p" }, "path"],
		[{ ARTIFACTS_EXPIRE_DAYS: "soon" }, "whole number"],
		// Straight from a bucket on laddu's own host, a page could act as whoever opens it.
		[
			{ ...s3, ARTIFACTS_S3_PUBLIC_URL: `${dashboard}:8443/files` },
			"another host",
		],
	] as const)
		expect(() => artifactSettings(wrong, dashboard)).toThrow(why)
})
