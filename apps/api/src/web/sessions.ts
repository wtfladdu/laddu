/**
 * Who's signed in to the web app. The browser holds a random token in an HttpOnly cookie; the host
 * keeps only its hash (`.data/web-sessions.json`), so the file alone can't open anyone's page.
 * Sessions renew with use and survive restarts: a deploy must never sign people out.
 *
 * Also the one-time links for installs that can't use Sign in with Slack (no HTTPS address, or no
 * client secret). They're sent by DM, work once, and are kept in memory only.
 */
import { paths } from "../config"
import { readJson, writeJsonPrivate } from "../files"

export type Person = { teamId: string; userId: string }
type Session = Person & { createdAt: number; seenAt: number }

const DAY = 24 * 3600_000
/** The longest browsers keep a cookie. Counted from the last visit. */
export const SESSION_DAYS = 400
export const LINK_MINUTES = 15

const file = `${paths.dataDir}/web-sessions.json`
let sessions: Promise<Record<string, Session>> | null = null
const load = () =>
	(sessions ??= readJson<Record<string, Session>>(file).then(
		stored => stored ?? {},
	))

let writing: Promise<void> = Promise.resolve()
/** One write at a time, each with everything known when it starts. */
function save(): Promise<void> {
	const next = writing
		.catch(() => {})
		.then(async () => writeJsonPrivate(file, await load()))
	writing = next
	return next
}

/** For tests: read the file again, like a restarted bot would. */
export function forgetLoadedSessions() {
	sessions = null
}

export const randomToken = () =>
	crypto
		.getRandomValues(new Uint8Array(32))
		.toBase64({ alphabet: "base64url", omitPadding: true })

export const hash = (token: string) =>
	new Bun.CryptoHasher("sha256").update(token).digest("base64url")

const expired = (session: Session) =>
	Date.now() - session.seenAt > SESSION_DAYS * DAY

/** Signs them in; returns the token for their cookie. */
export async function createSession(person: Person): Promise<string> {
	const all = await load()
	for (const [id, session] of Object.entries(all))
		if (expired(session)) delete all[id]
	const token = randomToken()
	const now = Date.now()
	all[hash(token)] = {
		teamId: person.teamId,
		userId: person.userId,
		createdAt: now,
		seenAt: now,
	}
	await save()
	return token
}

/** Whose session this is, or null. */
export async function readSession(
	token: string | undefined,
): Promise<Person | null> {
	if (!token) return null
	const session = (await load())[hash(token)]
	if (!session || expired(session)) return null
	return { teamId: session.teamId, userId: session.userId }
}

/** Counts a visit, at most once a day; true when the cookie should be sent again too. */
export async function renewSession(token: string): Promise<boolean> {
	const session = (await load())[hash(token)]
	if (!session || Date.now() - session.seenAt < DAY) return false
	session.seenAt = Date.now()
	await save()
	return true
}

export async function endSession(token: string): Promise<void> {
	delete (await load())[hash(token)]
	await save()
}

/** Signs them out of every browser. */
export async function endSessions(person: Person): Promise<void> {
	const all = await load()
	for (const [id, session] of Object.entries(all))
		if (
			session.teamId === person.teamId &&
			session.userId === person.userId
		)
			delete all[id]
	await save()
}

const links = new Map<string, Person & { expires: number }>()

/** A link token that signs this person in once. */
export function createLink(person: Person): string {
	for (const [id, link] of links)
		if (link.expires < Date.now()) links.delete(id)
	const token = randomToken()
	links.set(hash(token), {
		teamId: person.teamId,
		userId: person.userId,
		expires: Date.now() + LINK_MINUTES * 60_000,
	})
	return token
}

/** Whether a link would still work. Looking at it (a link preview, say) doesn't use it up. */
export function linkWorks(token: string): boolean {
	const link = links.get(hash(token))
	return !!link && link.expires > Date.now()
}

/** Uses a link up; whose it was, or null. */
export function useLink(token: string): Person | null {
	const link = links.get(hash(token))
	links.delete(hash(token))
	return link && link.expires > Date.now()
		? { teamId: link.teamId, userId: link.userId }
		: null
}
