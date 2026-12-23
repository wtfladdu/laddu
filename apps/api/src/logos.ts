/**
 * The logos people give their keys, skills and automations: a picture they upload, or a website whose
 * logo is used (src/web/icons.ts). A key's website is kept with the key itself, so only its picture is
 * here. Pictures are named by their content and served only to people who are signed in.
 */
import { paths } from "./config"
import { readJson, writeJsonPrivate } from "./files"

type Person = { teamId: string; userId: string }
export type Logo = {
	/** "<hash>.png", or .gif or .webp when it moves */
	picture?: string
	site?: string
}
/** An automation has one logo for everyone who sees it; keys and skills are their owner's. */
export type LogoOf =
	| { kind: "key" | "skill"; person: Person; name: string }
	| { kind: "automation"; teamId: string; id: string }

const NAME = /^[0-9a-f]{32}\.(png|gif|webp)$/
/** The page makes still ones small; ones that move are kept whole, so they need room. */
export const MAX_LOGO_BYTES = 5 * 1024 * 1024

function typeOf(bytes: Uint8Array): "png" | "gif" | "webp" | null {
	const text = (from: number, to: number) =>
		String.fromCharCode(...bytes.subarray(from, to))
	if (text(0, 8) === "\x89PNG\r\n\x1a\n") return "png"
	if (/^GIF8[79]a$/.test(text(0, 6))) return "gif"
	if (text(0, 4) === "RIFF" && text(8, 12) === "WEBP") return "webp"
	return null
}

const file = () => `${paths.dataDir}/logos.json`
const folder = () => `${paths.dataDir}/logos`
const keyOf = (of: LogoOf) =>
	of.kind === "automation"
		? `${of.teamId}|automation|${of.id}`
		: `${of.person.teamId}|${of.kind}|${of.person.userId}|${of.name}`

let all: { from: string; logos: Record<string, Logo> } | null = null
async function load() {
	if (all?.from !== file())
		all = {
			from: file(),
			logos: (await readJson<Record<string, Logo>>(file())) ?? {},
		}
	return all.logos
}

/** Looks up many at once, without waiting for each. */
export async function logoFinder(): Promise<(of: LogoOf) => Logo> {
	const logos = await load()
	return of => logos[keyOf(of)] ?? {}
}

async function put(key: string, next: Logo) {
	const logos = await load()
	const before = logos[key]?.picture
	if (next.picture || next.site) logos[key] = next
	else delete logos[key]
	await writeJsonPrivate(file(), logos)
	// Nobody else's is the same picture.
	if (
		before &&
		before !== next.picture &&
		!Object.values(logos).some(logo => logo.picture === before)
	)
		await Bun.file(`${folder()}/${before}`)
			.delete()
			.catch(() => {})
}

/** Changes only what's given; null takes it away. */
export async function setLogo(
	of: LogoOf,
	change: { picture?: string | null; site?: string | null },
): Promise<void> {
	const now = (await load())[keyOf(of)] ?? {}
	const pick = (next: string | null | undefined, was?: string) =>
		next === undefined ? was : next || undefined
	const picture = pick(change.picture, now.picture)
	const site = pick(change.site, now.site)
	await put(keyOf(of), {
		...(picture ? { picture } : {}),
		...(site ? { site } : {}),
	})
}

export async function moveLogo(from: LogoOf, to: LogoOf): Promise<void> {
	const logo = (await load())[keyOf(from)]
	if (!logo) return
	await put(keyOf(to), logo)
	await put(keyOf(from), {})
}

/** Keeps an uploaded picture; its name, or null if it isn't one, or is too big. */
export async function saveLogoPicture(base64: string): Promise<string | null> {
	if (base64.length > MAX_LOGO_BYTES * 1.4) return null
	let bytes: Uint8Array
	try {
		bytes = Uint8Array.fromBase64(base64)
	} catch {
		return null
	}
	const type = typeOf(bytes)
	if (!type || bytes.length > MAX_LOGO_BYTES) return null
	const hash = new Bun.CryptoHasher("sha256")
		.update(bytes)
		.digest("hex")
		.slice(0, 32)
	await Bun.write(`${folder()}/${hash}.${type}`, bytes, { createPath: true })
	return `${hash}.${type}`
}

export async function logoPicture(name: string): Promise<Response> {
	const picture = NAME.test(name) && Bun.file(`${folder()}/${name}`)
	return picture && (await picture.exists())
		? new Response(picture, {
				headers: {
					"content-type": `image/${name.split(".")[1]}`,
					"cache-control": "private, max-age=31536000, immutable",
					"x-content-type-options": "nosniff",
				},
			})
		: new Response(null, { status: 404 })
}
