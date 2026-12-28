/**
 * Background work under one control (#28), end to end: the real scheduler, runners, stores, Home tab
 * handlers and web API, with Slack and the agent (runTurn) standing in.
 */
import {
	afterEach,
	beforeEach,
	expect,
	mock,
	setSystemTime,
	spyOn,
	test,
} from "bun:test"
import type { App } from "@slack/bolt"
import * as agents from "../agent/agents"
import * as containers from "../agent/containers"
import * as desktop from "../agent/desktop"
import {
	ClaudeLimitError,
	clearUsagePause,
	pauseForUsageLimit,
	classify,
} from "../agent/errors"
import * as learning from "../agent/learning"
import type { TurnOptions } from "../agent/turn"
import type { BotConfig } from "../config"
import { waiting } from "../inbox"
import { backgroundOff, controls, setQuiet } from "../proactive"
import {
	addJob,
	askRun,
	editJob,
	listJobs,
	nextRun,
	removeJob,
	snoozeEnd,
	startScheduler,
	teamJobs,
	type Job,
} from "../scheduler"
import { automationsApi } from "../web/automations"
import { SlackAutomations } from "./automations"
import { registerHandlers, scheduledRunner } from "./handlers"
import { linkedMessage, noReplyCondition } from "./no-reply"
import {
	collectMessage,
	jobOff,
	proactiveRunner,
	startWatch,
	switchBackground,
	turnOnInbox,
} from "./proactive"
import { cronAt, READY_MADE, setUpReady, timeAndDays } from "./ready-made"
import {
	manageJob,
	runnerCheck,
	shareJob,
	sharedScheduleRunner,
} from "./shared-schedules"
import * as slackSignIn from "./user-tokens"

// A Monday.
const START = new Date("2026-12-28T10:07:20Z")
const config = {
	agent: "codex",
	allowedUsers: "*",
	proactiveDailyRuns: 48,
	slackSignIn: null,
	microsoft: null,
	desktopViewer: { publicUrl: "" },
} as unknown as BotConfig
const place = { channel: "C0LAUNCH", threadTs: "1798452000.000100" }
const link = "https://acme.slack.com/archives/C0LAUNCH/p1798452000000100"

let teamId = ""
let person = { teamId, userId: "U0ANA" }
let bo = { teamId, userId: "U0BO" }
let members: string[] = []
/** What Slack has in the thread, and in the conversation outside it. */
let thread: Record<string, unknown>[] = []
let history: Record<string, unknown>[] = []
/** Slack's answer to laddu's own reads: an error code, or fine. */
let refusal = ""
/** Their own Slack connection was ended. */
let revoked = false
let info: Record<string, unknown> = {}
const reads: Record<string, unknown>[] = []
const posts: { channel: string; thread_ts?: string; said: string }[] = []
const updates: string[] = []
const views: { kind: string; view: Record<string, any> }[] = []
const slackError = (error: string) =>
	Object.assign(new Error(error), { data: { error } })
const read =
	(from: () => Record<string, unknown>[]) =>
	async (args: Record<string, unknown>) => {
		reads.push(args)
		if (refusal && !args.token) throw slackError(refusal)
		if (revoked) throw slackError("token_revoked")
		// Two pages, so paging is exercised too.
		const messages = from()
		return args.cursor
			? { messages: messages.slice(1) }
			: {
					messages: messages.slice(0, 1),
					response_metadata: { next_cursor: "more" },
				}
	}
const showView =
	(kind: string) => async (args: { view: Record<string, any> }) => {
		views.push({ kind, view: args.view })
		return { view: { id: "V1" } }
	}
const client = {
	chat: {
		postMessage: mock(async (args: Record<string, any>) => {
			posts.push({
				channel: args.channel,
				thread_ts: args.thread_ts,
				said: `${args.markdown_text ?? args.text ?? ""} ${JSON.stringify(args.blocks ?? "")}`,
			})
			return { ok: true, ts: "1798460000.000100", channel: args.channel }
		}),
		update: async (args: Record<string, any>) => {
			updates.push(JSON.stringify(args))
			return {}
		},
	},
	conversations: {
		open: async () => ({ channel: { id: "D_ANA" } }),
		info: async (args: Record<string, unknown>) => {
			if (refusal && !args.token) throw slackError(refusal)
			return {
				channel: {
					id: args.channel,
					name: "launch",
					is_member: true,
					...info,
				},
			}
		},
		members: async () => ({ members }),
		replies: read(() => thread),
		history: read(() => history),
	},
	dnd: { info: async () => ({}) },
	views: {
		open: showView("open"),
		update: showView("update"),
		publish: showView("publish"),
	},
	users: {
		info: async ({ user }: { user: string }) => ({
			user: {
				real_name: user === "U0BO" ? "Bo" : "Ana",
				tz: "UTC",
				is_bot: user === "U0APP",
			},
		}),
		list: async () => ({ members: [] }),
	},
} as unknown as App["client"]

let answer: (options: TurnOptions) => Promise<string> | string
const turns: TurnOptions[] = []
const spies: { mockRestore(): void }[] = []
let scheduler: ReturnType<typeof startScheduler>
let automations: SlackAutomations

/** The bot as index.ts starts it. */
function boot() {
	scheduler?.stop()
	const scheduled = scheduledRunner(client, config, { sleep: async () => {} })
	const shared = sharedScheduleRunner(
		client,
		scheduled,
		runnerCheck(client, config),
	)
	const run = proactiveRunner(client, config, {
		turn: scheduled.run,
		others: shared.run,
		allowed: () => true,
	})
	scheduler = startScheduler({
		...shared,
		// Other tests' jobs are in the same file.
		run: async (job, asked) =>
			job.teamId === teamId ? run(job, asked) : "held",
		off: jobOff,
	})
}
/** Moves the clock and lets everything that's due run to its end. */
async function pass(minutes: number) {
	setSystemTime(new Date(Date.now() + minutes * 60_000))
	await scheduler.tick()
	await scheduler.settled()
}
const HOUR = 60
const DAY = 24 * HOUR

beforeEach(() => {
	setSystemTime(START)
	teamId = `T${crypto.randomUUID().slice(0, 8).toUpperCase()}`
	person = { teamId, userId: "U0ANA" }
	bo = { teamId, userId: "U0BO" }
	members = ["U0ANA", "U0BO"]
	thread = [
		{ ts: "1798452000.000100", user: "U0ANA", text: "Can you sign off?" },
	]
	history = []
	refusal = ""
	revoked = false
	info = {}
	for (const list of [reads, posts, updates, views, turns]) list.length = 0
	answer = () => "Here you go."
	automations = new SlackAutomations(client, "U_LADDU", {
		file: `${Bun.env.DATA_DIR}/rules-${teamId}.json`,
		task: async () => "done",
	})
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
		// The Home tab builds its other tabs in the background; those read from people's containers.
		spyOn(containers, "ensureContainer").mockRejectedValue(
			new Error("Tests never start containers"),
		),
		spyOn(desktop, "computerUrl").mockReturnValue(null as never),
		spyOn(console, "log").mockImplementation(() => {}),
		spyOn(console, "info").mockImplementation(() => {}),
		spyOn(console, "warn").mockImplementation(() => {}),
		spyOn(console, "error").mockImplementation(() => {}),
	)
	boot()
})
afterEach(async () => {
	scheduler.stop()
	for (const job of await teamJobs(teamId))
		await removeJob(teamId, job.userId, job.id)
	setSystemTime()
	clearUsagePause(person)
	for (const spy of spies.splice(0)) spy.mockRestore()
})

async function task(extra: Partial<Job> = {}) {
	const job = await addJob({
		...person,
		...place,
		name: "Stand-up",
		task: "Remind me about stand-up",
		...(extra.at ? {} : { cron: "17 * * * *" }),
		timezone: "UTC",
		post: "thread",
		...extra,
	})
	if (typeof job === "string") throw new Error(job)
	return job
}
const at = (minutes: number) =>
	new Date(START.getTime() + minutes * 60_000).toISOString()
const stored = async (id: string) =>
	(await teamJobs(teamId)).find(job => job.id === id)
const log = async () =>
	((await controls(person)).log ?? []).map(({ what }) => what)
async function watch() {
	const started = await startWatch(config, person, place, {
		task: "Tell me when it's live.",
		name: "Deploy",
		timezone: "UTC",
		watch: { every: "10m", for: "1d" },
	})
	if (typeof started === "string") throw new Error(started)
	return started.job
}

// ── Everything off ────────────────────────────────────────────────────────────────────────────

test("pausing everything holds tasks, watches and the inbox until it's turned back on", async () => {
	await task({ cron: "* * * * *" })
	const deploy = await watch()
	await turnOnInbox(client, config, person, place, "UTC", { every: "10m" })
	await switchBackground(person, "paused")
	for (let i = 0; i < 6; i++) await pass(10)
	expect(turns).toHaveLength(0)
	expect(posts).toHaveLength(0)
	expect((await stored(deploy.id))!.proactive).toMatchObject({ checks: 0 })

	// It's still off after a restart.
	boot()
	await pass(10)
	expect(turns).toHaveLength(0)
	await switchBackground(person, null)
	answer = () => "[SILENT]"
	await pass(10)
	expect(turns).toHaveLength(2)
})

test("a snooze of everything ends by itself, and mentions wait for it", async () => {
	await turnOnInbox(client, config, person, place, "UTC", { every: "10m" })
	await task({ cron: "*/10 * * * *" })
	await switchBackground(person, new Date(Date.now() + HOUR * 60_000))
	await collectMessage(
		client,
		teamId,
		{
			type: "message",
			channel: "C0LAUNCH",
			user: "U0BO",
			ts: "1798452900.000100",
			text: "<@U0ANA> can you look?",
		},
		() => true,
	)
	await pass(33)
	expect(turns).toHaveLength(0)
	expect(await waiting(person)).toHaveLength(1)
	await pass(30)
	expect(await backgroundOff(person)).toBeNull()
	answer = () => "[SILENT]"
	await pass(7)
	expect(turns).toHaveLength(2)
	expect(await waiting(person)).toEqual([])
})

test("a reminder that came due while everything was paused comes once, later, and isn't called missed", async () => {
	const job = await task({ at: at(30), cron: undefined })
	await switchBackground(person, "paused")
	await pass(31)
	// Long past the point where one the bot slept through is reported instead.
	await pass(3 * DAY)
	expect(posts).toHaveLength(0)
	expect(await stored(job.id)).toBeDefined()
	await switchBackground(person, null)
	await pass(1)
	expect(turns).toHaveLength(1)
	expect(posts).toHaveLength(1)
	expect(posts[0]!.said).not.toContain("offline")
	expect(await stored(job.id)).toBeUndefined()
	await pass(1)
	expect(turns).toHaveLength(1)
})

test("one person's switch leaves other people's work alone", async () => {
	await task({ userId: "U0BO" })
	await switchBackground(person, "paused")
	await pass(10)
	expect(turns).toHaveLength(1)
})

test("a shared task moves off someone who paused everything, but not for a snooze", async () => {
	const job = await task({ post: "channel" })
	await shareJob(client, person, job.id)
	await manageJob(client, bo, job.id, { operation: "backup" })
	await switchBackground(person, new Date(Date.now() + DAY * 60_000))
	await pass(10)
	expect(turns.map(({ user }) => user.userId)).toEqual(["U0ANA"])
	await switchBackground(person, "paused")
	await pass(HOUR)
	expect(turns.map(({ user }) => user.userId)).toEqual(["U0ANA", "U0BO"])
	await expect(
		manageJob(
			client,
			person,
			job.id,
			{ operation: "takeover" },
			runnerCheck(client, config),
		),
	).rejects.toThrow("you are on pause for all background work")
})

test("automations stop with everything else, and skip what happens meanwhile", async () => {
	const rule = (await automations.manage(person, {
		operation: "add",
		name: "Welcome",
		event: "member_joined_channel",
		channel: "C0LAUNCH",
		action: "message",
		text: "Welcome!",
	})) as { id: string }
	const deliveries = async () =>
		(
			(await automations.manage(person, {
				operation: "history",
			})) as unknown[]
		).length
	const join = (id: string) =>
		automations.receive(teamId, id, {
			type: "member_joined_channel",
			user: "U0BO",
			channel: "C0LAUNCH",
		})
	await switchBackground(person, "paused")
	await join("1")
	expect(await deliveries()).toBe(0)
	await switchBackground(person, null)
	await automations.manage(person, {
		operation: "snooze",
		id: rule.id,
		for: "1h",
	})
	await join("2")
	expect(await deliveries()).toBe(0)
	setSystemTime(new Date(Date.now() + 61 * 60_000))
	await join("3")
	expect(await deliveries()).toBe(1)
	// Paused after it happened but before it was dealt with: it isn't delivered.
	await switchBackground(person, "paused")
	await automations.tick()
	expect(
		await automations.manage(person, { operation: "history" }),
	).toMatchObject([{ state: "failed" }])
})

// ── One at a time ─────────────────────────────────────────────────────────────────────────────

test("snoozing one task skips it until then, and resuming ends the snooze", async () => {
	const job = await task()
	await manageJob(client, person, job.id, { operation: "snooze", for: "2h" })
	const snoozed = (await stored(job.id))!
	expect(nextRun(snoozed)!.toISOString()).toBe("2026-12-28T12:17:00.000Z")
	await pass(10)
	await pass(HOUR)
	expect(turns).toHaveLength(0)
	await manageJob(client, person, job.id, { operation: "resume" })
	await pass(HOUR)
	expect(turns).toHaveLength(1)
	await expect(
		manageJob(client, person, job.id, { operation: "snooze", for: "30d" }),
	).rejects.toThrow("14 days at most")
})

test("a snoozed or paused reminder comes when that ends, not never", async () => {
	const snoozed = await task({ at: at(10), cron: undefined })
	const paused = await task({ at: at(10), cron: undefined, name: "Other" })
	await manageJob(client, person, snoozed.id, {
		operation: "snooze",
		for: "1d",
	})
	await manageJob(client, person, paused.id, { operation: "pause" })
	await pass(12 * HOUR)
	expect(posts).toHaveLength(0)
	await manageJob(client, person, paused.id, { operation: "resume" })
	await pass(0)
	expect(turns).toHaveLength(1)
	await pass(12 * HOUR)
	expect(turns).toHaveLength(2)
	expect(await teamJobs(teamId)).toEqual([])
	expect(posts.some(({ said }) => said.includes("Didn't run"))).toBe(false)
})

test("snoozing a watch stops the check that's running", async () => {
	const job = await watch()
	const started = Promise.withResolvers<void>()
	answer = ({ signal }) =>
		new Promise((_, reject) => {
			started.resolve()
			signal!.addEventListener("abort", () => reject(signal!.reason))
		})
	setSystemTime(new Date(Date.now() + 10 * 60_000))
	await scheduler.tick()
	await started.promise
	await manageJob(client, person, job.id, { operation: "snooze", for: "1h" })
	await scheduler.settled()
	expect(turns[0]!.signal!.aborted).toBe(true)
	expect(posts).toHaveLength(0)
	await pass(30)
	expect(turns).toHaveLength(1)
	answer = () => "[SILENT]"
	await pass(30)
	expect(turns).toHaveLength(2)
})

test("until tomorrow is six in the morning where they are", () => {
	const ends = (now: string, timezone: string) =>
		snoozeEnd("tomorrow", timezone, new Date(now))!.toISOString()
	expect(ends("2026-12-28T10:00:00Z", "UTC")).toBe("2026-12-29T06:00:00.000Z")
	// Already the 29th in Kolkata.
	expect(ends("2026-12-28T23:30:00Z", "Asia/Kolkata")).toBe(
		"2026-12-30T00:30:00.000Z",
	)
	// Just after midnight it's still tonight.
	expect(ends("2026-12-28T01:00:00Z", "UTC")).toBe("2026-12-28T06:00:00.000Z")
	for (const wrong of ["", "soon", "0m", "15d", "-1h"])
		expect(snoozeEnd(wrong, "UTC")).toBeNull()
})

// ── Run now ───────────────────────────────────────────────────────────────────────────────────

test("Run now does a task once and keeps its times, however often it's pressed", async () => {
	const job = await task()
	await Promise.all([askRun(job.id), askRun(job.id)])
	await pass(0)
	expect(turns).toHaveLength(1)
	await pass(10)
	expect(turns).toHaveLength(2)

	const started = Promise.withResolvers<void>()
	const finish = Promise.withResolvers<string>()
	answer = () => {
		started.resolve()
		return finish.promise
	}
	await askRun(job.id)
	await started.promise
	expect(
		await manageJob(client, person, job.id, { operation: "run" }),
	).toContain("running already")
	finish.resolve("Done.")
	await scheduler.settled()
	await pass(1)
	expect(turns).toHaveLength(3)
})

test("Run now on a reminder does it instead of later; if that fails it still comes", async () => {
	const job = await task({ at: at(2 * DAY), cron: undefined })
	answer = () => {
		throw new Error("Something broke")
	}
	await manageJob(client, person, job.id, { operation: "run" })
	await pass(0)
	expect(posts).toHaveLength(1)
	expect(posts[0]!.said).toContain("failed")
	expect(await stored(job.id)).toMatchObject({ at: at(2 * DAY) })
	expect((await stored(job.id))!.lastRun).toBeUndefined()

	answer = () => "Call the bank."
	await manageJob(client, person, job.id, { operation: "run" })
	await pass(0)
	expect(posts.at(-1)!.said).toContain("Call the bank.")
	expect(await stored(job.id)).toBeUndefined()
	await pass(2 * DAY)
	expect(turns).toHaveLength(2)
})

test("Run now works on something paused, in quiet hours too, but not past a usage limit", async () => {
	const job = await watch()
	await manageJob(client, person, job.id, { operation: "pause" })
	await switchBackground(person, "paused")
	await setQuiet(person, { from: "00:00", to: "23:59" })
	answer = () => "[SILENT]"
	await askRun(job.id)
	await pass(0)
	expect(turns).toHaveLength(1)
	expect(await stored(job.id)).toMatchObject({
		paused: true,
		proactive: { checks: 1 },
	})

	const ordinary = await task()
	pauseForUsageLimit(
		person,
		classify(new ClaudeLimitError("You've hit your usage limit")),
		"codex",
	)
	await askRun(job.id)
	await askRun(ordinary.id)
	await pass(0)
	expect(turns).toHaveLength(1)
	expect(
		posts.filter(({ said }) => said.includes("Couldn't run")),
	).toHaveLength(2)
})

test("Run now on an empty inbox says so, and on a shared task is for who runs or edits it", async () => {
	const inbox = await turnOnInbox(client, config, person, place, "UTC")
	expect(
		await manageJob(client, person, inbox.id, { operation: "run" }),
	).toContain("Nothing has come in")
	const job = await task({ post: "channel" })
	await shareJob(client, person, job.id)
	await expect(
		manageJob(client, bo, job.id, { operation: "run" }),
	).rejects.toThrow("only they, its owner")
	await manageJob(client, person, job.id, { operation: "run" })
	await pass(0)
	expect(turns).toHaveLength(1)
})

// ── Only if nobody replied ────────────────────────────────────────────────────────────────────

const followUp = (extra: Partial<Job["unless"]> = {}, job: Partial<Job> = {}) =>
	task({
		at: at(3 * DAY),
		cron: undefined,
		unless: { channel: "C0LAUNCH", since: "1798452000.000100", ...extra },
		...job,
	})
const reply = (user: string, more: Record<string, unknown> = {}) => ({
	ts: "1798460000.000200",
	user,
	text: "Done!",
	...more,
})

test("a follow-up someone already answered ends without asking any agent", async () => {
	const job = await followUp()
	thread.push(reply("U0BO"))
	await pass(3 * DAY)
	expect(turns).toHaveLength(0)
	expect(posts).toHaveLength(0)
	expect(await stored(job.id)).toBeUndefined()
	expect(await log()).toEqual(["Not needed: Bo replied"])
})

test("a follow-up nobody answered goes ahead, once", async () => {
	await followUp()
	// Their own nudge, an app's message, someone joining, and one from before don't count.
	thread.push(
		reply("U0ANA"),
		reply("U0APP", { bot_id: "B1" }),
		reply("U0BO", { subtype: "channel_join" }),
		reply("U0BO", { ts: "1798451999.000100" }),
	)
	await pass(3 * DAY)
	expect(turns).toHaveLength(1)
	expect(turns[0]!.input).toContain("Remind me about stand-up")
	expect(turns[0]!.input).toContain("nobody has")
	expect(posts).toHaveLength(1)
	await pass(1)
	expect(turns).toHaveLength(1)
})

test.each([
	["someone writing through their own app", {}, { bot_id: "B1" }, 0],
	["the person it waits for", { from: "U0BO" }, {}, 0],
	["someone other than the person it waits for", { from: "U0CY" }, {}, 1],
])("a reply from %s", async (_, condition, message, asked) => {
	await followUp(condition)
	thread.push(reply("U0BO", message))
	await pass(3 * DAY)
	expect(turns).toHaveLength(asked)
})

test("in a direct conversation an answer outside the thread counts", async () => {
	info = { is_mpim: true }
	await followUp()
	history = [reply("U0ANA"), reply("U0BO")]
	await pass(3 * DAY)
	expect(turns).toHaveLength(0)
	// In a channel, other talk isn't an answer.
	info = {}
	setSystemTime(START)
	await followUp()
	await pass(3 * DAY)
	expect(turns).toHaveLength(1)
})

test("where laddu isn't in the conversation it's checked with their own Slack account", async () => {
	spies.push(spyOn(slackSignIn, "userToken").mockResolvedValue("xoxp-ana"))
	refusal = "channel_not_found"
	await followUp()
	thread.push(reply("U0BO"))
	await pass(3 * DAY)
	expect(turns).toHaveLength(0)
	expect(reads.at(-1)).toMatchObject({ token: "xoxp-ana" })

	// Their connection ended since: reminded, instead of trying a token that will never work.
	setSystemTime(START)
	const forget = spyOn(slackSignIn, "forget").mockResolvedValue()
	spies.push(forget)
	await followUp()
	revoked = true
	await pass(3 * DAY)
	expect(forget).toHaveBeenCalledTimes(1)
	expect(turns).toHaveLength(1)
})

test("if Slack doesn't answer it's tried again; if it can't be read they're reminded anyway", async () => {
	const job = await followUp()
	refusal = "internal_error"
	await pass(3 * DAY)
	expect(turns).toHaveLength(0)
	expect(posts).toHaveLength(0)
	expect(await stored(job.id)).toMatchObject({ failures: 1 })
	refusal = ""
	thread.push(reply("U0BO"))
	await pass(5)
	expect(turns).toHaveLength(0)
	expect(await stored(job.id)).toBeUndefined()

	setSystemTime(START)
	await followUp()
	// They've left the channel.
	members = ["U0BO"]
	await pass(3 * DAY)
	expect(turns).toHaveLength(1)
	expect(turns[0]!.input).toContain("couldn't be checked")
})

test("a repeating nudge stops for good once someone answers", async () => {
	const job = await followUp({}, { at: undefined, cron: "0 9 * * *" })
	await pass(DAY)
	setSystemTime(new Date("2026-12-29T09:00:10Z"))
	await pass(0)
	expect(turns).toHaveLength(1)
	thread.push(reply("U0BO"))
	setSystemTime(new Date("2026-12-30T09:00:10Z"))
	await pass(0)
	expect(turns).toHaveLength(1)
	expect(await stored(job.id)).toBeUndefined()
})

test("a condition that can't work is refused when it's set up", async () => {
	const ask = (input: object, where = place) =>
		noReplyCondition(client, person, where, input)
	expect(await ask({ message: link, from: "<@U0BO>" })).toEqual({
		channel: "C0LAUNCH",
		since: "1798452000.000100",
		from: "U0BO",
	})
	// This thread, from now on.
	const here = await ask({ message: "" })
	expect(here).toMatchObject({
		channel: "C0LAUNCH",
		threadTs: place.threadTs,
	})
	expect(Number(here.since)).toBeCloseTo(START.getTime() / 1000, 0)

	await expect(ask({ message: "the one above" })).rejects.toThrow("link")
	await expect(ask({ message: link, from: "Bo" })).rejects.toThrow("user ID")
	await expect(
		ask({ message: "" }, { channel: "D_ANA", threadTs: "1.2" }),
	).rejects.toThrow("Nobody else can reply")
	thread.push(reply("U0BO"))
	await expect(ask({ message: link })).rejects.toThrow("already replied")
	refusal = "channel_not_found"
	await expect(ask({ message: link })).rejects.toThrow("Can't read")
	const job = await followUp()
	await expect(shareJob(client, person, job.id)).rejects.toThrow("personal")
})

test("message links are read as Slack writes them", () => {
	const root = { channel: "C0LAUNCH", since: "1798452000.000100" }
	expect(linkedMessage(link)).toEqual(root)
	expect(
		linkedMessage(
			"<https://acme.enterprise.slack.com/archives/D01/p1798452009000200?thread_ts=1798452000.000100&amp;cid=D01|a message>",
		),
	).toEqual({
		channel: "D01",
		since: "1798452009.000200",
		threadTs: "1798452000.000100",
	})
	for (const wrong of [
		"https://evil.example/archives/C1/p1798452000000100",
		"https://acme.slack.com/archives/C1",
		"nope",
	])
		expect(linkedMessage(wrong)).toBeNull()
})

// ── Ready-made jobs ───────────────────────────────────────────────────────────────────────────

const form = (kind: string, more = {}) => ({
	time: READY_MADE[kind]!.time,
	days: READY_MADE[kind]!.days,
	task: READY_MADE[kind]!.task,
	...more,
})

test("a ready-made job is an ordinary task that answers only them, first right away", async () => {
	const { job, text } = await setUpReady(
		client,
		config,
		person,
		"morning",
		form("morning", { runNow: true }),
	)
	expect(text).toContain("on its way")
	expect(job).toMatchObject({
		cron: "30 8 * * 1-5",
		post: "dm",
		channel: "U0ANA",
	})
	await pass(0)
	expect(turns).toHaveLength(1)
	expect(posts.at(-1)).toMatchObject({ channel: "D_ANA" })
	setSystemTime(new Date("2026-12-29T08:30:05Z"))
	await pass(0)
	expect(turns).toHaveLength(2)
	// Saving the form twice doesn't make two, nor post about a second.
	const before = posts.length
	await expect(
		setUpReady(client, config, person, "morning", form("morning")),
	).rejects.toThrow("already set up")
	expect(posts).toHaveLength(before)
	expect(await listJobs(teamId, person.userId)).toHaveLength(1)
})

test("the same form saved twice at once sets it up once, and says so", async () => {
	const twice = await Promise.allSettled(
		["morning", "morning"].map(kind =>
			setUpReady(client, config, person, kind, form(kind)),
		),
	)
	expect(twice.map(({ status }) => status).sort()).toEqual([
		"fulfilled",
		"rejected",
	])
	expect(await listJobs(teamId, person.userId)).toHaveLength(1)
	expect(updates.join()).toContain("wasn't set up")
})

test("each project gets its own weekly update, and what's missing is asked for", async () => {
	const setUp = (more: object) =>
		setUpReady(client, config, person, "update", form("update", more))
	const { job } = await setUp({ project: "Billing, #billing" })
	expect(job.name).toBe("Weekly project update: Billing, #billing")
	expect(job.task).toEndWith("Project: Billing, #billing")
	await setUp({ project: "Search" })
	await expect(setUp({ project: "Search" })).rejects.toThrow("already")
	await expect(setUp({})).rejects.toThrow("which project")
	await expect(setUp({ project: "X", time: "25:00" })).rejects.toThrow("time")
	await expect(setUp({ project: "X", days: "9" })).rejects.toThrow("days")
	// Meeting prep needs Microsoft, which this bot doesn't have.
	await expect(
		setUpReady(client, config, person, "meetings", form("meetings")),
	).rejects.toThrow("available")
	await expect(
		setUpReady(client, config, person, "toString", form("morning")),
	).rejects.toThrow("available")
	expect(await listJobs(teamId, person.userId)).toHaveLength(2)
})

test("missing the account it needs, it sends the sign-in instead of a run that can't work", async () => {
	const connect = spyOn(slackSignIn, "connect").mockResolvedValue("")
	spies.push(connect)
	const { text } = await setUpReady(
		client,
		{ ...config, slackSignIn: {} } as BotConfig,
		person,
		"unanswered",
		form("unanswered", { runNow: true }),
	)
	expect(text).toContain("sign-in link")
	expect(connect).toHaveBeenCalledTimes(1)
	await pass(0)
	expect(turns).toHaveLength(0)
	expect(await listJobs(teamId, person.userId)).toHaveLength(1)
})

test("times and days go to cron and back", () => {
	for (const [time, days] of [
		["08:05", "1-5"],
		["23:59", "*"],
		["00:00", "0"],
	])
		expect(timeAndDays(cronAt(time, days))).toEqual({
			time: time!,
			days: days!,
		})
	for (const cron of ["*/5 * * * *", "0 9 1 * *", "0 9 * * 1,3", undefined])
		expect(timeAndDays(cron)).toBeNull()
})

// ── The Home tab and the web app ──────────────────────────────────────────────────────────────

function home() {
	const actions: [string | RegExp, (args: unknown) => Promise<void>][] = []
	const forms = new Map<string, (args: unknown) => Promise<void>>()
	const none = () => {}
	registerHandlers(
		{
			client,
			event: none,
			message: none,
			command: none,
			shortcut: none,
			action: (id: string, handler: (args: unknown) => Promise<void>) =>
				actions.push([id, handler]),
			view: (id: string, handler: (args: unknown) => Promise<void>) =>
				forms.set(id, handler),
		} as unknown as App,
		config,
		"U_LADDU",
		{
			automations,
			forms: { register: none },
		} as unknown as Parameters<typeof registerHandlers>[3],
	)
	const who = { user: { id: person.userId }, team: { id: teamId } }
	return {
		click: async (id: string, value: string, type = "home") => {
			const found = actions.filter(([action]) =>
				typeof action === "string" ? action === id : action.test(id),
			)
			expect(found).toHaveLength(1)
			await found[0]![1]({
				ack: async () => {},
				body: {
					type: "block_actions",
					...who,
					trigger_id: "t",
					view: { id: "V1", type },
				},
				action: { value },
				client,
			})
		},
		save: async (view: Record<string, any>, values: object) => {
			let answered: unknown
			await forms.get(view.callback_id)!({
				ack: async (response: unknown) => void (answered = response),
				body: who,
				view: {
					private_metadata: view.private_metadata,
					state: {
						values: Object.fromEntries(
							Object.entries(values).map(([block, value]) => [
								block,
								{ value },
							]),
						),
					},
				},
				client,
			})
			return answered
		},
		page: () =>
			JSON.stringify(
				views.filter(({ kind }) => kind === "publish").at(-1)?.view,
			),
	}
}
const opened = () => views.filter(({ kind }) => kind === "open").at(-1)!.view

test("the Home tab pauses, snoozes and turns everything back on in one press", async () => {
	const { click, page } = home()
	const job = await task()
	await click("home_background_pause", "pause")
	expect(await backgroundOff(person)).toBe("paused")
	expect(page()).toContain("Everything is paused")
	await pass(10)
	expect(turns).toHaveLength(0)
	await click("home_background_tomorrow", "tomorrow")
	expect(await backgroundOff(person)).toEqual(
		new Date("2026-12-29T06:00:00Z"),
	)
	await click("home_background_resume", "resume")
	expect(await backgroundOff(person)).toBeNull()
	expect(page()).toContain("Pause everything")

	await click("home_job", `run|${job.id}`)
	expect(page()).toContain("Running “Stand-up” now")
	await pass(0)
	expect(turns).toHaveLength(1)
	await click("home_job", `hour|${job.id}`)
	expect(page()).toContain("Snoozed until")
	expect((await stored(job.id))!.snoozedUntil).toBeDefined()
	await click("home_job", `resume|${job.id}`)
	expect((await stored(job.id))!.snoozedUntil).toBeUndefined()

	// Slack refuses the whole page over a menu with more than five choices, or a repeated action_id.
	const blocks = views.filter(({ kind }) => kind === "publish").at(-1)!.view
		.blocks as Record<string, any>[]
	expect(blocks.length).toBeLessThanOrEqual(100)
	for (const { accessory, elements } of blocks) {
		if (accessory?.type === "overflow")
			expect(accessory.options.length).toBeLessThanOrEqual(5)
		const ids = (elements ?? [])
			.map((one: { action_id?: string }) => one.action_id)
			.filter(Boolean)
		expect(new Set(ids).size).toBe(ids.length)
	}
})

test("a ready-made job is set up, changed and removed on the Home tab", async () => {
	const { click, save, page } = home()
	await click("home_ready_update", "update")
	const set = {
		project: { value: "Billing" },
		time: { selected_time: "15:30" },
		days: { selected_option: { value: "4" } },
		task: { value: "Draft the update." },
		first: { selected_options: [] },
	}
	expect(
		await save(opened(), { ...set, project: { value: " " } }),
	).toMatchObject({ response_action: "errors" })
	expect(await save(opened(), set)).toBeUndefined()
	const [job] = await listJobs(teamId, person.userId)
	expect(job).toMatchObject({ cron: "30 15 * * 4", post: "dm" })
	expect(page()).toContain("Weekly project update: Billing is on")

	await click("home_job", `edit|${job!.id}`)
	const edit = opened()
	expect(JSON.stringify(edit)).toContain('"initial_time":"15:30"')
	const change = {
		name: { value: "Billing" },
		time: { selected_time: "16:00" },
		days: { selected_option: { value: "4" } },
		task: { value: "Three lines only." },
	}
	await save(edit, change)
	expect(await stored(job!.id)).toMatchObject({
		name: "Billing",
		cron: "0 16 * * 4",
		task: "Three lines only.",
	})
	// The same form again is about an older version now.
	await save(edit, { ...change, task: { value: "Old words." } })
	expect((await stored(job!.id))!.task).toBe("Three lines only.")
	expect(page()).toContain("changed while you were editing")

	// One there can be only one of opens for changing instead.
	await setUpReady(client, config, person, "morning", form("morning"))
	await click("home_ready_morning", "morning")
	expect(opened().callback_id).toBe("home_task_save")

	await click("home_job_remove", job!.id, "modal")
	expect(await stored(job!.id)).toBeUndefined()
	expect(views.some(({ view }) => view.title?.text === "Removed")).toBe(true)
})

test("automations and shared tasks have the same menu", async () => {
	const { click, page } = home()
	await automations.manage(person, {
		operation: "add",
		name: "Welcome",
		event: "member_joined_channel",
		channel: "C0LAUNCH",
		action: "message",
		text: "Welcome!",
	})
	const rule = async () =>
		((await automations.manage(person, { operation: "list" })) as any[])[0]
	const { id } = await rule()
	await click("home_rule", `tomorrow|${id}`)
	expect((await rule()).snoozedUntil).toBe("2026-12-29T06:00:00.000Z")
	await click("home_rule", `pause|${id}`)
	expect(await rule()).toMatchObject({ enabled: false })
	await click("home_rule", `resume|${id}`)
	expect(await rule()).toMatchObject({ enabled: true })

	const job = await task({ post: "channel" })
	await shareJob(client, person, job.id)
	await click("home_shared_more", `hour|job|${job.id}`)
	expect((await stored(job.id))!.snoozedUntil).toBeDefined()
	await click("home_shared_more", `run|job|${job.id}`)
	expect(page()).toContain(
		"Running “Stand-up” now. The answer comes in <#C0LAUNCH>",
	)
	await pass(0)
	expect(turns).toHaveLength(1)
})

test("Slack and the web app show and change the same switch, snoozes and jobs", async () => {
	const call = async (path: string, body?: object) => {
		const url = `/api/automations${path}`
		const response = (await automationsApi(
			new Request(
				`http://laddu${url}`,
				body && { method: "POST", body: JSON.stringify(body) },
			),
			url,
			person,
			{ config, client, automations, isAllowed: () => true } as never,
		))!
		return { status: response.status, body: (await response.json()) as any }
	}
	const { click } = home()
	await click("home_background_hour", "hour")
	expect((await call("/background")).body).toMatchObject({
		on: false,
		until: "2026-12-28T11:07:20.000Z",
	})
	await call("/background", { on: true })
	expect(await backgroundOff(person)).toBeNull()
	await call("/background", { snooze: "tomorrow" })
	expect(await backgroundOff(person)).toEqual(
		new Date("2026-12-29T06:00:00Z"),
	)
	expect((await call("/background", { snooze: "ages" })).status).toBe(400)
	await call("/background", { on: true })

	const made = await call("/ready", {
		kind: "unanswered",
		...form("unanswered"),
		runNow: true,
	})
	expect(made.body.text).toContain("on its way")
	await pass(0)
	expect(turns).toHaveLength(1)
	const [item] = (await call("")).body
	expect(item).toMatchObject({
		name: "Unanswered requests",
		when: "Every weekday at 3:00 PM, in your DMs",
		canRun: true,
		snoozed: null,
	})
	const { ready } = (await call("/background")).body
	expect(
		ready.find(({ kind }: { kind: string }) => kind === "unanswered").id,
	).toBe(item.id)
	// Without Microsoft there's no meeting prep to offer.
	expect(ready).toHaveLength(3)

	await call("/snooze", { ...item, for: "1h" })
	expect((await call("")).body[0].snoozed).toBe("2026-12-28T11:07:20.000Z")
	expect((await call("/run", item)).body.text).toContain("Running")
	await call("/toggle", { ...item, on: true })
	expect((await call("")).body[0].snoozed).toBeNull()

	const follow = await followUp({ from: "U0BO" })
	await editJob(follow.id, job => void (job!.name = "Sign-off"))
	const listed = (await call("")).body.find(
		({ name }: { name: string }) => name === "Sign-off",
	)
	expect(listed.when).toContain("only if")
	expect(listed.when).toContain("replied in #launch")
})
