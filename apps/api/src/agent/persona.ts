/**
 * The agent's instructions (agent-home/AGENTS.md) and its guides (agent-home/guides, printed by the
 * `guide` command), without the parts for tools this bot isn't set up with: `<!-- if microsoft -->` …
 * `<!-- end -->`, or `if microsoft|codecommit` for either. An agent told about a tool it doesn't have
 * tries to use it.
 *
 * Every conversation starts with AGENTS.md and carries it on every model call, so it holds only what
 * any turn can need; how to use one tool goes in its guide. It has to stay the same from turn to turn
 * too: anything that changes (a time, a channel, a name) belongs in the turn's message (turn.ts), or
 * providers can't reuse their cache of what follows it. tokens.test.ts holds both.
 */
import type { BotConfig } from "../config"

export type Extra = "microsoft" | "codecommit" | "desktop"

/** What this bot is set up with. */
export const extrasOf = (config: BotConfig): Set<Extra> =>
	new Set([
		...(config.microsoft ? ["microsoft" as const] : []),
		...(config.codeCommit ? ["codecommit" as const] : []),
		...(config.desktop ? ["desktop" as const] : []),
	])

/** Commands (runtime/) that only do something with one of these set up. */
export const TOOL_NEEDS: Record<string, Extra[]> = {
	ado: ["microsoft"],
	ms: ["microsoft"],
	code: ["microsoft", "codecommit"],
}

export const hasTool = (name: string, extras: Set<Extra>) =>
	TOOL_NEEDS[name]?.some(extra => extras.has(extra)) ?? true

/** The guides that need one of these set up; the rest are for every bot. */
export const GUIDE_NEEDS: Record<string, Extra[]> = {
	computer: ["desktop"],
	ado: ["microsoft"],
	ms: ["microsoft"],
	code: ["microsoft", "codecommit"],
}

/** Writes the instructions (persona.md) and guides (guides/) every container reads into `out`. */
export async function writePersona(
	workdir: string,
	out: string,
	extras: Set<Extra>,
): Promise<void> {
	await Bun.write(
		`${out}/persona.md`,
		renderPersona(await Bun.file(`${workdir}/AGENTS.md`).text(), extras),
		{ createPath: true },
	)
	// Cleared first, so a guide that was renamed or whose tool was turned off is gone.
	await Bun.$`rm -rf ${out}/guides && mkdir -p ${out}/guides`.quiet()
	// A deployment's own persona folder (CODEX_WORKDIR) may have none.
	for (const path of await Array.fromAsync(
		new Bun.Glob("guides/*.md").scan({ cwd: workdir }),
	)) {
		const topic = path.replace(/^.*\/|\.md$/g, "")
		if (GUIDE_NEEDS[topic]?.some(extra => extras.has(extra)) === false)
			continue
		await Bun.write(
			`${out}/${path}`,
			renderPersona(await Bun.file(`${workdir}/${path}`).text(), extras),
		)
	}
}

export function renderPersona(text: string, extras: Set<Extra>): string {
	const kept: string[] = []
	let showing = true
	let inside = false
	for (const line of text.split("\n")) {
		const condition = line.match(/^<!-- if ([a-z|]+) -->$/)?.[1]
		if (condition) {
			if (inside) throw new Error("persona: an `if` inside another")
			inside = true
			showing = condition
				.split("|")
				.some(extra => extras.has(extra as Extra))
		} else if (line === "<!-- end -->") {
			if (!inside) throw new Error("persona: an `end` without its `if`")
			inside = false
			showing = true
		} else if (showing) kept.push(line)
	}
	if (inside) throw new Error("persona: an `if` without its `end`")
	return kept.join("\n").replace(/\n{3,}/g, "\n\n")
}
