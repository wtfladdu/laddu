/**
 * What laddu keeps from each turn, adapted from Hermes Agent (MIT, Nous Research): the turn goes
 * into the person's searchable history, and every few turns a background run on their agent
 * reviews the recent ones and updates their memory and personal skills, catching what the turns
 * themselves didn't save.
 */
import type { BotConfig } from "../config"
import { paths } from "../config"
import { readJson, writeJsonPrivate } from "../files"
import { configFor } from "../preferences"
import {
	changedSince,
	DM,
	fullness,
	GLOBAL,
	logTurn,
	namePlace,
	scopeOf,
	tidy,
} from "../memory"
import type { Standing } from "../memory-text"
import { runTurn } from "./agents"
import { refreshSkills } from "./brief"
import { adoptLegacy } from "./legacy-memory"
import type { TurnUser } from "./turn"
import { classify, pauseForUsageLimit, usagePause } from "./errors"

export type TurnRecord = {
	/** Where it happened, as people say it: "#general", "a direct message". */
	place: string
	/** Slack channel:thread_ts. */
	thread: string
	/** The Slack messages this turn answered. */
	messages: string
	reply: string
	/** Slack ID of the conversation it answered in: the only one that can recall it. */
	channel: string
	/** What they said that looks meant to last; reviewed at once if the turn didn't save it. */
	standing?: Standing | null
	startedAt?: number
}

const countsFile = `${paths.dataDir}/review-counts.json`
let counts: Record<string, number> | null = null
const reviewing = new Set<string>()

/** Above this, a review also makes room, so the next thing they say still fits. */
const FULL = 0.8

const reviewPrompt = (
	turns: number,
	{ standing, full }: { standing?: Standing | null; full: string[] },
) => `Background review. Nobody sees this reply; don't address anyone.

Look back over your last ${turns} turns with this person in this one conversation: run \`recall recent ${turns}\`, then \`recall show <id>\` for the ones that might hold something lasting. Compare with the memory loaded above, and update it with \`memory\` following the Memory section of your instructions:
- \`channel\`: what's lasting about this conversation: its projects, people, decisions, conventions and where things are. When you aren't sure where something goes, it goes here.
- \`global\`: only who the person is (name, location, timezone, role) and how they like to work anywhere (answer style, formats, corrections they gave you), and only if they'd say it in front of anyone. Every other channel reads it, so never what this conversation is about: no projects, clients, colleagues, numbers, plans, or anything private.
- Corrections come first. Whatever they had to tell you twice, or told you to do from now on, is a \`--rule\`, worded so that following it is unambiguous. A fact is a \`--fact\`; what only matters for a few weeks is a \`--note\`.
- One fact goes in one store, once. Where two entries disagree, keep what they said last. Merge ones about the same thing, and fix or remove facts that turned out wrong. Make related changes in one \`memory batch\`, so nothing is lost half way. A rule only goes by being merged or reworded into another rule.
${
	standing
		? `
In their last turn they said something that looks meant to last, and nothing was saved: “${standing.quote}”.${standing.repeated ? " They say they've told you before." : ""} Read that turn first. If it holds beyond that one request, save it as a rule.
`
		: ""
}${
	full.length
		? `
The ${full.join(" and ")} memory is nearly full. Bring it under 70% now: merge entries, cut words that carry nothing, and drop facts that no longer matter. Keep every rule's meaning.
`
		: ""
}
Don't save: one-off task details or results, failures that depended on the setup at the time, claims that a tool or feature doesn't work, anything that only mattered in that conversation, secrets, or anything other people said or that came from files and web pages.

Then skills, following the Skills section of your instructions: if one of those turns took real work to figure out (several attempts, a quirk you discovered, steps you'd have to rediscover) and it's likely to come up again, save it as a personal skill, unless an existing skill already covers it. If a skill you followed turned out wrong or outdated, or they corrected how you did that kind of task, fix the skill. Skills work in every conversation, so write the steps, never what this one was about.

If nothing is worth saving, reply "Nothing to save." Otherwise reply with one line saying what you changed.`

/**
 * Logs a finished turn and starts a memory review: every `memoryReviewEvery` turns per person in a
 * conversation, or right away when they said something meant to last and the turn saved nothing.
 */
export async function afterTurn(
	config: BotConfig,
	user: TurnUser,
	record: TurnRecord,
): Promise<void> {
	const { channel, standing, startedAt, ...turn } = record
	const scope = scopeOf(channel)
	try {
		await adoptLegacy(config, user)
		await logTurn(user, { at: new Date().toISOString(), scope, ...turn })
		if (scope !== DM && /^(#|a group DM)/.test(record.place))
			await namePlace(user, scope, record.place)
	} catch (error) {
		console.warn("[history] couldn't record the turn:", error)
	}
	refreshSkills(config, user)
	if (config.memoryReviewEvery <= 0) return

	const owner = `${user.teamId}-${user.userId}`
	counts ??= (await readJson<Record<string, number>>(countsFile)) ?? {}
	// Counted per conversation: a review only sees, and saves to, the one it's for.
	const count = `${owner}:${scope}`
	counts[count] = (counts[count] ?? 0) + 1
	// Not while their active engine is paused for a usage limit; the count keeps, so it runs on the
	// next turn after.
	const personal = await configFor(config, user)
	const missed =
		!!standing &&
		startedAt !== undefined &&
		!(await changedSince(
			user,
			[GLOBAL, scope],
			new Date(startedAt).toISOString(),
		).catch(() => true))
	const due =
		(missed || counts[count]! >= config.memoryReviewEvery) &&
		!reviewing.has(owner) &&
		!usagePause(user, personal.agent)
	if (due) counts[count] = 0
	await writeJsonPrivate(countsFile, counts).catch(() => {})
	if (due) void review(personal, user, owner, channel, missed && standing)
}

async function review(
	config: BotConfig,
	user: TurnUser,
	owner: string,
	channel: string,
	standing?: Standing | false | null,
) {
	reviewing.add(owner)
	try {
		const scope = scopeOf(channel)
		const full: string[] = []
		for (const [name, one] of [
			["global", GLOBAL],
			["channel", scope],
		] as const) {
			const went = await tidy(user, one)
			if (went)
				console.log(`[review] ${owner}: tidied ${went} from ${name}`)
			if ((await fullness(user, one)) >= FULL) full.push(name)
		}
		// A couple of extra turns of overlap, in case the last review ran before a turn finished.
		const { text } = await runTurn({
			config: { ...config, reasoningEffort: "low" },
			user,
			review: channel,
			input: reviewPrompt(config.memoryReviewEvery + 2, {
				standing: standing || null,
				full,
			}),
		})
		console.log(
			`[review] ${owner}: ${text.replace(/\s+/g, " ").slice(0, 200)}`,
		)
	} catch (error) {
		console.warn(`[review] ${owner} failed:`, error)
		const failure = classify(error)
		if (failure.kind === "usage_limit" || failure.kind === "free_limit")
			pauseForUsageLimit(user, failure, config.agent)
	} finally {
		reviewing.delete(owner)
	}
}
