/**
 * The web app's own files: apps/api/web, bundled in memory the first time they're needed (Bun runs
 * the bot from source, so there's no build step to forget). They hold nothing private; what a
 * person sees comes from the gateway's /api, which checks their session.
 */
const entry = Bun.fileURLToPath(new URL("../../web/app.tsx", import.meta.url))

type Bundle = { files: Map<string, Blob>; html: string }
let bundle: Promise<Bundle> | null = null

async function build(): Promise<Bundle> {
	const built = await Bun.build({
		entrypoints: [entry],
		target: "browser",
		minify: true,
		define: { "process.env.NODE_ENV": '"production"' },
	})
	const files = new Map<string, Blob>()
	const tags: string[] = []
	for (const output of built.outputs) {
		const css = output.type.startsWith("text/css")
		const text = await output.text()
		const name = `app-${Bun.hash(text).toString(36)}.${css ? "css" : "js"}`
		files.set(name, new Blob([text], { type: output.type }))
		tags.push(
			css
				? `<link rel="stylesheet" href="/_laddu/${name}">`
				: `<script type="module" src="/_laddu/${name}"></script>`,
		)
	}
	return {
		files,
		html: `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="dark"><title>laddu</title><link rel="icon" href="/_laddu/laddu-mark-64.png?v=2"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Geist:wght@400..700&family=Geist+Mono:wght@400..500&display=swap">${tags.join("")}</head><body><div id="app"></div></body></html>`,
	}
}

const load = () =>
	(bundle ??= build().catch(error => {
		bundle = null
		throw error
	}))

/** One of the app's files, or null. Named by content, so browsers can keep it for good. */
export async function appFile(name: string): Promise<Response | null> {
	if (!/^app-[a-z0-9]+\.(js|css)$/.test(name)) return null
	const file = (await load()).files.get(name)
	return file
		? new Response(file, {
				headers: {
					"cache-control": "public, max-age=31536000, immutable",
				},
			})
		: null
}

export const appPage = async () => (await load()).html
