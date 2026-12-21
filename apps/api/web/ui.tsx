import {
	type ReactNode,
	useCallback,
	useEffect,
	useId,
	useRef,
	useState,
} from "react"

/** Sign-in happens on Slack's page, then returns to this one. */
export const signIn = () =>
	location.assign(`/login?next=${encodeURIComponent(location.pathname)}`)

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

/** What a page or dialog shows, and a way to read it again. Old answers never replace newer ones. */
export function useData<T>(path: string) {
	const [data, setData] = useState<T | null>(null)
	const [error, setError] = useState("")
	const latest = useRef(0)
	const load = useCallback(async () => {
		const mine = ++latest.current
		try {
			const found = await ask<T>(path)
			if (mine !== latest.current) return
			setData(found)
			setError("")
		} catch (problem) {
			if (mine === latest.current) setError((problem as Error).message)
		}
	}, [path])
	useEffect(() => {
		void load()
		return () => void latest.current++
	}, [load])
	return { data, error, load }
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
	return { busy, error, run }
}

export function Dialog({
	title,
	about,
	wide,
	onClose,
	children,
}: {
	title: string
	about?: ReactNode
	wide?: boolean
	onClose: () => void
	children: ReactNode
}) {
	const dialog = useRef<HTMLDialogElement>(null)
	const id = useId()
	useEffect(() => {
		const element = dialog.current!
		if (!element.open) element.showModal()
		return () => element.close()
	}, [])
	return (
		<dialog
			ref={dialog}
			className={wide ? "wide" : undefined}
			aria-labelledby={id}
			onCancel={event => {
				event.preventDefault()
				onClose()
			}}
		>
			<h2 id={id}>{title}</h2>
			{about && <p>{about}</p>}
			{children}
		</dialog>
	)
}

export const Failed = ({ children }: { children: ReactNode }) =>
	children ? (
		<p role="alert" className="error">
			{children}
		</p>
	) : null
