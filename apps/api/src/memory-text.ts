/**
 * How memories, skills and what people write are compared and scored: plain rules, no model, so the
 * same words always give the same result. A pair only counts as "the new one replaces the old" when
 * that's near certain; anything less is reported to the agent, which decides (memory.ts).
 */

/**
 * rule: something they asked for that holds until they change it ("always reply in English").
 * fact: something true about them or the conversation. note: only matters for a while; it expires.
 */
export type Kind = "rule" | "fact" | "note"

const list = (words: string) => words.split(/\s+/).filter(Boolean)

/** Joins the forms of a word ("replies", "replying", "reply"). Rough, and the same on both sides. */
export function stem(word: string): string {
	if (word.length <= 4) return word
	let cut = word
	if (/ies$/.test(cut)) cut = `${cut.slice(0, -3)}y`
	else if (/ing$/.test(cut) && cut.length > 5) cut = cut.slice(0, -3)
	else if (/ed$/.test(cut) && cut.length > 5) cut = cut.slice(0, -2)
	else if (/[^sui]s$/.test(cut)) cut = cut.slice(0, -1)
	return cut.length > 4 && cut.endsWith("e") ? cut.slice(0, -1) : cut
}

const stems = (words: string) => new Set(list(words).map(stem))

const FILLER = stems(
	`a an the is are was were be been am to of in on at for and or but so if then than that this
	these those it its i me my we our us you your he she they them their his her with as by from do
	does did done has have had will would can could should must may might just please also very when
	where what which who how about into up there here user person`,
)
/** Says "do it", which a rule means anyway. */
const FOR = stems("always use uses using prefer prefers want wants like likes")
const AGAINST = stems(
	`never not no dont doesnt didnt cannot cant shouldnt wont without avoid avoids stop dislike
	dislikes hate hates`,
)

const split = (text: string): string[] =>
	text
		.normalize("NFKC")
		.toLowerCase()
		.replace(/['’]/g, "")
		.match(/[\p{L}\p{N}\p{M}]+[#+]*/gu) ?? []

/** "From now on" says how long, not what about. */
const DURATION =
	/\b(?:from (?:now|here) on|going forward|in (?:the )?future|next time|ab se|aage se|aaj se)\b/gi

export const words = (text: string): string[] =>
	split(text.replace(DURATION, " ")).map(stem)

/** What a text is about: its words without filler, and without whether it's for or against. */
const content = (text: string) =>
	new Set(
		words(text).filter(
			word => !FILLER.has(word) && !FOR.has(word) && !AGAINST.has(word),
		),
	)

const against = (text: string) =>
	words(text).filter(word => AGAINST.has(word)).length % 2 === 1

const isNumber = (word: string) => /^\p{N}+$/u.test(word)
const minus = (a: Set<string>, b: Set<string>) =>
	[...a].filter(word => !b.has(word))

/** How much of `a` is in `b`, 0 to 1. */
export function coverage(a: string, b: string): number {
	const wanted = content(a)
	if (!wanted.size) return 0
	return 1 - minus(wanted, content(b)).length / wanted.size
}

const REPLYING = `reply replies answer answers respond response responses write message messages text
	style keep only everything everyone every all default in`
/** Things there's one of: a new value replaces the old. `value` must be there, `frame` may be. */
const SETTINGS: {
	topic: string
	value: Set<string>
	frame: Set<string>
	/** On or off, so "no emojis" sets it. "Never in Hindi" doesn't say which language to use. */
	toggle?: boolean
}[] = [
	{
		topic: "reply language",
		value: stems(
			`english hindi punjabi hinglish urdu tamil telugu marathi bengali gujarati kannada malayalam
			spanish french german portuguese italian dutch arabic japanese korean chinese mandarin russian`,
		),
		frame: stems(`${REPLYING} language speak talk`),
	},
	{
		topic: "reply length",
		value: stems(
			`short shorter brief concise terse crisp succinct long longer lengthy detailed verbose
			word sentence line paragraph`,
		),
		frame: stems(
			`${REPLYING} length under max maximum most below within limit more too`,
		),
	},
	{
		topic: "emoji",
		value: stems("emoji emojis"),
		frame: stems(REPLYING),
		toggle: true,
	},
	{
		topic: "bullet points",
		value: stems("bullet bullets bulleted"),
		frame: stems(`${REPLYING} point points list lists format`),
		toggle: true,
	},
	{
		topic: "tables",
		value: stems("table tables"),
		frame: stems(`${REPLYING} format`),
		toggle: true,
	},
]

/** Up to four words, so "Lives in Pune, works from Delhi on Fridays" isn't taken for a plain value. */
const VALUE = String.raw`[^\s.,;]+(?: [^\s.,;]+){0,3}\.?$`
const ATTRIBUTES: [RegExp, string][] = [
	[new RegExp(`^time ?zone(?: is|:)? ${VALUE}`, "i"), "timezone"],
	[
		new RegExp(
			`^(?:(?:lives|based|located) in|(?:location|city)(?: is|:)) ${VALUE}`,
			"i",
		),
		"location",
	],
	[new RegExp(`^(?:full )?name(?: is|:) ${VALUE}`, "i"), "name"],
	[
		new RegExp(
			`^(?:preferred name(?: is|:)|(?:prefers|wants|likes) to be called|call them) ${VALUE}`,
			"i",
		),
		"preferred name",
	],
	[new RegExp(`^(?:role|job title|title)(?: is|:) ${VALUE}`, "i"), "role"],
	[new RegExp(`^pronouns(?: are|:) ${VALUE}`, "i"), "pronouns"],
]

/**
 * The one-value thing an entry is entirely about, or null. "Reply in Hindi" is about the reply
 * language; "Reply in Hindi to Priya" isn't, so it never replaces the general one.
 */
export function topicOf(text: string): string | null {
	const plain = text.trim()
	for (const [pattern, topic] of ATTRIBUTES)
		if (pattern.test(plain)) return topic
	const about = [...content(plain)]
	for (const { topic, value, frame, toggle } of SETTINGS)
		if (
			(toggle || !against(plain)) &&
			about.some(word => value.has(word)) &&
			about.every(
				word => value.has(word) || frame.has(word) || isNumber(word),
			)
		)
			return topic
	return null
}

/** Every setting an entry touches, among other things. */
const touches = (text: string) => {
	const about = content(text)
	return SETTINGS.filter(({ value }) =>
		[...about].some(word => value.has(word)),
	).map(({ topic }) => topic)
}

const DIRECTIVE =
	/\b(always|never|don['’]?t|do not|must|avoids?|stop|prefers?|wants?|make sure|ensure|instead of|by default|no more)\b|^(use|reply|answer|write|keep|ask|send|format|include|call|cc|tag|start|end|put|give|show|skip|check|run|follow|respond|address|sign|no)\b/i

/** What an entry is when nobody said. Never a note: only whoever saves it knows it won't last. */
export const kindOf = (text: string): Exclude<Kind, "note"> =>
	DIRECTIVE.test(text.trim()) || touches(text).length > 0 ? "rule" : "fact"

export type Relation = {
	/** covered: the old one says it already. related: maybe the same thing; not for us to decide. */
	as: "same" | "covered" | "replaces" | "related"
	why: string
}

type Compared = { text: string; topic?: string | null; kind: Kind }

/** What saving `next` means for `old`, already saved. Null: nothing to do with each other. */
export function relate(old: Compared, next: Compared): Relation | null {
	const before = words(old.text)
	const after = words(next.text)
	if (before.join(" ") === after.join(" "))
		return { as: "same", why: "same words" }
	const topic = next.topic || topicOf(next.text)
	if (topic && topic === (old.topic || topicOf(old.text)))
		return { as: "replaces", why: `newer ${topic}` }

	const a = content(old.text)
	const b = content(next.text)
	if (!a.size || !b.size) return null
	const gone = minus(a, b)
	const added = minus(b, a)
	const opposite = against(old.text) !== against(next.text)
	if (!gone.length && !added.length)
		return {
			as: "replaces",
			why: opposite ? "says the opposite" : "reworded",
		}
	const shared = a.size - gone.length
	const overlap = shared / (shared + gone.length + added.length)
	if (!opposite && overlap >= 0.8) {
		if (!gone.length) return { as: "replaces", why: "says more" }
		if (!added.length)
			return next.kind === "rule"
				? { as: "replaces", why: "reworded" }
				: { as: "covered", why: "already says it" }
	}
	// "At most 5 bullets" and "at most 3 bullets". Not for facts: server 1 isn't server 2.
	if (
		!opposite &&
		old.kind === "rule" &&
		next.kind === "rule" &&
		shared > 0 &&
		gone.length > 0 &&
		added.length > 0 &&
		[...gone, ...added].every(isNumber)
	)
		return { as: "replaces", why: "newer number" }
	// "Write the copy in Hindi" and "write the copy in English": the same but for one setting.
	const changed =
		!opposite && !against(next.text) && gone.length > 0 && added.length > 0
			? SETTINGS.find(({ value }) =>
					[...gone, ...added].every(word => value.has(word)),
				)
			: undefined
	if (changed && old.kind === "rule" && next.kind === "rule")
		return { as: "replaces", why: `newer ${changed.topic}` }
	const settings = touches(old.text)
	if (
		overlap >= 0.5 ||
		(old.kind === "rule" &&
			next.kind === "rule" &&
			touches(next.text).some(setting => settings.includes(setting)))
	)
		return { as: "related", why: "about the same thing" }
	return null
}

// ---- what people write -------------------------------------------------------------------------

/** What they typed, without what they pasted or quoted. */
const typed = (text: string) =>
	text
		.replace(/```[\s\S]*?(?:```|$)/g, " ")
		.replace(/^\s*(?:>|&gt;).*$/gm, "")

/** Who a sentence is said to ("@laddu always…"), which isn't part of what it asks. */
const ADDRESSED = /^(?:(?:<@[A-Z0-9]+(?:\|[^>]*)?>|@you\b)[\s,:]*)+/

export const sentences = (text: string) =>
	typed(text)
		.split(/(?<=[.!?।])\s+|\n+/)
		.map(sentence => sentence.trim().replace(ADDRESSED, ""))
		.filter(Boolean)

const asks = (sentence: string) =>
	/\?\W*$/.test(sentence) &&
	!/\b(can|could|will|would) you\b|\bplease\b/i.test(sentence)

/** Where a clause starts, so "it always fails" isn't taken for "always fail". */
const CLAUSE = String.raw`(?:^|[,;:.—–-]\s*|\b(?:please|pls|and|but|so|also|just)\s+|\byou (?:should|must|need to|have to|can)\s+)`
const LASTING = [
	new RegExp(`${CLAUSE}(?:always|never)\\s+(?!mind\\b)\\w+`, "i"),
	/\b(?:from now on|from here on|going forward)\b/i,
	/\b(?:in (?:the )?future|next time),?\s+(?:please|pls|always|never|don['’]?t|do not|use|only|just)\b/i,
	/\bremember (?:that|to|this)\b|\b(?:please|pls) remember\b/i,
	/\b(?:hamesha|aage se|aaj se|ab se|yaad rakh\w*)\b|\bkabhi (?:bhi )?(?:mat|nahi|na)\b/i,
]
const REPEATED =
	/\bi(?:['’]ve| have)? (?:already )?told you\b|\bi(?:['’]ve| have)? already (?:said|told|asked)\b|\b(?:like|as) i said\b|\bhow many times\b|\bi keep (?:telling|asking|saying)\b|\btold you (?:before|already|so many)\b|\bkitni baar\b/i

/** An instruction meant to outlast the message, in their words. */
export type Standing = {
	quote: string
	/** They say they've asked for it before. */
	repeated: boolean
}

const MAX_QUOTE = 240
const quoted = (sentence: string) =>
	sentence.length > MAX_QUOTE
		? `${sentence.slice(0, MAX_QUOTE - 1)}…`
		: sentence

/** The standing instruction in what someone wrote, if it looks like it has one. */
export function standingIn(text: string): Standing | null {
	let found: Standing | null = null
	for (const sentence of sentences(text)) {
		if (asks(sentence)) continue
		if (REPEATED.test(sentence))
			return { quote: quoted(sentence), repeated: true }
		if (!found && LASTING.some(pattern => pattern.test(sentence)))
			found = { quote: quoted(sentence), repeated: false }
	}
	return found
}

const LIMITING = new RegExp(
	`${CLAUSE}(?:don['’]?t|do not|only|avoid|make sure|ensure|use|keep|stick to|no more|without)\\b|\\bmust(?:n['’]?t)?\\b|\\binstead of\\b|\\b(?:at most|no more than)\\b|\\bshould(?:n['’]?t| not| only)\\b|^no\\b(?!\\W*$)`,
	"i",
)

export type Said = { at: string; text: string }

/**
 * What still limits the work in a long thread: the instructions in someone's earlier messages, in
 * their own words, oldest first. One that a later message replaces is left out; over budget, the
 * passing ones go before the lasting ones, and older before newer.
 */
export function threadRules(
	messages: Said[],
	budget = { chars: 2000, entries: 12 },
): { rules: Said[]; left: number } {
	const found: (Said & { lasting: boolean; order: number })[] = []
	for (const { at, text } of messages)
		for (const sentence of sentences(text)) {
			if (asks(sentence)) continue
			const lasting = standingIn(sentence) !== null
			if (!lasting && !LIMITING.test(sentence)) continue
			const next = { text: sentence, kind: "rule" as const }
			for (const [index, old] of [...found.entries()].reverse()) {
				const relation = relate({ text: old.text, kind: "rule" }, next)
				if (relation && relation.as !== "related")
					found.splice(index, 1)
			}
			found.push({
				at,
				text: quoted(sentence),
				lasting,
				order: found.length ? found.at(-1)!.order + 1 : 0,
			})
		}
	let chars = 0
	const kept = found
		.toSorted(
			(a, b) =>
				Number(b.lasting) - Number(a.lasting) || b.order - a.order,
		)
		.filter((rule, index) => {
			if (index >= budget.entries) return false
			if (chars + rule.text.length > budget.chars) return false
			chars += rule.text.length
			return true
		})
		.sort((a, b) => a.order - b.order)
	return {
		rules: kept.map(({ at, text }) => ({ at, text })),
		left: found.length - kept.length,
	}
}

// ---- relevance ---------------------------------------------------------------------------------

/** Words in so many requests and descriptions that sharing one says nothing. */
const COMMON = stems(
	`help need make create check show get give send file work thing task new run add find look tell
	know let go see now today tomorrow slack laddu hi hello hey thanks skill skills any all some one
	when asks asked asking them it out time way want`,
)
const telling = (text: string) =>
	new Set(
		[...content(text)].filter(
			word => !COMMON.has(word) && !isNumber(word) && word.length > 1,
		),
	)

/** The telling words of a request that a text has too, as the request spells them. */
export const shared = (request: string, text: string): string[] => {
	const about = telling(text)
	return spelled(request, word => about.has(word))
}

const spelled = (request: string, wanted: (word: string) => boolean) => {
	const found = new Map<string, string>()
	const about = telling(request)
	for (const word of split(request)) {
		const root = stem(word)
		if (about.has(root) && wanted(root) && !found.has(root))
			found.set(root, word)
	}
	return [...found.values()]
}

export type Skill = { name: string; description: string }
export type Match = Skill & { score: number; words: string[] }

/**
 * The skills a request is most likely about, best first. Rarer words count for more, and words in a
 * skill's name count double. One shared word isn't enough, unless it's the skill's whole name.
 */
export function matchSkills(
	skills: Skill[],
	request: string,
	most = 3,
): Match[] {
	const wanted = telling(request)
	if (!wanted.size) return []
	const docs = skills.map(skill => ({
		skill,
		name: telling(skill.name.replaceAll("-", " ")),
		all: telling(`${skill.name.replaceAll("-", " ")} ${skill.description}`),
	}))
	const weight = (word: string) => {
		const having = docs.filter(({ all }) => all.has(word)).length
		return Math.log(1 + (docs.length - having + 0.5) / (having + 0.5))
	}
	return docs
		.flatMap(({ skill, name, all }) => {
			const matched = [...wanted].filter(word => all.has(word))
			const named = name.size > 0 && !minus(name, wanted).length
			if (matched.length < 2 && !named) return []
			const score = matched.reduce(
				(sum, word) => sum + weight(word) * (name.has(word) ? 2 : 1),
				0,
			)
			return [
				{
					...skill,
					score: Math.round(score * 100) / 100,
					words: spelled(request, word => all.has(word)),
				},
			]
		})
		.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name))
		.slice(0, most)
}
