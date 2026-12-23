/**
 * The logo of the service a key is for, so people find it at a glance. From svgl.app's catalogue of
 * official logos, matched here by name (nothing about anyone's keys is sent there), or else the
 * icon of the service's own site, when the key says which site that is.
 */
import { paths } from "../config"

const CATALOGUE = "https://api.svgl.app"
const DAY_MS = 24 * 3600_000
/** Goes up when logos are chosen differently, so ones kept from before are looked up again. */
const RULES = 2
const MAX_BYTES = 512 * 1024
const DIR = `${paths.dataDir}/icons`
const TYPES: Record<string, string> = {
	"image/svg+xml": "svg",
	"image/png": "png",
	"image/webp": "webp",
	"image/jpeg": "jpg",
	"image/gif": "gif",
	"image/x-icon": "ico",
	"image/vnd.microsoft.icon": "ico",
}

const plain = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, "")

/** GITHUB_WORK_TOKEN is tried as "githubwork", then "github". */
export function serviceNames(key: string): string[] {
	const words = key
		.split("_")
		.filter(
			word =>
				word &&
				!/^(API|ACCESS|SECRET|PRIVATE|AUTH|BOT|USER|PERSONAL|KEY|TOKEN|PAT|ID)$/.test(
					word,
				),
		)
	return words.map((_, index) =>
		plain(words.slice(0, words.length - index).join("")),
	)
}

/** Services svgl doesn't have, for keys saved before keys said their site. */
const SITES: Record<string, string> = {
	clay: "clay.com",
	lusha: "lusha.com",
	solidtime: "solidtime.io",
	treg: "treg.to",
}

/** A website as typed ("https://Clay.com/pricing", "clay.com") to its host, or null. */
export function siteHost(site: string): string | null {
	const text = site.trim().toLowerCase()
	if (!text) return null
	try {
		const { hostname } = new URL(
			text.includes("://") ? text : `https://${text}`,
		)
		return /^([a-z0-9-]+\.)+[a-z]{2,}$/.test(hostname) ? hostname : null
	} catch {
		return null
	}
}

/** Not this machine, its network, or anything else that isn't the open internet. */
export function isPublic(address: string): boolean {
	const v4 = /^(?:::ffff:)?(\d+)\.(\d+)\.(\d+)\.(\d+)$/i.exec(address)
	if (v4) {
		const [a, b] = [Number(v4[1]), Number(v4[2])]
		return !(
			a === 0 ||
			a === 10 ||
			a === 127 ||
			a >= 224 ||
			(a === 100 && b >= 64 && b < 128) ||
			(a === 169 && b === 254) ||
			(a === 172 && b >= 16 && b < 32) ||
			(a === 192 && (b === 168 || b === 0)) ||
			(a === 198 && (b === 18 || b === 19))
		)
	}
	// Global unicast is 2000::/3; a translated address (64:ff9b::, 2002:) could hide a private one.
	return /^[23][0-9a-f]{3}:/i.test(address) && !/^2002:/i.test(address)
}

/** Reads from the open internet only, following a few redirects, each checked the same way. */
async function read(address: string): Promise<Response | null> {
	let url = new URL(address)
	for (let hop = 0; hop < 4; hop++) {
		if (url.protocol !== "https:" || url.port || !siteHost(url.hostname))
			return null
		const found = await Bun.dns.lookup(url.hostname)
		if (!found.length || !found.every(entry => isPublic(entry.address)))
			return null
		const response = await fetch(url, {
			redirect: "manual",
			headers: { "user-agent": "Mozilla/5.0" },
			signal: AbortSignal.timeout(8000),
		})
		const next = response.headers.get("location")
		if (response.status >= 300 && response.status < 400 && next) {
			url = new URL(next, url)
			continue
		}
		return response.ok ? response : null
	}
	return null
}

async function bytesOf(response: Response, max: number) {
	const chunks: Uint8Array[] = []
	let size = 0
	for await (const chunk of response.body ?? []) {
		size += chunk.length
		if (size > max) return null
		chunks.push(chunk)
	}
	return new Uint8Array(
		await new Blob(chunks as Uint8Array<ArrayBuffer>[]).arrayBuffer(),
	)
}

async function image(address: string) {
	const response = await read(address)
	const type = response?.headers.get("content-type")?.split(";")[0]?.trim()
	const extension = type && TYPES[type]
	const bytes = extension && response && (await bytesOf(response, MAX_BYTES))
	return bytes && bytes.length ? { bytes, extension } : null
}

const bare = (host: string) => host.replace(/^www\./, "")

/** By name ("github") and by website ("github.com"). A website several share is none of theirs. */
export function logosIn(found: Logo[]): Map<string, string> {
	const logos = new Map<string, string>()
	const sites = new Map<string, string | null>()
	for (const { title, route, url } of found) {
		const logo = typeof route === "string" ? route : route.dark
		logos.set(plain(title.replace(/\.(io|com|ai|dev)$/i, "")), logo)
		const host = url && siteHost(url)
		// A page on a site ("google.com/chrome") isn't the site itself.
		if (host && /^\/?$/.test(new URL(url).pathname))
			sites.set(bare(host), sites.has(bare(host)) ? null : logo)
	}
	for (const [host, logo] of sites) if (logo) logos.set(host, logo)
	return logos
}

type Logo = {
	title: string
	route: string | { dark: string }
	url?: string
}
let catalogue: { at: number; logos: Promise<Map<string, string>> } | null = null

/** Every logo svgl has, by plain name and by website; the one for dark backgrounds where there are two. */
function logos(): Promise<Map<string, string>> {
	if (!catalogue || Date.now() - catalogue.at > DAY_MS)
		catalogue = {
			at: Date.now(),
			logos: (async () => {
				const response = await read(CATALOGUE)
				const found = (response ? await response.json() : []) as Logo[]
				return logosIn(found)
			})().catch(() => {
				// Tried again in a few minutes, not on every picture.
				catalogue!.at = Date.now() - DAY_MS + 5 * 60_000
				return new Map()
			}),
		}
	return catalogue.logos
}

/** The best icon a site names for itself: a big one, or an SVG. */
export function iconIn(html: string, base: string): string {
	let best = { size: -1, href: "/favicon.ico" }
	for (const [tag] of html.matchAll(/<link\b[^>]*>/gi)) {
		const attribute = (name: string) => {
			const found = new RegExp(
				`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`,
				"i",
			).exec(tag)
			return found?.[1] ?? found?.[2] ?? found?.[3]
		}
		const href = attribute("href")
		if (!href || !/\bicon\b/i.test(attribute("rel") ?? "")) continue
		if (/mask-icon/i.test(attribute("rel") ?? "")) continue
		const size = /\.svg\b/i.test(href)
			? 512
			: Number(/(\d+)x\d+/.exec(attribute("sizes") ?? "")?.[1] ?? 0) ||
				(/apple-touch/i.test(attribute("rel") ?? "") ? 180 : 16)
		if (size > best.size) best = { size, href }
	}
	return new URL(best.href.replaceAll("&amp;", "&"), base).href
}

/** The website they gave comes first: a name only guesses at the service. */
async function find(names: string[], site: string | null) {
	const known = await logos()
	if (site) {
		// Many sites' own icons are dark, made for a light tab: the official logo comes first.
		const official = known.get(bare(site))
		const own = await (official ? image(official) : siteIcon(site)).catch(
			() => null,
		)
		if (own) return own
	}
	const route = names.map(name => known.get(name)).find(Boolean)
	if (route) return image(route)
	const usual = names.map(name => SITES[name]).find(Boolean)
	return usual ? siteIcon(usual) : null
}

async function siteIcon(site: string) {
	const home = `https://${site}/`
	const page = await read(home)
	const html = page && (await bytesOf(page, 2 * 1024 * 1024))
	return image(
		iconIn(html ? new TextDecoder().decode(html) : "", page?.url || home),
	)
}

const finding = new Map<string, Promise<string | null>>()

/** The icon's file, kept once found; null when there's none (looked for again after a day). */
async function file(names: string[], site: string | null) {
	const id = Bun.hash(JSON.stringify([RULES, names, site])).toString(36)
	for (const extension of new Set(Object.values(TYPES)))
		if (await Bun.file(`${DIR}/${id}.${extension}`).exists())
			return `${DIR}/${id}.${extension}`
	const missing = Bun.file(`${DIR}/${id}.none`)
	if ((await missing.exists()) && Date.now() - missing.lastModified < DAY_MS)
		return null
	const found = await find(names, site).catch(() => null)
	const path = `${DIR}/${id}.${found ? found.extension : "none"}`
	await Bun.write(path, found ? found.bytes : "", { createPath: true })
	return found ? path : null
}

export async function serviceIcon(
	key: string,
	site: string | null,
): Promise<Response> {
	const names = serviceNames(key)
	const id = JSON.stringify([names, site])
	if (!finding.has(id))
		finding.set(
			id,
			file(names, site).finally(() => finding.delete(id)),
		)
	const path = await finding.get(id)
	return path
		? new Response(Bun.file(path), {
				headers: {
					"cache-control": "private, max-age=86400",
					// It came from another site: only ever a picture, never a page.
					"content-security-policy":
						"default-src 'none'; style-src 'unsafe-inline'; sandbox",
					"x-content-type-options": "nosniff",
				},
			})
		: new Response(null, {
				status: 404,
				headers: { "cache-control": "private, max-age=3600" },
			})
}
