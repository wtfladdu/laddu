import {
	EyeIcon,
	HandIcon,
	MonitorOffIcon,
	MousePointerClickIcon,
} from "lucide-react"
import { useCallback, useEffect, useRef, useState } from "react"
import { Tag } from "./parts"
import { Button } from "./ui/button"

const title = (name: string) => name.charAt(0).toUpperCase() + name.slice(1)
const NOTHING = { connected: false, stopped: false, control: false }
/** Coming back within this long finds the screen still there; after it, the connection is closed. */
const KEEP_MS = 5 * 60_000

/**
 * Over the screen from the first moment until there's a picture, so opening it is one steady wait
 * and not the viewer's own steps (blank, its loading screen, black).
 */
function Loading({ bot, on }: { bot: string; on: boolean }) {
	const [slow, setSlow] = useState(false)
	useEffect(() => {
		if (!on) return
		setSlow(false)
		const timer = setTimeout(() => setSlow(true), 8000)
		return () => clearTimeout(timer)
	}, [on])
	return (
		<div
			role="status"
			className={`bg-background pointer-events-none absolute inset-3 grid place-items-center rounded-xl border sm:inset-4 ${on ? "" : "invisible opacity-0 transition-[opacity,visibility] duration-300"}`}
		>
			{on && (
				<div className="animate-in fade-in fill-mode-both grid justify-items-center gap-4 text-center delay-150 duration-300">
					<img
						src="/_laddu/bot-mascot"
						alt=""
						width="64"
						height="64"
						className="rounded-2xl object-contain motion-safe:animate-[hop_1.1s_var(--ease-in-out)_infinite]"
					/>
					<p className="text-muted-foreground min-h-10">
						Opening {bot}’s computer…
						{slow && (
							<span className="animate-in fade-in block duration-300">
								It’s starting up, so this can take a moment.
							</span>
						)}
					</p>
				</div>
			)}
		</div>
	)
}

/**
 * The person's own desktop. Pressing on it takes control; pressing anywhere else gives it back, as
 * does leaving: another page, tab or window. Coming back to the window takes it again. The button says which it is and does the same. The
 * frame says what's true (`screen` messages); this only asks. It stays connected for a while when
 * they look at another page.
 */
export function Computer({ bot, shown }: { bot: string; shown: boolean }) {
	const frame = useRef<HTMLIFrameElement>(null)
	const [kept, setKept] = useState(shown)
	const [screen, setScreen] = useState(NOTHING)
	/** They went to another window while in control. */
	const [away, setAway] = useState(false)
	const loading = !screen.connected && !screen.stopped

	useEffect(() => {
		if (shown) return setKept(true)
		const timer = setTimeout(() => {
			setKept(false)
			setScreen(NOTHING)
		}, KEEP_MS)
		return () => clearTimeout(timer)
	}, [shown])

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
				stopped: event.data.stopped === true,
				control: event.data.control === true,
			})
		}
		addEventListener("message", hear)
		return () => removeEventListener("message", hear)
	}, [])

	const control = useCallback((on: boolean) => {
		const viewer = frame.current?.contentWindow
		viewer?.postMessage({ laddu: "control", on }, location.origin)
		if (on) viewer?.focus()
	}, [])

	const button = useRef<HTMLButtonElement>(null)
	useEffect(() => {
		if (!screen.control) return
		// Presses on the screen stay inside the frame; one that arrives here was outside it.
		const outside = (event: PointerEvent) => {
			if (!button.current?.contains(event.target as Node)) control(false)
		}
		addEventListener("pointerdown", outside, true)
		return () => removeEventListener("pointerdown", outside, true)
	}, [screen.control, control])

	useEffect(() => {
		if (!screen.control) return
		if (!shown) return control(false)
		// Focus moving into the screen itself leaves this window too, so ask the page, not the event.
		const left = () =>
			setTimeout(() => {
				if (!document.hidden && document.hasFocus()) return
				setAway(true)
				control(false)
			}, 100)
		addEventListener("blur", left)
		document.addEventListener("visibilitychange", left)
		// While the screen has focus, only polling notices another window taking it.
		const watch = setInterval(left, 1000)
		return () => {
			removeEventListener("blur", left)
			document.removeEventListener("visibilitychange", left)
			clearInterval(watch)
		}
	}, [screen.control, shown, control])

	// Back at the window they left while in control: it's theirs again, as in any other window.
	useEffect(() => {
		if (!away || !shown || !screen.connected) return
		const back = () => {
			if (document.hidden || !document.hasFocus()) return
			setAway(false)
			control(true)
		}
		// Focus can come back straight into the frame, which this window isn't told about.
		const watch = setInterval(back, 200)
		return () => clearInterval(watch)
	}, [away, shown, screen.connected, control])
	// Leaving the page is giving it back.
	useEffect(() => {
		if (!shown) setAway(false)
	}, [shown])

	if (!kept && !shown) return null
	return (
		<div
			className={`h-full min-h-0 flex-col ${shown ? "flex" : "hidden"}`}
			inert={!shown}
		>
			<header className="flex h-14 shrink-0 items-center gap-3 border-b px-4 sm:px-6">
				<h1 className="text-base font-semibold">Computer</h1>
				<span role="status">
					{screen.control ? (
						<Tag tone="green" icon={<MousePointerClickIcon />}>
							You have control
						</Tag>
					) : (
						screen.connected && (
							<Tag icon={<EyeIcon />}>Watching</Tag>
						)
					)}
				</span>
				<Button
					ref={button}
					size="sm"
					variant={screen.control ? "outline" : "default"}
					className="ml-auto"
					disabled={!screen.connected}
					onClick={() => control(!screen.control)}
				>
					{screen.control ? <MonitorOffIcon /> : <HandIcon />}
					{screen.control ? "Give back" : "Take control"}
				</Button>
			</header>
			<main className="relative min-h-0 flex-1 p-3 sm:p-4">
				<iframe
					ref={frame}
					className={`bg-background size-full rounded-xl border transition-shadow duration-200 ${screen.control ? "border-success shadow-[0_0_0_1px_var(--success)]" : ""}`}
					title={`${title(bot)}’s computer`}
					src="/screen/"
					allow="clipboard-read; clipboard-write"
					// The viewer says itself how it's doing. This is for a page that isn't the viewer (an
					// error, signing in): there's nothing to wait for, so show it.
					onLoad={() => {
						const page = frame.current?.contentDocument
						if (!page?.getElementById("noVNC_container"))
							setScreen({ ...NOTHING, stopped: true })
					}}
				/>
				<Loading bot={bot} on={loading} />
				{screen.connected && !screen.control && (
					<button
						type="button"
						tabIndex={-1}
						aria-hidden
						onPointerDown={event => {
							if (event.button === 0) control(true)
						}}
						// Pressing a button would focus it, taking the keyboard from the screen.
						onMouseDown={event => event.preventDefault()}
						className="group absolute inset-3 grid cursor-pointer place-items-center rounded-xl transition-colors duration-150 hover:bg-black/25 sm:inset-4"
					>
						<span className="bg-popover ring-foreground/10 flex items-center gap-2 rounded-full px-3.5 py-2 font-medium opacity-0 shadow-lg ring-1 transition-opacity duration-150 group-hover:opacity-100 [&_svg]:size-4">
							<HandIcon /> Click to take control
						</span>
					</button>
				)}
			</main>
		</div>
	)
}
