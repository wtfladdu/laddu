import { HandIcon, MonitorOffIcon } from "lucide-react"
import { useCallback, useEffect, useRef, useState } from "react"
import { Tag } from "./parts"
import { Button } from "./ui/button"

const title = (name: string) => name.charAt(0).toUpperCase() + name.slice(1)
/** Coming back within this long finds the screen still there; after it, the connection is closed. */
const KEEP_MS = 5 * 60_000

/**
 * The person's own desktop. Clicking on it takes control; clicking anywhere else gives it back, as
 * does leaving: another page, tab or window. The button says which it is and does the same. The
 * frame says what's true (`screen` messages); this only asks. It stays connected for a while when
 * they look at another page.
 */
export function Computer({ bot, shown }: { bot: string; shown: boolean }) {
	const frame = useRef<HTMLIFrameElement>(null)
	const [kept, setKept] = useState(shown)
	const [screen, setScreen] = useState({ connected: false, control: false })

	useEffect(() => {
		if (shown) return setKept(true)
		const timer = setTimeout(() => {
			setKept(false)
			setScreen({ connected: false, control: false })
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
				if (document.hidden || !document.hasFocus()) control(false)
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
						<Tag tone="green">You have control</Tag>
					) : (
						screen.connected && <Tag>Watching</Tag>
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
					className={`bg-card size-full rounded-xl border transition-shadow duration-200 ${screen.control ? "border-success shadow-[0_0_0_1px_var(--success)]" : ""}`}
					title={`${title(bot)}’s computer`}
					src="/screen/"
					allow="clipboard-read; clipboard-write"
					// The viewer says itself when it starts over. This is for a page that isn't the viewer
					// (an error): it can finish loading after a quick connection, so look before resetting.
					onLoad={() => {
						const page =
							frame.current?.contentDocument?.documentElement
						if (!page?.classList.contains("noVNC_connected"))
							setScreen({ connected: false, control: false })
					}}
				/>
				{screen.connected && !screen.control && (
					<button
						type="button"
						tabIndex={-1}
						aria-hidden
						onClick={() => control(true)}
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
