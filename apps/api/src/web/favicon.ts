/** Browser icons stay the same even when a workspace customizes its bot picture. */
export const faviconLinks =
	'<link rel="icon" type="image/png" href="/favicon.png?v=2"><link rel="apple-touch-icon" href="/apple-touch-icon.png?v=2">'

const icons = new Set(["/favicon.ico", "/favicon.png", "/apple-touch-icon.png"])

export function favicon(path: string) {
	if (!icons.has(path)) return null
	return new Response(
		Bun.file(new URL(`../../assets${path}`, import.meta.url)),
		{
			headers: { "cache-control": "public, max-age=86400" },
		},
	)
}
