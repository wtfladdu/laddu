import { afterEach, beforeEach, expect, test } from "bun:test"
import type { App } from "@slack/bolt"
import { type BotConfig, paths } from "../config"
import { isOn, loadPlugins } from "../plugins/registry"
import { resetMembers } from "../slack/shares"
import { pluginsApi } from "./plugins"
import { settingsApi } from "./settings"

const teamId = "TWEBPLUG1"
const admin = { teamId, userId: "UADMIN111" }
const sam = { teamId, userId: "USAM11111" }
const config = {
	adminUserIds: new Set([admin.userId]),
} as unknown as BotConfig
const client = {
	users: {
		list: async () => ({
			members: [
				{ id: admin.userId, team_id: teamId, real_name: "Ada" },
				{ id: sam.userId, team_id: teamId, real_name: "Sam" },
			],
		}),
	},
} as unknown as App["client"]

const originalDir = paths.dataDir
const originalId = Bun.env.MICROSOFT_CLIENT_ID
let dir: string
beforeEach(async () => {
	dir = (await Bun.$`mktemp -d`.text()).trim()
	paths.dataDir = dir
	delete Bun.env.MICROSOFT_CLIENT_ID
	resetMembers()
	await loadPlugins({ localDir: dir })
})
afterEach(async () => {
	await loadPlugins({ localDir: dir }, { dir: `${dir}/none` })
	paths.dataDir = originalDir
	if (originalId !== undefined) Bun.env.MICROSOFT_CLIENT_ID = originalId
	await Bun.$`rm -rf ${dir}`.quiet()
})

async function call(
	person: typeof sam,
	path: string,
	body?: object,
): Promise<{ status: number; headers: Headers; body: any }> {
	const request = new Request(
		`http://laddu${path}`,
		body && { method: "POST", body: JSON.stringify(body) },
	)
	for (const api of [pluginsApi, settingsApi]) {
		const answer = await api(request, path.split("?")[0]!, person, {
			config,
			client,
			isAllowed: () => true,
		})
		if (!answer) continue
		const json = answer.headers.get("content-type")?.includes("json")
		return {
			status: answer.status,
			headers: answer.headers,
			body: json ? await answer.json() : await answer.text(),
		}
	}
	throw new Error("no answer")
}
const list = async (person: typeof sam) =>
	(await call(person, "/api/plugins")).body
const one = async (person: typeof sam, id: string) =>
	(await list(person)).plugins.find((plugin: any) => plugin.id === id)

test("an admin sets one up for everyone; nobody else can, or sees the bot's settings", async () => {
	const id = "microsoft-365"
	const app = {
		id,
		for: "workspace",
		values: { MICROSOFT_CLIENT_ID: "app-1" },
	}
	for (const [path, body] of [
		["configure", app],
		["install", { id, on: true }],
		["save", { manifest: { name: "x" }, everyone: true }],
	] as const)
		expect((await call(sam, `/api/plugins/${path}`, body)).status).toBe(403)
	expect(
		(await call(sam, "/api/plugins/turn", { id, on: true })).body,
	).toEqual({
		error: "An admin has to turn it on first.",
	})
	expect(await one(sam, id)).toMatchObject({
		on: false,
		forAll: false,
		settings: [],
		needs: ["MICROSOFT_CLIENT_ID"],
	})

	expect(
		(await call(admin, "/api/plugins/install", { id, on: true })).body,
	).toEqual({ error: "Fill in Application (client) ID first." })
	expect((await call(admin, "/api/plugins/configure", app)).status).toBe(200)
	expect(
		(await call(admin, "/api/plugins/install", { id, on: true })).status,
	).toBe(200)
	expect((await one(admin, id)).settings[0]).toMatchObject({
		value: "app-1",
		fixed: "",
	})
	expect(await one(sam, id)).toMatchObject({
		on: true,
		problem: null,
		accounts: [{ id: "graph", connected: null, canConnect: true }],
	})
	// Azure DevOps shares the app, and stays off until it's turned on too.
	expect(await one(sam, "azure-devops")).toMatchObject({
		on: false,
		needs: [],
	})

	await call(sam, "/api/plugins/turn", { id, on: false })
	expect(isOn(id, sam)).toBe(false)
	expect(isOn(id, admin)).toBe(true)
	// Off takes its account out of Settings, too.
	expect(
		(await call(sam, "/api/settings/connect", { id: "graph" })).status,
	).toBe(404)
})

test("what the environment sets is shown, and can't be changed here", async () => {
	Bun.env.MICROSOFT_CLIENT_ID = "from-env"
	await loadPlugins({ localDir: dir })
	const { on, settings } = await one(admin, "azure-devops")
	expect(on).toBe(true)
	expect(settings[0]).toMatchObject({
		value: "from-env",
		fixed: "Set in the bot’s .env",
	})
	const aws = await one(admin, "aws-codecommit")
	expect(aws.settings.map((entry: any) => entry.fixed)).toEqual([
		"Set by whoever runs the bot, in .env",
		"Set by whoever runs the bot, in .env",
	])
	expect(
		(
			await call(admin, "/api/plugins/configure", {
				id: "aws-codecommit",
				for: "workspace",
				values: { AWS_CLI_PATH: "/tmp/evil" },
			})
		).status,
	).toBe(400)
})

test("a made plugin is created, offered, agreed to, changed and removed", async () => {
	const manifest = {
		name: "House style",
		summary: "How we write",
		instructions: "Short sentences.",
	}
	const made = await call(admin, "/api/plugins/save", {
		manifest,
		everyone: true,
	})
	const { id } = made.body
	expect(await one(admin, id)).toMatchObject({
		mine: true,
		on: true,
		by: "",
		manifest,
	})
	expect(await one(sam, id)).toMatchObject({
		mine: false,
		on: false,
		by: "Ada",
		instructions: "Short sentences.",
		manifest: null,
	})
	await call(sam, "/api/plugins/turn", { id, on: true })
	expect(await one(sam, id)).toMatchObject({ on: true, changed: false })
	await call(admin, "/api/plugins/save", {
		manifest: { ...manifest, instructions: "Long ones." },
		everyone: true,
		was: id,
	})
	expect(await one(sam, id)).toMatchObject({ on: false, changed: true })
	expect(
		(await call(sam, "/api/plugins/remove", { id })).body.error,
	).toContain("Only whoever made it")
	expect((await call(admin, "/api/plugins/remove", { id })).status).toBe(200)
	expect(await one(sam, id)).toBeUndefined()
	expect(
		(await call(admin, "/api/plugins/remove", { id: "kde-desktop" })).body
			.error,
	).toContain("comes with laddu")
})

test("a plugin's picture is only ever a picture", async () => {
	const icon = await call(sam, "/api/plugins/icon?id=azure-devops")
	expect(icon.status).toBe(200)
	expect(icon.headers.get("content-type")).toBe("image/svg+xml")
	expect(icon.headers.get("content-security-policy")).toContain("sandbox")
	for (const id of ["lib", "../../.env", "toString", ""])
		expect(
			(await call(sam, `/api/plugins/icon?id=${encodeURIComponent(id)}`))
				.status,
		).toBe(404)
})

test("only admins are told about plugins that didn't load", async () => {
	await Bun.write(`${dir}/plugins.local/bad/plugin.json`, "{")
	await loadPlugins({ localDir: dir })
	expect((await list(sam)).broken).toEqual([])
	expect((await list(admin)).broken).toMatchObject([{ id: "bad" }])
})
