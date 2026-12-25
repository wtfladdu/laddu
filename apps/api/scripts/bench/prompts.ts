/**
 * What laddu puts in the model's context, built by the bot's own code from a made-up workspace:
 * the fixed part (instructions, skills, the desktop's tools) and each turn's message. Shared by the
 * token audit (tokens.ts), the harness check (harness.ts) and the budget test (src/agent/tokens.test.ts).
 * Nothing here reaches Slack, Docker or a model.
 */
import type { App } from "@slack/bolt"
import { countTokens } from "gpt-tokenizer/encoding/o200k_base"
import { type Extra, renderPersona } from "../../src/agent/persona"
import {
	loadMemory,
	memoryGiven,
	saveAttachments,
	turnPrompt,
} from "../../src/agent/turn"
import type { Session } from "../../src/sessions"
import {
	answerMark,
	buildTurnInput,
	type Trigger,
} from "../../src/slack/context"

const api = Bun.fileURLToPath(new URL("../../", import.meta.url))

export type Size = { bytes: number; tokens: number }
/** o200k_base: exact for OpenAI models; other providers' tokenizers count somewhat differently. */
export const size = (text: string): Size => ({
	bytes: new TextEncoder().encode(text).length,
	tokens: countTokens(text),
})

// ---- the fixed part --------------------------------------------------------------------------

/** The setups worth measuring: what most bots run, one without the desktop, and everything on. */
export const SETUPS: Record<string, Extra[]> = {
	light: [],
	default: ["desktop"],
	everything: ["desktop", "microsoft", "codecommit"],
}

export const persona = async (extras: Extra[]) =>
	renderPersona(
		await Bun.file(`${api}agent-home/AGENTS.md`).text(),
		new Set(extras),
	)

/** The instructions by `## ` section. */
export function sections(text: string): [string, string][] {
	return text
		.split(/^(?=## )/m)
		.map(part => [
			part.startsWith("## ")
				? part.slice(3, part.indexOf("\n"))
				: "Opening",
			part,
		])
}

/** Built-in skills as agents list them: name, description and path. */
export async function skillsIndex(): Promise<string> {
	const lines: string[] = []
	for await (const path of new Bun.Glob("*/SKILL.md").scan(
		`${api}agent-home/skills`,
	)) {
		const text = await Bun.file(`${api}agent-home/skills/${path}`).text()
		const [, name] = text.match(/^name: (.*)$/m) ?? []
		const [, description] = text.match(/^description: (.*)$/m) ?? []
		lines.push(
			`- ${name}: ${description} (file: /home/laddu/.agents/skills/laddu/${path})`,
		)
	}
	return lines.sort().join("\n")
}

/** The desktop MCP server's tool list, as it answers `tools/list` (which starts no desktop). */
export async function desktopTools(): Promise<string> {
	const request = JSON.stringify({
		jsonrpc: "2.0",
		id: 1,
		method: "tools/list",
	})
	const answer =
		await Bun.$`python3 ${api}runtime/desktop mcp < ${new Blob([`${request}\n`])}`.text()
	return JSON.stringify(JSON.parse(answer).result.tools)
}

// ---- a made-up workspace ---------------------------------------------------------------------

const TEAM = "T0BENCH01"
const BOT = "U0BENCHBOT"
const PEOPLE = {
	U0BENCHASH: "Asha Rao",
	U0BENCHBEN: "Ben Ortiz",
	U0BENCHCHI: "Chi Nguyen",
	U0BENCHDEE: "Dee Walsh",
}
const ASHA = "U0BENCHASH"
const DAY = Date.UTC(2026, 11, 14, 9, 0) / 1000
const at = (minutes: number) => `${DAY + minutes * 60}.000100`

type Message = { ts: string; user: string; text: string; reply_count?: number }

const TALK = [
	"Morning all, the staging deploy from last night finished but two of the smoke checks are still red.",
	"Which ones? I only see the invoice export failing on my side.",
	"Invoice export and the webhook retry one. The export looks like a timeout, not a wrong result.",
	"I bumped the timeout to 90s on Friday, it might not have reached staging yet.",
	"It hasn't, staging is still on 4.18.2. Can someone cut 4.18.3?",
	"On it. Changelog has the export fix, the new audit log filter and the copy changes from design.",
	"Please leave the audit log filter out, legal hasn't signed off on the retention wording.",
	"OK, reverted that commit on the release branch. <@U0BENCHBEN> can you double check?",
	"Checked, looks right. 4.18.3 is building now, should be on staging in ten minutes or so.",
	"Customer note: Northwind asked again when the export will be fixed, they need it before their month end on the 18th.",
	"I told them Wednesday at the latest. Let's not slip on this one.",
	"Staging is on 4.18.3. Export passes in 41s, webhook retry still fails with a 502 from the partner sandbox.",
	"The 502 is on their end, their status page says degraded since 07:20. I'd ship without waiting for it.",
	"Agree, it's behind a flag in production anyway.",
	"Then the plan is production at 16:00 today, <@U0BENCHCHI> on call, rollback is 4.18.1.",
	"Works for me. I'll post in the release channel at 15:45 and again when it's done.",
	"Can we also get a short summary for Northwind that doesn't mention the partner issue?",
	"Yes, and the numbers: 1,284 exports failed since the 9th, all of them can be re-run safely.",
	"I'll re-run them after the deploy. Takes about 20 minutes, nobody needs to do anything.",
]
const names = Object.keys(PEOPLE)
const talk = (count: number, long = false): Message[] =>
	Array.from({ length: count }, (_, index) => ({
		ts: at(index * 3),
		user: names[index % names.length]!,
		text: long
			? Array.from(
					{ length: 4 },
					(_, part) => TALK[(index * 5 + part) % TALK.length],
				).join(" ")
			: TALK[index % TALK.length]!,
	}))

function client(messages: Message[], other: Message[] = []) {
	const pick = (channel: string) =>
		channel === "C0BENCHOPS" ? other : messages
	return {
		users: {
			info: async ({ user }: { user: string }) => ({
				user: {
					profile: {
						display_name:
							PEOPLE[user as keyof typeof PEOPLE] ?? user,
					},
					tz: "Asia/Kolkata",
				},
			}),
		},
		conversations: {
			info: async ({ channel }: { channel: string }) => ({
				channel:
					channel === "C0BENCHOPS"
						? { id: channel, name: "ops", is_channel: true }
						: { id: channel, name: "releases", is_private: true },
			}),
			members: async () => ({ members: names }),
			replies: async () => ({ messages }),
			history: async ({
				channel,
				limit,
				oldest,
			}: {
				channel: string
				limit: number
				oldest?: string
			}) => ({
				messages: pick(channel)
					.filter(message => !oldest || message.ts >= oldest)
					.slice(-limit)
					.reverse(),
			}),
		},
	} as unknown as App["client"]
}

/** What `memory show` prints for someone laddu has known for a while. */
async function memoryShown(): Promise<string> {
	const dir = (await Bun.$`mktemp -d`.text()).trim()
	await Bun.write(
		`${dir}/USER.md`,
		[
			"Asha Rao, release manager at Contoso, based in Pune (Asia/Kolkata). Works mostly with Ben (backend), Chi (SRE) and Dee (design).",
			"Prefers short answers in plain English: the result first, then at most three bullets. No emoji.",
			"Wants dates as 'Wed 17 Dec' and times in IST.",
			"For customer notes: friendly, no internal names, never mention partner incidents.",
		].join("\n§\n"),
	)
	await Bun.write(
		`${dir}/MEMORY.md`,
		[
			"Releases: staging first, then production at 16:00 IST with a named on-call; the rollback version goes in the announcement.",
			"Repos are on GitHub under contoso; the export service is contoso/invoice-export, main is protected.",
			"Weekly release report: CSV with version, date, owner, incidents; she reviews it on Mondays.",
			"Northwind is the largest customer; their month end is the 18th.",
			"The staging status page needs a login that is saved in the browser on the desktop.",
		].join("\n§\n"),
	)
	const shown = await Bun.$`python3 ${api}runtime/memory show`
		.env({
			...Bun.env,
			LADDU_MEMORY_DIR: dir,
			LADDU_AUDIENCE: "dm:bench",
		})
		.text()
	await Bun.$`rm -rf ${dir}`.quiet()
	return shown
}

// ---- turns -----------------------------------------------------------------------------------

export type Scenario =
	"dm" | "mention" | "thread" | "long-thread" | "mentioned-channel" | "file"

const trigger = (channel: string, message: Message, threadTs?: string) =>
	({
		channel,
		ts: message.ts,
		threadTs,
		isDm: channel.startsWith("D"),
		teamId: TEAM,
		userId: ASHA,
		text: message.text,
	}) satisfies Trigger

/** laddu's answer each turn, as its Slack message has it after the progress title. */
const ANSWER =
	"Here's the note for Northwind. Two things are left before 16:00: the on-call check and the announcement."
const memory = memoryShown()
let conversations = 0

/**
 * The exact messages an agent gets over `turns` turns of one conversation, first turn first. Each
 * later turn is one short follow-up after laddu's own reply.
 */
export async function conversation(
	scenario: Scenario,
	turns = 1,
): Promise<string[]> {
	const threadId = `bench-${++conversations}`
	const ask =
		"Write the Northwind summary, and tell me what's left before 16:00."
	const before =
		scenario === "dm" || scenario === "file"
			? []
			: scenario === "long-thread"
				? talk(400, true)
				: scenario === "mentioned-channel"
					? talk(3)
					: talk(19)
	const channel = scenario === "dm" ? "D0BENCHDM1" : "C0BENCHREL"
	const inThread = scenario !== "dm" && scenario !== "mention"
	const messages: Message[] = [
		...before,
		{
			ts: at(3000),
			user: ASHA,
			text:
				scenario === "mentioned-channel"
					? `<@${BOT}> what happened in <#C0BENCHOPS|ops> this week?`
					: `<@${BOT}> ${ask}`,
		},
	]
	const threadTs = messages[0]!.ts
	const other = talk(100).map((message, index) =>
		index % 5 ? message : { ...message, reply_count: 0 },
	)
	let session: Session | undefined
	const sent: string[] = []
	for (let turn = 1; turn <= turns; turn++) {
		if (turn > 1)
			messages.push(
				{
					ts: at(3000 + turn * 10 - 5),
					user: BOT,
					text: `Done in 9s ${ANSWER}`,
				},
				{
					ts: at(3000 + turn * 10),
					user: ASHA,
					text: `Make it a bit shorter, and add the re-run numbers (round ${turn}).`,
				},
			)
		const last = messages.at(-1)!
		const input = await buildTurnInput({
			client: client(messages, other),
			trigger: trigger(
				channel,
				last,
				inThread || turn > 1 ? threadTs : undefined,
			),
			session,
			botUserId: BOT,
			contextMessages: 20,
		})
		session = {
			threadId,
			lastSeenTs: last.ts,
			replied: answerMark(ANSWER),
		} as Session
		const { note } = await saveAttachments(
			scenario === "file" && turn === 1
				? [
						{
							fileName: "F0BENCH-exports.csv",
							title: "exports.csv",
							data: new Uint8Array(),
							image: false,
						},
					]
				: [],
			async file => `/home/laddu/workspace/slack-files/${file.fileName}`,
			true,
		)
		const saved = await loadMemory(input.audience, () => memory)
		sent.push(
			turnPrompt({
				threadId: turn > 1 ? threadId : undefined,
				memory: saved,
				input: input.text,
				files: note,
				outbox: `/home/laddu/workspace/slack-outbox/2026-12-14-10-0${turn}-00-ab1${turn}`,
			}),
		)
		memoryGiven(threadId, saved)
	}
	return sent
}

/** A turn's message by what each part is for. */
export function turnSections(text: string): [string, string][] {
	const kinds: [string, RegExp][] = [
		["Saved memory", /^<memory-context>/],
		["Request context", /^(<slack-request-context>|Audience boundary)/],
		["People", /^People here/],
		["Request", /^<current-slack-request>/],
		["Files and outbox", /^(Files attached|To send final files|Outbox)/],
	]
	const found = new Map<string, string[]>()
	let open: string | null = null
	for (const part of text.split("\n\n")) {
		const kind: string =
			open ??
			kinds.find(([, start]) => start.test(part))?.[0] ??
			"Slack messages"
		found.set(kind, [...(found.get(kind) ?? []), part])
		// Memory holds blank lines of its own.
		if (kind === "Saved memory")
			open = part.includes("</memory-context>") ? null : kind
	}
	return [...found].map(([kind, parts]) => [kind, parts.join("\n\n")])
}
