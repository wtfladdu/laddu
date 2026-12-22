import { useCallback, useEffect, useRef, useState } from "react"
import { toast } from "sonner"

/** Sign-in happens on Slack's page, then returns to this one. */
export const signIn = () =>
	location.assign(`/login?next=${encodeURIComponent(location.pathname)}`)

/** Opens another address in the app, without loading it again. */
export function go(to: string, replace = false) {
	if (to === location.pathname) return
	if (replace) history.replaceState(null, "", to)
	else history.pushState(null, "", to)
	dispatchEvent(new PopStateEvent("popstate"))
}

export const count = (n: number, one: string, many = `${one}s`) =>
	`${n} ${n === 1 ? one : many}`

/** Asks the bot; a failure's message is written for the person. */
export async function ask<T>(path: string, body?: object): Promise<T> {
	const response = await fetch(
		path,
		body && {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(body),
		},
	).catch(() => {
		throw new Error("Couldn’t connect. Check your connection.")
	})
	if (response.status === 401) {
		signIn()
		return new Promise(() => {})
	}
	const answer = (await response.json().catch(() => ({}))) as T & {
		error?: string
	}
	if (!response.ok)
		throw new Error(answer.error ?? "That didn’t work. Try again.")
	return answer
}

/** Each page's last answer, so coming back shows it at once. Gone on reload; never holds a key's value. */
const seen = new Map<string, unknown>()
const coming = new Map<string, Promise<unknown>>()

/** Reads a page before it's opened (pointing at its link is enough). */
export function prefetch(path: string) {
	if (seen.has(path) || coming.has(path)) return
	const answer = ask(path)
	coming.set(path, answer)
	void answer
		.then(found => seen.set(path, found))
		.catch(() => {})
		.finally(() => coming.delete(path))
}

/** What was last read from here, if anything. */
export const known = <T,>(path: string) => seen.get(path) as T | undefined

/** Its next read starts afresh, as it was renamed or removed. */
export const forget = (path: string) => void seen.delete(path)

/** What a page or dialog shows, and a way to read it again. Old answers never replace newer ones. */
export function useData<T>(
	path: string,
	/** For editing: what was there before won't do. */
	{ fresh = false } = {},
) {
	const [data, setData] = useState<T | null>(() =>
		fresh ? null : ((seen.get(path) as T | undefined) ?? null),
	)
	const [error, setError] = useState("")
	const latest = useRef(0)
	const load = useCallback(async () => {
		const mine = ++latest.current
		try {
			const found = await ask<T>(path)
			seen.set(path, found)
			if (mine !== latest.current) return
			setData(found)
			setError("")
		} catch (problem) {
			if (mine === latest.current) setError((problem as Error).message)
		}
	}, [path])
	useEffect(() => {
		const early = coming.get(path)
		if (early)
			void early.then(
				found => setData(now => now ?? (found as T)),
				() => void load(),
			)
		else void load()
		return () => void latest.current++
	}, [load, path])
	/** Shows a change at once, before the bot has it; load() then says what's true. */
	const show = (change: (now: T) => T) =>
		setData(now => {
			if (now === null) return now
			const next = change(now)
			seen.set(path, next)
			return next
		})
	return { data, error, load, show }
}

/** Runs one thing at a time: busy until it really finished, and what went wrong if it didn't. */
export function useTask() {
	const [busy, setBusy] = useState(false)
	const [error, setError] = useState("")
	const run = async (task: () => Promise<unknown>) => {
		if (busy) return
		setBusy(true)
		setError("")
		try {
			await task()
		} catch (problem) {
			setError((problem as Error).message)
		} finally {
			setBusy(false)
		}
	}
	return { busy, error, run, clear: () => setError("") }
}

/** A task on a row or switch: its failure is a message, since there's no form to show it in. */
export async function attempt(what: string, task: () => Promise<unknown>) {
	try {
		await task()
		return true
	} catch (problem) {
		toast.error(what, { description: (problem as Error).message })
		return false
	}
}
