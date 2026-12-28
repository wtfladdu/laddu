/**
 * A new person's first job, end to end: the real event and button handlers, turn handling, stores
 * and Slack sign-in, with Slack's API and the agent (runTurn) standing in.
 */
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test"
import type { App } from "@slack/bolt"
import * as account from "../agent/account"
import * as agents from "../agent/agents"
import * as agy from "../agent/agy"
import * as claude from "../agent/claude"
import { NotSignedInError } from "../agent/errors"
import * as learning from "../agent/learning"
import type { TurnOptions } from "../agent/turn"
import { paths, type BotConfig } from "../config"
import * as microsoft from "./meeting-account"
import { setPreferences } from "../preferences"
import { listJobs, type Job } from "../scheduler"
import { clearSignInContinuations, resumeAfterSignIn } from "./continuations"
import { registerHandlers } from "./handlers"
import * as masks from "./key-mask"
import {
	markExistingPeople,
	progress,
	suggestions,
	welcomeMessage,
} from "./onboarding"
import * as slackSignIn from "./user-tokens"

type Sent = {
	channel: string
	ts?: string
	thread_ts?: string
	text?: string
	markdown_text?: string
	blocks?: { type: string; accessory?: Button; elements?: Button[] }[]
}
type Button = { action_id: string; value: string; text: { text: string } }
type Handler = (args: Record<string, unknown>) => Promise<void>

const settings = {
	clientId: "client",
	clientSecret: "secret",
	redirectUrl: "https://laddu.example.com/slack/oauth",
}
const config = {
	agent: "codex",
	allowedUsers: "*",
	proactiveDailyRuns: 48,
	slackSignIn: null,
	microsoft: null,
} as unknown as BotConfig

const teamId = "T0ONBOARD"
let person = { teamId, userId: "" }
let posts: Sent[] = []
let updates: Sent[] = []
let views: Record<string, unknown>[] = []
let refuse: unknown
let sequence = 0
const client = {
	apiCall: async () => ({ ok: true }),
	chat: {
		postMessage: async (args: Sent) => {
			if (refuse) throw refuse
			const ts = `${1_798_000_000 + ++sequence}.000100`
			const channel = args.channel.startsWith("U")
				? `D${args.channel.slice(1)}`
				: args.channel
			posts.push({ ...args, channel, ts })
			return { ok: true, ts, channel }
		},
		update: async (args: Sent) => {
			updates.push(args)
			return { ok: true }
		},
		startStream: async () => ({ ts: "1.1" }),
		appendStream: async () => ({}),
		stopStream: async () => ({}),
		delete: async () => ({}),
	},
	conversations: {
		replies: async () => ({ messages: [] }),
		info: async ({ channel }: { channel: string }) => ({
			channel: { id: channel, is_im: true },
		}),
	},
	reactions: { add: async () => ({}) },
	users: {
		info: async () => ({
			user: {
				real_name: "Ana Diaz",
				tz: "Europe/Madrid",
				profile: { first_name: "Ana" },
			},
		}),
	},
	views: {
		open: async (args: Record<string, unknown>) => {
			views.push(args)
			return { view: { id: "V1" } }
		},
		publish: async () => ({}),
	},
	auth: { revoke: async () => ({}) },
} as unknown as App["client"]

/** The bot as it is right after a start, over the files already there. */
function bot(given: BotConfig = config) {
	const events: [string, Handler][] = []
	const actions: [string | RegExp, Handler][] = []
	const forms = new Map<string, Handler>()
	const none = () => {}
	registerHandlers(
		{
			client,
			event: (name: string, handler: Handler) =>
				events.push([name, handler]),
			action: (id: string | RegExp, handler: Handler) =>
				actions.push([id, handler]),
			view: (id: string, handler: Handler) => forms.set(id, handler),
			message: none,
			command: none,
			shortcut: none,
		} as unknown as App,
		given,
		"U_LADDU",
	)
	const user = { id: person.userId }
	return {
		/** Opening laddu's DM (the Home tab sends the same event with tab "home"). */
		open: () =>
			Promise.all(
				events
					.filter(([name]) => name === "app_home_opened")
					.map(([, handler]) =>
						handler({
							event: { user: person.userId, tab: "messages" },
							client,
							context: { teamId },
						}),
					),
			),
		click: async (id: string, value = "") => {
			const [, handler] = actions.find(([action]) => action === id)!
			await handler({
				ack: async () => {},
				body: {
					type: "block_actions",
					user,
					team: { id: teamId },
					trigger_id: "trigger",
				},
				action: { action_id: id, value },
				client,
			})
		},
		submit: async (id: string, topic: string) => {
			let answer: unknown
			await forms.get(id)!({
				ack: async (given: unknown) => void (answer = given),
				body: { user, team: { id: teamId } },
				view: {
					state: { values: { topic: { value: { value: topic } } } },
				},
				client,
			})
			return answer
		},
	}
}

let answer: (options: TurnOptions) => Promise<string> | string
const turns: TurnOptions[] = []
const spies: { mockRestore(): void }[] = []
beforeEach(() => {
	person = {
		teamId,
		userId: `U${crypto.randomUUID().replaceAll("-", "").slice(0, 9).toUpperCase()}`,
	}
	posts = []
	updates = []
	views = []
	turns.length = 0
	refuse = undefined
	answer = () => "Here's what needs you."
	clearSignInContinuations()
	spies.push(
		spyOn(agents, "runTurn").mockImplementation(async options => {
			turns.push(options)
			return {
				threadId: "t",
				text: await answer(options),
				files: [],
				skipped: [],
			}
		}),
		spyOn(learning, "afterTurn").mockResolvedValue(),
		spyOn(masks, "keyMask").mockResolvedValue(text => text),
		spyOn(account, "codexAccount").mockResolvedValue(null),
		spyOn(claude, "claudeAccount").mockResolvedValue(null),
		spyOn(agy, "agyAccount").mockResolvedValue(null),
		spyOn(console, "error").mockImplementation(() => {}),
		spyOn(console, "warn").mockImplementation(() => {}),
	)
})
afterEach(() => {
	for (const spy of spies.splice(0)) spy.mockRestore()
})

async function until(ready: () => unknown) {
	for (let i = 0; i < 400; i++) {
		if (await ready()) return
		await Bun.sleep(5)
	}
	throw new Error("It never happened")
}
const state = async () => (await progress(person))?.state
const isDone = async () =>
	(await state()) === "done" &&
	posts.some(({ text }) => / is on|one-off/.test(text ?? ""))
const jobs = () => listJobs(teamId, person.userId) as Promise<Job[]>
const welcomes = () =>
	posts.filter(({ text }) => text?.includes("What should I handle"))
const buttons = (message: Sent) =>
	(message.blocks ?? []).flatMap(({ accessory, elements }) => [
		...(accessory ? [accessory] : []),
		...(elements ?? []).filter(one => one.action_id),
	])

// ── The welcome ───────────────────────────────────────────────────────────────────────────────

test("a new person gets one private welcome with ready-made jobs, however often they open laddu", async () => {
	const laddu = bot()
	await Promise.all([laddu.open(), laddu.open(), laddu.open()])
	await laddu.open()
	// After a restart too.
	await bot().open()
	expect(posts).toHaveLength(1)
	const [welcome] = posts
	expect(welcome!.channel).toBe(`D${person.userId.slice(1)}`)
	expect(welcome!.text).toBe(
		"Hi Ana, I'm laddu. What should I handle for you?",
	)
	expect(buttons(welcome!).map(({ value }) => value)).toEqual([
		"mentions",
		"morning",
		"topic",
		"week",
	])
	expect(await state()).toBe("welcomed")
	expect(await jobs()).toEqual([])
	expect(turns).toHaveLength(0)
})

test("three or four suggestions fit what the bot is set up with, one always proactive", () => {
	const ids = (extra: object) =>
		suggestions({ ...config, ...extra } as BotConfig).map(([id]) => id)
	const enabled = spyOn(microsoft, "available").mockReturnValue(true)
	expect(ids({})).toEqual(["mentions", "morning", "meetings", "topic"])
	enabled.mockRestore()
	expect(ids({ proactiveDailyRuns: 0 })).toEqual(["morning", "topic", "week"])
	for (const [, job] of suggestions(config))
		expect(job.then === "inbox" || job.then.cron).toBeTruthy()
	expect(welcomeMessage(config, "").text).toStartWith("Hi, I'm laddu.")
})

test("people who can't use laddu get nothing", async () => {
	await bot({
		...config,
		allowedUsers: new Set(["U_OTHER"]),
	} as BotConfig).open()
	expect(posts).toEqual([])
	expect(await state()).toBeUndefined()
})

test("a welcome Slack refused is sent next time; one that may have arrived isn't repeated", async () => {
	const laddu = bot()
	refuse = Object.assign(new Error("no"), { data: { error: "ratelimited" } })
	await laddu.open()
	refuse = undefined
	await laddu.open()
	expect(welcomes()).toHaveLength(1)

	person = { teamId, userId: `${person.userId}X` }
	refuse = new Error("socket hang up")
	await laddu.open()
	refuse = undefined
	await laddu.open()
	expect(welcomes()).toHaveLength(1)
})

test("people who used laddu before this existed aren't greeted, and later newcomers are", async () => {
	const real = paths.dataDir
	const dir = (await Bun.$`mktemp -d`.text()).trim()
	const original = paths.sessions
	paths.dataDir = dir
	paths.sessions = `${dir}/sessions.json`
	try {
		await Bun.write(
			`${dir}/preferences.json`,
			JSON.stringify({ [`${teamId}-UPREF`]: {}, "TOTHER-UX": {} }),
		)
		await Bun.write(
			paths.sessions,
			JSON.stringify({ "C1:1.2:UTALKED": { agent: "codex" } }),
		)
		await markExistingPeople(teamId)
		for (const userId of ["UPREF", "UTALKED"])
			expect(await progress({ teamId, userId })).toMatchObject({
				state: "known",
			})
		const laddu = bot()
		person = { teamId, userId: "UTALKED" }
		await bot().open()
		expect(posts).toEqual([])
		person = { teamId, userId: "UNEW" }
		await bot().open()
		expect(posts).toHaveLength(1)
		// Only the first start does this: someone who talked to laddu since stays new until welcomed.
		await Bun.write(
			paths.sessions,
			JSON.stringify({ "C1:1.2:ULATER": { agent: "codex" } }),
		)
		await markExistingPeople(teamId)
		expect(await progress({ teamId, userId: "ULATER" })).toBeUndefined()
		void laddu
	} finally {
		paths.dataDir = real
		paths.sessions = original
		await Bun.$`rm -rf ${dir}`.quiet()
	}
})

// ── The first job ─────────────────────────────────────────────────────────────────────────────

test("picking a job gives a first result in the thread, then sets up the repeating part", async () => {
	const laddu = bot()
	await laddu.open()
	// Two clicks at once count as one.
	await Promise.all([
		laddu.click("first_job_pick", "morning"),
		laddu.click("first_job_pick", "week"),
	])
	await until(isDone)
	expect(turns).toHaveLength(1)
	const root = welcomes()[0]!
	expect(turns[0]!.slack).toMatchObject({
		channel: root.channel,
		threadTs: root.ts,
		timezone: "Europe/Madrid",
	})
	expect(turns[0]!.input).toContain("Morning catch-up")
	expect(turns[0]!.input).toContain("Only look things up")
	const result = posts.findIndex(post =>
		JSON.stringify(post).includes("Here's what needs you."),
	)
	const confirmed = posts.findIndex(({ text }) =>
		text?.includes("Morning catch-up is on"),
	)
	expect(result).toBeGreaterThan(0)
	expect(confirmed).toBeGreaterThan(result)
	expect(posts[confirmed]).toMatchObject({ thread_ts: root.ts })
	expect(await jobs()).toMatchObject([
		{
			name: "Morning catch-up",
			cron: "0 9 * * 1-5",
			timezone: "Europe/Madrid",
			post: "dm",
			channel: root.channel,
			threadTs: root.ts,
		},
	])
	// The choices are gone from the welcome, and an old click does nothing.
	expect(buttons(updates.at(-1)!)).toEqual([])
	await laddu.click("first_job_pick", "week")
	await laddu.click("first_job_retry")
	await laddu.open()
	expect(turns).toHaveLength(1)
	expect(await jobs()).toHaveLength(1)
	expect(welcomes()).toHaveLength(1)

	const off = buttons(posts[confirmed]!)[0]!
	expect(off.text.text).toBe("Turn it off")
	await laddu.click("first_job_off", off.value)
	expect(await jobs()).toEqual([])
})

test("watching mentions turns their inbox on after the first look", async () => {
	const laddu = bot()
	await laddu.open()
	await laddu.click("first_job_pick", "mentions")
	await until(isDone)
	expect(turns[0]!.input).toContain(`<@${person.userId}>`)
	expect(await jobs()).toMatchObject([
		{ name: "Inbox check", post: "dm", proactive: { kind: "inbox" } },
	])
})

test("a topic is asked for first, and used now and every week", async () => {
	const laddu = bot()
	await laddu.open()
	await laddu.click("first_job_pick", "topic")
	expect(views).toHaveLength(1)
	expect(await state()).toBe("welcomed")
	expect(await laddu.submit("first_job_topic", "  ")).toMatchObject({
		response_action: "errors",
	})
	await laddu.submit("first_job_topic", "Electric vans")
	await until(isDone)
	expect(turns[0]!.input).toContain("Electric vans")
	expect((await jobs())[0]).toMatchObject({
		name: "Follow a topic: Electric vans",
		cron: "0 9 * * 1",
		task: expect.stringContaining("Electric vans"),
	})
})

test("only the one account the job needs is asked for, and connecting it starts the job", async () => {
	const given = { ...config, slackSignIn: settings } as BotConfig
	const laddu = bot(given)
	await laddu.open()
	await laddu.click("first_job_pick", "morning")
	expect(turns).toHaveLength(0)
	expect(await jobs()).toEqual([])
	const asked = posts.slice(1)
	expect(asked).toHaveLength(1)
	expect(asked[0]!.text).toContain("Connect your Slack account")
	expect(asked[0]!.thread_ts).toBe(welcomes()[0]!.ts)

	const state = new URL(
		/https:\/\/slack\.com\/oauth\S+/.exec(asked[0]!.text!)![0],
	).searchParams.get("state")
	const slackAnswers = spyOn(globalThis, "fetch").mockResolvedValue(
		Response.json({
			ok: true,
			team: { id: teamId },
			authed_user: { id: person.userId, access_token: "x", scope: "" },
		}),
	)
	spies.push(slackAnswers)
	const page = await slackSignIn.oauthCallback(
		new Request(`${settings.redirectUrl}?state=${state}&code=1`),
		settings,
		client,
	)
	expect(page.status).toBe(200)
	await until(isDone)
	expect(turns).toHaveLength(1)
	expect(await jobs()).toHaveLength(1)
})

test("a sign-in that can't start says so, and they can try again", async () => {
	spies.push(spyOn(microsoft, "available").mockReturnValue(true))
	const connect = spyOn(microsoft, "connect").mockRejectedValue(
		new Error("Microsoft is down"),
	)
	spies.push(connect)
	const connected = spyOn(microsoft, "account").mockResolvedValue(null)
	spies.push(connected)
	const laddu = bot({ ...config, microsoft: {} } as BotConfig)
	await laddu.open()
	await laddu.click("first_job_pick", "meetings")
	expect(JSON.stringify(updates.at(-1))).toContain("couldn't start")
	// Connected some other way since, long after the link or a restart.
	connected.mockResolvedValue({
		name: "Ana",
		email: "ana@example.com",
	} as never)
	await laddu.click("first_job_retry")
	await until(isDone)
	expect((await jobs())[0]).toMatchObject({ cron: "30 8 * * 1-5" })
})

test("without an AI plan yet, the job waits for that sign-in and carries on by itself", async () => {
	answer = () => {
		if (turns.length === 1) throw new NotSignedInError("codex")
		return "Here's what needs you."
	}
	const laddu = bot()
	await laddu.open()
	await laddu.click("first_job_pick", "week")
	await until(() =>
		posts.some(({ text }) => text?.includes("Connect an AI account")),
	)
	await until(() => JSON.stringify(updates.at(-1)).includes("No result yet"))
	expect(await state()).toBe("picked")
	expect(await jobs()).toEqual([])

	spies.push(spyOn(agents.AGENTS.claude, "listModels").mockResolvedValue([]))
	expect(resumeAfterSignIn(person, "claude")).toBe(true)
	await until(isDone)
	expect(turns).toHaveLength(2)
	expect(turns[1]!.config.agent).toBe("claude")
	expect(await jobs()).toHaveLength(1)
	await setPreferences(person, { agent: undefined })
})

test("a failed first try sets nothing up, and Try again finishes it, even after a restart", async () => {
	answer = () => {
		throw new Error("The model broke")
	}
	const laddu = bot()
	await laddu.open()
	await laddu.click("first_job_pick", "week")
	await until(() => JSON.stringify(updates.at(-1)).includes("No result yet"))
	expect(await jobs()).toEqual([])
	expect(buttons(updates.at(-1)!).map(({ action_id }) => action_id)).toEqual([
		"first_job_retry",
		"first_job_back",
	])
	answer = () => "Here's your draft."
	await bot().click("first_job_retry")
	await until(isDone)
	expect(await jobs()).toHaveLength(1)
})

test("changing their mind while it runs: the first pick's late result sets nothing up", async () => {
	let finish!: (text: string) => void
	answer = () => new Promise(resolve => (finish = resolve))
	const laddu = bot()
	await laddu.open()
	await laddu.click("first_job_pick", "week")
	await until(() => turns.length === 1)
	// Pressing Try again meanwhile doesn't start a second one.
	await laddu.click("first_job_retry")
	await laddu.click("first_job_back")
	expect(buttons(updates.at(-1)!).map(({ value }) => value)).toContain(
		"mentions",
	)
	// They pick again before the first is through: it waits its turn, and only it counts.
	const first = finish
	answer = () => "Here's what needs you."
	await laddu.click("first_job_pick", "mentions")
	first("Late draft")
	await until(() =>
		posts.some(post => JSON.stringify(post).includes("Late draft")),
	)
	await until(isDone)
	expect(turns).toHaveLength(2)
	expect(await jobs()).toMatchObject([{ proactive: { kind: "inbox" } }])
})
