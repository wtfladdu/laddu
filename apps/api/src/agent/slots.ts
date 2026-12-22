/**
 * How many turns run at once on this machine (MAX_TURNS). What costs memory is an agent at work, not
 * a person's idle container, so a small server stays up by letting a few work at a time and having
 * the rest wait their turn. People waiting for an answer go before background work.
 */
type Waiting = { background: boolean; start: () => void; moved: () => void }

let running = 0
let waiting: Waiting[] = []

/** The order they'll start in. */
const queue = () => [
	...waiting.filter(entry => !entry.background),
	...waiting.filter(entry => entry.background),
]

function next(limit: number) {
	while (running < limit) {
		const [first] = queue()
		if (!first) break
		waiting = waiting.filter(entry => entry !== first)
		running++
		first.start()
	}
	for (const entry of waiting) entry.moved()
}

/**
 * Runs `task` once there's room. `onWait` hears how many are ahead, each time that changes, and
 * null once it starts (only if it had to wait). Cancelled while waiting, it never starts.
 */
export async function withSlot<T>(
	limit: number,
	options: {
		background: boolean
		signal?: AbortSignal
		onWait?: (ahead: number | null) => void
	},
	task: () => Promise<T>,
): Promise<T> {
	if (!limit) return task()
	const { background, signal, onWait } = options
	signal?.throwIfAborted()
	if (running < limit && !queue().length) running++
	else {
		const { promise, resolve, reject } = Promise.withResolvers<void>()
		let told = -1
		const entry: Waiting = {
			background,
			start: resolve,
			moved: () => {
				const ahead = queue().indexOf(entry)
				if (ahead === told) return
				told = ahead
				onWait?.(ahead)
			},
		}
		const cancel = () => {
			waiting = waiting.filter(other => other !== entry)
			reject(signal!.reason)
			next(limit)
		}
		signal?.addEventListener("abort", cancel, { once: true })
		waiting.push(entry)
		// Everyone: a person joining moves background work back.
		for (const other of [...waiting]) other.moved()
		try {
			await promise
		} finally {
			signal?.removeEventListener("abort", cancel)
		}
		onWait?.(null)
	}
	try {
		return await task()
	} finally {
		running--
		next(limit)
	}
}
