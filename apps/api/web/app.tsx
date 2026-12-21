/**
 * laddu's web app. The bot bundles and serves it (src/web/app.ts) and checks who's asking
 * (src/agent/desktop.ts). Pages are real addresses, so Back, reload and bookmarks work.
 */
import { useCallback, useEffect, useRef, useState } from "react"
import { createRoot } from "react-dom/client"
import "./app.css"

type Me = { bot: string; name: string; canSignOut: boolean }

/** Sign-in happens on Slack's page, then returns to this one. */
const signIn = () =>
	location.assign(`/login?next=${encodeURIComponent(location.pathname)}`)

const title = (name: string) => name.charAt(0).toUpperCase() + name.slice(1)

/**
 * The person's own desktop. It's framed, and its buttons are out here, so they're always in reach
 * and clicking on the screen never takes control. The frame says what's true (`screen` messages);
 * this only asks.
 */
function Computer({ bot }: { bot: string }) {
	const frame = useRef<HTMLIFrameElement>(null)
	const [screen, setScreen] = useState({ connected: false, control: false })

	useEffect(() => {
		const hear = (event: MessageEvent) => {
			if (
				event.origin !== location.origin ||
				event.source !== frame.current?.contentWindow ||
				event.data?.laddu !== "screen"
			)
				return
			setScreen({
				connected: event.data.connected === true,
				control: event.data.control === true,
			})
		}
		addEventListener("message", hear)
		return () => removeEventListener("message", hear)
	}, [])

	const control = (on: boolean) => {
		const viewer = frame.current?.contentWindow
		viewer?.postMessage({ laddu: "control", on }, location.origin)
		if (on) viewer?.focus()
	}

	return (
		<main className="page">
			<h1>Computer</h1>
			<iframe
				ref={frame}
				className="screen"
				data-control={screen.control || undefined}
				title={`${title(bot)}’s computer`}
				src="/screen/"
				allow="clipboard-read; clipboard-write"
				// A reload inside the frame starts over; it reports again once it's connected.
				onLoad={() => setScreen({ connected: false, control: false })}
			/>
			<div className="controls">
				<div role="status">
					<strong>
						{screen.control ? "You have control" : "Watching"}
					</strong>
					<span>
						{screen.control
							? `${title(bot)} waits until you give it back.`
							: "Take control to use the mouse and keyboard."}
					</span>
				</div>
				<button
					type="button"
					className={screen.control ? "button primary" : "button"}
					disabled={!screen.connected}
					onClick={() => control(!screen.control)}
				>
					{screen.control ? "Give back" : "Take control"}
				</button>
			</div>
		</main>
	)
}

function SignOut() {
	const dialog = useRef<HTMLDialogElement>(null)
	const [busy, setBusy] = useState(false)
	const [failed, setFailed] = useState(false)

	const signOut = async (everywhere: boolean) => {
		setBusy(true)
		setFailed(false)
		const done = await fetch("/api/sign-out", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ everywhere }),
		})
			.then(response => response.ok || response.status === 401)
			.catch(() => false)
		if (done) return location.assign("/signed-out")
		setBusy(false)
		setFailed(true)
	}

	return (
		<>
			<button
				type="button"
				className="quiet"
				onClick={() => dialog.current?.showModal()}
			>
				Sign out
			</button>
			<dialog
				ref={dialog}
				aria-labelledby="sign-out"
				onClose={() => setFailed(false)}
			>
				<h2 id="sign-out">Sign out?</h2>
				<p>
					Sign out everywhere if you’ve lost a device or used a shared
					one.
				</p>
				{failed && (
					<p role="alert" className="error">
						That didn’t work. Try again.
					</p>
				)}
				<div className="actions">
					<button
						type="button"
						className="button"
						onClick={() => dialog.current?.close()}
					>
						Cancel
					</button>
					<button
						type="button"
						className="button"
						disabled={busy}
						onClick={() => signOut(true)}
					>
						Everywhere
					</button>
					<button
						type="button"
						className="button primary"
						disabled={busy}
						onClick={() => signOut(false)}
					>
						This browser
					</button>
				</div>
			</dialog>
		</>
	)
}

function App() {
	const [me, setMe] = useState<Me | null>(null)
	const [failed, setFailed] = useState(false)

	const load = useCallback(async () => {
		setFailed(false)
		try {
			const response = await fetch("/api/me")
			if (response.status === 401) return signIn()
			if (!response.ok) throw new Error(String(response.status))
			const loaded = (await response.json()) as Me
			document.title = `Computer · ${loaded.bot}`
			setMe(loaded)
		} catch {
			setFailed(true)
		}
	}, [])
	useEffect(() => void load(), [load])

	if (failed)
		return (
			<main className="note">
				<h1>Couldn’t load the page</h1>
				<p>Check your connection, then try again.</p>
				<button type="button" className="button primary" onClick={load}>
					Try again
				</button>
			</main>
		)
	if (!me) return null
	return (
		<div className="app">
			<header>
				<div className="brand">{me.bot}</div>
				<nav aria-label="Main">
					<a href="/computer" aria-current="page">
						<svg viewBox="0 0 16 16" aria-hidden="true">
							<rect x="2" y="3" width="12" height="8" rx="1.5" />
							<path d="M6 14h4M8 11v3" />
						</svg>
						Computer
					</a>
				</nav>
				<div className="person">
					<span>{me.name}</span>
					{me.canSignOut && <SignOut />}
				</div>
			</header>
			<Computer bot={me.bot} />
		</div>
	)
}

createRoot(document.getElementById("app")!).render(<App />)
