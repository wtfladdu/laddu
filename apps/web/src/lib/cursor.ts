/**
 * laddu's cursor as its Computer page draws it. The arrow, its ripple and all of its motion are the
 * product's own (`apps/api/src/agent/desktop.ts`, VIEWER_CONTROL); keep the two the same.
 */
type Point = { x: number; y: number }
type Spring = {
	value: number
	target: number
	velocity: number
	response: number
	damping: number
}
type Curve = [Point, Point, Point, Point]
type Motion =
	| {
			hop: true
			from: Point
			to: Point
			axis: number
			lean: number
			progress: Spring
	  }
	| { hop: false; to: Point; path: Curve[]; progress: Spring }

export const ARROW = `<svg width="27" height="27" viewBox="0 0 24 24"><path d="M3.10042 6.29005C2.40168 4.30935 4.30916 2.40186 6.28987 3.1006L18.8719 7.54103C20.9168 8.263 21.1141 11.0361 19.2801 12.0693L19.0965 12.1641L14.535 14.293C14.4552 14.3302 14.3867 14.3878 14.3367 14.459L14.2928 14.5352L12.1639 19.0967C11.2172 21.1253 8.2861 20.9829 7.54084 18.8721L3.10042 6.29005Z" fill="#c4d8fb" fill-opacity=".72"/><path d="M3.10042 6.29005C2.40168 4.30935 4.30916 2.40186 6.28987 3.1006L18.8719 7.54103C20.9168 8.263 21.1141 11.0361 19.2801 12.0693L19.0965 12.1641L14.535 14.293C14.4552 14.3302 14.3867 14.3878 14.3367 14.459L14.2928 14.5352L12.1639 19.0967C11.2172 21.1253 8.2861 20.9829 7.54084 18.8721L3.10042 6.29005ZM5.62483 4.98732C5.22864 4.84749 4.8473 5.22882 4.98713 5.62501L9.42756 18.2061C9.57668 18.6281 10.162 18.6566 10.3514 18.251L12.4803 13.6895L12.5819 13.4942C12.8374 13.0525 13.2237 12.6977 13.6893 12.4805L18.2508 10.3516C18.6564 10.1622 18.6279 9.57686 18.2059 9.42775L5.62483 4.98732Z" fill="#fff" fill-rule="evenodd"/></svg>`

/** `cursor` moves inside `box`; `body`, inside it, is what turns. */
export function createCursor(
	box: HTMLElement,
	cursor: HTMLElement,
	body: HTMLElement,
) {
	const still = matchMedia("(prefers-reduced-motion: reduce)").matches
	let then_: (() => void) | null = null
	const arrived = () => {
		const next = then_
		then_ = null
		next?.()
	}
	// Moving, like Codex's cursor (its motion, rebuilt): no CSS transition, springs stepped each frame.
	// - Short hops: straight there, the arrow keeping its resting angle but leaning toward where it's
	//   going and narrowing a little across the way, most mid-way and none on arrival.
	// - Longer moves: along a curve that leaves and arrives heading the way the arrow points at rest
	//   (up-left), the smoothest of a few that stay on screen, the arrow following the curve. So all
	//   its turning happens on the way, and it lands at rest.
	// A new move mid-way starts from wherever it is, turned however it is.
	const REST = { x: -Math.SQRT1_2, y: -Math.SQRT1_2 } // the tip's heading at rest
	const REST_ANGLE = -135
	const HOP = 180 // px: up to this, a hop
	const clamp = (value: number, low: number, high: number) =>
		Math.min(high, Math.max(low, value))
	const add = (a: Point, b: Point, k = 1) => ({
		x: a.x + b.x * k,
		y: a.y + b.y * k,
	})
	const length = (v: Point) => Math.hypot(v.x, v.y)
	const unit = (v: Point) => {
		const l = length(v)
		return l < 0.001 ? { x: 1, y: 0 } : { x: v.x / l, y: v.y / l }
	}
	const wrap = (angle: number) => (((angle % 360) + 540) % 360) - 180
	// A damped spring: response is roughly its period in seconds; damping 1 doesn't overshoot.
	const spring = (
		value: number,
		target: number,
		response: number,
		damping: number,
	): Spring => ({ value, target, velocity: 0, response, damping })
	const step = (s: Spring, dt: number) => {
		const k = ((2 * Math.PI) / s.response) ** 2
		const c = 2 * s.damping * Math.sqrt(k)
		for (let left = dt; left > 0; left -= 1 / 240) {
			const h = Math.min(1 / 240, left)
			s.velocity += (k * (s.target - s.value) - c * s.velocity) * h
			s.value += s.velocity * h
		}
	}
	const resting = (s: Spring) =>
		Math.abs(s.target - s.value) < 0.002 && Math.abs(s.velocity) < 0.02
	const cubic = (a: Point, b: Point, c: Point, d: Point, t: number) => {
		const u = 1 - t
		return {
			point: {
				x:
					a.x * u * u * u +
					3 * b.x * u * u * t +
					3 * c.x * u * t * t +
					d.x * t * t * t,
				y:
					a.y * u * u * u +
					3 * b.y * u * u * t +
					3 * c.y * u * t * t +
					d.y * t * t * t,
			},
			tangent: {
				x:
					3 * u * u * (b.x - a.x) +
					6 * u * t * (c.x - b.x) +
					3 * t * t * (d.x - c.x),
				y:
					3 * u * u * (b.y - a.y) +
					6 * u * t * (c.y - b.y) +
					3 * t * t * (d.y - c.y),
			},
		}
	}
	const along = (path: Curve[], p: number) => {
		const i = Math.min(path.length - 1, Math.floor(p * path.length))
		const [a, b, c, d] = path[i]!
		return cubic(a, b, c, d, p * path.length - i)
	}
	// Candidate curves from a to b: one plain, and some with a bend to either side; the one with the
	// least turning (and length) that stays on screen wins.
	const plan = (a: Point, b: Point) => {
		const w = box.clientWidth,
			h = box.clientHeight
		const inside = (p: Point) => ({
			x: clamp(p.x, 12, w - 12),
			y: clamp(p.y, 12, h - 12),
		})
		const d = length({ x: b.x - a.x, y: b.y - a.y })
		const dir = unit({ x: b.x - a.x, y: b.y - a.y })
		const out = inside(add(a, REST, clamp(d * 0.4, 40, 500)))
		const into = inside(add(b, REST, -clamp(d * 0.15, 40, 500)))
		const side = { x: -dir.y, y: dir.x }
		const middle = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
		const bend = clamp(d * 0.28, 50, 520),
			handle = clamp(d * 0.4, 40, 440)
		const paths: Curve[][] = [[[a, out, into, b]]]
		for (const sign of [1, -1])
			for (const scale of [0.55, 0.8, 1.05]) {
				const m = add(middle, side, sign * bend * scale)
				paths.push([
					[a, out, add(m, dir, -handle), m],
					[m, add(m, dir, handle), into, b],
				])
			}
		let best: {
			path: Curve[]
			cost: number
			travelled: number
			total: number
		} | null = null
		for (const path of paths) {
			let travelled = 0,
				energy = 0,
				worst = 0,
				total = 0,
				offscreen = false
			let last = a,
				heading: number | null = null
			for (let i = 1; i <= 48; i++) {
				const point = along(path, i / 48).point
				if (point.x < 0 || point.y < 0 || point.x > w || point.y > h)
					offscreen = true
				const move = { x: point.x - last.x, y: point.y - last.y }
				travelled += length(move)
				if (length(move) > 0.01) {
					const angle = Math.atan2(move.y, move.x)
					if (heading !== null) {
						const change = Math.abs(
							((angle - heading + 3 * Math.PI) % (2 * Math.PI)) -
								Math.PI,
						)
						energy += change * change
						worst = Math.max(worst, change)
						total += change
					}
					heading = angle
				}
				last = point
			}
			const cost =
				travelled +
				Math.max(0, travelled / d - 1) * 320 +
				energy * 140 +
				worst * 180 +
				total * 18 +
				(path.length > 1 ? 45 : 0) +
				(offscreen ? 1e6 : 0)
			if (!best || cost < best.cost)
				best = { path, cost, travelled, total }
		}
		// Longer and twistier takes a little longer; heading back the other way, longer still.
		const backward = clamp(
			(-(dir.x * REST.x + dir.y * REST.y) - 0.08) / 0.92,
			0,
			1,
		)
		const response = clamp(
			(0.42 +
				clamp((best!.travelled - 180) / 760, 0, 1) * 0.22 +
				clamp(best!.total / (Math.PI * 1.4), 0, 1) * 0.12 +
				backward * 0.28) *
				0.7,
			0.18,
			0.9,
		)
		return { path: best!.path, progress: spring(0, 1, response, 0.9) }
	}
	let pos: Point | null = null // where the tip is, on the page
	let motion: Motion | null = null
	let speed = 0
	const turn = spring(0, 0, 0.12, 0.9) // the arrow's angle from rest, degrees
	let lean = 0,
		squash = 1,
		axis = 0
	const go = (to: Point) => {
		if (!pos) return
		const d = length({ x: to.x - pos.x, y: to.y - pos.y })
		if (still || d < 2) {
			motion = null
			pos = to
			render()
			arrived()
			return
		}
		if (d <= HOP) {
			const dir = unit({ x: to.x - pos.x, y: to.y - pos.y })
			// Toward the way it's going: sideways most, then up (the arrow already points up-left).
			motion = {
				hop: true,
				from: pos,
				to,
				axis: (Math.atan2(dir.y, dir.x) * 180) / Math.PI,
				lean: clamp(dir.x * 0.75 - dir.y * 0.62, -1, 1) * 60,
				progress: spring(0, 1, 0.19, 0.94),
			}
		} else motion = { hop: false, to, ...plan(pos, to) }
		run()
	}
	const render = () => {
		if (!pos) return
		cursor.style.transform =
			"translate(" + pos.x.toFixed(2) + "px," + pos.y.toFixed(2) + "px)"
		body.style.transform =
			"rotate(" +
			axis.toFixed(2) +
			"deg) scale(1," +
			squash.toFixed(3) +
			") rotate(" +
			(-axis).toFixed(2) +
			"deg) rotate(" +
			(turn.value + lean).toFixed(2) +
			"deg)"
	}
	let frame = 0,
		then = 0
	const run = () => {
		if (!frame) {
			then = performance.now()
			frame = requestAnimationFrame(tick)
		}
	}
	const tick = (now: number) => {
		frame = 0
		const dt = clamp((now - then) / 1000, 1 / 240, 1 / 20)
		then = now
		lean = 0
		squash = 1
		if (motion && pos) {
			step(motion.progress, dt)
			const p = clamp(motion.progress.value, 0, 1)
			const before = pos
			if (motion.hop) {
				pos = {
					x: motion.from.x + (motion.to.x - motion.from.x) * p,
					y: motion.from.y + (motion.to.y - motion.from.y) * p,
				}
				const swell = Math.sin(p * Math.PI)
				lean = motion.lean * swell
				squash = 1 - 0.15 * swell
				axis = motion.axis
				turn.target = turn.value + wrap(-turn.value)
			} else {
				const { point, tangent } = along(motion.path, p)
				pos = point
				const heading =
					length(tangent) < 0.001
						? REST_ANGLE
						: (Math.atan2(tangent.y, tangent.x) * 180) / Math.PI
				turn.target =
					turn.value + wrap(heading - REST_ANGLE - turn.value)
				speed =
					length({ x: pos.x - before.x, y: pos.y - before.y }) / dt
				squash = clamp(1 - speed / 5500, 0.7, 1)
				axis = heading
			}
			if (p >= 0.999 && resting(motion.progress)) {
				pos = motion.to
				motion = null
				arrived()
				turn.target = turn.value + wrap(-turn.value)
			}
		}
		step(turn, dt)
		render()
		if (motion || !resting(turn)) frame = requestAnimationFrame(tick)
	}

	const timers = new Set<number>()
	const after = (ms: number, run: () => void) => {
		const id = window.setTimeout(() => {
			timers.delete(id)
			run()
		}, ms)
		timers.add(id)
	}
	return {
		/** Its tip to a point; `done` once it's there. The first time it grows in, then wiggles. */
		go(to: Point, done?: () => void) {
			then_ = done ?? null
			if (pos) return go(to)
			pos = to
			render()
			cursor.classList.add("seen", "appear")
			after(350, () => {
				cursor.classList.remove("appear")
				cursor.classList.add("wiggle")
			})
			after(950, () => {
				cursor.classList.remove("wiggle")
				arrived()
			})
		},
		click() {
			cursor.classList.add("press")
			after(140, () => cursor.classList.remove("press"))
			const ripple = document.createElement("i")
			cursor.append(ripple)
			after(650, () => ripple.remove())
		},
		/** Stays where it is; whatever was to happen on arrival doesn't. */
		stop() {
			then_ = null
			if (motion && pos) motion = null
		},
		destroy() {
			cancelAnimationFrame(frame)
			timers.forEach(clearTimeout)
		},
	}
}
