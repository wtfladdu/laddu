const MARKER = /^\[REACT:([a-z0-9_+'-]+)\]$/i

/**
 * How an agent answers with only a reaction: a reply that is just `[REACT:<emoji name>]`. Models
 * sometimes write one above or below a real answer too. The answer is what they need then, so the
 * marker's line is dropped. Anywhere else (inside a sentence) it's text like any other.
 */
export function readReaction(reply: string): {
	reaction?: string
	text: string
} {
	const lines = reply.trim().split("\n")
	const first = lines[0]!.trim().match(MARKER)?.[1]
	const last = lines.at(-1)!.trim().match(MARKER)?.[1]
	if (!first && !last) return { text: reply }
	const text = lines
		.slice(first ? 1 : 0, last ? -1 : undefined)
		.join("\n")
		.trim()
	return text
		? { text }
		: { reaction: (first ?? last)!.toLowerCase(), text: "" }
}
