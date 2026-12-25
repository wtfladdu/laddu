/**
 * What a turn is told before it starts, and why: the rules, facts and notes of its conversation
 * (../memory.ts), and the skills that fit the request. Picked by fixed rules within a fixed size, so
 * the same request gets the same brief. Each one is logged as a `[brain]` line and kept for
 * `memory why`, so "why did it do that?" has an answer.
 */
import type { BotConfig } from "../config"
import {
	type Brief as Kept,
	type Entry,
	entries,
	GLOBAL,
	line,
	mark,
	saveBrief,
} from "../memory"
import {
	type Match,
	matchSkills,
	relate,
	shared,
	type Skill,
	type Standing,
} from "../memory-text"
import { adoptLegacy } from "./legacy-memory"
import { runTool } from "./tools"
import type { TurnOptions, TurnUser } from "./turn"

/** Both memories full, with room for headings. Only memory from before the limits can go over. */
export const MEMORY_BUDGET = 4000
const FRESH_NOTE_MS = 24 * 60 * 60 * 1000

export type Brief = {
	memory: string
	/** Skills worth reading first, or "". */
	skills: string
	/** Asks to save what looks meant to last, or "". */
	save: string
}

type Picked = { entry: Entry; why: string }

/**
 * Which entries a turn is given. Rules always, unless this conversation's own say otherwise; facts
 * while they fit, the ones about the request first; notes only when they're about it or a day old.
 */
export function pickMemory(
	global: Entry[],
	here: Entry[],
	request = "",
	budget = MEMORY_BUDGET,
	now = Date.now(),
): { given: Picked[]; left: Picked[] } {
	const given: Picked[] = []
	const left: Picked[] = []
	const all = [...global, ...here]
	const hereToo = (entry: Entry) =>
		entry.scope === GLOBAL &&
		here.find(
			own =>
				own.kind !== "note" &&
				["same", "replaces"].includes(relate(entry, own)?.as ?? ""),
		)
	const matched = (entry: Entry) => shared(request, entry.text)
	const wanted: (Picked & { rank: number[] })[] = []
	for (const entry of all) {
		const own = hereToo(entry)
		if (own) {
			left.push({
				entry,
				why: `this conversation has its own (#${own.id})`,
			})
			continue
		}
		const words = matched(entry)
		const about = words.length ? `about ${words.join(", ")}` : ""
		const fresh = now - Date.parse(entry.at || "0") < FRESH_NOTE_MS
		if (entry.kind === "note" && request && !about && !fresh) {
			left.push({ entry, why: "a note about something else" })
			continue
		}
		wanted.push({
			entry,
			why:
				entry.kind === "rule"
					? `a rule${entry.said > 1 ? `, said ${entry.said} times` : ""}`
					: about ||
						(entry.kind === "note" ? "a new note" : "a fact"),
			rank: [
				["rule", "fact", "note"].indexOf(entry.kind),
				entry.kind === "rule"
					? entry.scope === GLOBAL
						? 1
						: 0
					: -words.length,
				entry.kind === "rule" ? -entry.said : 0,
				-(Date.parse(entry.at) || 0),
				-entry.id,
			],
		})
	}
	wanted.sort((a, b) => {
		const at = a.rank.findIndex((rank, index) => rank !== b.rank[index])
		return at < 0 ? 0 : a.rank[at]! - b.rank[at]!
	})
	let used = 0
	for (const { entry, why } of wanted) {
		const size = line(entry).length + 1
		if (used + size > budget) left.push({ entry, why: "no room" })
		else {
			used += size
			given.push({ entry, why })
		}
	}
	return { given, left }
}

function renderMemory(given: Picked[], left: Picked[]) {
	const section = (title: string, found: Picked[]) =>
		found.length
			? [
					[
						title,
						// As they were saved, so what's listed last is the newest.
						...found
							.map(({ entry }) => entry)
							.sort((a, b) => a.id - b.id)
							.map(line),
					].join("\n"),
				]
			: []
	const of = (kind: Entry["kind"], global: boolean) =>
		given.filter(
			({ entry }) =>
				entry.kind === kind && (entry.scope === GLOBAL) === global,
		)
	const missing = left.filter(({ why }) => !why.startsWith("this conv"))
	return [
		...section(
			"RULES, everywhere (they asked for these)",
			of("rule", true),
		),
		...section(
			"RULES, in this conversation (they asked for these)",
			of("rule", false),
		),
		...section("FACTS, everywhere", of("fact", true)),
		...section("FACTS, in this conversation", of("fact", false)),
		...section("NOTES (may be out of date)", of("note", false)),
		...(missing.length
			? [
					`${missing.length} more left out here; \`memory show\` has everything.`,
				]
			: []),
	].join("\n\n")
}

// ---- skills ------------------------------------------------------------------------------------

const SKILLS_FRESH_MS = 5 * 60_000
/** The first turn after a start waits this long for the list; later ones use the last one. */
const SKILLS_WAIT_MS = 1500
const known = new Map<
	string,
	{ at: number; skills: Skill[]; loading?: Promise<Skill[]> }
>()
const owner = (user: TurnUser) => `${user.teamId}-${user.userId}`

function readSkills(config: BotConfig, user: TurnUser): Promise<Skill[]> {
	const key = owner(user)
	const before = known.get(key)
	if (before?.loading) return before.loading
	const loading = runTool(config, user, ["skills", "index"])
		.then(text => {
			const skills = JSON.parse(text) as Skill[]
			known.set(key, { at: Date.now(), skills })
			return skills
		})
		.catch(error => {
			console.warn(`[brain] ${key}: couldn't list skills:`, error)
			// Not again on every turn while it fails.
			const skills = before?.skills ?? []
			known.set(key, { at: Date.now(), skills })
			return skills
		})
	known.set(key, {
		at: before?.at ?? 0,
		skills: before?.skills ?? [],
		loading,
	})
	return loading
}

async function skillsOf(config: BotConfig, user: TurnUser): Promise<Skill[]> {
	const have = known.get(owner(user))
	if (have?.at) {
		if (Date.now() - have.at > SKILLS_FRESH_MS)
			void readSkills(config, user)
		return have.skills
	}
	return Promise.race([
		readSkills(config, user),
		Bun.sleep(SKILLS_WAIT_MS).then((): Skill[] => []),
	])
}

/** After a turn, which may have written a skill. Only for people whose skills are in use here. */
export function refreshSkills(config: BotConfig, user: TurnUser) {
	if (known.get(owner(user))?.at) void readSkills(config, user)
}

const oneLine = (text: string, most: number) => {
	const plain = text.replace(/[\s<>]+/g, " ").trim()
	return plain.length > most ? `${plain.slice(0, most - 1)}…` : plain
}

const skillsNote = (matches: Match[]) =>
	matches.length
		? `<matching-skills>\nThese of your skills look like they fit this request. If one does, read its SKILL.md before you start and follow it:\n${matches
				.map(
					({ name, description }) =>
						`- ${name}: ${oneLine(description, 160)}`,
				)
				.join("\n")}\n</matching-skills>`
		: ""

const saveNote = (standing: Standing) =>
	`<save-check>\nThis in their message looks meant to last: “${oneLine(standing.quote, 240)}”\n${
		standing.repeated
			? "They say they've told you before. If a rule above covers it, you missed it: follow it now, and say it plainer with `memory replace` if its wording is why. If none does, save it now, so they never have to say it again."
			: "If it holds beyond this reply and no rule above says it, save it now, before you answer."
	} Use \`memory add <global|channel> "<the rule>" --rule\`. A one-off request needs no saving.\n</save-check>`

/** Builds a turn's brief. Never fails the turn: it goes without what couldn't be read. */
export async function loadBrief(
	scope: string,
	{
		config,
		user,
		slack,
		review,
		request,
		standing,
	}: Pick<
		TurnOptions,
		"config" | "user" | "slack" | "review" | "request" | "standing"
	>,
): Promise<Brief | null> {
	const [memory, skills] = await Promise.all([
		(async () => {
			await adoptLegacy(config, user)
			const [global, here] = await Promise.all([
				entries(user, GLOBAL),
				entries(user, scope),
			])
			// A review sorts entries out, so none is left out for its size.
			return pickMemory(
				global,
				here,
				request,
				review ? Infinity : MEMORY_BUDGET,
			)
		})().catch(error => {
			console.warn("[memory] couldn't load:", error)
			return { given: [], left: [] }
		}),
		request && !review
			? skillsOf(config, user).then(all => matchSkills(all, request))
			: [],
	])
	const { given, left } = memory
	const brief: Brief = {
		memory: given.length ? renderMemory(given, left) : "",
		skills: skillsNote(skills),
		save: standing && !review ? saveNote(standing) : "",
	}
	const about = ({ entry, why }: Picked) => ({
		id: entry.id,
		mark: mark(entry.text),
		why,
	})
	const kept: Kept = {
		thread: slack ? `${slack.channel}:${slack.threadTs}` : "review",
		given: given.map(about),
		left: left.map(about),
		skills: skills.map(({ name, score, words }) => ({
			name,
			score,
			words,
		})),
		chars: brief.memory.length,
	}
	// IDs and reasons only: memory, and words from their messages, stay out of the bot's log.
	console.log(
		`[brain] ${JSON.stringify({
			person: owner(user),
			scope,
			thread: kept.thread,
			chars: kept.chars,
			given: given.map(({ entry }) => `${entry.kind}#${entry.id}`),
			left: left.map(
				({ entry, why }) =>
					`${entry.kind}#${entry.id}: ${why.replace(/^about .*/, "about it")}`,
			),
			skills: skills.map(({ name, score }) => `${name}: ${score}`),
			standing: standing
				? standing.repeated
					? "repeated"
					: "new"
				: undefined,
		})}`,
	)
	if (!review)
		await saveBrief(user, scope, kept).catch(error =>
			console.warn("[brain] couldn't keep the brief:", error),
		)
	return brief.memory || brief.skills || brief.save ? brief : null
}
