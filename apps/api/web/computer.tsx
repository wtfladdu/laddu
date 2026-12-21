import { useEffect, useRef, useState } from "react"

const title = (name: string) => name.charAt(0).toUpperCase() + name.slice(1)

/**
 * The person's own desktop. It's framed, and its buttons are out here, so they're always in reach
 * and clicking on the screen never takes control. The frame says what's true (`screen` messages);
 * this only asks.
 */
export function Computer({ bot }: { bot: string }) {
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
