/**
 * How people are signed in to one agent, as last checked. Checking starts the agent in their container,
 * so it's done every ten minutes at most, and then while they already see the last answer: their Home
 * tab and web app never wait for it.
 */
import type { TurnUser } from "./turn"

const FRESH_MS = 10 * 60_000
/** Shown while checking again, up to this old. */
const KEEP_MS = 6 * 3600_000

type Changed = (user: TurnUser) => void
const listeners = new Set<Changed>()
/** Hears when checking again found someone's sign-in changed since it was shown. */
export const onAccountChange = (listener: Changed) =>
	void listeners.add(listener)

type Known<T> = {
	account: Promise<T | null>
	at: number
	/** What the check found; unset until it's done. */
	found?: T | null
	checking?: boolean
}

const key = (user: TurnUser) => `${user.teamId}-${user.userId}`

export class AccountCache<T> {
	private known = new Map<string, Known<T>>()

	/**
	 * Their account, from `check` if it isn't known. Fails if the check does, and isn't kept then. An old
	 * "not connected" is checked again first, or they'd be asked to sign in when they have; only a page
	 * that redraws itself (onAccountChange) can take it as `lastKnown`.
	 */
	get(
		user: TurnUser,
		check: () => Promise<T | null>,
		lastKnown = false,
	): Promise<T | null> {
		const id = key(user)
		const known = this.known.get(id)
		const age = known ? Date.now() - known.at : Infinity
		if (known && age < FRESH_MS) return known.account
		if (
			known &&
			age < KEEP_MS &&
			(known.found || (lastKnown && known.found === null))
		) {
			if (!known.checking) void this.again(user, known, check)
			return known.account
		}
		const fresh: Known<T> = { account: check(), at: Date.now() }
		this.known.set(id, fresh)
		fresh.account.then(
			found => (fresh.found = found),
			() => {
				if (this.known.get(id) === fresh) this.known.delete(id)
			},
		)
		return fresh.account
	}

	private async again(
		user: TurnUser,
		known: Known<T>,
		check: () => Promise<T | null>,
	) {
		known.checking = true
		try {
			const account = check()
			const found = await account
			// Forgotten meanwhile: they signed in or out, and this may be from before that.
			if (this.known.get(key(user)) !== known) return
			this.known.set(key(user), { account, at: Date.now(), found })
			if (!Bun.deepEquals(found, known.found))
				for (const listener of listeners) listener(user)
		} catch {
			// The last answer stands; the next look checks again.
			known.checking = false
		}
	}

	/** After it changes (they sign in or out). */
	forget(user: TurnUser) {
		this.known.delete(key(user))
	}
}
