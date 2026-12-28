/**
 * Keeps a long thread within reach. A thread that's new to the agent (its first turn there, a
 * switch of agents, a conversation the agent lost) would otherwise arrive whole, however long, and
 * the agent's own compaction then decides what survives. This cuts the middle instead, by fixed
 * rules, and what the person asked for along the way is said again in full (threadRules).
 */

/** About 15,000 tokens: hundreds of ordinary messages. Threads under it are shown whole. */
export const THREAD_BUDGET = 60_000
/** Over budget, one message shows this much of its start and end (a pasted log, a long reply). */
const HEAD = 1500
const TAIL = 500

export type Line = { ts: string; text: string }

const at = (ts: string) =>
	new Date(Number(ts) * 1000).toISOString().slice(0, 16).replace("T", " ")

const shorten = (text: string) =>
	text.length > HEAD + TAIL + 100
		? `${text.slice(0, HEAD)} […${(text.length - HEAD - TAIL).toLocaleString("en")} characters left out…] ${text.slice(-TAIL)}`
		: text

/**
 * The thread's opening and its newest messages, whole when it fits. The last message, which is the
 * request, is never cut. `left` are the ones it leaves out; `gap` stands in for them.
 */
export function condense(
	lines: Line[],
	/** How to read the rest. */
	command: string,
	budget = THREAD_BUDGET,
): { lines: string[]; left: Set<string> } {
	const size = (all: { text: string }[]) =>
		all.reduce((sum, { text }) => sum + text.length + 1, 0)
	if (size(lines) <= budget || lines.length < 2)
		return { lines: lines.map(({ text }) => text), left: new Set() }

	const last = lines.at(-1)!
	const short = [
		...lines
			.slice(0, -1)
			.map(({ ts, text }) => ({ ts, text: shorten(text) })),
		last,
	]
	const opening = short[0]!
	let used = size([opening, last])
	let from = short.length - 1
	while (from > 1 && used + short[from - 1]!.text.length + 1 <= budget)
		used += short[--from]!.text.length + 1
	const gone = short.slice(1, from)
	if (!gone.length)
		return { lines: short.map(({ text }) => text), left: new Set() }
	return {
		lines: [
			opening.text,
			`[${gone.length} messages from ${at(gone[0]!.ts)} to ${at(gone.at(-1)!.ts)} UTC left out to keep this short. Don't guess what they said: if the request depends on them, read them with \`${command}\`.]`,
			...short.slice(from).map(({ text }) => text),
		],
		left: new Set(gone.map(({ ts }) => ts)),
	}
}
