import { type RefObject, useEffect, useRef, useState } from "react"
import type { Face } from "../lib/art"
import { reducedMotion } from "../lib/theme"
import { Laddu } from "./Laddu"

const PACE = 48 // px a second
const REST = 9000
const WIDTH = 34

/** From the left of the first pill, over the gap, to the right end of the second. */
function route(actions: HTMLElement) {
	const origin = actions.getBoundingClientRect()
	const [a, b] = [...actions.querySelectorAll("[data-collider-pill]")].map(
		pill => {
			const { left, right, top } = pill.getBoundingClientRect()
			return {
				left: left - origin.left,
				right: right - origin.left,
				top: top - origin.top,
			}
		},
	)
	if (!a || !b) return null
	const stacked = b.top > a.top + 10
	const from = a.left + 12
	const edge = a.right - WIDTH - (stacked ? 2 : 8)
	const land = stacked ? a.right + 4 : b.left + 8
	const end = b.right - WIDTH - 14
	const seconds = [
		(edge - from) / PACE,
		stacked ? 0.52 : 0.4,
		(end - land) / PACE,
	]
	const total = seconds[0]! + seconds[1]! + seconds[2]!
	const at = (x: number, y: number) => `translate(${x}px, ${y}px)`
	const jump = seconds[0]! / total
	const down = (seconds[0]! + seconds[1]!) / total
	return {
		duration: total * 1000,
		keyframes: [
			{ transform: at(from, a.top) },
			{ transform: at(edge, a.top), offset: jump, easing: "ease-out" },
			{
				transform: at((edge + land) / 2, a.top - 15),
				offset: jump + (down - jump) * 0.42,
				easing: "ease-in",
			},
			{ transform: at(land, b.top), offset: down },
			{ transform: at(end, b.top) },
		],
	}
}

/**
 * A small laddu that waddles along the buttons, hops the gap, rests at the end, and goes back after
 * a while. It has the logo's feet and no legs, so it walks by rocking from one to the other.
 */
export function Walker({
	start,
	copied,
	actions,
}: {
	start: boolean
	copied: number
	actions: RefObject<HTMLElement | null>
}) {
	const place = useRef<HTMLDivElement>(null)
	const hop = useRef<HTMLDivElement>(null)
	const body = useRef<HTMLDivElement>(null)
	const [face, setFace] = useState<Face>("right")
	const [there, setThere] = useState(false)

	useEffect(() => {
		if (!start || !actions.current || !place.current || !body.current)
			return
		const still = reducedMotion()
		let walk: Animation | undefined
		let waddle: Animation | undefined
		let timer = 0
		let right = true
		let visible = true
		setThere(true)

		const go = (instantly = false) => {
			const path = route(actions.current!)
			if (!path) return
			walk?.cancel()
			waddle?.cancel()
			walk = place.current!.animate(path.keyframes, {
				duration: path.duration,
				fill: "both",
				direction: right ? "normal" : "reverse",
			})
			if (instantly) {
				walk.finish()
				return
			}
			setFace(right ? "right" : "left")
			waddle = body.current!.animate(
				[
					{ transform: "rotate(-7deg) translateY(0)" },
					{ transform: "rotate(0deg) translateY(-2.5px)" },
					{ transform: "rotate(7deg) translateY(0)" },
				],
				{
					duration: 230,
					iterations: Infinity,
					direction: "alternate",
					easing: "ease-in-out",
				},
			)
			walk.onfinish = () => {
				waddle?.cancel()
				setFace("happy")
				timer = window.setTimeout(() => {
					setFace("plain")
					timer = window.setTimeout(() => {
						right = !right
						go()
					}, REST)
				}, 2200)
			}
		}
		const sync = () => {
			for (const animation of [walk, waddle]) {
				if (!animation || animation.playState === "finished") continue
				if (visible && !document.hidden) {
					if (animation.playState === "paused") animation.play()
				} else if (animation.playState === "running") animation.pause()
			}
		}
		const seen = new IntersectionObserver(([entry]) => {
			visible = entry!.isIntersecting
			sync()
		})
		// The pills moved: carry on from the end it was heading for.
		let width = actions.current.offsetWidth
		const resized = new ResizeObserver(([entry]) => {
			const next = (entry!.target as HTMLElement).offsetWidth
			if (Math.abs(next - width) < 2) return
			width = next
			go(true)
		})
		seen.observe(actions.current)
		resized.observe(actions.current)
		document.addEventListener("visibilitychange", sync)
		go(still)
		if (still) setFace("plain")
		return () => {
			seen.disconnect()
			resized.disconnect()
			document.removeEventListener("visibilitychange", sync)
			window.clearTimeout(timer)
			walk?.cancel()
			waddle?.cancel()
		}
	}, [start, actions])

	useEffect(() => {
		if (!copied) return
		setFace("delighted")
		if (!reducedMotion())
			hop.current?.animate(
				[
					{ transform: "translateY(0)", easing: "ease-out" },
					{ transform: "translateY(-18px)", easing: "ease-in" },
					{ transform: "translateY(0)" },
				],
				{ duration: 420 },
			)
	}, [copied])

	return (
		<div
			className="ld-walker"
			ref={place}
			data-there={there || undefined}
			aria-hidden="true"
		>
			<div ref={hop}>
				<div ref={body} className="ld-walker-body">
					<Laddu face={face} />
				</div>
			</div>
		</div>
	)
}
