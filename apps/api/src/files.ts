// Bun has no way to set a file's mode or rename it without starting a process (`Bun.write`'s `mode`
// only applies to file-to-file copies as of Bun 1.4). These writes happen several times a turn.
import { mkdir, rename, rm, writeFile } from "node:fs/promises"

/**
 * Reads a JSON file; null when it's missing. A file that won't parse (cut off by a crash before
 * writes were atomic, or edited by hand) is moved aside to `<path>.corrupt-<time>` and read as
 * missing, so one bad file can't stop the bot from starting.
 */
export async function readJson<T>(path: string): Promise<T | null> {
	const file = Bun.file(path)
	if (!(await file.exists())) return null
	try {
		return (await file.json()) as T
	} catch (error) {
		const aside = `${path}.corrupt-${Date.now()}`
		console.error(
			`[files] ${path} isn't valid JSON; moved to ${aside}:`,
			error,
		)
		await Bun.$`mv ${path} ${aside}`.quiet().catch(() => {})
		return null
	}
}

/**
 * Write a file only the current user can read, creating parent directories. Atomic: it's written
 * under a temporary name, then renamed over `path`, so a crash never leaves a half-written file. It's
 * created private, so it's never readable by others, even briefly.
 */
export async function writePrivate(
	path: string,
	contents: string | Uint8Array,
): Promise<void> {
	const temp = `${path}.${crypto.randomUUID()}.tmp`
	try {
		const write = () =>
			writeFile(temp, contents, { mode: 0o600, flag: "wx" })
		await write().catch(async error => {
			if ((error as { code?: string }).code !== "ENOENT") throw error
			await mkdir(path.slice(0, path.lastIndexOf("/")), {
				recursive: true,
			})
			await write()
		})
		await rename(temp, path)
	} catch (error) {
		await rm(temp, { force: true }).catch(() => {})
		throw error
	}
}

export const writeJsonPrivate = (path: string, value: unknown) =>
	writePrivate(path, JSON.stringify(value, null, 2))

/**
 * Saves one file for changes that come close together. Each call resolves once a write that started
 * after it has finished, so what the caller changed is on disk; changes made while a write is running
 * share the next one instead of queuing a write each. Writes never overlap, so an older one can't
 * land last. `write` must read the state when it's called, not before.
 */
export function sharedSave(write: () => Promise<void>): () => Promise<void> {
	let running: Promise<void> = Promise.resolve()
	let next: Promise<void> | null = null
	return () =>
		(next ??= running =
			running
				.catch(() => {})
				.then(() => {
					next = null
					return write()
				}))
}
