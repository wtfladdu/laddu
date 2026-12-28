/**
 * Counts every token laddu puts in the model's context:
 * `bun scripts/bench/tokens.ts [--json out.json] [--compare before.json]`.
 *
 * The bot's own code builds each prompt (prompts.ts), so what's counted is what's sent. Codex, Claude
 * Code, Antigravity and OpenCode get the same instructions and the same turn message; harness.ts
 * captures what the CLIs add around them. To compare a change, save main's numbers with `--json
 * before.json`, then run it on your branch with `--compare before.json`.
 */
import {
	conversation,
	desktopTools,
	persona,
	sections,
	SETUPS,
	size,
	skillsIndex,
	turnSections,
	type Size,
} from "./prompts"

type Table = Record<string, Size>
const flag = (name: string) => {
	const index = Bun.argv.indexOf(name)
	return index < 0 ? undefined : Bun.argv[index + 1]
}

/** Turns measured, so a follow-up's cost on top of the conversation shows. */
const TURNS = 5

const measured: Record<string, Table> = {}
const tools = size(await desktopTools())
const skills = size(await skillsIndex())
const fixed: Record<string, number> = {}
for (const [setup, extras] of Object.entries(SETUPS)) {
	const text = await persona(extras)
	const table: Table = {}
	for (const [name, part] of sections(text)) table[name] = size(part)
	table["Skills index"] = skills
	if (extras.includes("desktop")) table["Desktop tools"] = tools
	// Counted whole: a token can span two sections.
	const whole = size(text)
	table.Total = {
		bytes:
			whole.bytes +
			skills.bytes +
			(extras.includes("desktop") ? tools.bytes : 0),
		tokens:
			whole.tokens +
			skills.tokens +
			(extras.includes("desktop") ? tools.tokens : 0),
	}
	fixed[setup] = table.Total.tokens
	measured[`Fixed part, ${setup} setup`] = table
}

const messageTable = (text: string): Table => ({
	...Object.fromEntries(
		turnSections(text).map(([name, part]) => [name, size(part)]),
	),
	Total: size(text),
})
const thread = await conversation("thread", TURNS)
const dm = await conversation("dm", TURNS)
const messages: Record<string, string> = {
	"Turn 1, new DM": dm[0]!,
	"Turn 1, channel mention (19 earlier messages)": (
		await conversation("mention")
	)[0]!,
	"Turn 1, thread of 20 messages": thread[0]!,
	"Turn 2, same thread": thread[1]!,
	"Turn 5, same thread": thread[4]!,
	"Turn 1, thread of 401 long messages": (
		await conversation("long-thread")
	)[0]!,
	"Turn 1, #channel mentioned (100 messages)": (
		await conversation("mentioned-channel")
	)[0]!,
}
for (const [name, text] of Object.entries(messages))
	measured[name] = messageTable(text)

const total = (texts: string[]) =>
	texts.reduce((sum, text) => sum + size(text).tokens, 0)
const context: Table = {}
for (const [setup, tokens] of Object.entries(fixed)) {
	context[`${setup}: turn 1, new DM`] = {
		bytes: 0,
		tokens: tokens + total(dm.slice(0, 1)),
	}
	context[`${setup}: turn 1, thread of 20`] = {
		bytes: 0,
		tokens: tokens + total(thread.slice(0, 1)),
	}
	context[`${setup}: turn 5, thread of 20`] = {
		bytes: 0,
		tokens: tokens + total(thread),
	}
}
measured["Everything laddu has put in context by then"] = context

const out = flag("--json")
if (out) await Bun.write(out, `${JSON.stringify(measured, null, "\t")}\n`)
const compare = flag("--compare")
const before: Record<string, Table> | null = compare
	? await Bun.file(compare).json()
	: null

const number = (value: number) => value.toLocaleString("en-US")
const both = ({ bytes, tokens }: Size) =>
	bytes ? `${number(tokens)} (${number(bytes)} B)` : number(tokens)
for (const [title, table] of Object.entries(measured)) {
	console.log(`\n### ${title}\n`)
	const old = before?.[title]
	console.log(
		old
			? "| Section | Before: tokens (bytes) | After | Change |\n| --- | ---: | ---: | ---: |"
			: "| Section | Tokens (bytes) |\n| --- | ---: |",
	)
	for (const name of new Set([
		...Object.keys(old ?? {}).filter(name => name !== "Total"),
		...Object.keys(table).filter(name => name !== "Total"),
		...(table.Total ? ["Total"] : []),
	])) {
		const now = table[name]
		const was = old?.[name]
		const label = name === "Total" ? "**Total**" : name
		if (!old) console.log(`| ${label} | ${both(now!)} |`)
		else {
			const change =
				was && now
					? `${Math.round((now.tokens / was.tokens - 1) * 100)}%`
					: now
						? "new"
						: "gone"
			console.log(
				`| ${label} | ${was ? both(was) : "–"} | ${now ? both(now) : "–"} | ${change} |`,
			)
		}
	}
}
