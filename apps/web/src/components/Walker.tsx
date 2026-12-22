import { useEffect, useRef, useState } from "react"
import type { Face } from "../lib/art"
import { Laddu } from "./Laddu"

const PACE = 46 // px a second
const REST = 9000

/**
 * A small laddu that waddles along the top of the install command, rests at the end, and goes back
 * after a while. It has the logo's feet and no legs, so it walks by rocking from one to the other.
 */
export function Walker({ start, copied }: { start: boolean; copied: number }) {
	const track = useRef<HTMLDivElement>(null)
	const body = useRef<HTMLDivElement>(null)
	const [face, setFace] = useState<Face>("right")
	const [there, setThere] = useState(false)

	useEffect(() => {
		const path = track.current
		if (!start || !path || !body.current) return
		if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
			path.style.transform = "translateX(100%)"
			setThere(true)
			setFace("plain")
			return
		}
		setThere(true)
		let walk: Animation | undefined
		let waddle: Animation | undefined
		let timer = 0
		let right = true
		let visible = true

		const go = () => {
			const ends = ["translateX(0%)", "translateX(100%)"]
			setFace(right ? "right" : "left")
			walk = path.animate(
				{ transform: right ? ends : ends.toReversed() },
				{
					duration: (path.clientWidth / PACE) * 1000,
					fill: "forwards",
				},
			)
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
				right = !right
				setFace("happy")
				timer = window.setTimeout(() => {
					setFace("plain")
					timer = window.setTimeout(go, REST)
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
		seen.observe(path)
		document.addEventListener("visibilitychange", sync)
		go()
		return () => {
			seen.disconnect()
			document.removeEventListener("visibilitychange", sync)
			window.clearTimeout(timer)
			walk?.cancel()
			waddle?.cancel()
		}
	}, [start])

	useEffect(() => {
		if (!copied) return
		setFace("delighted")
		if (!matchMedia("(prefers-reduced-motion: reduce)").matches)
			body.current?.parentElement?.animate(
				[
					{ transform: "translateY(0)", easing: "ease-out" },
					{ transform: "translateY(-20px)", easing: "ease-in" },
					{ transform: "translateY(0)" },
				],
				{ duration: 420 },
			)
	}, [copied])

	return (
		<div
			className="walker"
			ref={track}
			data-there={there || undefined}
			aria-hidden="true"
		>
			<div className="walker-hop">
				<div ref={body} className="walker-body">
					<Laddu face={face} tone="orange" />
				</div>
			</div>
		</div>
	)
}
