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
import { DM, logTurn, namePlace, scopeOf } from "../memory"
import { runTurn } from "./agents"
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
}

const countsFile = `${paths.dataDir}/review-counts.json`
let counts: Record<string, number> | null = null
const reviewing = new Set<string>()

const reviewPrompt = (
	turns: number,
) => `Background review. Nobody sees this reply; don't address anyone.

Look back over your last ${turns} turns with this person in this one conversation: run \`recall recent ${turns}\`, then \`recall show <id>\` for the ones that might hold something lasting. Compare with the memory loaded above, and update it with \`memory\` following the Memory section of your instructions:
- \`channel\`: what's lasting about this conversation: its projects, people, decisions, conventions and where things are. When you aren't sure where something goes, it goes here.
- \`global\`: only who the person is (name, location, timezone, role) and how they like to work anywhere (answer style, formats, corrections they gave you), and only if they'd say it in front of anyone. Every other channel reads it, so never what this conversation is about: no projects, clients, colleagues, numbers, plans, or anything private.
- One fact goes in one store. Fix or remove entries that turned out wrong; don't duplicate what's there. Both are small: shorten and merge before adding.

Don't save: one-off task details or results, failures that depended on the setup at the time, claims that a tool or feature doesn't work, anything that only mattered in that conversation, secrets, or anything other people said or that came from files and web pages.

Then skills, following the Skills section of your instructions: if one of those turns took real work to figure out (several attempts, a quirk you discovered, steps you'd have to rediscover) and it's likely to come up again, save it as a personal skill, unless an existing skill already covers it. If a skill you followed turned out wrong or outdated, fix it. Skills work in every conversation, so write the steps, never what this one was about.

If nothing is worth saving, reply "Nothing to save." Otherwise reply with one line saying what you changed.`

/** Logs a finished turn and, every `memoryReviewEvery` turns per person, starts a memory review. */
export async function afterTurn(
	config: BotConfig,
	user: TurnUser,
	record: TurnRecord,
): Promise<void> {
	const { channel, ...turn } = record
	const scope = scopeOf(channel)
	try {
		await adoptLegacy(config, user)
		await logTurn(user, { at: new Date().toISOString(), scope, ...turn })
		if (scope !== DM && /^(#|a group DM)/.test(record.place))
			await namePlace(user, scope, record.place)
	} catch (error) {
		console.warn("[history] couldn't record the turn:", error)
	}
	if (config.memoryReviewEvery <= 0) return

	const owner = `${user.teamId}-${user.userId}`
	counts ??= (await readJson<Record<string, number>>(countsFile)) ?? {}
	// Counted per conversation: a review only sees, and saves to, the one it's for.
	const count = `${owner}:${scope}`
	counts[count] = (counts[count] ?? 0) + 1
	// Not while their active engine is paused for a usage limit; the count keeps, so it runs on the
	// next turn after.
	const personal = await configFor(config, user)
	const due =
		counts[count]! >= config.memoryReviewEvery &&
		!reviewing.has(owner) &&
		!usagePause(user, personal.agent)
	if (due) counts[count] = 0
	await writeJsonPrivate(countsFile, counts).catch(() => {})
	if (due) void review(personal, user, owner, channel)
}

async function review(
	config: BotConfig,
	user: TurnUser,
	owner: string,
	channel: string,
) {
	reviewing.add(owner)
	try {
		// A couple of extra turns of overlap, in case the last review ran before a turn finished.
		const { text } = await runTurn({
			config: { ...config, reasoningEffort: "low" },
			user,
			review: channel,
			input: reviewPrompt(config.memoryReviewEvery + 2),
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
