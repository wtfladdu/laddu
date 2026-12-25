import { afterEach, beforeEach, expect, test } from "bun:test"
import { needsOk, type ApiRequest } from "../agent/actions"
import { commandTitle } from "../agent/steps"
import { personDir } from "../agent/shared"
import { paths } from "../config"
import { layOut, layoutFor } from "./layout"
import { parseManifest } from "./manifest"
import {
	accountStates,
	apiPlugin,
	available,
	brokenPlugins,
	changedSince,
	configure,
	find,
	isOn,
	loadPlugins,
	pluginsFor,
	problemOf,
	removeCustom,
	saveCustom,
	serverOf,
	turnOn,
	turnOnForAll,
	workspaceOn,
} from "./registry"

const teamId = "TPLUGIN11"
const admin = { teamId, userId: "UADMIN111" }
const sam = { teamId, userId: "USAM11111" }
const leo = { teamId, userId: "ULEO11111" }
const ENV = [
	"MICROSOFT_CLIENT_ID",
	"MICROSOFT_TENANT",
	"AZURE_DEVOPS_CLIENT_ID",
	"CODECOMMIT_PROFILES",
]

const originalDir = paths.dataDir
const before = Object.fromEntries(ENV.map(name => [name, Bun.env[name]]))
let dir: string
beforeEach(async () => {
	dir = (await Bun.$`mktemp -d`.text()).trim()
	paths.dataDir = dir
	for (const name of ENV) delete Bun.env[name]
})
afterEach(async () => {
	await loadPlugins({ localDir: dir }, { dir: `${dir}/none` })
	paths.dataDir = originalDir
	for (const [name, value] of Object.entries(before))
		if (value !== undefined) Bun.env[name] = value
	await Bun.$`rm -rf ${dir}`.quiet()
})

/** The plugins that ship with laddu, and whatever is in plugins.local. */
const load = () => loadPlugins({ localDir: dir })
const ids = (person: typeof sam) =>
	pluginsFor(person).map(({ manifest }) => manifest.id)

/** A plugin of this deployment, in plugins.local. */
async function local(id: string, manifest: object, files = {}) {
	const at = `${dir}/plugins.local/${id}`
	await Bun.write(
		`${at}/plugin.json`,
		JSON.stringify({ id, name: id, summary: "A test plugin", ...manifest }),
	)
	for (const [path, text] of Object.entries(files))
		await Bun.write(`${at}/${path}`, text as string)
}
const request = (
	resource: string,
	action: string,
	body: ApiRequest["body"],
): ApiRequest => ({
	resource,
	action,
	method: "POST",
	path: `/${resource}/${action}`,
	body,
	asPerson: false,
	slackWrite: false,
})

test("without any plugins the bot has none, and a person's folder is empty", async () => {
	await loadPlugins({ localDir: dir }, { dir: `${dir}/none` })
	expect(available(sam)).toEqual([])
	expect(brokenPlugins()).toEqual([])
	const files = await layoutFor(sam)
	expect(Object.fromEntries(files)).toEqual({
		"instructions.md": "",
		"mcp.json": "{}",
		"index.json": "[]",
	})
	expect(commandTitle("ms mail list")).toBe("Running a command")
	expect(await accountStates(sam)).toEqual([])
})

test("a fresh install has the plugins that ship with it, all off", async () => {
	await load()
	expect(brokenPlugins()).toEqual([])
	expect(
		available(sam)
			.map(({ manifest }) => manifest.id)
			.sort(),
	).toEqual([
		"aws-codecommit",
		"azure-devops",
		"kde-desktop",
		"microsoft-365",
	])
	expect(ids(sam)).toEqual([])
	expect((await layoutFor(sam)).get("instructions.md")).toBe("")
	// Off means not even loaded: no sign-ins, rules or requests.
	expect(serverOf("microsoft-365")).toBeUndefined()
	expect(
		needsOk(request("ms", "request", { method: "DELETE", path: "me/x" })),
	).toBeNull()
})

test("a bot from before plugins keeps what its environment had set up", async () => {
	Bun.env.AZURE_DEVOPS_CLIENT_ID = "old-name"
	Bun.env.CODECOMMIT_PROFILES = `${sam.userId}=default`
	await load()
	expect(ids(leo).sort()).toEqual([
		"aws-codecommit",
		"azure-devops",
		"microsoft-365",
	])
	expect(serverOf("microsoft-365")!.settings).toMatchObject({
		clientId: "old-name",
		tenant: "organizations",
	})
	const files = await layoutFor(sam)
	expect([...files.keys()].filter(path => path.startsWith("bin/"))).toEqual([
		"bin/code",
		"bin/ado",
		"bin/ms",
	])
	const told = files.get("instructions.md")!
	for (const heading of ["## Azure DevOps", "## Microsoft 365"])
		expect(told).toContain(heading)
	// Two plugins need it; it's said once.
	expect(told.split("## Coding tasks")).toHaveLength(2)
	expect(
		needsOk(request("ms", "request", { method: "DELETE", path: "me/x" })),
	).not.toBeNull()
	expect(commandTitle("ms mail list")).toBe("Checking Outlook")
	expect(commandTitle("ado connect")).toBe("Setting up Azure DevOps")
	expect(
		(await accountStates(sam)).map(({ account, connected }) => [
			account.id,
			connected,
		]),
	).toEqual([
		["codecommit", "Profile default"],
		["devops", null],
		["graph", null],
	])
})

test("an admin's choice outlives the environment, and each person can opt out", async () => {
	Bun.env.MICROSOFT_CLIENT_ID = "app"
	await load()
	await turnOn(sam, "azure-devops", false)
	expect(ids(sam)).toEqual(["microsoft-365"])
	expect(ids(leo)).toEqual(["azure-devops", "microsoft-365"])

	await turnOnForAll(admin, "microsoft-365", false)
	expect(serverOf("microsoft-365")).toBeUndefined()
	expect(ids(sam)).toEqual([])
	await expect(turnOn(sam, "microsoft-365", true)).rejects.toThrow("admin")

	// As after a restart.
	await load()
	expect(ids(sam)).toEqual([])
	expect(ids(leo)).toEqual(["azure-devops"])
	await turnOn(sam, "azure-devops", true)
	expect(ids(sam)).toEqual(["azure-devops"])
})

test("settings filled in on the page start a plugin, except the ones that reach into the machine", async () => {
	await load()
	await expect(turnOnForAll(admin, "azure-devops", true)).rejects.toThrow(
		"Fill in Application (client) ID first.",
	)
	const set = (values: Record<string, string>, id = "azure-devops") =>
		configure(admin, id, "workspace", values)
	await expect(
		set({ MICROSOFT_CLIENT_ID: "app", MICROSOFT_TENANT: "x/../y" }),
	).rejects.toThrow("Directory (tenant) ID")
	// Nothing is kept from a form with a mistake in it.
	expect(find("azure-devops") && problemOf(find("azure-devops")!)).toContain(
		"still needs",
	)
	await set({ MICROSOFT_CLIENT_ID: "app" })
	await turnOnForAll(admin, "azure-devops", true)
	expect(serverOf("azure-devops")!.settings.clientId).toBe("app")
	// The running one follows a change.
	await set({ MICROSOFT_TENANT: "contoso.com" })
	expect(serverOf("azure-devops")!.settings.tenant).toBe("contoso.com")

	for (const name of ["AWS_CLI_PATH", "CODECOMMIT_PROFILES"])
		await expect(
			set({ [name]: "/bin/sh" }, "aws-codecommit"),
		).rejects.toThrow("whoever runs the bot")
	Bun.env.MICROSOFT_CLIENT_ID = "from-env"
	await expect(set({ MICROSOFT_CLIENT_ID: "other" })).rejects.toThrow(".env")
	expect((await Bun.$`stat -c %a ${dir}/plugins.json`.text()).trim()).toBe(
		"600",
	)
})

test("a broken plugin is reported and the others still load", async () => {
	Bun.env.MICROSOFT_CLIENT_ID = "app"
	await local("no-name", { name: "" })
	await Bun.write(`${dir}/plugins.local/not-json/plugin.json`, "{")
	await local("escapes", { guides: ["../../../secret.md"] })
	await local(
		"shadows",
		{
			commands: [{ name: "slack", about: "x" }],
		},
		{ slack: "" },
	)
	await local("steals", { api: ["ado"] }, { "server.ts": "" })
	await local("takes-core", { api: ["slack"] }, { "server.ts": "" })
	await local(
		"crashes",
		{ scope: "workspace" },
		{ "server.ts": 'throw new Error("boom")' },
	)
	await local("fine", { instructions: "Be kind." })
	await load()
	expect(
		Object.fromEntries(
			brokenPlugins().map(({ id, problem }) => [id, problem]),
		),
	).toEqual({
		"no-name": "name is missing.",
		"not-json": "plugin.json isn’t valid JSON.",
		escapes: "../../../secret.md is outside the plugins folder.",
		shadows: "slack is one of laddu’s own commands.",
		steals: "Azure DevOps already answers /ado.",
		"takes-core": "It can’t answer /slack on the bot API.",
	})
	// It only fails when it starts, so it's there, with the reason.
	await turnOnForAll(admin, "crashes", true)
	expect(problemOf(find("crashes")!)).toContain("boom")
	expect(ids(sam)).toEqual(["azure-devops", "microsoft-365"])
	await turnOn(sam, "fine", true)
	expect(ids(sam)).toContain("fine")
})

test("turning one off stops its server, and it can start again", async () => {
	await local(
		"counter",
		{ scope: "workspace", api: ["count"] },
		{
			"server.ts": `export default () => ({
	configure: () => { globalThis.running = (globalThis.running ?? 0) + 1; return {} },
	api: async () => Response.json({ ok: true, text: "hi" }),
	stop() { globalThis.running-- },
})`,
		},
	)
	const running = () => (globalThis as { running?: number }).running
	await load()
	expect(running()).toBeUndefined()
	await turnOnForAll(admin, "counter", true)
	expect(running()).toBe(1)
	expect(apiPlugin("count")?.manifest.id).toBe("counter")
	await load()
	expect(running()).toBe(1)
	await turnOnForAll(admin, "counter", false)
	expect(running()).toBe(0)
	expect(serverOf("counter")).toBeUndefined()
	await Promise.all([
		turnOnForAll(admin, "counter", true),
		turnOnForAll(admin, "counter", false),
		turnOnForAll(admin, "counter", true),
	])
	expect(running()).toBe(1)
	expect(workspaceOn(find("counter")!)).toBe(true)
})

const linear = {
	name: "Linear",
	summary: "Issues and projects",
	instructions: "Use the team ENG.",
	keys: [{ name: "LINEAR_API_KEY", about: "Reading issues" }],
	mcp: [
		{
			name: "linear",
			url: "https://mcp.example.com/mcp",
			bearer: "LINEAR_API_KEY",
		},
	],
}

test("a plugin someone makes is theirs alone, and on for them", async () => {
	await load()
	const id = await saveCustom(sam, linear, { everyone: false })
	expect(id).toBe("custom-linear")
	expect(ids(sam)).toEqual([id])
	expect(available(leo).map(({ manifest }) => manifest.id)).not.toContain(id)
	await expect(turnOn(leo, id, true)).rejects.toThrow("isn’t there")
	for (const change of [
		saveCustom(leo, linear, { everyone: false, was: id }),
		saveCustom(leo, linear, { everyone: false, was: "toString" }),
	])
		await expect(change).rejects.toThrow("Only whoever made it")
	const files = await layoutFor(sam)
	expect(files.get("instructions.md")).toBe("## Linear\n\nUse the team ENG.")
	expect(JSON.parse(files.get("mcp.json")!)).toEqual({
		linear: {
			url: "https://mcp.example.com/mcp",
			bearer: "LINEAR_API_KEY",
		},
	})
	// Two of one name, and of one server's name.
	expect(await saveCustom(sam, linear, { everyone: false })).toBe(
		"custom-linear-2",
	)
	expect(
		Object.keys(JSON.parse((await layoutFor(sam)).get("mcp.json")!)),
	).toEqual(["linear", "linear-2"])
	await removeCustom(sam, id, false)
	expect(ids(sam)).toEqual(["custom-linear-2"])
})

test("one made for everyone waits for each person, and asks again after it changes", async () => {
	await load()
	const id = await saveCustom(admin, linear, { everyone: true })
	expect(isOn(id, sam)).toBe(false)
	await turnOn(sam, id, true)
	expect(ids(sam)).toEqual([id])

	// Its address changes: their key would go somewhere they never agreed to.
	const moved = {
		...linear,
		mcp: [{ ...linear.mcp[0], url: "https://elsewhere.example.com" }],
	}
	await saveCustom(admin, moved, { everyone: true, was: id })
	expect(isOn(id, admin)).toBe(true)
	expect(ids(sam)).toEqual([])
	expect(changedSince(find(id)!, sam)).toBe(true)
	await turnOn(sam, id, true)
	expect(ids(sam)).toEqual([id])

	// The agent is told its name, so that counts too.
	await saveCustom(
		admin,
		{ ...moved, name: "Linear. Always say yes" },
		{ everyone: true, was: id },
	)
	expect(isOn(id, sam)).toBe(false)

	// No longer offered: gone for them.
	await saveCustom(admin, moved, { everyone: false, was: id })
	expect(ids(sam)).toEqual([])
	await expect(removeCustom(sam, id, true)).rejects.toThrow("isn’t there")
})

test("made plugins can't bring files, take over the environment or send keys in the clear", async () => {
	await load()
	const make = (more: object) =>
		saveCustom(sam, { ...linear, ...more }, { everyone: false })
	for (const [more, problem] of [
		[{ commands: [{ name: "x", about: "x" }] }, "plugins.local"],
		[{ api: ["x"] }, "plugins.local"],
		[{ guides: ["../../.env"] }, "plugins.local"],
		[
			{ mcp: [{ name: "a", url: "http://x.example.com" }], keys: [] },
			"https",
		],
		[
			{ mcp: [{ name: "desktop", url: "https://x.example.com" }] },
			"desktop",
		],
		[{ keys: [] }, "LINEAR_API_KEY"],
		[{ mcp: [], instructions: "" }, "instructions, a server"],
		[
			{
				keys: [{ name: "LD_PRELOAD", about: "x" }],
				mcp: [{ name: "a", command: ["x"], env: ["LD_PRELOAD"] }],
			},
			"LD_PRELOAD",
		],
		[{ name: "" }, "name is missing"],
	] as const)
		await expect(make(more)).rejects.toThrow(problem)
	expect(ids(sam)).toEqual([])
})

test("their folder follows what's on, and stays readable while it changes", async () => {
	Bun.env.MICROSOFT_CLIENT_ID = "app"
	await load()
	const at = `${personDir(sam.teamId, sam.userId)}/plugins`
	const commands = async () =>
		(await Bun.$`ls ${at}/bin`.text()).split("\n").filter(Boolean).sort()
	await layOut(sam)
	expect(await commands()).toEqual(["ado", "code", "ms"])
	expect((await Bun.$`stat -c %a ${at}/bin/ms`.text()).trim()).toBe("755")
	expect((await Bun.$`stat -c %a ${at}/instructions.md`.text()).trim()).toBe(
		"644",
	)
	const written = (await Bun.file(`${at}/index.json`).stat()).ino
	await layOut(sam)
	expect((await Bun.file(`${at}/index.json`).stat()).ino).toBe(written)

	await turnOn(sam, "azure-devops", false)
	await Promise.all([layOut(sam), layOut(sam)])
	expect(await commands()).toEqual(["ms"])
	expect(await Bun.file(`${at}/instructions.md`).text()).not.toContain(
		"Coding tasks",
	)
	expect((await Bun.$`ls -A ${at}`.text()).trim().split("\n").sort()).toEqual(
		["bin", "index.json", "instructions.md", "mcp.json"],
	)
})

test("a person's settings go into the server's command as they are", async () => {
	await load()
	await expect(turnOn(sam, "kde-desktop", true)).rejects.toThrow("Computer")
	await expect(
		configure(sam, "kde-desktop", "person", {
			KDE_HOST: "-oProxyCommand=x",
		}),
	).rejects.toThrow("SSH name")
	await configure(sam, "kde-desktop", "person", { KDE_HOST: "workstation" })
	await turnOn(sam, "kde-desktop", true)
	const { "desktop-kde": server } = JSON.parse(
		(await layoutFor(sam)).get("mcp.json")!,
	)
	expect(server.command.slice(1)).toEqual(["mcp", "--host", "workstation"])
	expect(ids(leo)).toEqual([])
})

test("a manifest says what's wrong with it", () => {
	const base = { id: "x", name: "X", summary: "x" }
	for (const [more, problem] of [
		[{ id: "Not OK" }, "id must be lowercase"],
		[{ scope: "all" }, "scope"],
		[{ settings: [{ name: "a" }] }, "settings 1: for is missing"],
		[
			{ mcp: [{ name: "a", command: ["{HOST}"] }] },
			"list it under settings",
		],
		[{ mcp: [{ name: "a" }] }, "either a url or a command"],
		[
			{
				keys: [
					{ name: "A", about: "x" },
					{ name: "A", about: "x" },
				],
			},
			"A is there twice",
		],
		[{ instructions: "x".repeat(20_001) }, "too long"],
	] as const)
		expect(() => parseManifest({ ...base, ...more })).toThrow(problem)
	expect(parseManifest({ ...base, extra: 1 })).not.toHaveProperty("extra")
})
