import { HandIcon, MonitorOffIcon } from "lucide-react"
import { useCallback, useEffect, useRef, useState } from "react"
import { Tag } from "./parts"
import { Button } from "./ui/button"

const title = (name: string) => name.charAt(0).toUpperCase() + name.slice(1)
/** Coming back within this long finds the screen still there; after it, the connection is closed. */
const KEEP_MS = 5 * 60_000

/**
 * The person's own desktop. It's framed, and its buttons are out here, so they're always in reach
 * and clicking on the screen never takes control. The frame says what's true (`screen` messages);
 * this only asks. It stays connected for a while when they look at another page, but control goes
 * back the moment they leave: another page, tab or window.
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
						<Tag tone="bg-success/15 text-success">
							You have control
						</Tag>
					) : (
						screen.connected && <Tag>Watching</Tag>
					)}
				</span>
				<Button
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
			<main className="min-h-0 flex-1 p-3 sm:p-4">
				<iframe
					ref={frame}
					className={`bg-card size-full rounded-xl border transition-shadow duration-200 ${screen.control ? "border-success shadow-[0_0_0_1px_var(--success)]" : ""}`}
					title={`${title(bot)}’s computer`}
					src="/screen/"
					allow="clipboard-read; clipboard-write"
					// A reload inside the frame starts over; it reports again once it's connected.
					onLoad={() =>
						setScreen({ connected: false, control: false })
					}
				/>
			</main>
		</div>
	)
}
