import { AGENTS } from "../agent/agents"
import { configFor } from "../preferences"
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test"
import type { App } from "@slack/bolt"
import * as memory from "../memory"
import { type BotConfig, paths } from "../config"
import { SlackAutomations } from "../slack/automations"
import { inboxJob, startWatch, turnOnInbox } from "../slack/proactive"
import { resetMembers } from "../slack/shares"
import { inWords, automationsApi } from "./automations"
import { logosApi } from "./logos"
import { memoryApi } from "./memory"
import { settingsApi } from "./settings"

const teamId = "TPAGES111"
const sam = { teamId, userId: "USAM11111" }
const priya = { teamId, userId: "UPRIYA111" }
const leo = { teamId, userId: "ULEO11111" }
const config = {
	agent: "codex",
	allowedUsers: "*",
	proactiveDailyRuns: 48,
	adminUserIds: new Set(),
} as unknown as BotConfig
const channel = "CSALES222"
const members = [sam.userId, priya.userId]
const client = {
	chat: {
		postMessage: async () => ({ ts: "1", channel: "D1" }),
		postEphemeral: async () => ({}),
	},
	conversations: {
		members: async () => ({ members }),
		info: async () => ({
			channel: { id: channel, name: "sales", is_member: true },
		}),
		open: async () => ({ channel: { id: "D1" } }),
	},
	users: {
		info: async () => ({ user: { real_name: "Sam", tz: "UTC" } }),
		list: async () => ({
			members: Object.entries({ Sam: sam, Priya: priya, Leo: leo }).map(
				([real_name, { userId }]) => ({
					id: userId,
					team_id: teamId,
					real_name,
				}),
			),
		}),
	},
} as unknown as App["client"]

let dir: string
let automations: SlackAutomations
const originalDir = paths.dataDir
beforeEach(async () => {
	dir = (await Bun.$`mktemp -d`.text()).trim()
	paths.dataDir = dir
	resetMembers()
	automations = new SlackAutomations(client, "UBOT11111", {
		file: `${dir}/automations.json`,
		allowed: () => true,
		task: async () => {
			throw new Error("nothing should run")
		},
	})
	await automations.manage(sam, {
		operation: "add",
		name: "Welcome people",
		event: "member_joined_channel",
		channel,
		action: "task",
		text: "Say hello.",
	})
})
afterEach(async () => {
	paths.dataDir = originalDir
	await Bun.$`rm -rf ${dir}`.quiet()
})

const deps = () => ({ config, client, automations, isAllowed: () => true })
async function call(
	person: typeof sam,
	path: string,
	body?: object,
): Promise<{ status: number; body: any }> {
	const request = new Request(
		`http://laddu${path}`,
		body && { method: "POST", body: JSON.stringify(body) },
	)
	for (const api of [automationsApi, logosApi, memoryApi, settingsApi]) {
		const answer = await api(request, path.split("?")[0]!, person, deps())
		if (answer) return { status: answer.status, body: await answer.json() }
	}
	throw new Error("no answer")
}
const list = async (person: typeof sam) =>
	(await call(person, "/api/automations")).body

test("someone else's change to a shared automation waits for the person it runs as", async () => {
	const [mine] = await list(sam)
	expect(mine).toMatchObject({
		name: "Welcome people",
		when: "When someone joins #sales",
		shared: false,
		canEdit: true,
	})
	expect(await list(priya)).toEqual([])
	// Someone outside the channel can't be given it.
	const share = (editors: string[]) =>
		call(sam, "/api/automations/share", { ...mine, editors })
	expect((await share([leo.userId])).status).toBe(409)
	expect((await share([priya.userId])).status).toBe(200)

	const [theirs] = await list(priya)
	expect(theirs).toMatchObject({ canEdit: true, runner: "Sam", mine: false })
	await automations.manage(priya, {
		operation: "update",
		id: theirs.id,
		text: "Say goodbye.",
	})
	const [waiting] = await list(sam)
	expect(waiting).toMatchObject({
		text: "Say hello.",
		pending: { by: "Priya", text: "Say goodbye.", mine: true },
	})
	const decide = (person: typeof sam) =>
		call(person, "/api/automations/decide", {
			...waiting,
			change: waiting.pending.id,
			approved: true,
		})
	expect((await decide(priya)).status).toBe(403)
	expect((await list(sam))[0].text).toBe("Say hello.")
	expect((await decide(sam)).status).toBe(200)
	expect((await list(sam))[0]).toMatchObject({
		text: "Say goodbye.",
		pending: null,
	})
	expect(await list(leo)).toEqual([])
})

test("taking an automation over is refused if it changed since it was shown", async () => {
	const [mine] = await list(sam)
	await call(sam, "/api/automations/share", { ...mine, editors: [] })
	const [shown] = await list(priya)
	await automations.manage(sam, {
		operation: "update",
		id: mine.id,
		text: "Do more.",
	})
	const taken = await call(priya, "/api/automations/takeover", shown)
	expect(taken.status).toBeGreaterThanOrEqual(400)
	expect((await list(sam))[0].runsAsMe).toBe(true)
})

test("the Memory page keeps Global and each channel apart, and edits the one it's told to", async () => {
	for (const person of [sam, priya]) await memory.legacyDone(person)
	await memory.add(sam, memory.GLOBAL, "Likes tea")
	await memory.add(sam, memory.DM, "Is looking for a new job")
	await memory.add(sam, channel, "Reports go out on Fridays")
	await memory.namePlace(sam, channel, "#sales")
	const page = async () => (await call(sam, "/api/memory")).body
	expect(await page()).toEqual({
		global: ["Likes tea"],
		channels: [
			{ id: "dm", name: "", entries: ["Is looking for a new job"] },
			{
				id: channel,
				name: "#sales",
				entries: ["Reports go out on Fridays"],
			},
		],
	})

	const post = (what: string, body: object) =>
		call(sam, `/api/memory/${what}`, body)
	expect(
		(await post("save", { scope: channel, entry: "Deals live in Attio" }))
			.status,
	).toBe(200)
	await post("save", {
		scope: "global",
		was: "Likes tea",
		entry: "Likes chai",
	})
	await post("forget", { scope: "dm", was: "Is looking for a new job" })
	expect(await page()).toMatchObject({
		global: ["Likes chai"],
		channels: [
			{ entries: [] },
			{ entries: ["Reports go out on Fridays", "Deals live in Attio"] },
		],
	})

	// Only the person can make a channel's memory Global.
	expect(
		(await post("global", { scope: channel, was: "Deals live in Attio" }))
			.status,
	).toBe(200)
	expect(await page()).toMatchObject({
		global: ["Likes chai", "Deals live in Attio"],
		channels: [{}, { entries: ["Reports go out on Fridays"] }],
	})

	// Changed meanwhile, a channel they've never used laddu in, and one that's too long.
	const stale = await post("forget", { scope: channel, was: "Likes chai" })
	expect(stale.status).toBe(409)
	expect(
		(await post("save", { scope: "CSECRET99", entry: "Hello" })).status,
	).toBe(404)
	const long = await post("save", {
		scope: "global",
		entry: "a".repeat(501),
	})
	expect(long.body.error).toBe("Keep each memory under 500 characters.")

	// Nobody else's page shows any of it.
	expect((await call(priya, "/api/memory")).body).toEqual({
		global: [],
		channels: [{ id: "dm", name: "", entries: [] }],
	})
	await post("clear", {})
	expect(await page()).toMatchObject({
		global: [],
		channels: [{ entries: [] }, { entries: [] }],
	})
})

test("unknown agents and connections are refused", async () => {
	expect(
		(await call(sam, "/api/settings/agent", { agent: "toString" })).status,
	).toBe(400)
	for (const what of ["connect", "disconnect"])
		expect(
			(await call(sam, `/api/settings/${what}`, { id: "nope" })).status,
		).toBe(404)
})

test("schedules read the way people say them", () => {
	const says = (cron: string) => inWords({ cron })
	expect(says("0 9 * * 1-5")).toBe("Every weekday at 9:00 AM")
	expect(says("30 0 * * *")).toBe("Every day at 12:30 AM")
	expect(says("5 14 * * 1,4")).toBe("Every Monday and Thursday at 2:05 PM")
	expect(says("0 12 * * 7")).toBe("Every Sunday at 12:00 PM")
	expect(says("0 9 1 * *")).toBe("Every month on day 1 at 9:00 AM")
	expect(says("*/15 * * * *")).toBe("Every 15 minutes")
	// Nothing misleading for the unusual ones.
	expect(says("0 9-17 * 3 1")).toBe("Repeats")
	expect(inWords({ at: "2026-12-24T09:00:00Z" } as never)).toBe("Once")
})

test("Settings and new replies remember each agent's model across switches until Reset", async () => {
	const path = "/api/settings/agent"
	const astra = "gpt-6.3-astra"
	const sol = "gpt-6.1-sol"
	const models = spyOn(AGENTS.codex, "listModels").mockResolvedValue(
		[sol, astra].map(id => ({
			id,
			name: id,
			description: "",
			efforts: ["low", "medium"].map(id => ({ id, description: "" })),
			defaultEffort: "medium",
			fast: true,
			images: true,
			isDefault: id === sol,
		})),
	)
	try {
		const choice = { model: astra, effort: "low", fast: false }
		await call(sam, path, choice)
		expect((await call(sam, path)).body).toMatchObject(choice)
		for (const agent of ["agy", "claude", "opencode"]) {
			await call(sam, path, { agent })
			await call(sam, path, { model: agent, fast: true })
			expect((await call(sam, path + "?agent=codex")).body).toMatchObject(
				choice,
			)
			await call(sam, path, { agent: "codex" })
			await call(sam, path, { agent: "codex" })
			expect((await call(sam, path)).body).toMatchObject(choice)
			expect(await configFor(config, sam)).toMatchObject({
				model: astra,
				reasoningEffort: "low",
				fast: false,
			})
		}
		await call(sam, path, { agent: "agy" })
		await call(sam, path, { reset: true })
		expect((await call(sam, path)).body).toMatchObject({
			model: sol,
			changed: false,
		})
	} finally {
		models.mockRestore()
		await call(sam, path, { reset: true })
	}
})

test("only people who can edit a shared automation change its logo, for everyone", async () => {
	const [mine] = await list(sam)
	const save = (person: typeof sam, more: object) =>
		call(person, "/api/logos/save", {
			kind: "automation",
			id: mine.id,
			...more,
		})
	await call(sam, "/api/automations/share", { ...mine, editors: [] })
	expect((await save(priya, { site: "linear.app" })).status).toBe(403)
	expect((await save(leo, { site: "linear.app" })).status).toBe(403)
	expect((await save(sam, { site: "https://linear.app/x" })).status).toBe(200)
	expect((await list(priya))[0].logo).toEqual({ site: "linear.app" })
	expect((await save(sam, { site: "nope" })).status).toBe(400)
	expect((await save(sam, { picture: btoa("no") })).status).toBe(400)
	expect((await save(sam, { site: "" })).status).toBe(200)
	expect((await list(priya))[0].logo).toEqual({})
})

test("an automation is edited on the page by its editors only, and never over a newer version", async () => {
	const [mine] = await list(sam)
	const edit = (person: typeof sam, more: object) =>
		call(person, "/api/automations/update", {
			kind: "rule",
			id: mine.id,
			...more,
		})
	const { revision } = mine
	expect((await edit(sam, { revision, text: "Say hi." })).status).toBe(200)
	// What was on screen before that isn't what's there now.
	expect((await edit(sam, { revision, text: "Old." })).status).toBe(409)
	const [now] = await list(sam)
	expect(now.text).toBe("Say hi.")
	expect(
		(await edit(sam, { revision: now.revision, text: " " })).status,
	).toBe(400)

	// Everyone in the channel can read it; only people picked can change it.
	const share = async (editors: string[]) =>
		call(sam, "/api/automations/share", {
			...(await list(sam))[0],
			editors,
		})
	await share([])
	const [seen] = await list(priya)
	expect(seen).toMatchObject({ canEdit: false, text: "Say hi." })
	const theirs = { revision: seen.revision, text: "Say bye." }
	expect((await edit(priya, theirs)).status).toBe(403)
	expect((await edit(leo, theirs)).status).toBe(404)
	await share([priya.userId])
	expect((await edit(priya, theirs)).status).toBe(200)
	// It runs as Sam, so it waits for Sam.
	expect((await list(sam))[0]).toMatchObject({
		text: "Say hi.",
		pending: { by: "Priya", text: "Say bye.", mine: true },
	})
})

test("watches and the inbox check are listed, paused, edited and stopped like other automations", async () => {
	const place = { channel, threadTs: "1.2" }
	const started = await startWatch(config, sam, place, {
		task: "Tell me when it's live.",
		name: "Deploy",
		timezone: "UTC",
		watch: { every: "10m", for: "2h" },
	})
	if (typeof started === "string") throw new Error(started)
	await turnOnInbox(client, config, sam, place, "UTC", {
		channels: [channel],
	})
	const find = async (name: string) =>
		(await list(sam)).find((item: { name: string }) => item.name === name)
	const watch = await find("Deploy")
	expect(watch).toMatchObject({
		kind: "job",
		proactive: "watch",
		on: true,
		shareable: false,
		when: expect.stringContaining("Checks every 10 minutes until"),
	})
	const inbox = await find("Inbox check")
	expect(inbox).toMatchObject({
		proactive: "inbox",
		when: expect.stringContaining("everything in #sales"),
		text: expect.stringContaining("Tell me about a message when"),
	})
	expect(await list(priya)).toEqual([])

	await call(sam, "/api/automations/toggle", { ...watch, on: false })
	expect((await find("Deploy")).on).toBe(false)
	await call(sam, "/api/automations/update", {
		...inbox,
		text: "Only deadlines.",
	})
	expect((await inboxJob(sam))!.task).toBe("Only deadlines.")
	await call(sam, "/api/automations/remove", watch)
	await call(sam, "/api/automations/remove", inbox)
	expect(await find("Deploy")).toBeUndefined()
	expect(await inboxJob(sam)).toBeUndefined()
})

test("the background switch and quiet hours are each person's own", async () => {
	const path = "/api/automations/background"
	const get = async (person: typeof sam) => (await call(person, path)).body
	expect(await get(sam)).toMatchObject({
		on: true,
		quiet: "off",
		used: 0,
		limit: 48,
	})
	await call(sam, path, { on: false, quiet: "22:00-08:00" })
	expect(await get(sam)).toMatchObject({ on: false, quiet: "22:00-08:00" })
	expect(await get(priya)).toMatchObject({ on: true, quiet: "off" })
	expect((await call(sam, path, { quiet: "whenever" })).status).toBe(400)
	await call(sam, path, { on: true, quiet: "off" })
	expect(await get(sam)).toMatchObject({ on: true, quiet: "off" })
})
