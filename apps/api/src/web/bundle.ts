import tailwind from "bun-plugin-tailwind"
import { faviconLinks } from "./favicon"

/**
 * Builds the web app and prints it (Bundled, as JSON) for app.ts, which runs this as a process of its
 * own: bundling takes some 200 MB for a moment, which the bot would otherwise keep.
 */
export type Bundled = {
	html: string
	/** Every file, compressed both ways, in base64. */
	files: { name: string; type: string; gzip: string; zstd: string }[]
}

/** Logos are small: they travel inside the script, so there's nothing more to serve. */
const logos: Bun.BunPlugin = {
	name: "logos",
	setup(build) {
		build.onLoad(
			{ filter: /\/web\/logos\/.+\.(svg|png)$/ },
			async ({ path }) => {
				const file = Bun.file(path)
				const url = `data:${file.type};base64,${(await file.bytes()).toBase64()}`
				return {
					contents: `export default ${JSON.stringify(url)}`,
					loader: "js",
				}
			},
		)
	},
}

export async function bundle(): Promise<Bundled> {
	const name = "app-[hash].[ext]"
	const built = await Bun.build({
		entrypoints: [
			Bun.fileURLToPath(new URL("../../web/app.tsx", import.meta.url)),
		],
		target: "browser",
		minify: true,
		splitting: true,
		publicPath: "/_laddu/",
		naming: { entry: name, chunk: name, asset: name },
		plugins: [tailwind, logos],
		define: { "process.env.NODE_ENV": '"production"' },
	})
	const files: Bundled["files"] = []
	const tags: string[] = []
	for (const output of built.outputs) {
		const name = output.path.split("/").at(-1)!
		const bytes = new Uint8Array(await output.arrayBuffer())
		files.push({
			name,
			type: output.type,
			gzip: Bun.gzipSync(bytes, { level: 9 }).toBase64(),
			zstd: Bun.zstdCompressSync(bytes, { level: 19 }).toBase64(),
		})
		if (output.type.startsWith("text/css"))
			tags.push(`<link rel="stylesheet" href="/_laddu/${name}">`)
		else if (output.kind === "entry-point")
			tags.push(`<script type="module" src="/_laddu/${name}"></script>`)
	}
	return {
		files,
		html: `<!doctype html><html lang="en" class="dark"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="dark"><title>laddu</title>${faviconLinks}<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Geist:wght@400..700&family=Geist+Mono:wght@400..500&display=swap">${tags.join("")}</head><body><div id="app"></div></body></html>`,
	}
}

if (import.meta.main)
	await Bun.write(Bun.stdout, JSON.stringify(await bundle()))
