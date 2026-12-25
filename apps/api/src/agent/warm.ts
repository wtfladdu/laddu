/**
 * Processes kept ready in the containers of people who are around, one of a kind per container. Each
 * is a small process in the container (about 10 MB; another 20 MB on this machine where it takes a `docker`
 * command, see exec.ts), so only the people seen last have them, and only for a while.
 */
const IDLE_MS = 10 * 60_000
let people = 8

/** For a small server, which runs only so many turns at once (MAX_TURNS; 0: no limit). */
export const limitWarm = (maxTurns: number) => {
	people = Math.min(8, maxTurns || 8)
}
export const warmLimit = () => people

export function keepWarm<T>(close: (value: T) => void) {
	const kept = new Map<string, { value: T; expiry: Timer }>()
	const drop = (container: string, only?: T) => {
		const found = kept.get(container)
		if (!found || (only !== undefined && found.value !== only)) return
		clearTimeout(found.expiry)
		kept.delete(container)
		return found.value
	}
	const end = (container: string) => {
		const value = drop(container)
		if (value !== undefined) close(value)
	}
	const set = (container: string, value: T) => {
		end(container)
		const expiry = setTimeout(() => end(container), IDLE_MS)
		// Keeping one ready is no reason for this process to stay up.
		expiry.unref()
		kept.set(container, { value, expiry })
		// The map keeps the order they were last used in.
		if (kept.size > people) end(kept.keys().next().value!)
	}
	return {
		/** The one kept there, used now: it stays a while longer. */
		get(container: string): T | undefined {
			const value = drop(container)
			if (value !== undefined) set(container, value)
			return value
		},
		set,
		/** Forgets it without closing it, and returns it. */
		drop,
	}
}
