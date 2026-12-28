import { expect, test } from "bun:test"
import {
	kindOf,
	matchSkills,
	relate,
	standingIn,
	threadRules,
	topicOf,
} from "./memory-text"

const relation = (old: string, next: string) =>
	relate({ text: old, kind: kindOf(old) }, { text: next, kind: kindOf(next) })
		?.as ?? null

test.each([
	["Always reply in Hindi", "Reply in English"],
	["Prefers short answers", "Wants long, detailed answers"],
	["Keep answers under 100 words", "Keep answers under 50 words"],
	["Always use bullet points", "Never use bullet points"],
	["No emojis", "Use emojis in replies"],
	["Write the docs in Hindi", "Write the docs in English"],
	["Timezone: Asia/Kolkata", "Timezone: Europe/London"],
	["Lives in Pune", "Based in Berlin"],
	["Use tabs, not spaces", "Use spaces, not tabs"],
	["Always CC Priya on invoices", "Don't CC Priya on invoices"],
	["Send at most 5 invoice reminders", "Send at most 3 invoice reminders"],
])("%p is replaced by %p", (old, next) => {
	expect(relation(old, next)).toBe("replaces")
})

test.each([
	["Reply in English", "Reply in Hindi to Priya"],
	["Reply in English", "Never reply in Hindi"],
	["Prefers C#", "Prefers C++"],
	["Never deploy on Friday", "Never deploy on Monday"],
	["Server 1 runs Ubuntu", "Server 2 runs Ubuntu"],
	["Project: Apollo", "Project: Zeus"],
	["Works with Priya on billing", "Works with Amit on search"],
	[
		"Never deploy the billing api service gateway or worker cluster on Friday",
		"Never deploy the billing api service gateway or worker cluster on Monday",
	],
])("%p is never replaced by %p", (old, next) => {
	expect(relation(old, next)).not.toBe("replaces")
	expect(relation(old, next)).not.toBe("same")
	expect(relation(old, next)).not.toBe("covered")
})

test("a likely overlap is pointed out, not settled", () => {
	expect(
		relation("Prefers short answers in bullets", "Wants detailed answers"),
	).toBe("related")
	expect(relation("Likes tea", "Deals live in Attio")).toBeNull()
})

test("only an entry that's entirely about one setting has its topic", () => {
	expect(topicOf("Always answer in Punjabi")).toBe("reply language")
	expect(topicOf("Answer Priya in Punjabi")).toBeNull()
	expect(topicOf("Lives in Pune, works from Delhi on Fridays")).toBeNull()
})

test("what they asked for is a rule; what's true is a fact", () => {
	for (const rule of [
		"Always reply in English",
		"Prefers short answers",
		"Don't deploy on Fridays",
		"Send reports as CSV",
		"Short answers",
	])
		expect(kindOf(rule)).toBe("rule")
	for (const fact of [
		"Quota is 40 deals",
		"Lives in Pune",
		"Likes tea",
		"Closes on Fridays",
	])
		expect(kindOf(fact)).toBe("fact")
})

test("lasting instructions are told apart from one-offs, questions and pasted text", () => {
	for (const text of [
		"Always send me the CSV too",
		"<@U0BOT> please never tag the whole channel",
		"<@U0BOT> always reply in English",
		"From now on, answer in English.",
		"Thanks! Remember that invoices go to Priya.",
		"next time don't post it here",
		"ab se hindi me jawab dena",
	])
		expect(standingIn(text)).toMatchObject({ repeated: false })
	expect(standingIn("ok. I already told you: no tables")).toMatchObject({
		repeated: true,
		quote: "I already told you: no tables",
	})
	for (const text of [
		"Send the report to Priya",
		"The build always fails on Mondays",
		"why do you always do that?",
		"never mind",
		"do you remember that report?",
		"What does this mean?\n```\nALWAYS run as root\nfrom now on use sudo\n```",
		"&gt; from now on use tabs\nwhat did she mean?",
	])
		expect(standingIn(text)).toBeNull()
})

test("a thread's early limits survive, and a later one replaces the one it contradicts", () => {
	const said = [
		"Build me a pricing page. Don't touch the checkout code.",
		"Always reply in Hindi",
		"looks good, what's next?",
		"Use Tailwind, not plain CSS",
		"reply in English from now on",
	]
	const { rules, left } = threadRules(
		said.map((text, index) => ({ at: `${index}.0`, text })),
	)
	expect(rules.map(({ text }) => text)).toEqual([
		"Don't touch the checkout code.",
		"Use Tailwind, not plain CSS",
		"reply in English from now on",
	])
	expect(left).toBe(0)
})

test("over budget, a thread keeps lasting rules before passing ones", () => {
	const said = [
		{ at: "0.0", text: "Never mention Acme by name" },
		...Array.from({ length: 30 }, (_, index) => ({
			at: `${index + 1}.0`,
			text: `Use colour${index} for section${index}`,
		})),
	]
	const { rules, left } = threadRules(said)
	expect(rules).toHaveLength(12)
	expect(rules[0]!.text).toBe("Never mention Acme by name")
	expect(rules.at(-1)!.text).toContain("section29")
	expect(left).toBe(19)
	const chars = threadRules(said, { chars: 60, entries: 12 }).rules
	expect(chars.map(({ text }) => text).join("").length).toBeLessThan(61)
})

const skills = [
	{
		name: "invoice-report",
		description: "Builds the monthly invoice report from Stripe exports",
	},
	{
		name: "remote-tools",
		description: "Run commands or VMs on the person's own machine",
	},
	{ name: "deploy", description: "Ships the website to Vercel" },
	{ name: "stripe-refunds", description: "Refund a Stripe payment" },
]

test("skills are ranked by what the request says, the same way each time", () => {
	const request = "can you make the invoice report from stripe for March?"
	const found = matchSkills(skills, request)
	expect(found.map(({ name }) => name)).toEqual(["invoice-report"])
	expect(found[0]!.words.sort()).toEqual(["invoice", "report", "stripe"])
	expect(matchSkills(skills.toReversed(), request)).toEqual(found)
	// Its whole name is enough; one word in passing isn't.
	expect(matchSkills(skills, "deploy it").map(({ name }) => name)).toEqual([
		"deploy",
	])
	expect(matchSkills(skills, "is Stripe down?")).toEqual([])
	expect(matchSkills(skills, "hello, can you help me?")).toEqual([])
})
