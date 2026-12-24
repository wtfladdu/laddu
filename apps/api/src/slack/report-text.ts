import { parser } from "@lezer/markdown"

/** Web API report text can mix Slack mentions and mrkdwn with Markdown from an agent.
 * Only translate Markdown links and bold. Parsing keeps code and nested URL parentheses intact.
 */
export function reportText(text: string) {
	if (!/\]\(|\*\*|__/.test(text)) return text
	let result = ""
	let offset = 0
	parser.parse(text).iterate({
		enter({ name, node, from, to }) {
			if (
				name === "EmphasisMark" &&
				node.parent?.name === "StrongEmphasis"
			) {
				result += text.slice(offset, from) + "*"
				offset = to
			}
			if (name !== "Link") return
			const url = node.getChild("URL")
			const end = node.getChildren("LinkMark")[1]
			if (!url || !end) return false
			const href = text.slice(url.from, url.to).replace(/^<(.+)>$/, "$1")
			if (!/^https?:\/\/[^\s<>|]+$/i.test(href)) return false
			const label = text.slice(from + 1, end.from)
			if (/[<>|\n]/.test(label)) return false
			result +=
				text.slice(offset, from) +
				(label ? `<${href}|${label}>` : `<${href}>`)
			offset = to
			return false
		},
	})
	return result + text.slice(offset)
}
