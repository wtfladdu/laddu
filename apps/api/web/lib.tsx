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

/** What a page or dialog shows, and a way to read it again. Old answers never replace newer ones. */
export function useData<T>(path: string) {
	const [data, setData] = useState<T | null>(
		() => (seen.get(path) as T | undefined) ?? null,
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

type Options = { label: string; options: { id: string; name: string }[] }[]

/** Several from a long list: what's chosen as removable chips, and a select that adds one more. */
export function Pick({
	label,
	options,
	chosen,
	onChange,
	placeholder = "Add…",
}: {
	label: string
	options: Options
	chosen: string[]
	onChange: (chosen: string[]) => void
	placeholder?: string
}) {
	const id = useId()
	const all = options.flatMap(group => group.options)
	return (
		<div className="pick">
			<label htmlFor={id}>{label}</label>
			{!!chosen.length && (
				<ul>
					{chosen.map(value => {
						const name = all.find(entry => entry.id === value)?.name
						return (
							<li key={value}>
								<button
									type="button"
									aria-label={`Remove ${name}`}
									onClick={() =>
										onChange(
											chosen.filter(
												other => other !== value,
											),
										)
									}
								>
									{name}
									<span aria-hidden="true">×</span>
								</button>
							</li>
						)
					})}
				</ul>
			)}
			<select
				id={id}
				value=""
				onChange={event => onChange([...chosen, event.target.value])}
			>
				<option value="" disabled>
					{placeholder}
				</option>
				{options.map(group => {
					const left = group.options.filter(
						entry => !chosen.includes(entry.id),
					)
					return left.length ? (
						<optgroup key={group.label} label={group.label}>
							{left.map(entry => (
								<option key={entry.id} value={entry.id}>
									{entry.name}
								</option>
							))}
						</optgroup>
					) : null
				})}
			</select>
		</div>
	)
}

export function Switch({
	label,
	on,
	disabled,
	onChange,
}: {
	label: string
	on: boolean
	disabled?: boolean
	onChange: (on: boolean) => void
}) {
	return (
		<button
			type="button"
			role="switch"
			className="switch"
			aria-label={label}
			aria-checked={on}
			disabled={disabled}
			onClick={() => onChange(!on)}
		/>
	)
}
