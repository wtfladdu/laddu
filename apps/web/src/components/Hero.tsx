/*
 * Adapted from Winkfold (https://github.com/AdityaKodez/winkfold), components/hero.tsx and
 * components/blur-text.tsx.
 * Copyright (c) 2026 Aditya (adityakodez). MIT License, in apps/web/THIRD_PARTY_NOTICES.md.
 */
import {
	type CSSProperties,
	type PointerEvent,
	type ReactNode,
	type RefObject,
	useEffect,
	useRef,
	useState,
} from "react"
import snowLeft from "../assets/winkfold/snow-left.webp?url"
import snowRight from "../assets/winkfold/snow-right.webp?url"
import { DOCS_URL } from "../data/site"
import { type Look, LOOKS } from "../lib/art"
import type { Pile } from "../lib/pile"
import { createSpringSystem } from "../lib/spring"
import { reducedMotion } from "../lib/theme"
import { InstallCommand } from "./InstallCommand"
import { Laddu } from "./Laddu"
import { COPIED_EVENT, LOGO_EVENT } from "./Nav"
import { Walker } from "./Walker"

/** The ones whose extras stay clear of the line above. */
const HEADLINE = LOOKS.filter(
	({ extra }) =>
		!extra ||
		["glasses", "sunglasses", "moustache", "blush", "monocle"].includes(
			extra,
		),
)

type Springs = ReturnType<
	typeof createSpringSystem<"rotate" | "x" | "y" | "scale">
>

/** Each word comes into focus in turn. The words stay plain text, so the headline reads as one. */
function Words({ text, delay = 0 }: { text: string; delay?: number }) {
	return text.split(" ").map((word, i, all) => (
		<span key={i}>
			<span
				className="ld-reveal ld-reveal-inline"
				style={{ animationDelay: `${delay + i * 0.045}s` }}
			>
				{word}
			</span>
			{i < all.length - 1 ? " " : ""}
		</span>
	))
}

function Reveal({ children, delay }: { children: ReactNode; delay: number }) {
	return (
		<div
			className="ld-reveal ld-actions-wrap"
			style={
				{
					animationDelay: `${delay}s`,
					"--reveal-blur": "8px",
				} as CSSProperties
			}
		>
			{children}
		</div>
	)
}

/** Decorative and not focusable, so the headline stays a sentence. */
function HeadlineFace({
	onToss,
}: {
	onToss: (look: Look, from: DOMRect) => void
}) {
	const [{ index, entrance }, setFace] = useState({ index: 0, entrance: "" })
	const [hovered, setHovered] = useState(false)
	const face = useRef<HTMLSpanElement>(null)
	const springs = useRef<Springs | null>(null)
	const look = HEADLINE[index % HEADLINE.length]!

	useEffect(() => {
		const spring = { stiffness: 360, damping: 24, mass: 0.6 }
		springs.current = createSpringSystem(
			{
				rotate: { ...spring, initial: -6, precision: 0.01 },
				x: { ...spring, precision: 0.01 },
				y: { ...spring, precision: 0.01 },
				scale: { ...spring, initial: 1, precision: 0.0005 },
			},
			({ x, y, rotate, scale }) => {
				if (face.current)
					face.current.style.transform = `translate3d(${x.toFixed(2)}px, ${y.toFixed(2)}px, 0) rotate(${rotate.toFixed(2)}deg) scale(${scale.toFixed(4)})`
			},
		)
		return () => springs.current?.stop()
	}, [])

	useEffect(() => {
		if (hovered || reducedMotion()) return
		const timer = window.setTimeout(
			() => setFace({ index: index + 1, entrance: "swap" }),
			4000,
		)
		return () => window.clearTimeout(timer)
	}, [index, hovered])

	const lean = (values: Partial<Parameters<Springs["jump"]>[0]>) => {
		if (reducedMotion()) return
		for (const [key, value] of Object.entries(values))
			springs.current?.set(key as "x", value)
	}

	return (
		<span className="ld-inline-wrap" aria-hidden="true">
			<span
				className="ld-face-tag"
				data-open={hovered ? "true" : undefined}
			>
				<span key={index} className="ld-face-tag-meta">
					<span className="ld-face-tag-pack">laddu</span>
					<span className="ld-face-tag-dot">·</span>
					<span>{look.name}</span>
				</span>
				<span className="ld-face-tag-sep" />
				<span className="ld-face-tag-cta">Click to toss</span>
			</span>
			<span
				ref={face}
				className="ld-inline-face"
				onPointerEnter={e => {
					if (e.pointerType !== "mouse") return
					setHovered(true)
					lean({ rotate: 0, scale: 1.05 })
				}}
				onPointerMove={e => {
					if (e.pointerType !== "mouse") return
					const box = e.currentTarget.getBoundingClientRect()
					const nx = ((e.clientX - box.left) / box.width - 0.5) * 2
					const ny = ((e.clientY - box.top) / box.height - 0.5) * 2
					lean({ rotate: nx * 7.5, x: nx * 2.5, y: ny * 2 })
				}}
				onPointerLeave={() => {
					setHovered(false)
					lean({ rotate: -6, x: 0, y: 0, scale: 1 })
				}}
				onPointerDown={() => lean({ scale: 0.96 })}
				onPointerUp={() => lean({ scale: hovered ? 1.05 : 1 })}
				onClick={e => {
					onToss(look, e.currentTarget.getBoundingClientRect())
					setFace({ index: index + 1, entrance: "pop" })
				}}
			>
				<Laddu key={index} {...look} entrance={entrance} />
			</span>
		</span>
	)
}

/** The neck between the two buttons: across on a wide screen, down on a phone. */
function Bridge() {
	return (
		<span className="ld-goo-bridge" aria-hidden="true">
			<svg className="ld-goo-svg ld-goo-svg-h" viewBox="0 0 32 44">
				<defs>
					<linearGradient id="goo-h">
						<stop offset="28%" className="ld-goo-stop-left" />
						<stop offset="72%" className="ld-goo-stop-right" />
					</linearGradient>
					<linearGradient id="goo-top">
						<stop offset="28%" className="ld-goo-edge-top-left" />
						<stop offset="72%" className="ld-goo-edge-top-right" />
					</linearGradient>
					<linearGradient id="goo-bottom">
						<stop offset="28%" className="ld-goo-edge-bot-left" />
						<stop offset="72%" className="ld-goo-edge-bot-right" />
					</linearGradient>
				</defs>
				<path
					d="M 2.98 5.88 A 19.14 19.14 0 0 0 29.02 5.88 L 29.02 38.12 A 19.14 19.14 0 0 0 2.98 38.12 Z"
					fill="url(#goo-h)"
				/>
				<path
					d="M 2.98 5.88 A 19.14 19.14 0 0 0 29.02 5.88"
					fill="none"
					stroke="url(#goo-top)"
				/>
				<path
					d="M 29.02 38.12 A 19.14 19.14 0 0 0 2.98 38.12"
					fill="none"
					stroke="url(#goo-bottom)"
				/>
			</svg>
			<svg className="ld-goo-svg ld-goo-svg-v" viewBox="0 0 44 28">
				<defs>
					<linearGradient id="goo-v" x1="0" y1="0" x2="0" y2="1">
						<stop offset="28%" className="ld-goo-stop-left" />
						<stop offset="72%" className="ld-goo-stop-right" />
					</linearGradient>
				</defs>
				<path
					d="M 6 1 A 15 15 0 0 1 6 27 L 38 27 A 15 15 0 0 1 38 1 Z"
					fill="url(#goo-v)"
				/>
			</svg>
		</span>
	)
}

/** Dragging, throwing in more, and a page that still scrolls. */
function usePointer(
	stage: RefObject<HTMLDivElement | null>,
	pile: RefObject<Pile | null>,
) {
	/** The mouse while its button is down on empty space. */
	const brush = useRef<{
		x: number
		y: number
		vx: number
		vy: number
		time: number
		fromX: number
		fromY: number
		threw: boolean
	} | null>(null)

	const place = (x: number, y: number) => {
		const box = stage.current!.getBoundingClientRect()
		return [x - box.left, y - box.top] as const
	}

	// Touch: a swipe up or down has to scroll the page even when it starts on the pile. So a finger
	// takes hold at once, and lets go again if it sets off up or down without resting first.
	useEffect(() => {
		const area = stage.current
		if (!area) return
		let from: { x: number; y: number; at: number } | null = null
		let sure = false
		const start = (e: TouchEvent) => {
			end()
			const touch = e.touches[0]!
			if (
				e.touches.length === 1 &&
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

	const up = (e: PointerEvent<HTMLElement>) => {
		if (e.pointerType === "touch") return
		const stroke = brush.current
		brush.current = null
		e.currentTarget.style.cursor = ""
		pile.current?.release()
		if (stroke && !stroke.threw && e.type === "pointerup")
			pile.current?.add(stroke.x, stroke.y, 0, -8)
	}
	return {
		onPointerDown(e: PointerEvent<HTMLElement>) {
			if (e.pointerType === "touch" || e.button !== 0) return
			const [x, y] = place(e.clientX, e.clientY)
			e.currentTarget.setPointerCapture(e.pointerId)
			if (pile.current?.grab(x, y))
				e.currentTarget.style.cursor = "grabbing"
			else
				brush.current = {
					x,
					y,
					vx: 0,
					vy: 0,
					time: performance.now(),
					fromX: x,
					fromY: y,
					threw: false,
				}
		},
		onPointerMove(e: PointerEvent<HTMLElement>) {
			if (e.pointerType === "touch") return
			const [x, y] = place(e.clientX, e.clientY)
			const stroke = brush.current
			if (stroke) {
				const now = performance.now()
				const frames = Math.max(8, now - stroke.time) / (1000 / 60)
				stroke.vx = stroke.vx * 0.55 + ((x - stroke.x) / frames) * 0.45
				stroke.vy = stroke.vy * 0.55 + ((y - stroke.y) / frames) * 0.45
				Object.assign(stroke, { x, y, time: now })
				const far = Math.hypot(x - stroke.fromX, y - stroke.fromY)
				if (far >= (stroke.threw ? 58 : 6)) {
					Object.assign(stroke, { fromX: x, fromY: y, threw: true })
					pile.current?.add(x, y, stroke.vx, stroke.vy)
				}
			} else if (e.buttons) pile.current?.move(x, y)
			else
				e.currentTarget.style.cursor = pile.current?.at(x, y)
					? "grab"
					: ""
		},
		onPointerUp: up,
		onPointerCancel: up,
		onClick(e: {
			nativeEvent: MouseEvent
			clientX: number
			clientY: number
		}) {
			// A tap. The mouse has already had its turn.
			if (
				(e.nativeEvent as globalThis.PointerEvent).pointerType !==
				"touch"
			)
				return
			const [x, y] = place(e.clientX, e.clientY)
			if (!pile.current?.at(x, y)) pile.current?.add(x, y, 0, -8)
		},
	}
}

export function Hero() {
	const stage = useRef<HTMLDivElement>(null)
	const left = useRef<HTMLDivElement>(null)
	const right = useRef<HTMLDivElement>(null)
	const buttons = useRef<HTMLElement>(null)
	const pair = useRef<HTMLDivElement>(null)
	const pile = useRef<Pile | null>(null)
	const [settled, setSettled] = useState(false)
	const [copied, setCopied] = useState(0)
	const [over, setOver] = useState<"docs" | "command" | null>(null)
	const pointer = usePointer(stage, pile)

	useEffect(() => {
		const reduced = matchMedia("(prefers-reduced-motion: reduce)")
		const dip = createSpringSystem(
			{ y: { stiffness: 520, damping: 24, mass: 0.5, precision: 0.01 } },
			({ y }) => {
				if (pair.current)
					pair.current.style.transform = y
						? `translate3d(0, ${y.toFixed(2)}px, 0)`
						: ""
			},
		)
		let gone = false
		let rising = 0
		const build = async () => {
			// The headline's width decides where things may fall, so its font comes first.
			const [{ createPile }] = await Promise.all([
				import("../lib/pile"),
				document.fonts.ready,
			])
			if (gone || !stage.current || !buttons.current) return
			pile.current?.destroy()
			pile.current = createPile({
				stage: stage.current,
				buttons: buttons.current,
				banks: [left.current!, right.current!],
				still: reduced.matches,
				onSettled: () => setSettled(true),
				onImpact: strength => {
					dip.set("y", 1.1 + strength * 1.4)
					window.clearTimeout(rising)
					rising = window.setTimeout(() => dip.set("y", 0), 75)
				},
			})
		}
		const start = () => void build().catch(() => setSettled(true))
		const crumbs = (e: Event) =>
			pile.current?.crumbs((e as CustomEvent<DOMRect>).detail)
		start()
		reduced.addEventListener("change", start)
		window.addEventListener(LOGO_EVENT, crumbs)
		return () => {
			gone = true
			dip.stop()
			window.clearTimeout(rising)
			reduced.removeEventListener("change", start)
			window.removeEventListener(LOGO_EVENT, crumbs)
			pile.current?.destroy()
			pile.current = null
		}
	}, [])

	return (
		<section className="ld-hero">
			<div className="ld-surface" aria-hidden="true" />
			<div className="ld-overlay">
				<div className="ld-center">
					<h1 className="ld-headline">
						<span className="ld-headline-line">
							<Words text="Tag" delay={0.1} />{" "}
							<HeadlineFace
								onToss={(look, from) =>
									pile.current?.toss(look, from)
								}
							/>{" "}
							<Words text="laddu in Slack." delay={0.15} />{" "}
						</span>
						<span className="ld-headline-line">
							<Words text="It does the work." delay={0.25} />
						</span>
					</h1>
					<p className="ld-description">
						<Words
							text="An open source AI teammate that runs on your own server."
							delay={0.4}
						/>
					</p>
					<Reveal delay={0.54}>
						<div ref={pair} className="ld-actions-impact">
							<nav
								ref={buttons}
								className="ld-actions"
								aria-label="Get started"
								data-hover={over ?? undefined}
							>
								<a
									className="ld-library-link"
									href={DOCS_URL}
									data-collider-pill=""
									onMouseEnter={() => setOver("docs")}
									onMouseLeave={() => setOver(null)}
								>
									<span className="ld-pill-content">
										<svg
											viewBox="0 0 18 18"
											fill="none"
											aria-hidden="true"
										>
											<rect
												x="2.75"
												y="2.75"
												width="4.5"
												height="4.5"
												rx="1"
											/>
											<rect
												x="10.75"
												y="2.75"
												width="4.5"
												height="4.5"
												rx="1"
											/>
											<rect
												x="2.75"
												y="10.75"
												width="4.5"
												height="4.5"
												rx="1"
											/>
											<rect
												x="10.75"
												y="10.75"
												width="4.5"
												height="4.5"
												rx="1"
											/>
										</svg>
										<span>Docs</span>
									</span>
								</a>
								<Bridge />
								<InstallCommand
									onHover={on =>
										setOver(on ? "command" : null)
									}
									onCopied={() => {
										setCopied(n => n + 1)
										window.dispatchEvent(
											new Event(COPIED_EVENT),
										)
									}}
								/>
							</nav>
							<Walker
								start={settled}
								copied={copied}
								actions={buttons}
							/>
						</div>
					</Reveal>
				</div>
			</div>
			<div className="pile" ref={stage} aria-hidden="true" {...pointer} />
			<div
				className="ld-snow"
				data-bank="left"
				ref={left}
				aria-hidden="true"
			>
				<img src={snowLeft} alt="" />
				<canvas />
			</div>
			<div
				className="ld-snow"
				data-bank="right"
				ref={right}
				aria-hidden="true"
			>
				<img src={snowRight} alt="" />
				<canvas />
			</div>
		</section>
	)
}
