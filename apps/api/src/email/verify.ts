/**
 * Who a message is really from. The From header alone proves nothing: SPF, DKIM and DMARC all
 * have to pass, as found by the server that received the mail, for the address laddu reads.
 */
import type { Address, Email } from "postal-mime"
import { isAddress, type EmailSettings } from "./settings"
import { Rejected, type Evidence } from "./webhook"

const DAY = 24 * 60 * 60_000
/** Late mail is retried for days; anything older is more likely an old message sent again. */
const MAX_AGE_MS = 3 * DAY

const headers = (mail: Email, name: string) =>
	mail.headers.filter(header => header.key === name).map(({ value }) => value)

const domainOf = (value: string) =>
	value.slice(value.lastIndexOf("@") + 1).toLowerCase()

/**
 * Reads the first Authentication-Results header, which the receiving server puts on top. A later
 * one can be the sender's own, whatever name it carries, so it's never looked for.
 */
export function readAuthenticationResults(
	mail: Email,
	authservId: string,
): Evidence | null {
	const first = headers(mail, "authentication-results")[0]
	if (!first) return null
	// Quoted strings and comments can hold text the sender picked, such as "; dmarc=pass".
	const bare = first.replace(/"(?:\\.|[^"\\])*"/g, "quoted")
	let depth = 0
	let text = ""
	for (const char of bare) {
		if (char === "(") depth++
		else if (char === ")") depth--
		else if (!depth) text += char
		if (depth < 0) return null
	}
	if (depth || text.includes('"')) return null
	const [server, ...results] = text.split(";").map(part => part.trim())
	if (server?.split(/\s+/)[0]?.toLowerCase() !== authservId) return null
	const of = (method: string) =>
		results.flatMap(result => {
			const [, name, value, rest] =
				result.match(/^([a-z0-9-]+)\s*=\s*([a-z]+)\b(.*)$/is) ?? []
			return name?.toLowerCase() === method
				? [{ value: value!.toLowerCase(), rest: rest! }]
				: []
		})
	const [dmarc, ...more] = of("dmarc")
	if (!dmarc || more.length) return null
	// The envelope sender's result; the greeting's (smtp.helo) says nothing about the sender.
	const spf = of("spf").filter(({ rest }) => /\bsmtp\.mailfrom=/i.test(rest))
	return {
		spf: spf.length === 1 ? spf[0]!.value : "none",
		dkim: of("dkim").some(({ value }) => value === "pass")
			? "pass"
			: "none",
		dmarc: dmarc.value,
		from: dmarc.rest.match(/\bheader\.from=([^\s;]+)/i)?.[1] ?? "",
		envelope: domainOf(
			spf[0]?.rest.match(/\bsmtp\.mailfrom=([^\s;]+)/i)?.[1] ?? "",
		),
	}
}

const flat = (addresses: Address[] = []) =>
	addresses.flatMap(entry => entry.group ?? [entry])

/** The verified sender's address, or throws Rejected saying what's wrong. */
export function verifySender(
	settings: EmailSettings,
	mail: Email,
	evidence: Evidence | null,
	now = Date.now(),
): string {
	const from = mail.from?.address?.toLowerCase()
	if (headers(mail, "from").length !== 1 || !from || !isAddress(from))
		throw new Rejected("it needs exactly one From address")
	if (!evidence) throw new Rejected("the sender couldn't be verified")
	for (const check of ["spf", "dkim", "dmarc"] as const)
		if (evidence[check] !== "pass")
			throw new Rejected(`${check.toUpperCase()} didn't pass`)
	// The checks have to be about the address laddu acts for: two parsers can read a crafted From
	// header differently.
	const checked = evidence.from.toLowerCase()
	if (checked.includes("@") ? checked !== from : checked !== domainOf(from))
		throw new Rejected("the checks were for another sender")
	// Sent by their own servers, not passed on by someone who once got it: DKIM alone stays valid
	// then, and not every provider signs the To header checked below.
	const { envelope } = evidence
	const domain = domainOf(from)
	if (
		envelope !== undefined &&
		envelope !== domain &&
		!envelope.endsWith(`.${domain}`) &&
		!(envelope.includes(".") && domain.endsWith(`.${envelope}`))
	)
		throw new Rejected("another server passed it on")
	// "l=" signs only the start of a message: anyone can add to the rest.
	if (
		headers(mail, "dkim-signature").some(value =>
			/(^|;)\s*l\s*=/i.test(value),
		)
	)
		throw new Rejected("its signature doesn't cover the whole message")
	if (
		!settings.allowedSenders.has(from) &&
		!settings.allowedSenders.has(domainOf(from))
	)
		throw new Rejected("the sender isn't allowed")
	if (from === settings.address) throw new Rejected("laddu sent it")
	// Named in To or Cc: a message they once sent someone else can't be passed on as a request.
	if (
		!flat([...(mail.to ?? []), ...(mail.cc ?? [])]).some(
			({ address }) => address?.toLowerCase() === settings.address,
		)
	)
		throw new Rejected("not addressed to laddu")
	const automatic = headers(mail, "auto-submitted")[0]
	if (
		(automatic && !/^\s*no\b/i.test(automatic)) ||
		/^\s*(bulk|list|junk|auto_reply)\b/i.test(
			headers(mail, "precedence")[0] ?? "",
		) ||
		headers(mail, "list-id").length
	)
		throw new Rejected("an automatic message")
	const sent = headers(mail, "date")
	const age = now - Date.parse(sent[0] ?? "")
	if (sent.length !== 1 || !(age < MAX_AGE_MS && age > -DAY))
		throw new Rejected("it's too old, or has no date")
	return from
}
