/** Which Microsoft Graph requests wait for the person's OK, in plain words, and which only read. */
import {
	escape,
	quote,
	record,
	text,
	type ActionRules,
	type Target,
} from "../../src/plugins/sdk"

/** Graph requests in plain words, from what the path and body say; null for the rest. */
function plainGraph(
	method: string,
	path: string,
	body: unknown,
): string | null {
	const data = (body ?? {}) as Record<string, any>
	const message = data.message ?? data
	const recipients = (list: unknown) =>
		(Array.isArray(list) ? list : [])
			.map(r => escape(text(r?.emailAddress?.address)))
			.filter(Boolean)
			.join(", ")
	const content = (value: unknown) =>
		text(value)
			.replace(/<[^>]+>/g, " ")
			.replace(/[ \t]+/g, " ")
			.trim()
	if (method === "DELETE") {
		const what = /\/events\//i.test(path)
			? "a calendar event"
			: /\/messages\//i.test(path)
				? "an email"
				: /\/(drive|items)\//i.test(path)
					? "a file"
					: "something"
		return `Delete ${what} in your Microsoft 365`
	}
	if (/(^|\/)sendMail$/i.test(path)) {
		const to = recipients(message.toRecipients)
		const subject = text(message.subject)
		const said = content(message.body?.content)
		return `Send an email *as you*${to ? ` to ${to}` : ""}${subject ? `, subject "${escape(subject)}"` : ""}${said ? `:\n${quote(said)}` : ""}`
	}
	if (/(^|\/)(reply|replyAll|forward)$/i.test(path)) {
		const kind = /forward$/i.test(path)
			? "Forward an email"
			: "Reply to an email"
		const to = recipients(data.toRecipients ?? message.toRecipients)
		const said = content(data.comment)
		return `${kind} *as you*${to ? ` to ${to}` : ""}${said ? `:\n${quote(said)}` : ""}`
	}
	if (/(^|\/)(chats|channels)\/[^/]+\/messages/i.test(path)) {
		const said = content(data.body?.content)
		return `Send a Teams message *as you*${said ? `:\n${quote(said)}` : ""}`
	}
	if (/(^|\/)(invite|grant)$/i.test(path)) {
		const to = recipients(data.recipients)
		return `Share a file *as you*${to ? ` with ${to}` : ""}`
	}
	if (/(^|\/)createLink$/i.test(path)) return "Make a sharing link for a file"
	if (/\/messages\/[^/]+\/send$/i.test(path))
		return "Send a draft email *as you*"
	return null
}

const graphPath = (body: Record<string, unknown> | null) =>
	text(body?.path).split("?")[0]!

/** Graph requests that send, reply, share or invite as the person. */
const GRAPH_SENDS =
	/(^|\/)(sendMail|send|reply|replyAll|forward|invite|createLink|grant)$|(^|\/)(chats|channels)\/[^/]+\/messages(\/[^/]+\/replies)?$/i

function graphTargets(
	method: string,
	path: string,
	body: unknown,
): Target[] | null {
	// Deletes, replies, Teams chats and sharing links act on IDs nobody types.
	if (method !== "POST") return null
	const data = record(body)
	const message = record(data.message ?? data)
	const lists = /(^|\/)sendMail$/i.test(path)
		? [message.toRecipients, message.ccRecipients, message.bccRecipients]
		: /(^|\/)forward$/i.test(path)
			? [
					data.toRecipients,
					message.toRecipients,
					message.ccRecipients,
					message.bccRecipients,
				]
			: /(^|\/)invite$/i.test(path)
				? [data.recipients]
				: null
	if (!lists) return null
	const emails = lists
		.flatMap(list => (Array.isArray(list) ? list : []))
		.map(entry =>
			text(
				record(record(entry).emailAddress).address ||
					record(entry).email,
			),
		)
	if (emails.some(email => !email)) return null
	return emails.map(email => ({ kind: "person", email }))
}

const methodOf = (body: Record<string, unknown> | null) =>
	(text(body?.method) || "GET").toUpperCase()

export const rules: ActionRules = {
	readsBody: ["request"],
	needsOk({ action, body }) {
		if (action !== "request") return null
		const method = methodOf(body)
		const path = graphPath(body)
		if (
			method !== "DELETE" &&
			!(method === "POST" && GRAPH_SENDS.test(path))
		)
			return null
		const plain = plainGraph(method, path, body?.body)
		return {
			label: `${method === "DELETE" ? "delete" : "send or share as them"} in Microsoft 365 (${method} ${path})`,
			detail:
				plain ??
				`${method === "DELETE" ? "Delete something" : "Send or share something"} in your Microsoft 365, *as you*`,
		}
	},
	targetsOf: ({ action, body }) =>
		action === "request"
			? graphTargets(methodOf(body), graphPath(body), body?.body)
			: null,
	outsideAction({ action, body }) {
		if (action === "upload") return "uploaded a file to Microsoft 365"
		const verb = methodOf(body)
		return action === "request" && verb !== "GET"
			? `changed Microsoft 365: ${verb} ${graphPath(body)}`
			: null
	},
	onlyReads: ({ action, body }) =>
		action === "request" && methodOf(body) === "GET",
}
