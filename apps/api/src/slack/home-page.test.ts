import * as memory from "../memory"
import * as legacy from "../agent/legacy-memory"
/** How the Home tab is drawn: when, in what order, and what's on it while parts are slow. */
import { afterAll, beforeEach, expect, mock, spyOn, test } from "bun:test"
import type { App } from "@slack/bolt"
import * as account from "../agent/account"
import { AGENTS } from "../agent/agents"
import * as agy from "../agent/agy"
import * as claude from "../agent/claude"
import * as tools from "../agent/tools"
import type { BotConfig } from "../config"
import { AgentSessions } from "./agent-sessions"
import { registerHome } from "./home"

type Page = { user_id: string; view: { blocks: unknown[] } }
/** Every page sent, as text, with a way to hold Slack's answer. */
const pages: string[] = []
let slack: () => Promise<void> = async () => {}
let hashes = 0
let failing = false
const publish = mock(async ({ view }: Page) => {
	const hash = `hash-${++hashes}`
	await slack()
	if (failing) throw new Error("Slack is down")
	pages.push(JSON.stringify(view.blocks))
	return { ok: true, view: { hash } }
})
const opened = mock(async () => ({ ok: true, view: { id: "V_MODAL" } }))
const updated = mock(async (_: { view: unknown }) => ({ ok: true }))
const client = {
	views: { publish, open: opened, update: updated },
	users: {
		info: async () => ({ user: { real_name: "Asha Rao" } }),
	},
	conversations: { info: async () => ({}), members: async () => ({}) },
} as unknown as App["client"]

const connections = JSON.stringify({
	keys: [{ name: "GITHUB_TOKEN", note: "", added: "" }],
	mcp: [],
	accounts: [],
})
/** What reading their keys waits for, and how often they were read. */
let reading: () => Promise<void> = async () => {}
let reads = 0
const spies = [
	spyOn(legacy, "adoptLegacy").mockResolvedValue(undefined),
	spyOn(memory, "overview").mockResolvedValue({
		global: ["Likes tea"],
		channels: [],
	}),
	spyOn(tools, "runTool").mockImplementation(async (_, __, [name]) => {
		if (name === "memory")
			return JSON.stringify({ user: ["Likes tea"], notes: [] })
		if (name === "skills") return "[]"
		reads++
		await reading()
		return connections
	}),
	spyOn(AGENTS.codex, "listModels").mockResolvedValue([]),
	spyOn(account, "codexAccount").mockResolvedValue(null),
	spyOn(claude, "claudeAccount").mockResolvedValue(null),
	spyOn(agy, "agyAccount").mockResolvedValue(null),
]
afterAll(() => spies.forEach(spy => spy.mockRestore()))

type Handler = (args: unknown) => Promise<void>
let open!: Handler
const actions: [string | RegExp, Handler][] = []
registerHome(
	{
		event: (_: string, handler: Handler) => (open = handler),
		action: (id: string | RegExp, handler: Handler) =>
			actions.push([id, handler]),
		view: () => {},
	} as unknown as App,
	{
		config: {
			agent: "codex",
			model: "",
			adminUserIds: new Set(),
			desktop: false,
			desktopViewer: { publicUrl: "http://localhost" },
		} as unknown as BotConfig,
		agentSessions: new AgentSessions(),
		isAllowed: () => true,
	},
)

let user = ""
beforeEach(() => {
	// Tabs, pages and sections are kept per person.
	user = `U_${crypto.randomUUID().slice(0, 8)}`
	pages.length = 0
	publish.mockClear()
	slack = reading = async () => {}
	failing = false
	reads = 0
})
/** `hash`: Slack's fingerprint of the page they have, as its events carry it. */
const visit = (hash?: string) =>
	open({
		event: { tab: "home", user, ...(hash ? { view: { hash } } : {}) },
		client,
		context: { teamId: "T_HOME" },
	})
const click = (id: string, value: string, hash?: string) =>
	actions.find(([known]) =>
		typeof known === "string" ? known === id : known.test(id),
	)![1]({
		ack: async () => {},
		client,
		action: { action_id: id, value },
		body: {
			type: "block_actions",
			user: { id: user },
			team: { id: "T_HOME" },
			trigger_id: "trigger",
			view: { id: "V", type: "home", hash },
		},
	})
const onScreen = () => `hash-${hashes}`
/** The tabs built in the background after a first visit are there. */
const settled = () => Bun.sleep(20)

test("opening it again leaves the same page alone, and redraws one Slack doesn't have", async () => {
	await visit()
	await settled()
	expect(pages).toHaveLength(1)
	expect(pages[0]).toContain("Hi Asha")
	await visit(onScreen())
	expect(pages).toHaveLength(1)
	// Someone else drew it, or Slack didn't say.
	await visit("hash-other")
	await visit()
	expect(pages).toHaveLength(3)
})

test("a tab shows at once, and only once when nothing changed", async () => {
	await visit()
	await settled()
	await click("home_tab_memory", "memory", onScreen())
	expect(pages).toHaveLength(2)
	expect(pages[1]).toContain("Likes tea")
})

test("a slow part doesn't hold back the rest of the page", async () => {
	const { promise, resolve } = Promise.withResolvers<void>()
	reading = () => promise
	const drawing = click("home_tab_settings", "settings")
	await Bun.sleep(400)
	expect(pages).toHaveLength(1)
	expect(pages[0]).toContain("Connections")
	expect(pages[0]).toContain("Loading")
	expect(pages[0]).not.toContain("GITHUB_TOKEN")
	resolve()
	await drawing
	expect(pages).toHaveLength(2)
	expect(pages[1]).toContain("GITHUB_TOKEN")
	expect(pages[1]).not.toContain("Loading")
	// Two parts show their keys, from one read.
	expect(reads).toBe(1)

	// From now on the slow part stays as it was meanwhile.
	const again = Promise.withResolvers<void>()
	reading = () => again.promise
	const redrawing = click("home_attribution", "off", onScreen())
	await Bun.sleep(400)
	expect(pages).toHaveLength(3)
	expect(pages[2]).toContain("won't show which model")
	expect(pages[2]).toContain("GITHUB_TOKEN")
	again.resolve()
	await redrawing
	// It turned out the same, so that page stays.
	expect(pages).toHaveLength(3)
})

test("pages reach Slack one at a time, the newest last, without the ones in between", async () => {
	await visit()
	await settled()
	const { promise, resolve } = Promise.withResolvers<void>()
	slack = () => promise
	const clicks = [
		click("home_tab_memory", "memory"),
		Bun.sleep(5).then(() => click("home_tab_skills", "skills")),
		Bun.sleep(10).then(() => click("home_tab_overview", "overview")),
	]
	await Bun.sleep(50)
	// Slack still has the first in hand; nothing overtakes it.
	expect(publish).toHaveBeenCalledTimes(2)
	resolve()
	await Promise.all(clicks)
	expect(pages.at(-1)).toContain("Scheduled")
	expect(pages.some(page => page.includes("New skill"))).toBe(false)
})

test("a page Slack refused is sent again next time", async () => {
	await visit()
	await settled()
	failing = true
	await click("home_tab_memory", "memory", onScreen())
	failing = false
	await visit(onScreen())
	expect(pages.at(-1)).toContain("Likes tea")
})

test("sharing a key opens its form before reading the keys, as Slack's click soon expires", async () => {
	const { promise, resolve } = Promise.withResolvers<void>()
	reading = () => promise
	const sharing = click("home_key_share", "share")
	await Bun.sleep(5)
	expect(opened).toHaveBeenCalledTimes(1)
	expect(updated).not.toHaveBeenCalled()
	resolve()
	await sharing
	expect(JSON.stringify(updated.mock.calls[0]![0].view)).toContain(
		"GITHUB_TOKEN",
	)
})
