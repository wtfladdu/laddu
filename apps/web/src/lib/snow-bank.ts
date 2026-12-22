/*
 * Adapted from Winkfold (https://github.com/AdityaKodez/winkfold), lib/snow-bank.ts.
 * Copyright (c) 2026 Aditya (adityakodez). MIT License, in apps/web/THIRD_PARTY_NOTICES.md.
 */
import type MatterNS from "matter-js"

// Heights sampled along the two 150-unit crests in snowdrift.svg, from tip to wall.
const LEFT = [
	0, 0, 0, 0, 0, 0, 3, 7, 14, 23, 25, 25, 31, 35, 36, 37, 43, 55, 72, 79, 81,
	87, 88, 83, 82, 88, 96, 98, 99, 103, 117, 126, 134, 136, 136, 132, 126, 121,
	122, 127, 129,
]
const RIGHT = [
	0, 5, 9, 12, 13, 22, 23, 32, 40, 49, 52, 51, 49, 53, 59, 62, 75, 88, 96,
	100, 99, 100, 102, 108, 111, 122, 130, 136, 140, 138, 135, 129, 127, 126,
	121, 117, 122, 127, 128, 128, 126,
]

type Grain = { x: number; y: number; vx: number; vy: number; size: number }

// Both banks use the same subpixel roughness, independent of snow depth.
const crestOffsets: number[] = []

export function createSnowBank(
	Matter: typeof MatterNS,
	element: HTMLElement,
	width: number,
	floor: number,
	lightweight: boolean,
) {
	const left = element.dataset.bank === "left"
	const edge = left ? 0 : width
	const direction = left ? 1 : -1
	const { offsetWidth: w, offsetHeight: h } = element
	const localX = (x: number) => w - (x - edge) * direction

	// Only the packed base is rigid. The powder above it can be displaced.
	const shelf = w * (left ? 0.17 : 0.26)
	const toe = w * (left ? 0.72 : 0.85)
	const rise = h * 0.57
	const elevation = (x: number) =>
		rise *
		Math.min(1, Math.max(0, (toe - (x - edge) * direction) / (toe - shelf)))
	const vertices = [
		{ x: edge, y: floor - rise },
		{ x: edge + direction * shelf, y: floor - rise },
		{ x: edge + direction * toe, y: floor },
		{ x: edge, y: floor },
	]
	const center = Matter.Vertices.centre(vertices)
	const body = Matter.Bodies.fromVertices(center.x, center.y, [vertices], {
		isStatic: true,
		label: "snow",
		friction: 0.6,
	})

	const canvas = element.querySelector("canvas")!
	const photo = element.querySelector("img")!
	const ctx = canvas.getContext("2d")
	const scale = Math.min(lightweight ? 1.5 : 2, window.devicePixelRatio)
	canvas.width = Math.round(w * scale)
	canvas.height = Math.round(2 * h * scale)
	ctx?.setTransform(scale, 0, 0, scale, 0, 0)
	const profile = left ? LEFT : RIGHT
	const original = Float32Array.from({ length: w + 1 }, (_, x) => {
		const u = (x / w) * (profile.length - 1)
		const i = Math.floor(u)
		return (
			((profile[i] + (profile[Math.ceil(u)] - profile[i]) * (u - i)) *
				h) /
				150 -
			2
		)
	})
	const snow = original.slice()
	// Keep a narrow lip over the contact point, even after repeated impacts.
	const packed = original.map((height, x) =>
		Math.min(height, elevation(edge + direction * (w - x)) + h * 0.1),
	)
	const grains: Grain[] = []
	const grainLimit = lightweight ? 14 : 32
	let dirty = true
	let surface: { outline: Path2D; shade: Path2D | undefined } | undefined

	const scatter = (x: number, y: number, radius: number, speed: number) => {
		const energy = Math.min(1, speed / 16)
		for (
			let i = 0;
			i < grainLimit * 0.75 * energy && grains.length < grainLimit;
			i++
		) {
			const side = i % 2 ? 1 : -1
			const size = 0.35 + Math.random() ** 2 * 0.95
			grains.push({
				x: x + side * radius * (0.38 + Math.random() * 0.42),
				y,
				vx: side * energy * (0.9 + Math.random() * 2.2),
				vy:
					(energy * (0.6 + Math.random() * 2.2)) /
					Math.sqrt(size + 0.3),
				size,
			})
		}
	}

	// Heights are measured up from the floor. Use the actual rotated outline,
	// since Matter's broad-phase bounds also include the next step's velocity.
	const press = (piece: MatterNS.Body, radius: number, moving: boolean) => {
		if (
			piece.bounds.max.y < floor - h ||
			(left ? piece.bounds.min.x > w : piece.bounds.max.x < width - w)
		)
			return
		let penetration = -Infinity,
			hit = 0
		for (const point of piece.vertices) {
			const x = Math.round(localX(point.x))
			if (x < 0 || x > w || snow[x] < 1 || snow[x] <= packed[x] + 0.1)
				continue
			const depth = point.y - floor + snow[x]
			if (depth > penetration) {
				penetration = depth
				hit = x
			}
		}
		const { x: vx, y: vy } = piece.velocity
		if (penetration + Math.max(0, vy) < 0) return
		if (moving && vy > 0) {
			// Let the piece reach the surface freely, then dissipate energy in the powder.
			const free = Math.max(0, -penetration)
			const entering = vy - free
			if (vy > 5 && entering > 0.5 && penetration < 2)
				scatter(hit, snow[hit], radius, vy)
			Matter.Body.setVelocity(piece, {
				x: vx * 0.83,
				y: free + entering * (penetration < 0 ? 0.42 : 0.57),
			})
			Matter.Body.setAngularVelocity(piece, piece.angularVelocity * 0.8)
		}
		if (penetration < 1.5) return

		// Compact the contact patch permanently. Some of the displaced snow
		// gathers on its shoulders, without building up on repeated contacts.
		const spread = radius * 1.14
		const depth = Math.min(snow[hit] - packed[hit], penetration - 1.25)
		for (
			let x = Math.max(0, Math.floor(hit - spread));
			x <= Math.min(w, hit + spread);
			x++
		) {
			const t = Math.abs(x - hit) / spread
			const dent = Math.max(0, 1 - 1.65 * t * t)
			const rim = Math.max(0, 1 - Math.abs(t - 0.82) * 6)
			const next = snow[x] + depth * (rim * 0.17 - dent)
			snow[x] = Math.max(
				packed[x],
				Math.min(original[x] + h * 0.06, next),
			)
		}
		surface = undefined
		dirty = true
	}

	const draw = () => {
		if (!dirty || !ctx || !photo.naturalWidth) return
		ctx.clearRect(0, 0, w, 2 * h)
		ctx.save()
		if (!surface) {
			for (let x = crestOffsets.length; x <= w; x++)
				crestOffsets.push(0.45 * Math.sin(73 * x))
			const outline = new Path2D()
			let shade: Path2D | undefined
			outline.moveTo(0, 2 * h)
			for (let x = 0; x <= w; x++) {
				const y = 2 * h - 2 - snow[x]
				outline.lineTo(x, y + crestOffsets[x])
				const depth = original[x] - snow[x]
				if (depth > 0) {
					shade ??= new Path2D()
					shade.rect(x, y - 1, 1, 1 + depth * 0.32)
				}
			}
			outline.lineTo(w, 2 * h)
			surface = { outline, shade }
		}
		ctx.clip(surface.outline)
		ctx.drawImage(photo, 0, h, w, h)
		// A narrow blue-grey edge inside the compacted hollows.
		if (surface.shade) {
			ctx.fillStyle = "rgba(23, 45, 77, 0.23)"
			ctx.fill(surface.shade)
		}
		ctx.restore()
		ctx.fillStyle = "rgba(218, 228, 238, 0.84)"
		for (const grain of grains) {
			ctx.globalAlpha = Math.min(1, Math.max(0, (grain.vy + 3) * 0.4))
			ctx.beginPath()
			ctx.arc(grain.x, 2 * h - 2 - grain.y, grain.size, 0, Math.PI * 2)
			ctx.fill()
		}
		ctx.globalAlpha = 1
		if (!element.hasAttribute("data-painted")) element.dataset.painted = ""
		dirty = false
	}

	const step = () => {
		if (!grains.length) return
		for (let i = grains.length - 1; i >= 0; i--) {
			const g = grains[i]
			g.x += g.vx
			g.y += g.vy
			g.vy -= 0.22
			g.vx *= 0.96
			if (
				g.x < 0 ||
				g.x > w ||
				g.y < 0 ||
				(g.vy < 0 && g.y < snow[Math.round(g.x)])
			)
				grains.splice(i, 1)
		}
		dirty = true
	}

	photo.addEventListener("load", draw)
	return {
		body,
		elevation,
		press,
		step,
		draw,
		get active() {
			return grains.length > 0
		},
		reset() {
			photo.removeEventListener("load", draw)
			delete element.dataset.painted
		},
	}
}
