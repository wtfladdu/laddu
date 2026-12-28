/**
 * The channels someone could share into, for the web app's pickers: ones they and the bot are both in.
 * The app asks each time it's opened, so they get the last known list while Slack is asked again. Only
 * for showing: sharing into one checks with Slack that they're in it (resolveScope() in shares.ts).
 */
import type { App } from "@slack/bolt"

type WebClient = App["client"]
type Channel = { id: string; name: string }

const FRESH_MS = 60_000
/** Shown while asking again, up to this old. */
const KEEP_MS = 60 * 60_000

type Known = { channels: Promise<Channel[]>; at: number; asking?: boolean }
const known = new Map<string, Known>()
const keyOf = (teamId: string, userId: string) => `${teamId}-${userId}`

async function read(client: WebClient, userId: string): Promise<Channel[]> {
	const channels: Channel[] = []
	let cursor: string | undefined
	do {
		const page = await client.users.conversations({
			user: userId,
			types: "public_channel,private_channel",
			exclude_archived: true,
			limit: 200,
			cursor,
		})
		for (const { id, name } of page.channels ?? [])
			if (id && name) channels.push({ id, name })
		cursor = page.response_metadata?.next_cursor || undefined
	} while (cursor)
	return channels.sort((a, b) => a.name.localeCompare(b.name))
}

export function channelsFor(
	client: WebClient,
	{ teamId, userId }: { teamId: string; userId: string },
): Promise<Channel[]> {
	const key = keyOf(teamId, userId)
	const had = known.get(key)
	const age = had ? Date.now() - had.at : Infinity
	if (had && age < FRESH_MS) return had.channels
	const old = had && age < KEEP_MS ? had : undefined
	if (old?.asking) return old.channels
	const next: Known = { channels: read(client, userId), at: Date.now() }
	if (!old) {
		known.set(key, next)
		next.channels.catch(() => {
			if (known.get(key) === next) known.delete(key)
		})
		return next.channels
	}
	old.asking = true
	next.channels.then(
		() => {
			// Forgotten meanwhile: this may be from before what changed.
			if (known.get(key) === old) known.set(key, next)
		},
		// The last list stands; the next look asks again.
		() => (old.asking = false),
	)
	return old.channels
}

/** After they join or leave a channel; without a person, after something about a channel changed for all. */
export function forgetChannels(person?: { teamId: string; userId: string }) {
	if (person) known.delete(keyOf(person.teamId, person.userId))
	else known.clear()
}
