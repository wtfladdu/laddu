/*
 * Adapted from Winkfold (https://github.com/AdityaKodez/winkfold), lib/physics-simulation.ts.
 * Copyright (c) 2026 Aditya (adityakodez). MIT License, in apps/web/THIRD_PARTY_NOTICES.md.
 *
 * The fall down both sides, the bounce off the buttons, the squash and the throwing are theirs.
 * Ours: laddus that change expression, logos that rest on their own outline, a page that still
 * scrolls under a finger, and extras that leave with a pop.
 */
import Matter from "matter-js"
import { FACES, type Face, ladduHull, ladduSvg, type Look, LOOKS } from "./art"
import { type Logo, LOGOS } from "./logos"
import { createSnowBank } from "./snow-bank"

const {
	Body,
	Bodies,
	Composite,
	Constraint,
	Engine,
	Events,
	Query,
	Sleeping,
	Vertices,
} = Matter

const STEP = 1000 / 60
const PHONE = 680
const BASE = 20
/** How much bigger or smaller than the usual size each one is, in turn. */
const SIZES = [1, 1.1, 0.96, 0.88, 1.04, 0.98, 1.1, 0.92, 1.02, 0.9, 1.08, 0.94]
const TILTS = [-13, 11, -9, 14, -7, 10, -12, 8, -14, 9, -10, 13]
// Stagger the two sides independently. Positions run from the outer edge to the headline, with
// heights measured in item diameters.
const SIDE_DROPS = [
	[0.64, 0],
	[0.05, 0.91],
	[0.92, 1.7],
	[0.38, 2.65],
	[0.78, 3.7],
	[0.08, 4.08],
	[0.55, 5.3],
	[0.96, 6.42],
	[0.23, 7.05],
	[0.7, 8.5],
	[0.16, 0.42],
	[0.94, 1.02],
	[0.55, 2.17],
	[0.02, 3.12],
	[0.85, 3.65],
	[0.37, 4.73],
	[0.9, 5.88],
	[0.05, 6.34],
	[0.62, 7.68],
	[0.28, 9.05],
] as const
const RESTING: Face[] = [
	"plain",
	"left",
	"right",
	"up",
	"happy",
	"wink",
	"sleepy",
	"sceptical",
	"unimpressed",
	"smiling",
	"cheeky",
	"delighted",
	"worried",
]

type Kind = { look: Look } | { logo: Logo }

interface Item {
	body: Matter.Body
	element: HTMLElement
	art: Element
	/** From the element's corner to the body's centre of mass. */
	cx: number
	cy: number
	radius: number
	face?: Face
	extra: boolean
	leaving: boolean
	timer: number
	/** How far sideways to steer an opening drop once it's past the headline. */
	drift?: number
	/** Unseen until it's below the buttons, where there's no room to fall beside the words. */
	hidden?: boolean
	squash?: Animation
}

const clamp = (v: number, min: number, max: number) =>
	Math.max(min, Math.min(max, v))
const pick = <T>(list: readonly T[]) =>
	list[Math.floor(Math.random() * list.length)]!
const pair = (nth: number): Kind => {
	// Three laddus to two logos.
	const five = Math.floor(nth / 5)
	const slot = nth % 5
	return slot === 1 || slot === 3
		? { logo: LOGOS[(five * 2 + (slot === 3 ? 1 : 0)) % LOGOS.length]! }
		: { look: LOOKS[(five * 3 + (slot >> 1)) % LOOKS.length]! }
}

export interface Pile {
	at(x: number, y: number): boolean
	/** `reach` forgives a near miss, for fingers after something that's still falling. */
	grab(x: number, y: number, reach?: number): boolean
	move(x: number, y: number): void
	release(): void
	/** Throws one in, with the pointer's speed in pixels a frame. */
	add(x: number, y: number, vx?: number, vy?: number): void
	toss(look: Look, from: DOMRect): void
	crumbs(from: DOMRect): void
	destroy(): void
}

export function createPile({
	stage,
	buttons,
	banks,
	still,
	onSettled,
	onImpact,
}: {
	stage: HTMLElement
	/** Things bounce off them and slide away. */
	buttons: HTMLElement
	banks: HTMLElement[]
	still: boolean
	onSettled: () => void
	onImpact: (strength: number) => void
}): Pile {
	const weak = navigator.hardwareConcurrency <= 4
	const engine = Engine.create({
		enableSleeping: true,
		gravity: { x: 0, y: 1.12 },
		constraintIterations: 2,
	})
	let items: Item[] = []
	let snow: ReturnType<typeof createSnowBank>[] = []
	let collider: Matter.Body | undefined
	let held: { joint: Matter.Constraint; item: Item } | null = null
	let width = 0
	let height = 0
	let gap = 0
	let phone = false
	let headlineBottom = 0
	let buttonsBottom = 0
	let frame = 0
	let last = 0
	let carry = 0
	let visible = true
	let entering = true
	let lastImpact = 0
	let squashing = 0
	let nextKind = 0
	let nextSide: -1 | 1 = -1
	let nextExit = 0

	const unit = () =>
		phone ? clamp(width * 0.106, 38, 54) : clamp(width * 0.0565, 44, 86)

	const floorAt = (x: number) =>
		snow.reduce((y, bank) => y - bank.elevation(x), height)

	function make(
		html: string,
		w: number,
		h: number,
		outline: readonly (readonly [number, number])[],
		x: number,
		y: number,
	): Item {
		const hull = Vertices.hull(
			outline.map(([px, py]) => ({
				x: (px / 100) * w,
				y: (py / 100) * h,
			})) as Matter.Vertex[],
		)
		const centre = Vertices.centre(hull)
		// Not `Bodies.fromVertices`: rounding can make it ask for a library that splits shapes.
		const body = Body.create({
			position: { x, y },
			vertices: hull.map(({ x, y }) => ({ x, y })) as Matter.Vertex[],
			restitution: 0.55,
			friction: 0.43,
			frictionAir: 0.011,
			sleepThreshold: 22,
		})
		Body.setInertia(body, body.inertia * 2.65)
		const element = document.createElement("div")
		element.className = "pile-item"
		element.innerHTML = `<div class="pile-art">${html}</div>`
		element.style.width = `${w}px`
		element.style.height = `${h}px`
		element.style.transformOrigin = `${centre.x}px ${centre.y}px`
		stage.append(element)
		const item: Item = {
			body,
			element,
			art: element.firstElementChild!,
			cx: centre.x,
			cy: centre.y,
			radius: Math.max(w, h) / 2,
			extra: false,
			leaving: false,
			timer: 0,
		}
		items.push(item)
		Composite.add(engine.world, body)
		return item
	}

	function drop(kind: Kind, size: number, x: number, y: number) {
		if ("logo" in kind) {
			const { name, ratio, hull, dark } = kind.logo
			// Some files have empty space around the mark: size them by what's drawn.
			const xs = hull.map(([px]) => px)
			const ys = hull.map(([, py]) => py * ratio)
			const across = Math.max(
				Math.max(...xs) - Math.min(...xs),
				Math.max(...ys) - Math.min(...ys),
			)
			const w = (size * 0.95 * 100) / across
			const img = (file: string, theme = "") =>
				`<img class="${theme}" src="/icons/pile/${file}.svg" alt="" draggable="false">`
			return make(
				dark
					? img(name, "on-light") + img(`${name}-dark`, "on-dark")
					: img(name),
				w,
				w * ratio,
				hull,
				x,
				y,
			)
		}
		const { look } = kind
		const w = size * (look.build === "wide" ? 1.09 : 0.98)
		const h =
			size *
			(look.build === "tall" ? 1.2 : look.build === "wide" ? 1.03 : 1.1)
		const item = make(ladduSvg(look), w, h, ladduHull(look.extra), x, y)
		item.face = look.face
		return item
	}

	function draw(item: Item) {
		if (item.hidden) {
			if (
				!item.body.isSleeping &&
				item.body.position.y < buttonsBottom + item.radius * 1.4
			)
				return
			item.hidden = false
			item.element.style.visibility = ""
			item.art.animate(
				[
					{ opacity: 0, scale: 0.7 },
					{ opacity: 1, scale: 1 },
				],
				{ duration: 140, easing: "ease-out" },
			)
		}
		const { x, y } = item.body.position
		item.element.style.transform = `translate3d(${(x - item.cx).toFixed(1)}px,${(y - item.cy).toFixed(1)}px,0) rotate(${item.body.angle.toFixed(3)}rad)`
	}

	function remove(item: Item) {
		window.clearTimeout(item.timer)
		const index = items.indexOf(item)
		if (index < 0) return
		items.splice(index, 1)
		item.element.remove()
		Composite.remove(engine.world, item.body)
		// A sleeping neighbour wouldn't notice that what held it up is gone.
		const { x, y } = item.body.position
		for (const other of items)
			if (
				Math.abs(other.body.position.x - x) <
					(other.radius + item.radius) * 1.6 &&
				other.body.position.y <= y + item.radius * 1.5
			)
				Sleeping.set(other.body, false)
		wake()
	}

	/** A quick swell, then gone. */
	function leave(item: Item) {
		if (item.leaving) return
		window.clearTimeout(item.timer)
		item.leaving = true
		item.squash?.cancel()
		item.art.animate(
			[
				{ transform: "scale(1)", easing: "ease-out" },
				{
					transform: "scale(1.16)",
					offset: 0.36,
					easing: "cubic-bezier(.5,0,.9,.4)",
				},
				{ transform: "scale(0)" },
			],
			{ duration: 230, fill: "forwards" },
		)
		item.timer = window.setTimeout(() => remove(item), 225)
	}

	/** One after another, but quickly, so a big pile is gone about when Winkfold's would be. */
	function leaveIn(item: Item, ms: number) {
		window.clearTimeout(item.timer)
		item.timer = window.setTimeout(() => {
			const now = performance.now()
			nextExit = Math.max(now, nextExit + 30)
			if (nextExit <= now) leave(item)
			else
				item.timer = window.setTimeout(
					() => leave(item),
					nextExit - now,
				)
		}, ms)
	}

	function addExtra(item: Item, stay: number) {
		item.extra = true
		const extras = items.filter(other => other.extra && !other.leaving)
		if (extras.length > (phone ? 16 : 28)) {
			const oldest = extras.find(other => other !== held?.item)
			if (oldest) leave(oldest)
		}
		leaveIn(item, stay)
	}

	function setFace(item: Item, face: Face) {
		const drawn = item.element.querySelector(".face")
		if (drawn) drawn.innerHTML = FACES[face]
	}

	function guideOpeningDrop() {
		const travel = Math.max(1, buttonsBottom - headlineBottom)
		for (const item of items) {
			if (item.drift === undefined) continue
			const { body } = item
			if (
				held?.item === item ||
				body.velocity.y < 0 ||
				body.bounds.max.y >= height
			) {
				item.drift = undefined
				continue
			}
			const progress = (body.position.y - headlineBottom) / travel
			if (progress > 0 || body.velocity.y > 18) {
				// Limit the speed of the later drops and curve past the headline.
				const t = clamp(progress, 0, 1)
				Body.setVelocity(body, {
					x: t ? item.drift * t * t * (3 - 2 * t) : body.velocity.x,
					y: Math.min(18, body.velocity.y),
				})
				if (t === 1) item.drift = undefined
			}
		}
	}

	function step() {
		if (entering) guideOpeningDrop()
		for (const bank of snow) {
			bank.step()
			for (const item of items)
				if (!item.body.isSleeping)
					bank.press(
						item.body,
						item.radius,
						!still && held?.item !== item,
					)
		}
		Engine.update(engine, STEP)
	}

	const moving = () =>
		items.some(item => !item.body.isSleeping) ||
		snow.some(bank => bank.active)

	function settled() {
		if (!entering) return
		entering = false
		onSettled()
	}

	function tick(now: number) {
		frame = 0
		carry += clamp(now - last, 0, 40)
		last = now
		for (let n = 0; carry >= STEP - 0.6 && n < 2; n++) {
			step()
			carry = Math.max(0, carry - STEP)
		}
		for (const item of items) if (!item.body.isSleeping) draw(item)
		for (const bank of snow) bank.draw()
		if (
			entering &&
			items.every(
				item =>
					item.extra ||
					item.body.isSleeping ||
					item.body.bounds.min.y > buttonsBottom,
			)
		)
			settled()
		if (held || moving()) frame = requestAnimationFrame(tick)
	}

	function wake() {
		if (still) {
			for (const item of items) draw(item)
			return
		}
		if (frame || !visible || document.hidden) return
		last = performance.now()
		carry = 0
		frame = requestAnimationFrame(tick)
	}

	function pause() {
		cancelAnimationFrame(frame)
		frame = 0
	}

	function findButtons(field: DOMRect) {
		if (collider) Composite.remove(engine.world, collider)
		collider = undefined
		const rect = buttons.getBoundingClientRect()
		buttonsBottom = rect.bottom - field.top
		if (phone) return
		collider = Bodies.rectangle(
			rect.left + rect.width / 2 - field.left,
			rect.top + rect.height / 2 - field.top,
			rect.width,
			rect.height,
			{
				isStatic: true,
				restitution: 0.62,
				friction: 0.06,
				frictionStatic: 0.05,
				chamfer: { radius: rect.height / 2 - 1, quality: 6 },
				label: "buttons",
			},
		)
		Composite.add(engine.world, collider)
	}

	function arrange(show: boolean) {
		pause()
		release()
		for (const item of items) {
			window.clearTimeout(item.timer)
			item.element.remove()
		}
		items = []
		for (const bank of snow) bank.reset()
		Composite.clear(engine.world, false)
		Engine.clear(engine)
		collider = undefined

		width = stage.clientWidth
		height = stage.clientHeight
		gap = Math.min(16, width * 0.015)
		phone = width <= PHONE
		engine.positionIterations = phone || weak ? 3 : 4
		engine.velocityIterations = phone || weak ? 2 : 3
		const field = stage.getBoundingClientRect()
		const headline = stage.parentElement
			?.querySelector("h1")
			?.getBoundingClientRect()
		findButtons(field)
		headlineBottom = headline ? headline.bottom - field.top : buttonsBottom
		snow = banks
			.filter(bank => bank.offsetHeight > 0)
			.map(bank =>
				createSnowBank(Matter, bank, width, height, phone || weak),
			)

		const size = unit()
		const space = Math.max(0, height - buttonsBottom)
		const depth = Math.max(0, space - clamp(space * 0.24, 48, 72))
		const usable = Math.max(120, width - gap * 2)
		const count =
			BASE +
			clamp(
				Math.round((usable * depth) / (size * size * 0.98)) - BASE,
				0,
				phone ? 28 : 16,
			)
		const gutter =
			(usable - Math.max(headline?.width ?? width, buttons.offsetWidth)) /
				2 -
			20
		const spacing = size * 1.25
		const atSides = !phone && gutter >= spacing
		const tall = height + spacing * 60
		const wall = { isStatic: true, friction: 0.5, restitution: 0.55 }
		Composite.add(engine.world, [
			Bodies.rectangle(gap - 200, height - tall / 2, 400, tall, wall),
			Bodies.rectangle(
				width - gap + 200,
				height - tall / 2,
				400,
				tall,
				wall,
			),
			Bodies.rectangle(width / 2, height + 200, width + 800, 400, wall),
			...snow.map(bank => bank.body),
		])

		const columns = clamp(Math.floor(usable / (size * 1.24)), 4, 12)
		for (let i = 0; i < count; i++) {
			let x: number
			let y: number
			let drift: number | undefined
			if (atSides) {
				const second = i - BASE
				const index =
					second < 0 ? i : Math.floor(second / 2) + (second % 2) * 10
				const [position, delay] = SIDE_DROPS[index]!
				const left = second < 0 ? index < 10 : second % 2 === 1
				const distance =
					gap + spacing / 2 + position * (gutter - spacing)
				x = left ? distance : width - distance
				y = -spacing * (0.7 + delay + (second < 0 ? 0 : 9.8))
				drift = (left ? 1 : -1) * position * clamp(width / 150, 5, 13)
			} else {
				const row = Math.floor(i / columns)
				const column = (i * 5 + row * 2) % columns
				x =
					gap +
					size / 2 +
					((column + 0.5) / columns) * (usable - size)
				y = -size * (1 + row * 1.7) - ((column * 37) % 70)
			}
			const item = drop(pair(i), size * SIZES[i % SIZES.length]!, x, y)
			const tilt = (TILTS[i % TILTS.length]! * Math.PI) / 180
			Body.setAngle(item.body, tilt)
			Body.setVelocity(item.body, { x: 0, y: 1.75 })
			Body.setAngularVelocity(item.body, (i % 2 ? -1 : 1) * 0.0045)
			item.drift = drift
			item.hidden = show && !atSides
			item.element.style.visibility = item.hidden ? "hidden" : ""
			if (!item.hidden) draw(item)
		}
		nextKind = count
		if (show) wake()
		else {
			for (let n = 0; n < 900 && moving(); n++) step()
			for (const item of items) {
				Sleeping.set(item.body, true)
				draw(item)
			}
			for (const bank of snow) bank.draw()
			settled()
		}
		stage.dataset.ready = ""
	}

	/** A quick flattening along the direction of a hard knock. */
	function squash(body: Matter.Body, normal: Matter.Vector, speed: number) {
		if (body.isStatic || squashing >= (phone || weak ? 4 : 8)) return
		const item = items.find(other => other.body === body)
		if (
			!item ||
			item.leaving ||
			item.hidden ||
			item === held?.item ||
			item.squash?.playState === "running"
		)
			return
		const angle = Math.atan2(normal.y, normal.x) - body.angle - Math.PI / 2
		const by = Math.min(0.075, speed * 0.004)
		const shape = (x: number, y: number) =>
			`rotate(${angle}rad) scale(${x}, ${y}) rotate(${-angle}rad)`
		squashing++
		item.squash = item.art.animate(
			[
				{ transform: shape(1, 1) },
				{ transform: shape(1 + by * 0.55, 1 - by), offset: 0.14 },
				{ transform: shape(1 - by * 0.2, 1 + by * 0.35), offset: 0.5 },
				{ transform: shape(1, 1) },
			],
			{ duration: 180, easing: "cubic-bezier(0.23, 1, 0.32, 1)" },
		)
		item.squash.onfinish = item.squash.oncancel = () => {
			squashing = Math.max(0, squashing - 1)
		}
	}

	/** Nothing gets to rest on the buttons. */
	function nudgeOff({ bodyA, bodyB }: Matter.Pair, touching: boolean) {
		if (bodyA !== collider && bodyB !== collider) return 0
		const body = bodyA === collider ? bodyB : bodyA
		if (body.isStatic || (touching && held?.item.body === body)) return 0
		const { velocity, position } = body
		if (
			position.y < collider!.position.y &&
			Math.abs(velocity.x) < (touching ? 0.65 : 0.85) &&
			(!touching || Math.abs(velocity.y) < 0.65)
		) {
			const side = position.x <= collider!.position.x ? -1 : 1
			Body.setVelocity(body, {
				x: side * (touching ? 1.4 : 1.35 + Math.random() * 0.7),
				y: Math.min(velocity.y, touching ? -0.5 : -1.1),
			})
			Body.setAngularVelocity(body, side * 0.045)
		}
		return !touching && body.speed > 1.35 ? Math.min(1, body.speed / 14) : 0
	}

	Events.on(engine, "collisionStart", ({ pairs }) => {
		let strongest = 0
		for (const pair of pairs) {
			const { bodyA, bodyB } = pair
			const { normal } = pair.collision
			if (bodyA.label === "snow" || bodyB.label === "snow") {
				// Matter takes the higher restitution, which would keep the hard floor bounce.
				pair.restitution = 0.04
				continue
			}
			if (still) continue
			const closing =
				(bodyB.velocity.x - bodyA.velocity.x) * normal.x +
				(bodyB.velocity.y - bodyA.velocity.y) * normal.y
			if (closing >= 7) {
				squash(bodyA, normal, closing)
				squash(bodyB, normal, closing)
			}
			strongest = Math.max(strongest, nudgeOff(pair, false))
		}
		const now = performance.now()
		if (strongest > 0 && now - lastImpact >= 95) {
			lastImpact = now
			onImpact(strongest)
		}
	})
	Events.on(engine, "collisionActive", ({ pairs }) => {
		if (!still) for (const pair of pairs) nudgeOff(pair, true)
	})

	/** Every so often one of them blinks, and sometimes changes its mind. */
	const life = window.setInterval(() => {
		if (still || !visible || document.hidden) return
		const laddus = items.filter(item => item.face && !item.leaving)
		if (!laddus.length) return
		const item = pick(laddus)
		if (item === held?.item) return
		item.element
			.querySelector(".face")
			?.animate(
				[
					{ transform: "scaleY(1)" },
					{ transform: "scaleY(0.08)", offset: 0.5 },
					{ transform: "scaleY(1)" },
				],
				{ duration: 190, easing: "ease-in-out" },
			)
		if (Math.random() < 0.45)
			window.setTimeout(() => {
				if (item === held?.item) return
				item.face = pick(RESTING)
				setFace(item, item.face)
			}, 95)
	}, 380)

	const seen = new IntersectionObserver(([entry]) => {
		visible = entry!.isIntersecting
		if (visible) wake()
		else pause()
	})
	const onVisibility = () => {
		if (document.hidden) {
			release()
			pause()
		} else wake()
	}

	let resizing = 0
	const resized = new ResizeObserver(entries => {
		if (
			Math.abs(stage.clientWidth - width) >= 2 ||
			Math.abs(stage.clientHeight - height) >= 2
		) {
			window.clearTimeout(resizing)
			resizing = window.setTimeout(() => arrange(false), 120)
		} else if (entries.some(entry => entry.target !== stage))
			findButtons(stage.getBoundingClientRect())
	})

	const find = (x: number, y: number, reach = 0) => {
		const there = items.filter(item => !item.leaving && !item.hidden)
		const hit = Query.point(
			there.map(item => item.body),
			{ x, y },
		).at(-1)
		if (hit) return there.find(item => item.body === hit)
		if (!reach) return undefined
		const away = ({ body }: Item) =>
			Math.hypot(body.position.x - x, body.position.y - y)
		const closest = there.sort((a, b) => away(a) - away(b))[0]
		return closest && away(closest) < closest.radius + reach
			? closest
			: undefined
	}

	function release() {
		if (!held) return
		const { joint, item } = held
		held = null
		Composite.remove(engine.world, joint)
		Sleeping.set(item.body, false)
		delete item.element.dataset.held
		const { speed, velocity } = item.body
		if (speed > 42)
			Body.setVelocity(item.body, {
				x: (velocity.x / speed) * 42,
				y: (velocity.y / speed) * 42,
			})
		if (item.extra) leaveIn(item, 3300 + Math.random() * 1100)
		if (item.face)
			window.setTimeout(() => {
				if (item !== held?.item) setFace(item, item.face!)
			}, 900)
	}

	arrange(!still)
	seen.observe(stage)
	resized.observe(stage)
	resized.observe(buttons)
	document.addEventListener("visibilitychange", onVisibility)

	return {
		at: (x, y) => !still && !!find(x, y),
		grab(x, y, reach) {
			const item = still ? undefined : find(x, y, reach)
			if (!item) return false
			release()
			item.squash?.cancel()
			window.clearTimeout(item.timer)
			Sleeping.set(item.body, false)
			const joint = Constraint.create({
				pointA: { x, y },
				bodyB: item.body,
				pointB: {
					x: x - item.body.position.x,
					y: y - item.body.position.y,
				},
				length: 0,
				stiffness: 0.26,
				damping: 0.14,
			})
			Composite.add(engine.world, joint)
			held = { joint, item }
			item.drift = undefined
			item.element.dataset.held = ""
			if (item.face) setFace(item, "surprised")
			wake()
			return true
		},
		move(x, y) {
			if (!held) return
			const { joint, item } = held
			const across = clamp(
				x,
				gap + item.radius,
				width - gap - item.radius,
			)
			joint.pointA = {
				x: across,
				y: clamp(y, item.radius, floorAt(across) - item.radius),
			}
			Sleeping.set(item.body, false)
			wake()
		},
		release,
		add(x, y, vx = 0, vy = 0) {
			if (still) return
			const size = unit() * (0.84 + Math.random() * 0.3)
			const r = size / 2
			const across = clamp(
				x + (Math.random() - 0.5) * 14,
				gap + r,
				width - gap - r,
			)
			let down = clamp(y, r, floorAt(across) - r)
			if (
				collider &&
				across + r > collider.bounds.min.x &&
				across - r < collider.bounds.max.x &&
				down + r > collider.bounds.min.y &&
				down - r < collider.bounds.max.y
			)
				down = Math.max(r, collider.bounds.min.y - r - 4)
			const item = drop(pair(nextKind++), size, across, down)
			const throwX = vx * 0.34 + (Math.random() - 0.5) * 2.8
			const throwY = Math.min(6, vy * 0.28 - 2.6 - Math.random() * 2.2)
			const slow = Math.min(1, 18 / Math.hypot(throwX, throwY))
			Body.setAngle(item.body, (Math.random() - 0.5) * 0.5)
			Body.setVelocity(item.body, { x: throwX * slow, y: throwY * slow })
			Body.setAngularVelocity(
				item.body,
				(Math.abs(vx) > 0.5 ? Math.sign(vx) * 0.045 : 0) +
					(Math.random() - 0.5) * 0.09,
			)
			item.element.dataset.new = ""
			draw(item)
			addExtra(item, 3300 + Math.random() * 1100)
			wake()
		},
		toss(look, from) {
			if (still) return
			const field = stage.getBoundingClientRect()
			const x = from.left - field.left + from.width / 2
			const item = drop(
				{ look },
				from.width * 0.96,
				x,
				from.top - field.top + from.height / 2,
			)
			const side = nextSide
			nextSide = side === 1 ? -1 : 1
			// A little more when it has further to go to clear the buttons.
			const boost =
				side * (width / 2 - x) > 0
					? Math.min(1.6, Math.abs(width / 2 - x) * 0.014)
					: 0
			Body.setAngle(item.body, -0.1)
			Body.setVelocity(item.body, {
				x: side * (4.1 + boost + (Math.random() - 0.5) * 0.45),
				y: -4.35 - (boost ? 0.35 : 0),
			})
			Body.setAngularVelocity(item.body, side * 0.057)
			draw(item)
			addExtra(item, 16000)
			wake()
		},
		crumbs(from) {
			if (still) return
			const field = stage.getBoundingClientRect()
			const round = Array.from(
				{ length: 10 },
				(_, i) =>
					[
						50 + 50 * Math.cos((i / 5) * Math.PI),
						50 + 50 * Math.sin((i / 5) * Math.PI),
					] as const,
			)
			for (let n = 0; n < 9; n++) {
				const size = 6 + Math.random() * 7
				const item = make(
					`<svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="5" fill="${pick(["#ffd23c", "#ff6a2b", "#ffa9b0", "#8fe9ff"])}"/></svg>`,
					size,
					size,
					round,
					Math.max(gap + 14, from.left - field.left + from.width / 2),
					Math.max(14, from.top - field.top + from.height * 0.7),
				)
				const angle = -0.82 + (n / 8) * 2.45
				const speed = 6.2 + Math.random() * 6
				Body.setVelocity(item.body, {
					x: Math.cos(angle) * speed + 2,
					y: Math.sin(angle) * speed * 0.72 - 2.3,
				})
				item.extra = true
				leaveIn(item, 3400 + n * 120)
				draw(item)
			}
			wake()
		},
		destroy() {
			pause()
			window.clearInterval(life)
			window.clearTimeout(resizing)
			seen.disconnect()
			resized.disconnect()
			document.removeEventListener("visibilitychange", onVisibility)
			for (const item of items) {
				window.clearTimeout(item.timer)
				item.element.remove()
			}
			items = []
			for (const bank of snow) bank.reset()
			Composite.clear(engine.world, false)
			Engine.clear(engine)
			delete stage.dataset.ready
		},
	}
}
