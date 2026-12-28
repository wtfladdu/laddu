/**
 * laddu's web app. The bot bundles and serves it (src/web/app.ts) and checks who's asking
 * (src/agent/desktop.ts). Pages are real addresses, so Back, reload and bookmarks work.
 */
import { Dialog as Drawer } from "@base-ui/react/dialog"
import {
	BrainIcon,
	KeyRoundIcon,
	LogOutIcon,
	MenuIcon,
	MonitorIcon,
	MonitorSmartphoneIcon,
	PanelsTopLeftIcon,
	PuzzleIcon,
	SettingsIcon,
	SparklesIcon,
	UsersIcon,
	WifiOffIcon,
	ZapIcon,
} from "lucide-react"
import {
	type MouseEvent,
	type ReactNode,
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react"
import { createRoot } from "react-dom/client"
import { toast } from "sonner"
import "./app.css"
import { Artifacts } from "./artifacts"
import { Automations } from "./automations"
import { Computer } from "./computer"
import { preparePicker } from "./choose"
import { prepareEditor } from "./editor"
import { Groups, type Targets } from "./groups"
import { Keys } from "./keys"
import { go, prefetch, signIn, useData } from "./lib"
import { Memory } from "./memory"
import { Empty, Initials, Pictures } from "./parts"
import { Plugins } from "./plugins"
import { Settings } from "./settings"
import { Skills } from "./skills"
import { Button } from "./ui/button"
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "./ui/dropdown-menu"
import { Toaster } from "./ui/sonner"
import {
	Tooltip,
	TooltipContent,
	TooltipProvider,
	TooltipTrigger,
} from "./ui/tooltip"

type Me = {
	bot: string
	name: string
	picture: string | null
	computer: boolean
	artifacts: boolean
	canSignOut: boolean
}

/** Every page, and what it reads: all of it is read once at the start, so no page waits. */
const PAGES = {
	"/computer": { label: "Computer", icon: MonitorIcon, reads: [] },
	"/skills": { label: "Skills", icon: SparklesIcon, reads: ["/api/skills"] },
	"/plugins": { label: "Plugins", icon: PuzzleIcon, reads: ["/api/plugins"] },
	"/automations": {
		label: "Automations",
		icon: ZapIcon,
		reads: ["/api/automations"],
	},
	"/artifacts": {
		label: "Artifacts",
		icon: PanelsTopLeftIcon,
		reads: ["/api/artifacts"],
	},
	"/keys": { label: "Keys", icon: KeyRoundIcon, reads: ["/api/keys"] },
	"/memory": { label: "Memory", icon: BrainIcon, reads: ["/api/memory"] },
	"/groups": {
		label: "Groups",
		icon: UsersIcon,
		reads: ["/api/skills/targets"],
	},
	"/settings": {
		label: "Settings",
		icon: SettingsIcon,
		reads: [
			"/api/settings/agent",
			"/api/settings/look",
			"/api/settings/connections",
			"/api/settings/tools",
		],
	},
} satisfies Record<
	string,
	{ label: string; icon: typeof MonitorIcon; reads: string[] }
>
type Path = keyof typeof PAGES

/** The pages this bot has: some can be turned off. */
const pagesOf = (me: Me) =>
	(Object.keys(PAGES) as Path[]).filter(
		path =>
			(path !== "/computer" || me.computer) &&
			(path !== "/artifacts" || me.artifacts),
	)

/** The page in the address bar, and what's after it (/skills/<name>). */
const here = () => {
	const [, first = "", rest = ""] = location.pathname.split("/")
	return {
		path: (`/${first}` in PAGES ? `/${first}` : "/skills") as Path,
		rest,
	}
}

function usePath() {
	const [at, setAt] = useState(here)
	useEffect(() => {
		const moved = () => setAt(here())
		addEventListener("popstate", moved)
		return () => removeEventListener("popstate", moved)
	}, [])
	const follow = (event: MouseEvent<HTMLAnchorElement>) => {
		// New tab, new window: the browser's own business.
		if (event.metaKey || event.ctrlKey || event.shiftKey || event.button)
			return
		event.preventDefault()
		go(event.currentTarget.pathname)
	}
	return { ...at, follow }
}

type Follow = (event: MouseEvent<HTMLAnchorElement>) => void

/** Links to every page; one highlight slides to the page they're on. */
function Nav({ me, path, follow }: { me: Me; path: Path; follow: Follow }) {
	const list = useRef<HTMLElement>(null)
	const [at, setAt] = useState<{ y: number; h: number } | null>(null)
	useLayoutEffect(() => {
		const active = list.current?.querySelector<HTMLElement>(
			'[aria-current="page"]',
		)
		if (active) setAt({ y: active.offsetTop, h: active.offsetHeight })
	}, [path])
	return (
		<nav
			ref={list}
			aria-label="Main"
			className="relative isolate grid gap-1"
		>
			{at && (
				<span
					aria-hidden
					className="bg-accent absolute inset-x-0 top-0 -z-10 rounded-md transition-transform duration-200 ease-[var(--ease-in-out)]"
					style={{ transform: `translateY(${at.y}px)`, height: at.h }}
				/>
			)}
			{pagesOf(me).map(to => {
				const { label, icon: Icon } = PAGES[to]
				return (
					<a
						key={to}
						href={to}
						onClick={follow}
						aria-current={to === path ? "page" : undefined}
						className={`flex h-10 items-center gap-2.5 rounded-md px-2 font-medium transition-colors lg:h-8 ${to === path ? "text-foreground" : "text-muted-foreground hover:text-foreground"}`}
					>
						<Icon className="size-4" aria-hidden />
						{label}
					</a>
				)
			})}
		</nav>
	)
}

function Person({ me }: { me: Me }) {
	const signOut = async (everywhere: boolean) => {
		const done = await fetch("/api/sign-out", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ everywhere }),
		})
			.then(response => response.ok || response.status === 401)
			.catch(() => false)
		if (done) return location.assign("/signed-out")
		toast.error("Couldn’t sign out", {
			description: "Check your connection, then try again.",
		})
	}
	return (
		<div className="flex items-center gap-2.5 border-t pt-2 pl-2">
			<Initials name={me.name} picture={me.picture} large />
			<span
				className="min-w-0 flex-1 truncate font-medium"
				title={me.name}
			>
				{me.name}
			</span>
			{me.canSignOut && (
				<DropdownMenu>
					<Tooltip>
						<TooltipTrigger
							render={
								<DropdownMenuTrigger
									render={
										<Button
											variant="ghost"
											size="icon-sm"
											aria-label="Sign out"
											className="text-muted-foreground"
										/>
									}
								/>
							}
						>
							<LogOutIcon />
						</TooltipTrigger>
						<TooltipContent>Sign out</TooltipContent>
					</Tooltip>
					<DropdownMenuContent
						side="top"
						align="end"
						className="w-56"
					>
						<DropdownMenuItem onClick={() => signOut(false)}>
							<LogOutIcon /> Sign out
						</DropdownMenuItem>
						<DropdownMenuItem onClick={() => signOut(true)}>
							<MonitorSmartphoneIcon /> Sign out on every device
						</DropdownMenuItem>
					</DropdownMenuContent>
				</DropdownMenu>
			)}
		</div>
	)
}

function Brand({ bot }: { bot: string }) {
	return (
		<div className="flex h-14 min-w-0 shrink-0 items-center gap-2.5 px-2">
			<img
				src="/_laddu/bot-picture"
				alt=""
				className="size-7 shrink-0 rounded-lg object-cover"
			/>
			<span className="truncate text-[15px] font-semibold">{bot}</span>
		</div>
	)
}

/** On a phone the menu slides in from the side. */
function Menu(props: { me: Me; path: Path; follow: Follow }) {
	const [open, setOpen] = useState(false)
	return (
		<Drawer.Root open={open} onOpenChange={setOpen}>
			<div className="flex h-14 shrink-0 items-center border-b px-2 lg:hidden">
				<Drawer.Trigger
					render={
						<Button variant="ghost" size="icon" aria-label="Menu" />
					}
				>
					<MenuIcon />
				</Drawer.Trigger>
				<Brand bot={props.me.bot} />
			</div>
			<Drawer.Portal>
				<Drawer.Backdrop className="fixed inset-0 z-50 bg-black/60 transition-opacity duration-200 data-ending-style:opacity-0 data-starting-style:opacity-0" />
				<Drawer.Popup className="bg-background fixed inset-y-0 left-0 z-50 flex w-72 max-w-[85vw] flex-col border-r px-2 pb-2 transition-transform duration-250 ease-[var(--ease-out)] outline-none data-ending-style:-translate-x-full data-starting-style:-translate-x-full">
					<Drawer.Title className="sr-only">Menu</Drawer.Title>
					<Brand bot={props.me.bot} />
					<Nav
						{...props}
						follow={event => {
							props.follow(event)
							setOpen(false)
						}}
					/>
					<div className="mt-auto">
						<Person me={props.me} />
					</div>
				</Drawer.Popup>
			</Drawer.Portal>
		</Drawer.Root>
	)
}

/** Everyone's pictures, for wherever a name is shown. */
function Known({ children }: { children: ReactNode }) {
	const { data } = useData<Targets>("/api/skills/targets")
	const pictures = useMemo(
		() => new Map(data?.people.map(({ name, picture }) => [name, picture])),
		[data],
	)
	return <Pictures value={pictures}>{children}</Pictures>
}

function App() {
	const [me, setMe] = useState<Me | null>(null)
	const [failed, setFailed] = useState(false)
	const { path, rest, follow } = usePath()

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
		for (const path of pagesOf(me)) PAGES[path].reads.forEach(prefetch)
		// Once the page has settled.
		const idle = window.requestIdleCallback ?? (run => setTimeout(run, 1))
		idle(() => void Promise.all([preparePicker(), prepareEditor()]))
	}, [me])
	useEffect(() => {
		if (!me) return
		document.title = `${PAGES[path].label} · ${me.bot}`
		document.getElementById("page")?.scrollTo(0, 0)
	}, [me, path, rest])

	if (failed)
		return (
			<main className="grid min-h-dvh place-items-center p-6">
				<Empty
					icon={<WifiOffIcon />}
					title="Couldn’t load the page"
					action={<Button onClick={load}>Try again</Button>}
				>
					Check your connection, then try again.
				</Empty>
			</main>
		)
	if (!me) return null
	return (
		<TooltipProvider delay={400}>
			<Known>
				<div className="flex h-dvh flex-col lg:grid lg:grid-cols-[240px_minmax(0,1fr)]">
					<aside className="hidden min-h-0 flex-col border-r px-2 pb-2 lg:flex">
						<Brand bot={me.bot} />
						<Nav me={me} path={path} follow={follow} />
						<div className="mt-auto">
							<Person me={me} />
						</div>
					</aside>
					<Menu me={me} path={path} follow={follow} />
					<div
						id="page"
						className="min-h-0 min-w-0 flex-1 overflow-y-auto"
					>
						{me.computer && (
							<Computer
								bot={me.bot}
								shown={path === "/computer"}
							/>
						)}
						{
							{
								"/computer": null,
								"/skills": <Skills bot={me.bot} name={rest} />,
								"/plugins": <Plugins bot={me.bot} id={rest} />,
								"/automations": (
									<Automations bot={me.bot} id={rest} />
								),
								"/artifacts": <Artifacts bot={me.bot} />,
								"/keys": <Keys />,
								"/memory": <Memory bot={me.bot} />,
								"/groups": <Groups />,
								"/settings": <Settings />,
							}[path]
						}
					</div>
				</div>
			</Known>
			<Toaster position="bottom-right" />
		</TooltipProvider>
	)
}

createRoot(document.getElementById("app")!).render(<App />)
