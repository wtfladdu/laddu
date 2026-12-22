/**
 * laddu's web app. The bot bundles and serves it (src/web/app.ts) and checks who's asking
 * (src/agent/desktop.ts). Pages are real addresses, so Back, reload and bookmarks work.
 */
import {
	type MouseEvent,
	useCallback,
	useEffect,
	useRef,
	useState,
} from "react"
import { createRoot } from "react-dom/client"
import "./app.css"
import { Computer } from "./computer"
import { Keys } from "./keys"
import { Memory } from "./memory"
import { Settings } from "./settings"
import { Skills } from "./skills"
import { Automations } from "./automations"
import { Groups } from "./groups"
import { signIn } from "./ui"

type Me = {
	bot: string
	name: string
	computer: boolean
	canSignOut: boolean
}

const PAGES = {
	"/computer": {
		label: "Computer",
		icon: (
			<>
				<rect x="2" y="3" width="12" height="8" rx="1.5" />
				<path d="M6 14h4M8 11v3" />
			</>
		),
	},
	"/skills": {
		label: "Skills",
		icon: (
			<path d="M8 2l1.7 4.3L14 8l-4.3 1.7L8 14l-1.7-4.3L2 8l4.3-1.7z" />
		),
	},
	"/automations": {
		label: "Automations",
		icon: <path d="M9 1.5L3.5 9H8l-1 5.5L12.5 7H8z" />,
	},
	"/keys": {
		label: "Keys",
		icon: (
			<>
				<circle cx="5.5" cy="10.5" r="3" />
				<path d="M7.7 8.3L13.5 2.5M11 5l2 2" />
			</>
		),
	},
	"/memory": {
		label: "Memory",
		icon: (
			<path d="M3 2.5h8.500a1.500 1.500 0 011.500 1.500v9.500H4.500A1.500 1.500 0 013 12zM6 6h4M6 8.500h4" />
		),
	},
	"/groups": {
		label: "Groups",
		icon: (
			<>
				<circle cx="6" cy="5.5" r="2.5" />
				<path d="M1.5 13.5c0-2.500 2-4 4.500-4s4.500 1.500 4.500 4M10.500 3.300a2.500 2.500 0 010 4.400M12 9.900c1.500.5 2.500 1.800 2.500 3.600" />
			</>
		),
	},
	"/settings": {
		label: "Settings",
		icon: (
			<>
				<path d="M2 5h7M13 5h1M2 11h1M7 11h7" />
				<circle cx="11" cy="5" r="2" />
				<circle cx="5" cy="11" r="2" />
			</>
		),
	},
}
type Path = keyof typeof PAGES

/** The page in the address bar; links change it without loading the app again. */
function usePath(): [Path, (event: MouseEvent<HTMLAnchorElement>) => void] {
	const now = () =>
		(location.pathname in PAGES ? location.pathname : "/skills") as Path
	const [path, setPath] = useState(now)
	useEffect(() => {
		const back = () => setPath(now())
		addEventListener("popstate", back)
		return () => removeEventListener("popstate", back)
	}, [])
	const follow = (event: MouseEvent<HTMLAnchorElement>) => {
		// New tab, new window: the browser's own business.
		if (event.metaKey || event.ctrlKey || event.shiftKey || event.button)
			return
		event.preventDefault()
		const to = event.currentTarget.pathname
		if (to !== location.pathname) history.pushState(null, "", to)
		setPath(now())
	}
	return [path, follow]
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
	const [path, follow] = usePath()

	const load = useCallback(async () => {
		setFailed(false)
		try {
			const response = await fetch("/api/me")
			if (response.status === 401) return signIn()
			if (!response.ok) throw new Error(String(response.status))
			setMe((await response.json()) as Me)
		} catch {
			setFailed(true)
		}
	}, [])
	useEffect(() => void load(), [load])
	useEffect(() => {
		if (!me) return
		document.title = `${PAGES[path].label} · ${me.bot}`
		// On a phone the menu scrolls sideways: keep where they are in sight.
		document
			.querySelector('nav [aria-current="page"]')
			?.scrollIntoView({ block: "nearest", inline: "center" })
	}, [me, path])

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
				<div className="brand">
					<img src="/_laddu/bot-picture" alt="" />
					<span>{me.bot}</span>
				</div>
				<nav aria-label="Main">
					{(Object.keys(PAGES) as Path[])
						.filter(to => to !== "/computer" || me.computer)
						.map(to => (
							<a
								key={to}
								href={to}
								onClick={follow}
								aria-current={to === path ? "page" : undefined}
							>
								<svg viewBox="0 0 16 16" aria-hidden="true">
									{PAGES[to].icon}
								</svg>
								{PAGES[to].label}
							</a>
						))}
				</nav>
				<div className="person">
					<span>{me.name}</span>
					{me.canSignOut && <SignOut />}
				</div>
			</header>
			{
				{
					"/computer": <Computer bot={me.bot} />,
					"/skills": <Skills />,
					"/automations": <Automations bot={me.bot} />,
					"/keys": <Keys />,
					"/memory": <Memory bot={me.bot} />,
					"/groups": <Groups />,
					"/settings": <Settings />,
				}[path]
			}
		</div>
	)
}

createRoot(document.getElementById("app")!).render(<App />)
