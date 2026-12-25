/** Serves published pages (artifacts.ts) from the gateway, at /a/<id>/, shut in by artifact-policy.ts. */
import { openArtifact } from "../artifacts"
import type { ArtifactSettings } from "../config"
import { ARTIFACT_HEADERS } from "./artifact-policy"

const say = (status: number, title: string, text: string) =>
	new Response(
		`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><title>${title}</title><style>body{margin:0;min-height:100dvh;display:grid;place-items:center;font:16px/1.5 system-ui,sans-serif}main{max-width:24rem;padding:1.5rem;text-align:center;text-wrap:balance}h1{margin:0 0 .5rem;font-size:1.25rem}p{margin:0;opacity:.7}</style><main><h1>${title}</h1><p>${text}</p></main></html>`,
		{
			status,
			headers: {
				...ARTIFACT_HEADERS,
				"content-type": "text/html;charset=utf-8",
			},
		},
	)

/** The same whether it expired, was removed or never existed. */
const gone = () =>
	say(
		404,
		"This page isn’t available",
		"It may have expired, or been removed by the person who published it.",
	)

/** Answers for published pages; null for the gateway's other addresses. */
export async function artifactPage(
	settings: ArtifactSettings | null | undefined,
	request: Request,
	url: URL,
): Promise<Response | null> {
	if (!settings) return null
	const theirs = /^\/a(\/|$)/.test(url.pathname)
	if (!theirs) return url.host === settings.ownHost ? gone() : null
	if (request.method !== "GET" && request.method !== "HEAD")
		return say(405, "That can’t be done here", "Pages can only be opened.")
	const [, id, path] =
		url.pathname.match(/^\/a\/([a-z2-7]{26})(\/.*)?$/) ?? []
	if (!id) return gone()
	// Relative links in the page need the slash.
	if (path === undefined)
		return new Response(null, {
			status: 308,
			headers: { ...ARTIFACT_HEADERS, location: `/a/${id}/` },
		})
	let name: string
	try {
		name = decodeURIComponent(path.slice(1))
	} catch {
		return gone()
	}
	try {
		const found = await openArtifact(settings, id, name)
		if (!found) return gone()
		return new Response(found.body, {
			headers: { ...ARTIFACT_HEADERS, "content-type": found.type },
		})
	} catch (error) {
		console.warn(
			"[artifacts] couldn't read a page:",
			error instanceof Error ? error.message : error,
		)
		return say(
			502,
			"Couldn’t load this page",
			"Wait a moment, then reload it.",
		)
	}
}
