import type { Bundled } from "./bundle"

/**
 * The web app's own files: apps/api/web, bundled when the bot starts or first needs them (Bun runs
 * the bot from source, so there's no build step to forget) and kept compressed in memory. They hold
 * nothing private; what a person sees comes from the gateway's /api, which checks their session.
 */

type Bytes = Uint8Array<ArrayBuffer>
type File = { type: string; gzip: Bytes; zstd: Bytes }
type App = { files: Map<string, File>; html: string }
let app: Promise<App> | null = null

async function build(): Promise<App> {
	const child = Bun.spawn(
		[
			Bun.argv[0]!,
			"--no-env-file",
			Bun.fileURLToPath(new URL("./bundle.ts", import.meta.url)),
		],
		{
			cwd: Bun.fileURLToPath(new URL("../../", import.meta.url)),
			// Nothing of the bot's: its tokens are in the environment.
			env: { PATH: Bun.env.PATH ?? "", HOME: Bun.env.HOME ?? "" },
			stdout: "pipe",
			stderr: "pipe",
		},
	)
	const [printed, errors, exit] = await Promise.all([
		child.stdout.text(),
		child.stderr.text(),
		child.exited,
	])
	if (exit !== 0)
		throw new Error(`Couldn't build the web app: ${errors.slice(-2000)}`)
	const { html, files } = JSON.parse(printed) as Bundled
	return {
		html,
		files: new Map(
			files.map(({ name, type, gzip, zstd }) => [
				name,
				{
					type,
					gzip: Uint8Array.fromBase64(gzip),
					zstd: Uint8Array.fromBase64(zstd),
				},
			]),
		),
	}
}

const load = () =>
	(app ??= build().catch(error => {
		app = null
		throw error
	}))

/** Builds it ahead of the first visit. */
export const prepareApp = () =>
	load().then(
		() => {},
		error => console.warn("[web] couldn't build the app yet:", error),
	)

/** The best of ours the browser takes, or null for none. */
function encodingFor(request: Request): "zstd" | "gzip" | null {
	const accepted = new Set(
		(request.headers.get("accept-encoding") ?? "")
			.toLowerCase()
			.split(",")
			.map(entry => entry.replace(/\s/g, ""))
			.filter(entry => !/;q=0(\.0*)?$/.test(entry))
			.map(entry => entry.split(";")[0]!),
	)
	return accepted.has("zstd") ? "zstd" : accepted.has("gzip") ? "gzip" : null
}

/** One of the app's files, or null. Named by content, so browsers can keep it for good. */
export async function appFile(
	name: string,
	request: Request,
): Promise<Response | null> {
	if (!/^app-[a-z0-9]+\.(js|css)$/.test(name)) return null
	const file = (await load()).files.get(name)
	if (!file) return null
	const encoding = encodingFor(request)
	return new Response(encoding ? file[encoding] : Bun.gunzipSync(file.gzip), {
		headers: {
			"content-type": file.type,
			"cache-control": "public, max-age=31536000, immutable",
			vary: "Accept-Encoding",
			...(encoding ? { "content-encoding": encoding } : {}),
		},
	})
}

export const appPage = async () => (await load()).html
