/**
 * What a published page may do. Someone's agent wrote it, so it's treated as another site's: every
 * response has a sandbox without `allow-same-origin`, which gives the page an origin of its own. It
 * can't read laddu's cookies or storage, its requests carry no session, and it can't read what
 * laddu's /api answers, even on the same address. An address of their own (ARTIFACTS_PUBLIC_URL)
 * keeps pages off laddu's altogether.
 *
 * Pages can run scripts, from their own files or the CDNs below, but can't send anything elsewhere.
 */
const CDNS =
	"https://cdn.jsdelivr.net https://cdnjs.cloudflare.com https://unpkg.com"
const POLICY = [
	"default-src 'none'",
	`script-src 'self' 'unsafe-inline' 'unsafe-eval' blob: ${CDNS}`,
	`style-src 'self' 'unsafe-inline' ${CDNS} https://fonts.googleapis.com`,
	`font-src 'self' data: ${CDNS} https://fonts.gstatic.com`,
	"img-src 'self' data: blob:",
	"media-src 'self' data: blob:",
	"connect-src 'self' data: blob:",
	"worker-src blob:",
	"base-uri 'none'",
	"form-action 'none'",
].join("; ")

// Never `allow-same-origin`: with it, a page could act as whoever is signed in to laddu and opens it.
// Links open as ordinary pages (escape-sandbox), which are other origins to this one.
const SANDBOX =
	"sandbox allow-scripts allow-forms allow-modals allow-downloads allow-popups allow-popups-to-escape-sandbox"

export const ARTIFACT_HEADERS = {
	"content-security-policy": `${SANDBOX}; frame-ancestors 'none'; ${POLICY}`,
	"x-content-type-options": "nosniff",
	// The link is the key to the page: it shouldn't travel to CDNs or search engines.
	"referrer-policy": "no-referrer",
	"x-robots-tag": "noindex, nofollow",
	"permissions-policy":
		"camera=(), microphone=(), geolocation=(), payment=(), usb=()",
	// The page's own origin is opaque, so its own modules, fonts and data count as cross-origin.
	"access-control-allow-origin": "*",
	// Removing a page has to work at once.
	"cache-control": "no-store",
}

const encoder = new TextEncoder()
/** For pages a bucket serves without our headers: the policy inside the page, before anything else. */
export function withPolicy(page: Uint8Array<ArrayBuffer>) {
	const html = new TextDecoder().decode(page)
	const at =
		html.match(/^\s*(?:<!--[\s\S]*?-->\s*)*<!doctype[^>]*>/i)?.[0].length ??
		0
	return encoder.encode(
		`${html.slice(0, at)}<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${POLICY}"><meta name="referrer" content="no-referrer"><meta name="robots" content="noindex">${html.slice(at)}`,
	)
}
