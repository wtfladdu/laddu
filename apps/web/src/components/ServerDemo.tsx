import {
	type PointerEvent,
	useCallback,
	useEffect,
	useRef,
	useState,
} from "react"
import { type Extra, type Face, FACES, type Look } from "../lib/art"
import { Laddu } from "./Laddu"

type Person = {
	name: string
	face: Face
	skin: Look["skin"]
	extra?: Extra
	/** What this one gets asked to do, in turn: doing it, then done. */
	jobs: readonly (readonly [string, string])[]
}
const PEOPLE: readonly Person[] = [
	{
		name: "Maya",
		face: "happy",
		skin: "orange",
		jobs: [
			["Making slides…", "Slides ready"],
			["Reading a PDF…", "PDF read"],
		],
	},
	{
		name: "Sam",
		face: "focused",
		skin: "sky",
		jobs: [
			["Fixing a test…", "Tests pass"],
			["Opening a PR…", "PR opened"],
		],
	},
	{
		name: "Priya",
		face: "smiling",
		skin: "mint",
		extra: "glasses",
		jobs: [
			["Making a chart…", "Chart ready"],
			["Filling a form…", "Form filled in"],
		],
	},
]

const clamp = (n: number, low: number, high: number) =>
	Math.min(high, Math.max(low, n))

type Control = { work: () => void; look: (x: number, y: number) => void }

/**
 * One person's computer with their laddu in it. It can be picked up and thrown, but only ever as far
 * as its own walls: that's the point of the picture. A click gives it something to do.
 */
function Room({
	person,
	calm,
	onControl,
	onTouched,
}: {
	person: Person
	calm: boolean
	onControl: (control: Control) => void
	onTouched: () => void
}) {
	const room = useRef<HTMLDivElement>(null)
	const mover = useRef<HTMLButtonElement>(null)
	const [status, setStatus] = useState<string | null>(null)
	const [phase, setPhase] = useState<"idle" | "working" | "done">("idle")
	const state = useRef({
		x: 0,
		y: 0,
		vx: 0,
		vy: 0,
		frame: 0,
		last: 0,
		bump: 0,
		job: 0,
		busy: false,
		grip: null as null | {
			id: number
			dx: number
			dy: number
			tx: number
			ty: number
			startX: number
			startY: number
			moved: boolean
		},
	})
	const timers = useRef(new Set<number>())
	const later = useCallback((ms: number, run: () => void) => {
		const id = window.setTimeout(() => {
			timers.current.delete(id)
			run()
		}, ms)
		timers.current.add(id)
	}, [])
	const face = useRef<Face>(person.face)
	const setFace = useCallback((next: Face) => {
		face.current = next
		const drawn = mover.current?.querySelector(".face")
		if (drawn) drawn.innerHTML = FACES[next]
	}, [])

	/** How far it can go: `x` either way from the middle, `y` up from the floor. */
	const limits = () => {
		const box = room.current!
		const own = mover.current!
		return {
			x: Math.max(0, (box.clientWidth - own.offsetWidth) / 2),
			y: Math.max(0, box.clientHeight - own.offsetHeight),
		}
	}

	/** It ran into the edge of its computer. */
	const wall = useCallback(
		(side: "left" | "right" | "top" | "floor", hard: number) => {
			const s = state.current
			const now = performance.now()
			if (calm || hard < 2.2 || now - s.bump < 180) return
			s.bump = now
			const flat = side === "top" || side === "floor"
			const by = clamp(hard / 60, 0.05, 0.2)
			const art = mover.current?.querySelector("svg")
			if (art) {
				art.style.transformOrigin = {
					left: "0% 50%",
					right: "100% 50%",
					top: "50% 0%",
					floor: "50% 100%",
				}[side]
				art.animate(
					[
						{ scale: "1 1" },
						{
							scale: flat
								? `${1 + by} ${1 - by}`
								: `${1 - by} ${1 + by}`,
							offset: 0.3,
						},
						{ scale: "1 1" },
					],
					{ duration: 260, easing: "ease-out" },
				)
			}
			if (side === "floor") return
			const push = clamp(hard / 5, 1.5, 5)
			room.current?.animate(
				[
					{ translate: "0 0" },
					{
						translate: {
							left: `${-push}px 0`,
							right: `${push}px 0`,
							top: `0 ${-push}px`,
						}[side],
						offset: 0.3,
					},
					{ translate: "0 0" },
				],
				{ duration: 240, easing: "ease-out" },
			)
			if (!s.busy) {
				setFace("surprised")
				later(700, () => {
					if (!state.current.busy && !state.current.grip)
						setFace(person.face)
				})
			}
		},
		[calm, later, person.face, setFace],
	)

	const run = useCallback(() => {
		const s = state.current
		if (s.frame) return
		s.last = performance.now()
		const tick = (now: number) => {
			const t = clamp((now - s.last) / (1000 / 60), 0.2, 2.5)
			s.last = now
			const edge = limits()
			const { grip } = s
			if (grip) {
				const pull = 1 - 0.62 ** t
				const x = s.x + (grip.tx - s.x) * pull
				const y = s.y + (grip.ty - s.y) * pull
				s.vx = (x - s.x) / t
				s.vy = (y - s.y) / t
				s.x = x
				s.y = y
			} else {
				s.vy += 0.85 * t
				s.x += s.vx * t
				s.y += s.vy * t
			}
			if (Math.abs(s.x) > edge.x) {
				wall(s.x < 0 ? "left" : "right", Math.abs(s.vx))
				s.x = Math.sign(s.x) * edge.x
				s.vx = grip ? 0 : s.vx * -0.55
			}
			if (s.y < -edge.y) {
				wall("top", Math.abs(s.vy))
				s.y = -edge.y
				s.vy *= -0.4
			}
			if (s.y > 0) {
				if (!grip) wall("floor", s.vy)
				s.y = 0
				s.vy = s.vy > 2 ? s.vy * -0.42 : 0
				if (!grip) s.vx *= 0.8 ** t
			}
			const own = mover.current
			if (!own) return
			own.style.transform = `translate(${s.x.toFixed(1)}px, ${s.y.toFixed(1)}px) rotate(${clamp(s.vx * 1.1, -14, 14).toFixed(1)}deg)`
			const moving =
				grip ||
				s.y < 0 ||
				Math.abs(s.vx) > 0.05 ||
				Math.abs(s.vy) > 0.05
			if (moving) s.frame = requestAnimationFrame(tick)
			else {
				s.frame = 0
				s.vx = s.vy = 0
				own.style.transform = `translate(${s.x.toFixed(1)}px, 0)`
			}
		}
		s.frame = requestAnimationFrame(tick)
	}, [wall])

	const hop = useCallback(
		(up: number) => {
			if (calm || state.current.grip) return
			state.current.vy = -up
			run()
		},
		[calm, run],
	)

	const work = useCallback(() => {
		const s = state.current
		if (s.busy) return
		s.busy = true
		const [doing, done] = person.jobs[s.job++ % person.jobs.length]!
		setStatus(doing)
		setPhase("working")
		setFace("focused")
		hop(5)
		later(2300, () => {
			setStatus(done)
			setPhase("done")
			setFace("delighted")
			hop(9)
		})
		later(4200, () => {
			s.busy = false
			setStatus(null)
			setPhase("idle")
			setFace(person.face)
		})
	}, [hop, later, person, setFace])

	const look = useCallback((x: number, y: number) => {
		const own = mover.current
		const drawn = own?.querySelector<SVGGElement>(".face")
		if (!own || !drawn) return
		const box = own.getBoundingClientRect()
		const dx = x - (box.left + box.width / 2)
		const dy = y - (box.top + box.height / 2)
		const far = Math.hypot(dx, dy) || 1
		const reach = Math.min(1, far / 160)
		drawn.style.transform = `translate(${((dx / far) * reach * 46).toFixed(0)}px, ${((dy / far) * reach * 34).toFixed(0)}px)`
	}, [])

	useEffect(() => onControl({ work, look }), [onControl, work, look])
	useEffect(
		() => () => {
			cancelAnimationFrame(state.current.frame)
			timers.current.forEach(clearTimeout)
		},
		[],
	)

	const place = (e: PointerEvent) => {
		const { grip } = state.current
		if (!grip) return
		grip.tx = e.clientX - grip.dx
		grip.ty = e.clientY - grip.dy
	}
	const drop = (e: PointerEvent) => {
		const s = state.current
		if (s.grip?.id !== e.pointerId) return
		const { moved } = s.grip
		s.grip = null
		s.vx = clamp(s.vx, -26, 26)
		s.vy = clamp(s.vy, -26, 26)
		delete mover.current!.dataset.held
		if (!s.busy)
			later(500, () => !s.busy && !s.grip && setFace(person.face))
		if (moved) run()
	}

	return (
		<div className="room">
			<div className="room-screen" ref={room} data-phase={phase}>
				<button
					type="button"
					ref={mover}
					className="room-laddu"
					aria-label={`Give ${person.name}’s laddu something to do`}
					onPointerDown={e => {
						if (e.button || calm) return
						onTouched()
						// A swipe that turned into scrolling leaves this behind.
						delete e.currentTarget.dataset.dragged
						e.currentTarget.setPointerCapture(e.pointerId)
						const s = state.current
						s.grip = {
							id: e.pointerId,
							dx: e.clientX - s.x,
							dy: e.clientY - s.y,
							tx: s.x,
							ty: s.y,
							startX: e.clientX,
							startY: e.clientY,
							moved: false,
						}
					}}
					onPointerMove={e => {
						const { grip } = state.current
						if (grip?.id !== e.pointerId) return
						if (
							!grip.moved &&
							Math.hypot(
								e.clientX - grip.startX,
								e.clientY - grip.startY,
							) < 5
						)
							return
						if (!grip.moved) {
							grip.moved = true
							e.currentTarget.dataset.held = ""
							e.currentTarget.dataset.dragged = ""
							if (!state.current.busy) setFace("surprised")
						}
						place(e)
						run()
					}}
					onPointerUp={drop}
					onPointerCancel={drop}
					onClick={e => {
						// Letting go after a throw is a click too.
						if ("dragged" in e.currentTarget.dataset) {
							delete e.currentTarget.dataset.dragged
							return
						}
						onTouched()
						work()
					}}
				>
					<Laddu
						face={person.face}
						skin={person.skin}
						extra={person.extra}
					/>
				</button>
			</div>
			<span className="room-name">
				<span key={status ?? "name"}>
					{status ?? `${person.name}’s computer`}
				</span>
			</span>
		</div>
	)
}

/** Your server: a computer for each person, and a laddu that never leaves its own. */
export function ServerDemo() {
	const root = useRef<HTMLElement>(null)
	const rooms = useRef<Control[]>([])
	const touched = useRef(false)
	const [calm, setCalm] = useState(false)
	const register = useRef(
		PEOPLE.map((_, i) => (control: Control) => {
			rooms.current[i] = control
		}),
	)
	const onTouched = useCallback(() => {
		touched.current = true
	}, [])

	useEffect(() => {
		if (matchMedia("(prefers-reduced-motion: reduce)").matches)
			return setCalm(true)
		const follow = (e: globalThis.PointerEvent) => {
			if (e.pointerType !== "touch")
				for (const room of rooms.current)
					room?.look(e.clientX, e.clientY)
		}
		let turn = 0
		let timer = 0
		// Until someone plays with it, now and then one of them gets on with something.
		const seen = new IntersectionObserver(
			([entry]) => {
				window.clearInterval(timer)
				removeEventListener("pointermove", follow)
				if (!entry!.isIntersecting) return
				addEventListener("pointermove", follow, { passive: true })
				timer = window.setInterval(() => {
					if (!touched.current && !document.hidden)
						rooms.current[turn++ % PEOPLE.length]?.work()
				}, 3400)
			},
			{ threshold: 0.4 },
		)
		seen.observe(root.current!)
		return () => {
			seen.disconnect()
			window.clearInterval(timer)
			removeEventListener("pointermove", follow)
		}
	}, [])

	return (
		<figure className="server" ref={root}>
			<div className="server-rooms">
				{PEOPLE.map((person, i) => (
					<Room
						key={person.name}
						person={person}
						calm={calm}
						onControl={register.current[i]!}
						onTouched={onTouched}
					/>
				))}
			</div>
			<figcaption>
				<button
					type="button"
					className="server-name"
					title="Give everyone something to do"
					onClick={() => {
						onTouched()
						rooms.current.forEach((room, i) =>
							window.setTimeout(room.work, i * 130),
						)
					}}
				>
					<img src="/icons/linux.svg" alt="" width="18" height="21" />
					Your Linux server
				</button>
			</figcaption>
		</figure>
	)
}
