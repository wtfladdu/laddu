/**
 * The bot's own picture from Slack, for the web app and its pages, so they look like the bot people
 * know, whatever a deployment calls it. laddu's own is only for when Slack has none or can't say.
 */
const fallback = {
	mark: new URL("../../assets/laddu-mark.webp", import.meta.url),
	mascot: new URL("../../assets/mascot.svg", import.meta.url),
}
/** How long a changed picture in Slack takes to show here. */
const FRESH_MS = 3600_000

let find: () => Promise<string | undefined> = async () => undefined
/** Set at startup (index.ts): where Slack has the picture now. */
export const findBotPicture = (lookup: typeof find) => {
	find = lookup
	picture = null
}

let picture: { at: number; image: Promise<Blob | null> } | null = null

async function read(): Promise<Blob | null> {
	const url = await find()
	if (!url) return null
	const response = await fetch(url, { signal: AbortSignal.timeout(10_000) })
	const type = response.headers.get("content-type") ?? ""
	if (!response.ok || !/^image\/(png|jpeg|gif|webp)/.test(type)) return null
	return new Blob([await response.bytes()], { type })
}

export function currentPicture(): Promise<Blob | null> {
	if (!picture || Date.now() - picture.at > FRESH_MS) {
		const before = picture?.image
		picture = {
			at: Date.now(),
			image: read().catch(error => {
				console.warn("[web] couldn't read the bot's picture:", error)
				return before ?? null
			}),
		}
	}
	return picture.image
}

export async function botPicture(
	style: keyof typeof fallback = "mark",
): Promise<Response> {
	return new Response((await currentPicture()) ?? Bun.file(fallback[style]), {
		headers: { "cache-control": "public, max-age=3600" },
	})
}
