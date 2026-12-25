/**
 * A new person's first job (#21): one private welcome, "What should I handle for you?" with a few
 * ready-made jobs, the one account the chosen job needs, and a first result right away. Only once
 * that result is in does the repeating part start. Where each person is lives in
 * .data/onboarding.json: whoever is in there has had their welcome (or used laddu before there was
 * one) and never gets another.
 */
import type { App, types } from "@slack/bolt"
import type { BotConfig } from "../config"
import { paths } from "../config"
import { readJson, writeJsonPrivate } from "../files"
import * as microsoft from "../integrations/microsoft"
import { addJob, removeJob, teamJobs, type Job } from "../scheduler"
import type { Person, SlackClient } from "./api"
import type { Trigger } from "./context"
import { userFirstName, userTimezone } from "./context"
import { rememberToolSignIn, type ToolSignInProvider } from "./continuations"
import { turnOnInbox } from "./proactive"
import { noticeMessage, systemName } from "./system"
import * as slackSignIn from "./user-tokens"

type Block = types.KnownBlock

// ── The jobs ──────────────────────────────────────────────────────────────────────────────────

type FirstJob = {
	title: string
	/** What it does, on the welcome. */
	what: string
	button: string
	available: (config: BotConfig) => boolean
	/** The one account it needs, on this bot. */
	needs?: (config: BotConfig) => ToolSignInProvider | null
	/** Asked for before it starts. */
	topic?: string
	/** What to do right now, as the first result. */
	first: (person: Person, topic: string) => string
	/** What carries on after it: a scheduled task, or their inbox check. */
	then:
		| "inbox"
		| { cron: string; when: string; task: (topic: string) => string }
}

const slackAccount = (config: BotConfig) =>
	config.slackSignIn ? ("slack" as const) : null

const CATCH_UP =
	"Look through Slack since the last working day for what needs them: questions and requests to them without an answer, decisions, and deadlines. Give at most five, most urgent first, each with its link and a next step. Leave out what's already settled."
const MEETINGS =
	"Go through their calendar for today, or the next working day if today has no meetings left. For each meeting give the time, who it's with, what it's about, and one thing to prepare or decide, using related emails and files where they help. Keep it short."
const WEEKLY =
	"Draft their update for the week from what they wrote and finished in Slack: done, in progress, blocked, next. Keep it short and ready to paste, with links for the main points."
const brief = (topic: string) =>
	`Find the most important news of the last week about the topic below. Give three to five items, each in a sentence or two with why it matters and a link to the source. Leave out anything you couldn't confirm.\n<topic>\n${topic}\n</topic>`

export const FIRST_JOBS: Record<string, FirstJob> = {
	mentions: {
		title: "Keep an eye on my mentions",
		what: "I look through messages that mention you during the day and DM you only the ones that need you.",
		button: "Watch my mentions",
		available: config => config.proactiveDailyRuns > 0,
		first: ({ userId }) =>
			`Look through the channels you share with them for messages from the last 7 days that mention <@${userId}> or ask them something, and that they haven't answered. Give at most five, most urgent first, each with its link and what the person wants. If there are none, say so in one line and name the channels you checked.`,
		then: "inbox",
	},
	morning: {
		title: "Morning catch-up",
		what: "Every weekday at 9:00: what happened in Slack that needs you, with a next step for each.",
		button: "Catch me up",
		available: () => true,
		needs: slackAccount,
		first: () => CATCH_UP,
		then: {
			cron: "0 9 * * 1-5",
			when: "every weekday at 9:00",
			task: () => CATCH_UP,
		},
	},
	meetings: {
		title: "Meeting prep",
		what: "Every weekday at 8:30: today's meetings, who's in them, and what to have ready.",
		button: "Prepare my meetings",
		available: config => !!config.microsoft,
		needs: () => "microsoft",
		first: () => MEETINGS,
		then: {
			cron: "30 8 * * 1-5",
			when: "every weekday at 8:30",
			task: () => MEETINGS,
		},
	},
	topic: {
		title: "Follow a topic",
		what: "Every Monday at 9:00: a short brief on a market, company or technology you pick.",
		button: "Pick a topic",
		available: () => true,
		topic: "What should I follow?",
		first: (_, topic) => brief(topic),
		then: {
			cron: "0 9 * * 1",
			when: "every Monday at 9:00",
			task: brief,
		},
	},
	week: {
		title: "Friday update",
		what: "Every Friday at 16:00: a draft of your weekly update, ready to edit and send.",
		button: "Draft my update",
		available: () => true,
		needs: slackAccount,
		first: () => WEEKLY,
		then: {
			cron: "0 16 * * 5",
			when: "every Friday at 16:00",
			task: () => WEEKLY,
		},
	},
}
const MAX_SUGGESTIONS = 4
export const suggestions = (config: BotConfig) =>
	Object.entries(FIRST_JOBS)
		.filter(([, job]) => job.available(config))
		.slice(0, MAX_SUGGESTIONS)

// ── Where each person is ──────────────────────────────────────────────────────────────────────

type Progress = {
	/**
	 * known: they used laddu before there was a welcome. welcomed: they have the choices. picked: a
	 * job is chosen but hasn't given its first result. done: it has.
	 */
	state: "known" | "welcomed" | "picked" | "done"
	at: string
	/** The welcome message; the first job happens in its thread. */
	channel?: string
	ts?: string
	job?: string
	topic?: string
	/** The attempt under way, so a late one from before they changed their mind counts for nothing. */
	run?: string
}
type Store = Record<string, Progress>

const file = () => `${paths.dataDir}/onboarding.json`
const personKey = (person: Person) => `${person.teamId}-${person.userId}`
let chain: Promise<unknown> = Promise.resolve()

function change<T>(apply: (all: Store) => T): Promise<T> {
	const next = chain.then(async () => {
		const all = (await readJson<Store>(file())) ?? {}
		const before = JSON.stringify(all)
		const result = apply(all)
		if (JSON.stringify(all) !== before) await writeJsonPrivate(file(), all)
		return result
	})
	chain = next.catch(() => {})
	return next
}

export async function progress(person: Person): Promise<Progress | undefined> {
	await chain
	return ((await readJson<Store>(file())) ?? {})[personKey(person)]
}

/** Moves them on if they're where `from` expects; their new progress, or null when they aren't. */
const advance = (
	person: Person,
	from: (now: Progress) => boolean,
	to: Partial<Progress>,
) =>
	change(all => {
		const now = all[personKey(person)]
		if (!now || !from(now)) return null
		Object.assign(now, to)
		return structuredClone(now)
	})

/**
 * The first start with this feature: everyone who already uses laddu is marked known, so an update
 * doesn't greet people who've had it for months. Does nothing once the file exists.
 */
export async function markExistingPeople(teamId: string): Promise<void> {
	if (await Bun.file(file()).exists()) return
	const known = new Set<string>()
	for (const name of [
		"preferences",
		"review-counts",
		"slack-users",
		"microsoft",
	]) {
		const found = await readJson<Record<string, unknown>>(
			`${paths.dataDir}/${name}.json`,
		)
		for (const key of Object.keys(found ?? {}))
			if (key.startsWith(`${teamId}-`)) known.add(key)
	}
	// Conversations are kept by channel:thread:person.
	for (const key of Object.keys(
		(await readJson<Record<string, unknown>>(paths.sessions)) ?? {},
	))
		known.add(`${teamId}-${key.split(":").at(-1)}`)
	for (const job of await teamJobs(teamId)) known.add(personKey(job))
	const at = new Date().toISOString()
	await writeJsonPrivate(
		file(),
		Object.fromEntries(
			[...known].map(key => [key, { state: "known", at } as Progress]),
		),
	)
}

// ── Messages ──────────────────────────────────────────────────────────────────────────────────

const section = (text: string, accessory?: object) =>
	({
		type: "section",
		text: { type: "mrkdwn", text },
		...(accessory ? { accessory } : {}),
	}) as Block
const button = (
	label: string,
	action: string,
	value: string,
	primary = false,
) => ({
	type: "button",
	action_id: action,
	text: { type: "plain_text", text: label },
	value,
	...(primary ? { style: "primary" } : {}),
})

export function welcomeMessage(config: BotConfig, firstName: string) {
	const text = `Hi${firstName ? ` ${firstName}` : ""}, I'm ${systemName()}. What should I handle for you?`
	return {
		text,
		blocks: [
			section(
				`:wave:  *Hi${firstName ? ` ${firstName}` : ""}, I'm ${systemName()}.*\nI do real work for you in Slack, and I can keep an eye on things without being asked.`,
			),
			section("*What should I handle for you?*"),
			...suggestions(config).map(([id, job]) =>
				section(
					`*${job.title}*\n${job.what}`,
					button(job.button, "first_job_pick", id),
				),
			),
			{
				type: "context",
				elements: [
					{
						type: "mrkdwn",
						text: "You get a first result right away, and can turn it off any time. Or skip this and just message me what you need.",
					},
				],
			},
		] as Block[],
	}
}

/** The welcome once a job is chosen: what's happening, and ways on if it gets stuck. */
function chosenMessage(job: FirstJob, topic: string | undefined, text: string) {
	const title = topic ? `${job.title}: ${topic}` : job.title
	return {
		text: title,
		blocks: [
			section(`*${title}*\n${text}`),
			{
				type: "actions",
				elements: [
					button("Try again", "first_job_retry", "retry"),
					button("Pick something else", "first_job_back", "back"),
				],
			},
		] as Block[],
	}
}

const topicView = (title: string, label: string): types.ModalView => ({
	type: "modal",
	callback_id: "first_job_topic",
	title: { type: "plain_text", text: title },
	submit: { type: "plain_text", text: "Start" },
	close: { type: "plain_text", text: "Cancel" },
	blocks: [
		{
			type: "input",
			block_id: "topic",
			label: { type: "plain_text", text: label },
			element: {
				type: "plain_text_input",
				action_id: "value",
				max_length: 200,
				placeholder: {
					type: "plain_text",
					text: "Electric vans in Europe",
				},
			},
		},
	],
})

// ── The flow ──────────────────────────────────────────────────────────────────────────────────

type Deps = {
	config: BotConfig
	isAllowed: (userId: string) => boolean
	/** Runs a turn to its end (handle in handlers.ts). */
	start: (trigger: Trigger) => Promise<void>
}

/** Each person's attempt running now, so Try again doesn't start a second one next to it. */
const running = new Map<string, string>()

/** Slack said no, so nothing was posted. Without an answer it may have been. */
const slackRefused = (error: unknown) =>
	typeof (error as { data?: { error?: unknown } })?.data?.error === "string"

/** Sends them the welcome, if they've never had it. */
export async function welcome(
	client: SlackClient,
	config: BotConfig,
	person: Person,
): Promise<boolean> {
	if (await progress(person)) return false
	// Claimed before it's sent: opening laddu twice at once, or a crash here, can't send two.
	const claimed = await change(all => {
		if (all[personKey(person)]) return false
		all[personKey(person)] = {
			state: "welcomed",
			at: new Date().toISOString(),
		}
		return true
	})
	if (!claimed) return false
	const firstName = await userFirstName(client, person.userId).catch(() => "")
	try {
		const sent = await client.chat.postMessage({
			channel: person.userId,
			...welcomeMessage(config, firstName),
		})
		await advance(person, () => true, {
			channel: sent.channel,
			ts: sent.ts,
		})
		return true
	} catch (error) {
		console.warn("[onboarding] couldn't send the welcome", error)
		if (slackRefused(error))
			await change(all => void delete all[personKey(person)])
		return false
	}
}

const update = (
	client: SlackClient,
	now: Progress,
	message: { text: string; blocks: Block[] },
) =>
	client.chat
		.update({ channel: now.channel!, ts: now.ts!, ...message })
		.catch(error =>
			console.warn("[onboarding] couldn't update the welcome", error),
		)

async function connected(person: Person, provider: ToolSignInProvider) {
	return provider === "slack"
		? !!(await slackSignIn.connection(person))
		: !!(await microsoft.account(person))
}

const ACCOUNTS: Record<ToolSignInProvider, string> = {
	slack: "Slack account",
	microsoft: "Microsoft account",
}

/** Connects the account the chosen job needs, or starts it when it has everything. */
export async function startFirstJob(
	client: SlackClient,
	{ config, start }: Pick<Deps, "config" | "start">,
	person: Person,
): Promise<void> {
	const key = personKey(person)
	if (running.has(key)) return
	const run = crypto.randomUUID()
	const now = await advance(person, now => now.state === "picked", { run })
	const job = FIRST_JOBS[now?.job ?? ""]
	if (!now || !job || !now.channel || !now.ts) return
	const place = { channel: now.channel, threadTs: now.ts }
	const needs = job.needs?.(config)
	if (needs && !(await connected(person, needs))) {
		await update(
			client,
			now,
			chosenMessage(
				job,
				now.topic,
				`It needs your ${ACCOUNTS[needs]}, and nothing else. Use the link in this thread, and it starts as soon as you're connected.`,
			),
		)
		try {
			if (needs === "slack")
				await slackSignIn.connect(
					config.slackSignIn!,
					client,
					person,
					place,
				)
			else
				await microsoft.connect(
					config.microsoft!,
					client,
					person,
					"graph",
					place,
				)
		} catch (error) {
			console.warn("[onboarding] couldn't start the sign-in", error)
			return void (await update(
				client,
				now,
				chosenMessage(
					job,
					now.topic,
					`It needs your ${ACCOUNTS[needs]}, but the sign-in couldn't start. Try again in a minute.`,
				),
			))
		}
		rememberToolSignIn(needs, { ...person, ...place }, "", {
			firstJob: true,
		})
		return
	}
	await update(
		client,
		now,
		chosenMessage(
			job,
			now.topic,
			"On it. The first result comes in this thread.",
		),
	)
	running.set(key, run)
	void start({
		...person,
		channel: now.channel,
		ts: now.ts,
		threadTs: now.ts,
		isDm: true,
		via: "answer",
		answerId: run,
		firstJob: run,
		request: `They picked "${job.title}" from your welcome message. Do it once now, as a first result they can check: ${job.first(person, now.topic ?? "")}\nOnly look things up: don't send, change or schedule anything, and don't ask questions first. Don't offer to repeat it; that is set up for them after this.`,
	}).finally(() => {
		if (running.get(key) === run) running.delete(key)
	})
}

/** What carries on after the first result; the job it became, or why it couldn't be set up. */
async function carryOn(
	client: SlackClient,
	config: BotConfig,
	person: Person,
	now: Progress,
	job: FirstJob,
): Promise<Job | string> {
	const place = { channel: now.channel!, threadTs: now.ts! }
	const timezone = await userTimezone(client, person.userId)
	if (job.then === "inbox")
		return turnOnInbox(client, config, person, place, timezone).catch(
			error => (error instanceof Error ? error.message : String(error)),
		)
	return addJob({
		...person,
		...place,
		name: now.topic ? `${job.title}: ${now.topic}` : job.title,
		task: job.then.task(now.topic ?? ""),
		cron: job.then.cron,
		timezone,
		post: "dm",
	})
}

/**
 * The turn doing someone's first job ended. With its answer in Slack, the repeating part starts and
 * they're told how to stop it; without one, the welcome keeps its Try again.
 */
export async function firstJobEnded(
	client: SlackClient,
	config: BotConfig,
	trigger: Trigger,
	answered: boolean,
): Promise<void> {
	const person = { teamId: trigger.teamId, userId: trigger.userId }
	const current = (now: Progress) =>
		now.state === "picked" && now.run === trigger.firstJob
	if (!answered) {
		const now = await progress(person)
		const job = FIRST_JOBS[now?.job ?? ""]
		if (now && job && current(now))
			await update(
				client,
				now,
				chosenMessage(
					job,
					now.topic,
					"No result yet. This thread says what's missing.",
				),
			)
		return
	}
	const now = await advance(person, current, { state: "done" })
	const job = FIRST_JOBS[now?.job ?? ""]
	if (!now || !job) return
	const next = await carryOn(client, config, person, now, job)
	const title = now.topic ? `${job.title}: ${now.topic}` : job.title
	await update(client, now, {
		text: title,
		blocks: [
			section(
				`:white_check_mark:  *${title}*\nYour first result is in this thread.`,
			),
		],
	})
	const message =
		typeof next === "string"
			? noticeMessage({
					icon: ":warning:",
					title: "That was a one-off",
					text: `It couldn't be set up to repeat: ${next}`,
				})
			: noticeMessage({
					icon: ":repeat:",
					title: `${job.title} is on`,
					text:
						job.then === "inbox"
							? `${systemName()} checks for new mentions every half hour, in channels it's in, and DMs you only when something needs you.`
							: `The next ones come here, ${job.then.when} (${next.timezone}).`,
					buttons: [
						{
							label: "Turn it off",
							action: "first_job_off",
							value: next.id,
						},
					],
					footer: `It runs on your own plan. You can see and change it on ${systemName()}'s Home tab.`,
				})
	await client.chat
		.postMessage({
			channel: now.channel!,
			thread_ts: now.ts,
			...message,
		})
		.catch(error =>
			console.warn("[onboarding] couldn't confirm the job", error),
		)
}

export function registerOnboarding(app: App, deps: Deps) {
	const { config, isAllowed } = deps

	// Both of laddu's tabs in Slack send this: Home, and Messages when they open the DM.
	app.event("app_home_opened", async ({ event, client, context }) => {
		if (!isAllowed(event.user)) return
		await welcome(client, config, {
			teamId: context.teamId!,
			userId: event.user,
		}).catch(error => console.warn("[onboarding] welcome failed", error))
	})

	type Click = {
		person: Person
		client: SlackClient
		value: string
		body: { trigger_id: string }
	}
	const onClick = (action: string, run: (click: Click) => Promise<unknown>) =>
		app.action(action, async ({ ack, body, action: clicked, client }) => {
			await ack()
			if (body.type !== "block_actions" || !isAllowed(body.user.id))
				return
			await run({
				person: {
					teamId: body.team?.id ?? body.user.team_id!,
					userId: body.user.id,
				},
				client,
				value: "value" in clicked ? (clicked.value ?? "") : "",
				body,
			}).catch(error =>
				console.warn(`[onboarding] ${action} failed`, error),
			)
		})
	const pick = async (
		client: SlackClient,
		person: Person,
		job: string,
		topic?: string,
	) => {
		// Only the first click counts, however many arrive.
		if (
			await advance(person, now => now.state === "welcomed", {
				state: "picked",
				job,
				topic,
			})
		)
			await startFirstJob(client, deps, person)
	}

	onClick("first_job_pick", async ({ person, client, value, body }) => {
		const job = Object.hasOwn(FIRST_JOBS, value) && FIRST_JOBS[value]
		if (!job || !job.available(config)) return
		if (job.topic)
			await client.views.open({
				trigger_id: body.trigger_id,
				view: topicView(job.title, job.topic),
			})
		else await pick(client, person, value)
	})
	app.view("first_job_topic", async ({ ack, body, view, client }) => {
		const topic = view.state.values.topic?.value?.value?.trim()
		if (!topic)
			return ack({
				response_action: "errors",
				errors: { topic: "Say what to follow." },
			})
		await ack()
		if (!isAllowed(body.user.id)) return
		await pick(
			client,
			{
				teamId: body.team?.id ?? body.user.team_id!,
				userId: body.user.id,
			},
			"topic",
			topic,
		).catch(error => console.warn("[onboarding] topic failed", error))
	})
	onClick("first_job_retry", ({ person, client }) =>
		startFirstJob(client, deps, person),
	)
	onClick("first_job_back", async ({ person, client }) => {
		const now = await advance(person, now => now.state === "picked", {
			state: "welcomed",
			job: undefined,
			topic: undefined,
			run: undefined,
		})
		if (!now) return
		// Their next pick starts even while this one is still finishing.
		running.delete(personKey(person))
		await update(
			client,
			now,
			welcomeMessage(
				config,
				await userFirstName(client, person.userId).catch(() => ""),
			),
		)
	})
	onClick("first_job_off", async ({ person, client, value }) => {
		await removeJob(person.teamId, person.userId, value)
		const now = await progress(person)
		if (now?.channel)
			await client.chat.postMessage({
				channel: now.channel,
				thread_ts: now.ts,
				text: "It's off, and won't run again. Ask here whenever you want it back.",
			})
	})
}
