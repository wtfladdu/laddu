/**
 * The agent's instructions (agent-home/AGENTS.md), without the parts for tools this bot isn't set up
 * with: `<!-- if microsoft -->` … `<!-- end -->`, or `if microsoft|codecommit` for either. An agent told about a
 * tool it doesn't have tries to use it, and every line is read on every turn.
 */
import type { BotConfig } from "../config"

export type Extra = "microsoft" | "codecommit" | "desktop" | "artifacts"

/** What this bot is set up with. */
export const extrasOf = (config: BotConfig): Set<Extra> =>
	new Set([
		...(config.microsoft ? ["microsoft" as const] : []),
		...(config.codeCommit ? ["codecommit" as const] : []),
		...(config.desktop ? ["desktop" as const] : []),
		...(config.artifacts ? ["artifacts" as const] : []),
	])

/** Commands (runtime/) that only do something with one of these set up. */
export const TOOL_NEEDS: Record<string, Extra[]> = {
	ado: ["microsoft"],
	ms: ["microsoft"],
	code: ["microsoft", "codecommit"],
	"laddu-artifact": ["artifacts"],
}

export const hasTool = (name: string, extras: Set<Extra>) =>
	TOOL_NEEDS[name]?.some(extra => extras.has(extra)) ?? true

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
