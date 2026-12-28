/**
 * The web app's Automations page: automations (when something happens in Slack) and scheduled tasks,
 * personal and shared. It goes through the same rules as Slack (automations.ts,
 * shared-schedules.ts): who may do what is decided there, in the write.
 */
import { runnerCheck } from "../slack/shared-schedules"
import {
	type AutomationRule,
	ruleRevision,
	type SlackAutomations,
} from "../slack/automations"
import { SlackToolError } from "../slack/api"
import {
	DAYS as JOB_DAYS,
	existingReady,
	readyMade,
	setUpReady,
} from "../slack/ready-made"
import { canMaintain, runnerOf } from "../slack/channel-sharing"
import { ShareChanged } from "../slack/channel-share-card"
import { describeRule, onlyIf } from "../slack/home"
import {
	decideJobRevision,
	jobRevision,
	manageJob,
	mayRun,
	shareJob,
	visibleSharedJobs,
} from "../slack/shared-schedules"
import {
	type Job,
	listJobs,
	nextRun,
	snoozed,
	SNOOZE_HELP,
	snoozeEnd,
} from "../scheduler"
import { controls, offNow, quietOf, runsToday, setQuiet } from "../proactive"
import { userTimezone } from "../slack/context"
import { describeProactive, switchBackground } from "../slack/proactive"
import { logoFinder, setLogo } from "../logos"
import { channelMembers } from "../slack/shares"
import { answering, type Deps, namesOf, Problem, strings } from "./api"
import type { Person } from "./sessions"

type Kind = "rule" | "job"
type Found = { kind: "rule"; item: AutomationRule } | { kind: "job"; item: Job }

const rulesOf = async ({ automations }: Deps, person: Person) =>
	automations
		? ((await automations.manage(person, {
				operation: "list",
			})) as AutomationRule[])
		: []

async function found(deps: Deps, person: Person): Promise<Found[]> {
	const [rules, own, shared] = await Promise.all([
		rulesOf(deps, person),
		listJobs(person.teamId, person.userId),
		visibleSharedJobs(deps.client, person),
	])
	return [
		...rules.map(item => ({ kind: "rule" as const, item })),
		...[...own.filter(job => !job.shared), ...shared].map(item => ({
			kind: "job" as const,
			item,
		})),
	]
}

/** Whether they may change what one is, live: its owner, or an editor who's still in the channel. */
export const mayEditAutomation = async (
	deps: Deps,
	person: Person,
	id: string,
) =>
	(await found(deps, person)).some(
		({ item }) => item.id === id && canMaintain(item, person.userId),
	)

const channelNames = new Map<string, string>()
async function channelName({ client }: Deps, id: string) {
	const known = channelNames.get(id)
	if (known) return known
	const { channel } = await client.conversations
		.info({ channel: id })
		.catch(() => ({ channel: undefined }))
	if (!channel) return "a channel"
	const name = channel.is_im
		? "a DM"
		: channel.is_mpim
			? "a group DM"
			: `#${channel.name}`
	channelNames.set(id, name)
	return name
}

/** Slack's text as plain text: mentions by name, entities back to characters. */
async function plain(
	deps: Deps,
	text: string,
	nameOf: (id: string) => string,
): Promise<string> {
	const ids = [...text.matchAll(/<#([A-Z0-9]+)(?:\|[^>]*)?>/g)].map(
		match => match[1]!,
	)
	const channels = new Map(
		await Promise.all(
			ids.map(async id => [id, await channelName(deps, id)] as const),
		),
	)
	return text
		.replace(/<#([A-Z0-9]+)(?:\|[^>]*)?>/g, (_, id) => channels.get(id)!)
		.replace(/<@([A-Z0-9]+)(?:\|[^>]*)?>/g, (_, id) => nameOf(id))
		.replaceAll("&lt;", "<")
		.replaceAll("&gt;", ">")
		.replaceAll("&amp;", "&")
}

const DAYS = [
	"Sunday",
	"Monday",
	"Tuesday",
	"Wednesday",
	"Thursday",
	"Friday",
	"Saturday",
]

/** A schedule as people say it: "Every weekday at 9:00 AM". Unusual ones just say they repeat. */
export function inWords({ cron, at }: Pick<Job, "cron" | "at">): string {
	if (at || !cron) return "Once"
	const [minute, hour, day, month, weekday] = cron.trim().split(/\s+/) as [
		string,
		string,
		string,
		string,
		string,
	]
	const number = (field: string) => /^\d+$/.test(field)
	const anyDay = day === "*" && month === "*"
	const every = /^\*\/(\d+)$/.exec(minute)?.[1]
	if (anyDay && weekday === "*" && hour === "*") {
		if (minute === "*" || every === "1") return "Every minute"
		if (every) return `Every ${every} minutes`
		if (minute === "0") return "Every hour"
	}
	if (!number(minute) || !number(hour)) return "Repeats"
	const time = `${Number(hour) % 12 || 12}:${minute.padStart(2, "0")} ${Number(hour) < 12 ? "AM" : "PM"}`
	if (anyDay && weekday === "*") return `Every day at ${time}`
	if (anyDay && weekday === "1-5") return `Every weekday at ${time}`
	if (anyDay && /^[0-7](,[0-7])*$/.test(weekday)) {
		const days = weekday.split(",").map(one => DAYS[Number(one) % 7]!)
		return `Every ${new Intl.ListFormat("en").format(days)} at ${time}`
	}
	if (number(day) && month === "*" && weekday === "*")
		return `Every month on day ${day} at ${time}`
	return "Repeats"
}

/** A name can hold a channel's ID (that's how unnamed ones are named); nobody knows channels by those. */
async function readable(deps: Deps, name: string): Promise<string> {
	const ids = [...new Set(name.match(/\b[CGD][A-Z0-9]{8,}\b/g) ?? [])]
	let shown = name
	for (const id of ids)
		shown = shown.replaceAll(id, await channelName(deps, id))
	const said = shown.replace(
		/^(message|reaction_added|member_joined_channel|member_left_channel|link_shared|file_shared|pin_added) in /,
		(_, event: string) => `${EVENT_NAMES[event] ?? event} in `,
	)
	return said.charAt(0).toUpperCase() + said.slice(1)
}
const EVENT_NAMES: Record<string, string> = {
	message: "New message",
	reaction_added: "Reaction",
	member_joined_channel: "Someone joins",
	member_left_channel: "Someone leaves",
	link_shared: "New link",
	file_shared: "New file",
	pin_added: "New pin",
}

async function overview(deps: Deps, person: Person) {
	const [all, nameOf, logo] = await Promise.all([
		found(deps, person),
		namesOf(deps, person),
		logoFinder(),
	])
	return Promise.all(
		all.map(async ({ kind, item }) => {
			const runner = runnerOf(item)
			const channel = await channelName(deps, item.channel)
			const next = kind === "job" ? nextRun(item) : null
			const { pending } = item
			return {
				kind,
				id: item.id,
				logo: logo({
					kind: "automation",
					teamId: person.teamId,
					id: item.id,
				}),
				name: await readable(
					deps,
					kind === "rule"
						? await plain(deps, item.name, nameOf)
						: item.name,
				),
				event: kind === "rule" ? item.event : null,
				when:
					kind === "rule"
						? (await plain(deps, describeRule(item), nameOf))
								.replace(/(joins|leaves) in #/, "$1 #")
								// What it does is shown in its own words.
								.replace(
									item.action === "task"
										? /, [^,]* works on it$/
										: /$^/,
									"",
								)
						: item.proactive
							? await plain(deps, describeProactive(item), nameOf)
							: await plain(
									deps,
									[
										`${inWords(item)}, in ${item.post === "dm" ? "your DMs" : channel}`,
										onlyIf(item),
									]
										.filter(Boolean)
										.join(", "),
									nameOf,
								),
				proactive: (kind === "job" && item.proactive?.kind) || null,
				next: next?.toISOString() ?? null,
				text:
					(kind === "job"
						? item.task
						: item.action === "reaction"
							? null
							: item.text) ?? null,
				on: kind === "rule" ? item.enabled : !item.paused,
				snoozed: snoozed(item)?.toISOString() ?? null,
				canRun: kind === "job" && mayRun(item, person.userId),
				channel,
				// Only something in a channel can be shared, with people who are in it.
				shareable:
					item.userId === person.userId &&
					/^[CG]/.test(item.channel) &&
					(kind === "rule" ||
						(item.post !== "dm" && !item.proactive)),
				shared: !!item.shared,
				mine: item.userId === person.userId,
				canEdit: canMaintain(item, person.userId),
				owner: nameOf(item.userId),
				runner: nameOf(runner),
				runsAsMe: runner === person.userId,
				backup: !!item.backups?.includes(person.userId),
				editors: item.maintainers ?? [],
				editorNames: (item.maintainers ?? []).map(nameOf),
				revision:
					kind === "rule" ? ruleRevision(item) : jobRevision(item),
				pending: pending
					? {
							id: pending.id,
							by: nameOf(pending.by),
							text: String(
								pending.changes.text ??
									pending.changes.task ??
									"",
							),
							mine: runner === person.userId,
						}
					: null,
			}
		}),
	)
}

/** Slack's reasons are written for the agent; these read them back to the person. */
async function run<T>(
	deps: Deps,
	person: Person,
	task: () => Promise<T>,
): Promise<T> {
	try {
		return await task()
	} catch (error) {
		if (error instanceof ShareChanged)
			throw new Problem("It changed meanwhile. Check it again.", 409)
		if (error instanceof SlackToolError)
			throw new Problem(
				await plain(deps, error.message, await namesOf(deps, person)),
				error.status,
			)
		throw error
	}
}

const target = (input: Record<string, unknown>) => {
	const kind = input.kind as Kind
	const id = String(input.id ?? "")
	if ((kind !== "rule" && kind !== "job") || !id)
		throw new Problem("Something was missing.")
	return { kind, id }
}

/** The same operation on either kind, by the name each uses. */
function manage(
	deps: Deps,
	person: Person,
	kind: Kind,
	id: string,
	input: Record<string, unknown>,
): Promise<unknown> {
	if (kind === "job")
		return manageJob(
			deps.client,
			person,
			id,
			input,
			runnerCheck(deps.client, deps.config, deps.isAllowed),
		)
	if (!deps.automations) throw new Problem("Automations are off here.", 404)
	return deps.automations.manage(person, {
		...input,
		id,
		operation:
			{ pause: "disable", resume: "enable" }[String(input.operation)] ??
			input.operation,
	})
}

async function share(
	deps: Deps,
	person: Person,
	input: Record<string, unknown>,
) {
	const { kind, id } = target(input)
	const editors = strings(input.editors)
	const item = (await found(deps, person)).find(
		entry => entry.kind === kind && entry.item.id === id,
	)?.item
	if (!item) throw new Problem("That’s gone, or not yours to share.", 404)
	if (!item.shared) {
		const revision = String(input.revision ?? "")
		if (kind === "job") await shareJob(deps.client, person, id, revision)
		else await deps.automations!.share(person, id, revision)
	}
	const before = item.maintainers ?? []
	const add = editors.filter(user => !before.includes(user))
	const remove = before.filter(user => !editors.includes(user))
	if (add.length || remove.length)
		await manage(deps, person, kind, id, {
			operation: "maintainers",
			add,
			remove,
		})
}

type Input = Record<string, unknown>
const action =
	(task: (deps: Deps, person: Person, input: Input) => Promise<unknown>) =>
	async (deps: Deps, person: Person, input: Input) => {
		await run(deps, person, () => task(deps, person, input))
	}
const simple = (operation: string) =>
	action((deps, person, input) => {
		const { kind, id } = target(input)
		return manage(deps, person, kind, id, {
			operation,
			revision: input.revision,
		})
	})

/** Answers the app's /api/automations requests; null for anything else. */
export const automationsApi = answering("automations", {
	get: {
		"": overview,
		/** Their one switch for all background work, quiet hours, what laddu did, and ready-made jobs. */
		async background({ config, client }, person) {
			const limit = config.proactiveDailyRuns
			const mine = await controls(person)
			const timezone = await userTimezone(client, person.userId)
			const off = offNow(mine)
			return {
				on: !off,
				until: off && off !== "paused" ? off.toISOString() : null,
				days: JOB_DAYS,
				ready: await Promise.all(
					readyMade(config).map(async ([kind, item]) => ({
						kind,
						title: item.title,
						what: item.what,
						time: item.time,
						days: item.days,
						task: item.task,
						project: !!item.project,
						/** The one they have, where there can be only one. */
						id: (await existingReady(person, kind))?.id ?? null,
					})),
				),
				quiet: mine.quiet
					? `${mine.quiet.from}-${mine.quiet.to}`
					: "off",
				used: runsToday(mine, timezone, limit),
				limit,
				log: (mine.log ?? []).slice(-30).reverse(),
			}
		},
		/** Who could edit one: people in its channel. */
		async people(deps, person, query) {
			const item = (await found(deps, person)).find(
				entry => entry.item.id === query.get("id"),
			)?.item
			if (!item) throw new Problem("That’s gone.", 404)
			const inside = await channelMembers(deps.client, item.channel)
			const nameOf = await namesOf(deps, person)
			return [...inside]
				.filter(id => id !== item.userId && deps.isAllowed(id))
				.map(id => ({ id, name: nameOf(id) }))
				.filter(({ name }) => name !== "Someone who left")
				.sort((a, b) => a.name.localeCompare(b.name))
		},
	},
	post: {
		background: action(async ({ client }, person, input) => {
			if (typeof input.on === "boolean")
				await switchBackground(person, input.on ? null : "paused")
			if (typeof input.snooze === "string") {
				const until = snoozeEnd(
					input.snooze,
					await userTimezone(client, person.userId),
				)
				if (!until) throw new Problem(SNOOZE_HELP)
				await switchBackground(person, until)
			}
			if (typeof input.quiet === "string") {
				const quiet = quietOf(input.quiet)
				if (!quiet && input.quiet !== "off")
					throw new Problem("Those hours don’t work.")
				await setQuiet(person, quiet)
			}
		}),
		/** Sets up a ready-made job from the same form as on the Home tab; what to tell them. */
		ready: (deps, person, input) =>
			run(deps, person, async () => {
				const kind = String(input.kind ?? "")
				const { text } = await setUpReady(
					deps.client,
					deps.config,
					person,
					kind,
					{
						time: input.time,
						days: input.days,
						task: input.task,
						project: input.project,
						runNow: input.runNow === true,
					},
				)
				return { text }
			}),
		run: (deps, person, input) =>
			run(deps, person, async () => {
				const { kind, id } = target(input)
				if (kind !== "job")
					throw new Problem(
						"It runs when something happens in Slack.",
					)
				const text = await manage(deps, person, kind, id, {
					operation: "run",
				})
				return {
					text: await plain(
						deps,
						String(text),
						await namesOf(deps, person),
					),
				}
			}),
		snooze: action(async (deps, person, input) => {
			const { kind, id } = target(input)
			await manage(deps, person, kind, id, {
				operation: "snooze",
				for: input.for,
				timezone: await userTimezone(deps.client, person.userId),
			})
		}),
		toggle: action((deps, person, input) => {
			const { kind, id } = target(input)
			return manage(deps, person, kind, id, {
				operation: input.on === true ? "resume" : "pause",
			})
		}),
		/** New words for what it does, or a new name. One that runs as someone else waits for them. */
		update: action(async (deps, person, input) => {
			const { kind, id } = target(input)
			const now = (await found(deps, person)).find(
				entry => entry.kind === kind && entry.item.id === id,
			)
			if (!now) throw new Problem("That’s gone.", 404)
			const revision =
				now.kind === "rule"
					? ruleRevision(now.item)
					: jobRevision(now.item)
			// Their agent and other editors change it too.
			if (revision !== input.revision)
				throw new Problem(
					"This changed while you were editing it. Copy your text, then open it again.",
					409,
				)
			const text =
				typeof input.text === "string" ? input.text.trim() : undefined
			const name =
				typeof input.name === "string" ? input.name.trim() : undefined
			await manage(deps, person, kind, id, {
				operation: "update",
				...(name ? { name } : {}),
				...(text === undefined
					? {}
					: { [kind === "job" ? "task" : "text"]: text }),
			})
		}),
		async remove(deps, person, input) {
			await simple("remove")(deps, person, input)
			await setLogo(
				{
					kind: "automation",
					teamId: person.teamId,
					id: target(input).id,
				},
				{ picture: null, site: null },
			)
		},
		unshare: simple("unshare"),
		takeover: simple("takeover"),
		backup: action((deps, person, input) => {
			const { kind, id } = target(input)
			return manage(deps, person, kind, id, {
				operation: "backup",
				on: input.on === true,
				revision: input.revision,
			})
		}),
		share: action(share),
		decide: action((deps, person, input) => {
			const { kind, id } = target(input)
			const change = String(input.change ?? "")
			const approved = input.approved === true
			return kind === "job"
				? decideJobRevision(deps.client, person, id, change, approved)
				: deps.automations!.decideRevision(person, id, change, approved)
		}),
	},
})
