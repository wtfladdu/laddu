/**
 * Ready-made jobs (#28): four things people often want done regularly, set up from a short form on
 * the Home tab or in the web app. Each becomes an ordinary scheduled task that answers in their DM,
 * so only they see it, and is paused, changed and removed like any other.
 */
import type { BotConfig } from "../config"
import * as microsoft from "../integrations/microsoft"
import { addJob, askRun, listJobs, type Job } from "../scheduler"
import { SlackToolError, type Person, type SlackClient } from "./api"
import { userTimezone } from "./context"
import type { ToolSignInProvider } from "./continuations"
import { noticeMessage, systemName } from "./system"
import * as slackSignIn from "./user-tokens"

export type ReadyMade = {
	title: string
	what: string
	time: string
	days: string
	/** What it's told to do; they can change it on the form. */
	task: string
	/** It's about one project, which the form asks for; each project can have its own. */
	project?: boolean
	available: (config: BotConfig) => boolean
	/** The account it can't do without, on this bot. */
	needs: (config: BotConfig) => ToolSignInProvider | null
}

const slackAccount = (config: BotConfig) =>
	config.slackSignIn ? ("slack" as const) : null

export const MEETINGS =
	"Go through their calendar for today, or the next working day if today has no meetings left. For each meeting give the time, who it's with, what it's about, and one thing to prepare or decide, using related emails and files where they help. Keep it short."

export const READY_MADE: Record<string, ReadyMade> = {
	morning: {
		title: "Morning priorities",
		what: "What to do first today, from your messages, meetings and deadlines.",
		time: "08:30",
		days: "1-5",
		task: "Work out what they should do first today. Look at messages to them since the last working day that still need them, deadlines and, if their calendar and email are connected, today's meetings. Give at most five things, most important first, each with why it matters today, a link and the next step. Leave out what's already settled.",
		available: () => true,
		needs: slackAccount,
	},
	update: {
		title: "Weekly project update",
		what: "A draft of one project's update, ready to edit and send.",
		time: "16:00",
		days: "5",
		task: "Draft this week's update for the project below from what was said and done about it in Slack and any connected tools: done, in progress, blocked, next. Keep it short and ready to paste, with links for the main points. Say what you couldn't find instead of guessing.",
		project: true,
		available: () => true,
		needs: slackAccount,
	},
	meetings: {
		title: "Meeting prep",
		what: "Today's meetings, who's in them, and what to have ready.",
		time: "08:00",
		days: "1-5",
		task: MEETINGS,
		available: config => !!config.microsoft,
		needs: () => "microsoft",
	},
	unanswered: {
		title: "Unanswered requests",
		what: "Questions waiting for your answer, and yours that nobody has answered.",
		time: "15:00",
		days: "1-5",
		task: "Look through Slack for the last 7 days for two things: questions and requests to them that they haven't answered, and ones they sent that nobody has answered. Read each conversation to check it's still open. Give at most five of each, oldest first, with who, what, how long it's been waiting and a link, and a short draft reply or nudge they can send. Only look and draft: don't send anything. If nothing is open, reply [SILENT].",
		available: () => true,
		needs: slackAccount,
	},
}
export const readyMade = (config: BotConfig) =>
	Object.entries(READY_MADE).filter(([, item]) => item.available(config))

// ── When ──────────────────────────────────────────────────────────────────────────────────────

/** The days the forms offer, in order, by their cron field. */
export const DAYS = [
	{ value: "1-5", text: "Weekdays" },
	{ value: "*", text: "Every day" },
	{ value: "1", text: "Mondays" },
	{ value: "2", text: "Tuesdays" },
	{ value: "3", text: "Wednesdays" },
	{ value: "4", text: "Thursdays" },
	{ value: "5", text: "Fridays" },
	{ value: "6", text: "Saturdays" },
	{ value: "0", text: "Sundays" },
]
const daysText = (days: unknown) =>
	DAYS.find(({ value }) => value === days)?.text

/** "08:30" on the chosen days, as cron; throws when either isn't one the forms offer. */
export function cronAt(time: unknown, days: unknown): string {
	const [, hour, minute] =
		/^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(time)) ?? []
	if (!hour) throw new SlackToolError("Pick a time.")
	if (!daysText(days)) throw new SlackToolError("Pick the days.")
	return `${Number(minute)} ${Number(hour)} * * ${days}`
}

/** The form's time and days for a schedule, or null when it's one the form can't show. */
export function timeAndDays(
	cron: string | undefined,
): { time: string; days: string } | null {
	const [, minute, hour, days] =
		/^(\d{1,2}) (\d{1,2}) \* \* (\S+)$/.exec(cron ?? "") ?? []
	return days && daysText(days)
		? {
				time: `${hour!.padStart(2, "0")}:${minute!.padStart(2, "0")}`,
				days,
			}
		: null
}

// ── Setting one up ────────────────────────────────────────────────────────────────────────────

export const connected = async (
	person: Person,
	provider: ToolSignInProvider,
): Promise<boolean> =>
	provider === "slack"
		? !!(await slackSignIn.connection(person))
		: !!(await microsoft.account(person))

const ACCOUNTS: Record<ToolSignInProvider, string> = {
	slack: "Slack",
	microsoft: "Microsoft",
}

/** The one they have already, where there can be only one. */
export const existingReady = async (person: Person, kind: string) =>
	READY_MADE[kind]?.project
		? undefined
		: (await listJobs(person.teamId, person.userId)).find(
				job => job.ready === kind,
			)

/**
 * Sets one up from the form and, if they want, runs it right away. Missing the account it needs, it
 * sends them the sign-in and waits for its own time. What to tell them; throws what's wrong.
 */
export async function setUpReady(
	client: SlackClient,
	config: BotConfig,
	person: Person,
	kind: string,
	form: {
		time?: unknown
		days?: unknown
		task?: unknown
		project?: unknown
		runNow?: boolean
	},
): Promise<{ job: Job; text: string }> {
	const item = Object.hasOwn(READY_MADE, kind) && READY_MADE[kind]
	if (!item || !item.available(config))
		throw new SlackToolError("That job isn't available here.", 404)
	const cron = cronAt(form.time, form.days)
	const project = String(form.project ?? "").trim()
	if (item.project && !project)
		throw new SlackToolError("Say which project it's about.")
	if (project.length > 100)
		throw new SlackToolError("Keep the project under 100 characters.")
	const words = typeof form.task === "string" ? form.task.trim() : item.task
	if (!words || words.length > 3500)
		throw new SlackToolError(
			"What it should do needs 1 to 3500 characters.",
		)
	const name = item.project ? `${item.title}: ${project}` : item.title
	if (
		(await listJobs(person.teamId, person.userId)).some(
			job => job.ready === kind && (!item.project || job.name === name),
		)
	)
		throw new SlackToolError(`“${name}” is already set up.`, 409)
	const timezone = await userTimezone(client, person.userId)
	const needs = item.needs(config)
	const ready = !needs || (await connected(person, needs))
	// Anything it needs to ask them goes in this message's thread, so it's there before the job is.
	const sent = await client.chat.postMessage({
		channel: person.userId,
		...noticeMessage({
			icon: ":repeat:",
			title: `${name} is on`,
			text: `${daysText(form.days)} at ${form.time} (${timezone}), here in your DMs. Only you see it.`,
			footer: `It runs on your own plan. Run, snooze, change or remove it on ${systemName()}'s Home tab.`,
		}),
	})
	const job = await addJob({
		...person,
		channel: sent.channel!,
		threadTs: sent.ts!,
		name,
		task: item.project ? `${words}\n\nProject: ${project}` : words,
		cron,
		timezone,
		post: "dm",
		ready: kind,
	})
	if (typeof job === "string") {
		await client.chat
			.update({
				channel: sent.channel!,
				ts: sent.ts!,
				...noticeMessage({
					icon: ":warning:",
					title: `${name} wasn't set up`,
					text: job,
				}),
			})
			.catch(() => {})
		throw new SlackToolError(job, 409)
	}
	if (!ready) {
		try {
			if (needs === "slack")
				await slackSignIn.connect(
					config.slackSignIn!,
					client,
					person,
					null,
				)
			else
				await microsoft.connect(
					config.microsoft!,
					client,
					person,
					"graph",
					null,
				)
		} catch (error) {
			console.warn("[ready-made] couldn't start the sign-in", error)
			return {
				job,
				text: `${name} is on, but needs your ${ACCOUNTS[needs]} account. Connect it in Settings.`,
			}
		}
		return {
			job,
			text: `${name} is on. It needs your ${ACCOUNTS[needs]} account: the sign-in link is in your DMs.`,
		}
	}
	if (form.runNow) await askRun(job.id)
	return {
		job,
		text: `${name} is on.${form.runNow ? " The first one is on its way to your DMs." : ""}`,
	}
}
