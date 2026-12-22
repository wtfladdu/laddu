import { type PointerEvent, useEffect, useRef, useState } from "react"
import { SOURCE_URL } from "../data/site"
import type { Look, Pile } from "../lib/pile"
import { InstallCommand } from "./InstallCommand"
import { Laddu } from "./Laddu"
import { ThemeSwitch } from "./ThemeSwitch"
import { Walker } from "./Walker"

const HEADLINE: (Look & { name: string })[] = [
	{ name: "Just laddu", face: "plain", tone: "tile" },
	{ name: "Happy laddu", face: "happy", tone: "orange" },
	{ name: "Curious laddu", face: "right", tone: "marigold" },
	{ name: "Winking laddu", face: "wink", tone: "tile" },
	{ name: "Sleepy laddu", face: "sleepy", tone: "orange" },
	{ name: "Surprised laddu", face: "surprised", tone: "marigold" },
	{ name: "Focused laddu", face: "focused", tone: "tile" },
	{ name: "Delighted laddu", face: "delighted", tone: "orange" },
]
/** Never the pile's: these keep working as usual. */
const CONTROLS = "a, button, .install, .headline-face"

function HeadlineFace({
	onToss,
}: {
	onToss: (look: Look, from: DOMRect) => void
}) {
	const [index, setIndex] = useState(0)
	const [hovered, setHovered] = useState(false)
	const now = HEADLINE[index % HEADLINE.length]!

	useEffect(() => {
		if (hovered || matchMedia("(prefers-reduced-motion: reduce)").matches)
			return
		const timer = window.setInterval(() => {
			if (!document.hidden) setIndex(i => i + 1)
		}, 4000)
		return () => window.clearInterval(timer)
	}, [hovered])

	return (
		<span
			className="headline-face"
			aria-hidden="true"
			onPointerEnter={e => e.pointerType === "mouse" && setHovered(true)}
			onPointerLeave={() => setHovered(false)}
			onClick={e => {
				onToss(now, e.currentTarget.getBoundingClientRect())
				setIndex(i => i + 1)
			}}
		>
			<span className="face-label" data-open={hovered || undefined}>
				<b>{now.name}</b> Click to toss
			</span>
			<Laddu
				key={index}
				className="headline-laddu"
				face={now.face}
				tone={now.tone}
			/>
		</span>
	)
}

function Logo({ onHop }: { onHop: (from: DOMRect) => void }) {
	const [happy, setHappy] = useState(false)
	const mark = useRef<HTMLSpanElement>(null)
	return (
		<button
			type="button"
			className="logo"
			aria-label="laddu"
			onPointerEnter={() => setHappy(true)}
			onPointerLeave={() => setHappy(false)}
			onClick={() => {
				if (!mark.current) return
				onHop(mark.current.getBoundingClientRect())
				if (matchMedia("(prefers-reduced-motion: reduce)").matches)
					return
				mark.current.animate(
					[
						{ transform: "none", easing: "ease-out" },
						{ transform: "scale(1.1, 0.86)", offset: 0.15 },
						{
							transform: "translateY(-15px) rotate(-9deg)",
							offset: 0.5,
							easing: "ease-in",
						},
						{ transform: "scale(1.08, 0.9)", offset: 0.82 },
						{ transform: "none" },
					],
					{ duration: 480 },
				)
			}}
		>
			<span ref={mark} className="logo-mark">
				<Laddu face={happy ? "happy" : "plain"} tone="tile" />
			</span>
			laddu
		</button>
	)
}

export function Hero() {
	const hero = useRef<HTMLElement>(null)
	const layer = useRef<HTMLDivElement>(null)
	const actions = useRef<HTMLDivElement>(null)
	const pile = useRef<Pile | null>(null)
	/** Where the mouse last threw something in, while its button is down. */
	const brush = useRef<{ x: number; y: number } | null>(null)
	const [settled, setSettled] = useState(false)
	const [copied, setCopied] = useState(0)

	useEffect(() => {
		const reduced = matchMedia("(prefers-reduced-motion: reduce)")
		let gone = false
		const build = async () => {
			// Its size decides where the buttons are, and so what the pile lands on.
			const [{ createPile }] = await Promise.all([
				import("../lib/pile"),
				document.fonts.ready,
			])
			if (gone || !layer.current || !actions.current) return
			pile.current?.destroy()
			pile.current = createPile({
				layer: layer.current,
				keepClear: actions.current,
				still: reduced.matches,
				onSettled: () => setSettled(true),
			})
		}
		void build().catch(() => setSettled(true))
		reduced.addEventListener("change", build)
		return () => {
			gone = true
			reduced.removeEventListener("change", build)
			pile.current?.destroy()
			pile.current = null
		}
	}, [])

	const place = (x: number, y: number) => {
		const box = layer.current!.getBoundingClientRect()
		return [x - box.left, y - box.top] as const
	}

	// Touch: a swipe up or down has to scroll the page even when it starts on the pile. So a finger
	// takes hold at once, and lets go again if it sets off up or down without resting first.
	useEffect(() => {
		const area = hero.current
		if (!area) return
		let from: { x: number; y: number; at: number } | null = null
		let sure = false
		const start = (e: TouchEvent) => {
			end()
			const touch = e.touches[0]!
			if (
				e.touches.length === 1 &&
				!(e.target as Element).closest(CONTROLS) &&
				pile.current?.grab(...place(touch.clientX, touch.clientY), 16)
			)
				from = { x: touch.clientX, y: touch.clientY, at: e.timeStamp }
		}
		const move = (e: TouchEvent) => {
			if (!from) return
			const touch = e.touches[0]!
			if (!sure) {
				const dx = Math.abs(touch.clientX - from.x)
				const dy = Math.abs(touch.clientY - from.y)
				if (dy > dx && e.timeStamp - from.at < 140) return end()
				sure = true
			}
			e.preventDefault()
			pile.current?.move(...place(touch.clientX, touch.clientY))
		}
		const end = () => {
			if (from) pile.current?.release()
			from = null
			sure = false
		}
		area.addEventListener("touchstart", start, { passive: true })
		area.addEventListener("touchmove", move, { passive: false })
		area.addEventListener("touchend", end)
		area.addEventListener("touchcancel", end)
		return () => {
			end()
			area.removeEventListener("touchstart", start)
			area.removeEventListener("touchmove", move)
			area.removeEventListener("touchend", end)
			area.removeEventListener("touchcancel", end)
		}
	}, [])

	const down = (e: PointerEvent<HTMLElement>) => {
		if (e.pointerType === "touch" || e.button !== 0) return
		if ((e.target as Element).closest(CONTROLS)) return
		const [x, y] = place(e.clientX, e.clientY)
		e.currentTarget.setPointerCapture(e.pointerId)
		if (pile.current?.grab(x, y)) {
			e.currentTarget.style.cursor = "grabbing"
			return
		}
		pile.current?.add(x, y, 3)
		brush.current = { x, y }
	}
	const move = (e: PointerEvent<HTMLElement>) => {
		if (e.pointerType === "touch") return
		const [x, y] = place(e.clientX, e.clientY)
		if (brush.current) {
			if (Math.hypot(x - brush.current.x, y - brush.current.y) > 80) {
				pile.current?.add(x, y, 1)
				brush.current = { x, y }
			}
		} else if (e.buttons) pile.current?.move(x, y)
		else
			e.currentTarget.style.cursor =
				!(e.target as Element).closest(CONTROLS) &&
				pile.current?.at(x, y)
					? "grab"
					: ""
	}
	const up = (e: PointerEvent<HTMLElement>) => {
		if (e.pointerType === "touch") return
		brush.current = null
		e.currentTarget.style.cursor = ""
		pile.current?.release()
	}

	return (
		<header
			className="hero"
			ref={hero}
			onPointerDown={down}
			onPointerMove={move}
			onPointerUp={up}
			onPointerCancel={up}
			onClick={e => {
				const touch =
					(e.nativeEvent as globalThis.PointerEvent).pointerType ===
					"touch"
				if (!touch || (e.target as Element).closest(CONTROLS)) return
				const [x, y] = place(e.clientX, e.clientY)
				if (!pile.current?.at(x, y)) pile.current?.add(x, y, 3)
			}}
		>
			<nav className="nav" aria-label="Main">
				<Logo onHop={from => pile.current?.crumbs(from)} />
				<div className="nav-end">
					<a
						className="icon-button"
						href={SOURCE_URL}
						aria-label="laddu on GitHub"
					>
						<img
							className="on-light"
							src="/icons/github-light.svg"
							alt=""
							width="20"
							height="20"
						/>
						<img
							className="on-dark"
							src="/icons/github.svg"
							alt=""
							width="20"
							height="20"
						/>
					</a>
					<ThemeSwitch />
				</div>
			</nav>
			<div className="hero-words">
				<h1>
					Tag{" "}
					<HeadlineFace
						onToss={(look, from) => pile.current?.toss(look, from)}
					/>{" "}
					laddu in Slack. <br />
					It does the work.
				</h1>
				<p className="hero-line">
					An open source AI teammate that runs on your own server.
				</p>
				<div className="actions" ref={actions}>
					<div className="install-walk">
						<Walker start={settled} copied={copied} />
						<InstallCommand
							onCopied={() => setCopied(n => n + 1)}
						/>
					</div>
					<a className="button-quiet" href="/setup">
						Choose options first
					</a>
				</div>
			</div>
			<div className="pile" ref={layer} aria-hidden="true" />
		</header>
	)
}
