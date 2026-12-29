import { currentPicture } from "./bot-picture"

export const faviconLinks =
	'<link rel="icon" type="image/png" sizes="64x64" href="/favicon.png?v=3"><link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png?v=3">'

// Cache each size only for the lifetime of the sidebar picture.
function resized(size: number) {
	const cache = new WeakMap<Blob, Promise<Blob | null>>()
	return async (path: string) => {
		const picture = await currentPicture()
		let icon = picture && cache.get(picture)
		if (picture && !icon) {
			icon = new Bun.Image(picture)
				.resize(size, size, { fit: "inside" })
				.png()
				.blob()
				.catch(() => null)
			cache.set(picture, icon)
		}
		return new Response(
			(await icon) ??
				Bun.file(new URL(`../../assets${path}`, import.meta.url)),
			{ headers: { "cache-control": "public, max-age=3600" } },
		)
	}
}

const tab = resized(64)
const touch = resized(180)

export function favicon(path: string) {
	if (path === "/favicon.ico" || path === "/favicon.png") return tab(path)
	if (path === "/apple-touch-icon.png") return touch(path)
	return null
}
