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
import { canMaintain, runnerOf } from "../slack/channel-sharing"
import { ShareChanged } from "../slack/channel-share-card"
import { describeRule } from "../slack/home"
import {
	decideJobRevision,
	jobRevision,
	manageJob,
	shareJob,
	visibleSharedJobs,
} from "../slack/shared-schedules"
import { type Job, listJobs, nextRun } from "../scheduler"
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

async function overview(deps: Deps, person: Person) {
	const [all, nameOf] = await Promise.all([
		found(deps, person),
		namesOf(deps, person),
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
				name:
					kind === "rule"
						? await plain(deps, item.name, nameOf)
						: item.name,
				when:
					kind === "rule"
						? await plain(deps, describeRule(item), nameOf)
						: `${item.at ? "Once" : "Repeats"}, posts in ${channel}`,
				next: next?.toISOString() ?? null,
				text:
					(kind === "job"
						? item.task
						: item.action === "reaction"
							? null
							: item.text) ?? null,
				on: kind === "rule" ? item.enabled : !item.paused,
				channel,
				// Only something in a channel can be shared, with people who are in it.
				shareable:
					item.userId === person.userId &&
					/^[CG]/.test(item.channel) &&
					(kind === "rule" || item.post !== "dm"),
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
		toggle: action((deps, person, input) => {
			const { kind, id } = target(input)
			return manage(deps, person, kind, id, {
				operation: input.on === true ? "resume" : "pause",
			})
		}),
		remove: simple("remove"),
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
		edit: action((deps, person, input) => {
			const { kind, id } = target(input)
			const text = String(input.text ?? "").trim()
			if (!text) throw new Problem("Write what it should do.")
			return manage(deps, person, kind, id, {
				operation: "update",
				[kind === "job" ? "task" : "text"]: text,
			})
		}),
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
