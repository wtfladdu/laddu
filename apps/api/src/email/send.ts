/** Answers by email, through Resend: in the same email thread, and only to the verified sender. */
import type { OutFile } from "../agent/turn"
import { systemName } from "../slack/system"
import type { EmailSettings } from "./settings"
import { emailRecord, updateEmail } from "./store"

/** Resend takes 40 MB after base64, which adds a third. */
const MAX_ATTACHED_BYTES = 28 * 1024 * 1024

/**
 * The answer as HTML. Links keep only web and mail addresses, and pictures become their text: one
 * loads by itself when the mail is opened, so its address could carry data out.
 */
export function answerHtml(markdown: string): string {
	const html = Bun.markdown.html(markdown, {
		tables: true,
		strikethrough: true,
		autolinks: true,
		noHtmlBlocks: true,
		noHtmlSpans: true,
	})
	return new HTMLRewriter()
		.on("a", {
			element(link) {
				if (
					!/^(https?:|mailto:)/i.test(link.getAttribute("href") ?? "")
				)
					link.removeAttribute("href")
			},
		})
		.on("img", {
			element(image) {
				image.replace(image.getAttribute("alt") || "(picture)")
			},
		})
		.transform(html)
}

/**
 * Sends the answer to a message laddu took. Returns whether the files went along; throws when it
 * couldn't be sent.
 */
export async function answerByEmail(
	settings: EmailSettings,
	id: string,
	text: string,
	files: OutFile[] = [],
): Promise<{ attached: boolean }> {
	const record = await emailRecord(id)
	if (!record) throw new Error("The email this answers is no longer known")
	const size = files.reduce((sum, { data }) => sum + data.length, 0)
	const attached = size <= MAX_ATTACHED_BYTES
	const body = [
		text.trim(),
		!attached
			? "The files are too big for an email. They're in Slack."
			: "",
	]
		.filter(Boolean)
		.join("\n\n")
	const subject = /^re\s*:/i.test(record.subject)
		? record.subject
		: `Re: ${record.subject || "your email"}`
	await updateEmail(id, { answered: true })
	const name = systemName().replace(/[^\p{L}\p{N} ._-]/gu, "")
	const response = await fetch("https://api.resend.com/emails", {
		method: "POST",
		headers: {
			authorization: `Bearer ${settings.resendApiKey}`,
			"content-type": "application/json",
			// Resend sends the same answer to the same message once.
			"idempotency-key": `${id}-${Bun.hash(body).toString(36)}`,
		},
		body: JSON.stringify({
			from: `${name} <${settings.address}>`,
			to: [record.from],
			subject,
			text: body,
			html: answerHtml(body),
			headers: {
				"In-Reply-To": record.messageId,
				References: [...record.references, record.messageId].join(" "),
				// Out-of-office replies don't answer automatic mail.
				"Auto-Submitted": "auto-replied",
			},
			...(attached && files.length
				? {
						attachments: files.map(file => ({
							filename: file.name,
							content: file.data.toBase64(),
						})),
					}
				: {}),
		}),
		signal: AbortSignal.timeout(60_000),
	})
	if (!response.ok) throw new Error(`Resend answered HTTP ${response.status}`)
	return { attached }
}
