/**
 * Stale-while-revalidate cache for agent model catalogs.
 * - Fresh (< softTtlMs): returns cached value immediately.
 * - Stale (softTtlMs .. hardTtlMs): returns cached value immediately and refreshes in background.
 * - Expired (>= hardTtlMs) or missing: awaits a fresh fetch.
 * Empty lists are not kept as stale fallbacks so transient errors retry on the next read.
 */
export const MODEL_SOFT_TTL_MS = 15 * 60_000
export const MODEL_HARD_TTL_MS = 6 * 3600_000

type Entry<T> = {
	value: Promise<T>
	at: number
	refreshing?: Promise<T>
}

export class ModelCache<T> {
	private entries = new Map<string, Entry<T>>()
	private resolved = new Map<string, T>()

	constructor(
		private softTtlMs = MODEL_SOFT_TTL_MS,
		private hardTtlMs = MODEL_HARD_TTL_MS,
		private now: () => number = Date.now,
	) {}

	/** Returns the last resolved value synchronously, if any. */
	peek(key: string): T | undefined {
		return this.resolved.get(key)
	}

	/** Seeds the cache with an already-fetched value (e.g. from an account probe). */
	set(key: string, value: T): void {
		this.resolved.set(key, value)
		this.entries.set(key, {
			value: Promise.resolve(value),
			at: this.now(),
		})
	}

	/** Gets a cached value, refreshing in the background when stale, or fetching when expired. */
	get(
		key: string,
		load: () => Promise<T>,
		isEmpty: (value: T) => boolean = value =>
			Array.isArray(value) && value.length === 0,
	): Promise<T> {
		const cached = this.entries.get(key)
		const age = cached ? this.now() - cached.at : Infinity
		if (cached && age < this.softTtlMs) return cached.value
		if (cached && age < this.hardTtlMs) {
			if (!cached.refreshing) {
				const refresh = load()
					.then(value => {
						if (
							this.entries.get(key) === cached &&
							!isEmpty(value)
						) {
							this.resolved.set(key, value)
							this.entries.set(key, {
								value: Promise.resolve(value),
								at: this.now(),
							})
						}
						return value
					})
					.catch(() => cached.value)
					.finally(() => {
						if (cached.refreshing === refresh)
							cached.refreshing = undefined
					})
				cached.refreshing = refresh
			}
			return cached.value
		}

		const entry: Entry<T> = {
			value: Promise.resolve(undefined as T),
			at: this.now(),
		}
		entry.value = load()
			.then(value => {
				if (this.entries.get(key) === entry) {
					if (isEmpty(value)) this.entries.delete(key)
					else {
						this.resolved.set(key, value)
						entry.at = this.now()
					}
				}
				return value
			})
			.catch(error => {
				if (this.entries.get(key) === entry) this.entries.delete(key)
				throw error
			})
		this.entries.set(key, entry)
		return entry.value
	}

	/** Clears one key (or all keys when omitted) so the next get() fetches live. */
	forget(key?: string): void {
		if (key === undefined) {
			this.entries.clear()
			this.resolved.clear()
			return
		}
		this.entries.delete(key)
		this.resolved.delete(key)
	}
}
