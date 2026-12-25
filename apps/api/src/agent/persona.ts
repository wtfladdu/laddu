/**
 * The agent's instructions (agent-home/AGENTS.md), without the parts for what this bot has turned
 * off: `<!-- if desktop -->` … `<!-- end -->`. An agent told about a tool it doesn't have tries to use
 * it, and every line is read on every turn. Plugins bring their own (plugins/layout.ts).
 */
import type { BotConfig } from "../config"

export type Extra = "desktop"

/** What this bot is set up with. */
export const extrasOf = (config: BotConfig): Set<Extra> =>
	new Set([...(config.desktop ? ["desktop" as const] : [])])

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
