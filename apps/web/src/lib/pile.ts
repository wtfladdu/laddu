/**
 * The pile on the homepage: laddus and the things they make fall in, stack up, and can be dragged,
 * thrown and added to. It only draws; the layer takes no clicks. The hero listens and asks what's
 * under the pointer, so nothing in the pile can ever cover a link or the install command.
 */
import Matter from "matter-js"
import {
	FACES,
	FREE,
	type Face,
	ladduSvg,
	type Shape,
	THINGS,
	thingSvg,
	TILE,
	type Tone,
} from "./art"

const {
	Bodies,
	Body,
	Composite,
	Constraint,
	Engine,
	Query,
	Sleeping,
	Vertices,
} = Matter

const STEP = 1000 / 60
const WORLD = 1
const PLATFORM = 2
const ITEM = 4
const ALL = WORLD | PLATFORM | ITEM
/** Falls in front of the buttons rather than landing on them. */
const PASSING = WORLD | ITEM

export interface Look {
	face: Face
	tone: Tone
}
type Kind = Look | { thing: string }

interface Item {
	body: Matter.Body
	element: HTMLElement
	/** From the element's corner to the body's centre of mass. */
	cx: number
	cy: number
	look: Look | null
	extra: boolean
	leaving: boolean
	passing: boolean
	/** Steps spent nearly still over the buttons. */
	idle: number
	timer: number
}

const LOOKS: Look[] = [
	{ face: "happy", tone: "orange" },
	{ face: "plain", tone: "tile" },
	{ face: "wink", tone: "marigold" },
	{ face: "sleepy", tone: "cream" },
	{ face: "surprised", tone: "orange" },
	{ face: "right", tone: "marigold" },
	{ face: "delighted", tone: "tile" },
	{ face: "left", tone: "orange" },
	{ face: "focused", tone: "cream" },
	{ face: "up", tone: "marigold" },
	{ face: "plain", tone: "orange" },
	{ face: "happy", tone: "cream" },
]
const THING_NAMES = Object.keys(THINGS)
const RESTING: Face[] = [
	"plain",
	"plain",
	"left",
	"right",
	"up",
	"happy",
	"wink",
	"sleepy",
	"focused",
	"delighted",
]
/** Two laddus, then a thing. */
const kindAt = (i: number): Kind =>
	i % 3 === 2
		? { thing: THING_NAMES[((i - 2) / 3) % THING_NAMES.length]! }
		: LOOKS[(i - Math.floor(i / 3)) % LOOKS.length]!

const pick = <T>(list: readonly T[]) =>
	list[Math.floor(Math.random() * list.length)]!

export interface Pile {
	at(x: number, y: number): boolean
	/** `reach` forgives a near miss, for fingers after something that's still falling. */
	grab(x: number, y: number, reach?: number): boolean
	move(x: number, y: number): void
	release(): void
	add(x: number, y: number, count: number): void
	toss(look: Look, from: DOMRect): void
	crumbs(from: DOMRect): void
	destroy(): void
}

export function createPile({
	layer,
	keepClear,
	still,
	onSettled,
}: {
	layer: HTMLElement
	/** The buttons. Things bounce off them and never come to rest there. */
	keepClear: HTMLElement
	still: boolean
	onSettled: () => void
}): Pile {
	const engine = Engine.create({
		enableSleeping: true,
		gravity: { x: 0, y: 1.1 },
	})
	const items: Item[] = []
	let fixed: Matter.Body[] = []
	let clear = { left: 0, right: 0, top: 0, bottom: 0 }
	let width = layer.clientWidth
	let height = layer.clientHeight
	let held: { joint: Matter.Constraint; item: Item } | null = null
	let frame = 0
	let last = 0
	let carry = 0
	let visible = true
	let settled = false
	let next = 0

	const phone = () => width < 680
	const unit = () =>
		phone()
			? Math.max(46, width * 0.135)
			: Math.min(96, Math.max(68, width * 0.063))
	const maxExtra = () => (phone() ? 14 : 28)

	function room() {
		width = layer.clientWidth
		height = layer.clientHeight
		const field = layer.getBoundingClientRect()
		const rect = keepClear.getBoundingClientRect()
		clear = {
			left: rect.left - field.left,
			right: rect.right - field.left,
			top: rect.top - field.top,
			bottom: rect.bottom - field.top,
		}
		Composite.remove(engine.world, fixed)
		const wall = {
			isStatic: true,
			friction: 0.6,
			collisionFilter: { category: WORLD },
		}
		fixed = [
			Bodies.rectangle(width / 2, height + 200, width + 1600, 400, wall),
			Bodies.rectangle(-200, height / 2 - 2000, 400, height + 6000, wall),
			Bodies.rectangle(
				width + 200,
				height / 2 - 2000,
				400,
				height + 6000,
				wall,
			),
			Bodies.rectangle(
				(clear.left + clear.right) / 2,
				(clear.top + clear.bottom) / 2,
				clear.right - clear.left,
				clear.bottom - clear.top,
				{
					isStatic: true,
					restitution: 0.5,
					friction: 0.05,
					collisionFilter: { category: PLATFORM },
					chamfer: { radius: 20 },
				},
			),
		]
		Composite.add(engine.world, fixed)
	}

	function make(
		html: string,
		shape: Shape,
		size: number,
		x: number,
		y: number,
	): Item {
		const k = size / shape.w
		const hull = Vertices.hull(
			shape.hull.map(([px, py]) => ({
				x: px * k,
				y: py * k,
			})) as Matter.Vertex[],
		)
		const centre = Vertices.centre(hull)
		// Not `Bodies.fromVertices`: rounding can make it ask for a library that splits concave shapes.
		const body = Body.create({
			position: { x, y },
			vertices: hull.map(({ x, y }) => ({ x, y })) as Matter.Vertex[],
			restitution: 0.34,
			friction: 0.5,
			frictionAir: 0.012,
			sleepThreshold: 32,
			collisionFilter: { category: ITEM, mask: PASSING },
		})
		const element = document.createElement("div")
		element.className = "pile-item"
		element.innerHTML = html
		element.style.width = `${size}px`
		element.style.height = `${shape.h * k}px`
		element.style.transformOrigin = `${centre.x}px ${centre.y}px`
		layer.append(element)
		const item: Item = {
			body,
			element,
			cx: centre.x,
			cy: centre.y,
			look: null,
			extra: false,
			leaving: false,
			passing: true,
			idle: 0,
			timer: 0,
		}
		items.push(item)
		Composite.add(engine.world, body)
		return item
	}

	function drop(kind: Kind, x: number, y: number) {
		const size = unit() * (0.92 + Math.random() * 0.2)
		if ("thing" in kind) {
			const shape = THINGS[kind.thing]!
			return make(thingSvg(kind.thing), shape, size * shape.scale, x, y)
		}
		const shape = kind.tone === "tile" ? TILE : FREE
		const item = make(
			ladduSvg(kind.face, kind.tone),
			shape,
			size * shape.scale,
			x,
			y,
		)
		item.look = { ...kind }
		return item
	}

	function draw(item: Item) {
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
				Math.abs(other.body.position.x - x) < unit() * 2.5 &&
				other.body.position.y < y + unit()
			)
				Sleeping.set(other.body, false)
		wake()
	}

	function leave(item: Item) {
		if (item.leaving) return
		window.clearTimeout(item.timer)
		item.leaving = true
		item.element.dataset.leaving = ""
		item.timer = window.setTimeout(() => remove(item), 900)
	}

	function leaveIn(item: Item, ms: number) {
		window.clearTimeout(item.timer)
		item.timer = window.setTimeout(() => leave(item), ms)
	}

	function addExtra(item: Item, stay: number) {
		item.extra = true
		leaveIn(item, stay)
		const extras = items.filter(other => other.extra && !other.leaving)
		if (extras.length > maxExtra()) {
			const oldest = extras.find(other => other !== held?.item)
			if (oldest) leave(oldest)
		}
	}

	function setPassing(item: Item, passing: boolean) {
		item.passing = passing
		item.idle = 0
		item.body.collisionFilter.mask = passing ? PASSING : ALL
	}

	/** Lets what lands on the buttons slip past them, and keeps the rest of the pile out. */
	function mindButtons(item: Item) {
		const { min, max } = item.body.bounds
		if (item.passing) {
			const outside =
				min.y > clear.bottom ||
				max.x < clear.left ||
				min.x > clear.right
			if (outside && max.y > clear.top) setPassing(item, false)
			else if (max.y > clear.top && item.body.speed < 0.6) {
				if (++item.idle > 20) {
					// No room below: it can't stay in front of the command.
					if (item.extra) leave(item)
					else {
						const side =
							item.body.position.x < width / 2 ? 0.06 : 0.94
						Body.setPosition(item.body, { x: width * side, y: -80 })
						item.idle = 0
					}
				}
			}
			return
		}
		if (item === held?.item) return
		const over =
			max.x > clear.left &&
			min.x < clear.right &&
			max.y > clear.top - unit() * 1.6 &&
			min.y < clear.bottom &&
			max.y < clear.bottom
		if (!over || item.body.speed > 1.4) item.idle = 0
		else if (++item.idle > 14) {
			setPassing(item, true)
			Sleeping.set(item.body, false)
		}
	}

	function step() {
		for (const item of items) if (!item.body.isSleeping) mindButtons(item)
		Engine.update(engine, STEP)
	}

	const moving = () => items.some(item => !item.body.isSleeping)

	function tick(now: number) {
		frame = 0
		carry += Math.min(now - last, 40)
		last = now
		for (let n = 0; carry >= STEP - 0.6 && n < 2; n++) {
			step()
			carry = Math.max(0, carry - STEP)
		}
		for (const item of items) if (!item.body.isSleeping) draw(item)
		if (
			!settled &&
			items.every(item => item.body.bounds.min.y > clear.bottom)
		) {
			settled = true
			onSettled()
		}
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

	function sleep() {
		cancelAnimationFrame(frame)
		frame = 0
	}

	/** Runs the fall without showing it. */
	function settleNow() {
		for (let n = 0; n < 600 && moving(); n++) step()
		for (const item of items) draw(item)
		if (!settled) {
			settled = true
			onSettled()
		}
	}

	function fill() {
		const count = phone()
			? 19
			: Math.round(Math.min(40, Math.max(22, width / 41)))
		const size = unit()
		// A stride that visits every column once, so it falls evenly but not in order.
		const stride = [7, 11, 13, 17].find(n => count % n !== 0)!
		for (let i = 0; i < count; i++) {
			const column = ((i * stride) % count) + 0.5
			const x = size / 2 + (column / count) * (width - size)
			const item = drop(kindAt(i), x, -size - i * size * 0.42)
			Body.setAngle(item.body, (Math.random() - 0.5) * 1.1)
			Body.setAngularVelocity(item.body, (Math.random() - 0.5) * 0.08)
			draw(item)
		}
		next = count
	}

	function setFace(item: Item, face: Face) {
		const eyes = item.element.querySelector(".face")
		if (eyes) eyes.innerHTML = FACES[face]
	}

	/** Every so often one of them blinks, and sometimes changes its mind. */
	const life = window.setInterval(() => {
		if (still || !visible || document.hidden) return
		const laddus = items.filter(item => item.look && !item.leaving)
		if (!laddus.length) return
		const item = pick(laddus)
		if (item === held?.item) return
		const eyes = item.element.querySelector<SVGElement>(".face")
		if (!eyes) return
		eyes.animate(
			[
				{ transform: "scaleY(1)" },
				{ transform: "scaleY(0.08)", offset: 0.5 },
				{ transform: "scaleY(1)" },
			],
			{ duration: 190, easing: "ease-in-out" },
		)
		if (Math.random() < 0.45)
			window.setTimeout(() => {
				if (item === held?.item || !item.look) return
				item.look.face = pick(RESTING)
				setFace(item, item.look.face)
			}, 95)
	}, 380)

	const seen = new IntersectionObserver(([entry]) => {
		visible = entry!.isIntersecting
		if (visible) wake()
		else sleep()
	})
	seen.observe(layer)
	const onVisibility = () => (document.hidden ? sleep() : wake())
	document.addEventListener("visibilitychange", onVisibility)

	let resizing = 0
	const resized = new ResizeObserver(() => {
		window.clearTimeout(resizing)
		resizing = window.setTimeout(() => {
			const before = { width, height }
			if (
				layer.clientWidth === width &&
				Math.abs(layer.clientHeight - height) < 2
			)
				return
			room()
			// Everything rides along with the floor, then finds its own way down.
			for (const item of items) {
				Sleeping.set(item.body, false)
				Body.setPosition(item.body, {
					x: Math.min(
						width - 20,
						(item.body.position.x / before.width) * width,
					),
					y: item.body.position.y + height - before.height,
				})
				setPassing(item, true)
			}
			if (still) settleNow()
			else wake()
		}, 120)
	})
	resized.observe(layer)
	resized.observe(keepClear)

	const find = (x: number, y: number) => {
		const hit = Query.point(
			items.filter(item => !item.leaving).map(item => item.body),
			{ x, y },
		).at(-1)
		return hit && items.find(item => item.body === hit)
	}

	const near = (x: number, y: number, reach: number) => {
		const away = (item: Item) =>
			Math.hypot(item.body.position.x - x, item.body.position.y - y)
		const [closest] = items
			.filter(item => !item.leaving)
			.sort((a, b) => away(a) - away(b))
		return closest && away(closest) < unit() / 2 + reach
			? closest
			: undefined
	}

	function release() {
		if (!held) return
		const { joint, item } = held
		held = null
		Composite.remove(engine.world, joint)
		delete item.element.dataset.held
		if (item.body.speed > 38)
			Body.setVelocity(item.body, {
				x: (item.body.velocity.x / item.body.speed) * 38,
				y: (item.body.velocity.y / item.body.speed) * 38,
			})
		if (item.extra) leaveIn(item, 6000 + Math.random() * 2500)
		if (item.look) {
			const { look } = item
			window.setTimeout(() => {
				if (item !== held?.item) setFace(item, look.face)
			}, 900)
		}
	}

	room()
	fill()
	if (still) settleNow()
	else wake()

	return {
		at: (x, y) => !still && !!find(x, y),
		grab(x, y, reach = 0) {
			const item = still
				? undefined
				: (find(x, y) ?? (reach ? near(x, y, reach) : undefined))
			if (!item) return false
			release()
			Sleeping.set(item.body, false)
			window.clearTimeout(item.timer)
			const dx = x - item.body.position.x
			const dy = y - item.body.position.y
			const joint = Constraint.create({
				pointA: { x, y },
				bodyB: item.body,
				pointB: { x: dx, y: dy },
				length: 0,
				stiffness: 0.16,
				damping: 0.12,
			})
			Composite.add(engine.world, joint)
			held = { joint, item }
			item.element.dataset.held = ""
			if (item.look) setFace(item, "surprised")
			wake()
			return true
		},
		move(x, y) {
			if (!held) return
			held.joint.pointA = { x, y }
			Sleeping.set(held.item.body, false)
			wake()
		},
		release,
		add(x, y, count) {
			if (still) return
			for (let n = 0; n < count; n++) {
				const item = drop(
					kindAt(next++),
					Math.min(
						width - 40,
						Math.max(40, x + (n - (count - 1) / 2) * 34),
					),
					y - n * 16,
				)
				setPassing(item, false)
				Body.setVelocity(item.body, {
					x: (Math.random() - 0.5) * 11,
					y: -5 - Math.random() * 6,
				})
				Body.setAngularVelocity(item.body, (Math.random() - 0.5) * 0.25)
				item.element.dataset.new = ""
				draw(item)
				addExtra(item, 6000 + Math.random() * 3500)
			}
			wake()
		},
		toss(look, from) {
			if (still) return
			const field = layer.getBoundingClientRect()
			const item = drop(
				look,
				from.left - field.left + from.width / 2,
				from.top - field.top + from.height / 2,
			)
			setPassing(item, false)
			Body.setVelocity(item.body, {
				x: (Math.random() < 0.5 ? -1 : 1) * (2 + Math.random() * 3),
				y: -9,
			})
			Body.setAngularVelocity(item.body, (Math.random() - 0.5) * 0.2)
			draw(item)
			addExtra(item, 14000)
			wake()
		},
		crumbs(from) {
			if (still) return
			const field = layer.getBoundingClientRect()
			for (let n = 0; n < 9; n++) {
				const size = 7 + Math.random() * 8
				const item = make(
					`<svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="5" fill="${pick(["#ffab2e", "#ff5a1c", "#f2c879"])}"/></svg>`,
					{
						w: 10,
						h: 10,
						scale: 1,
						hull: Array.from({ length: 10 }, (_, i) => [
							5 + 5 * Math.cos((i / 5) * Math.PI),
							5 + 5 * Math.sin((i / 5) * Math.PI),
						]),
					},
					size,
					from.left - field.left + from.width / 2,
					from.top - field.top + from.height * 0.7,
				)
				Body.setVelocity(item.body, {
					x: (Math.random() - 0.3) * 9,
					y: -2 - Math.random() * 5,
				})
				item.extra = true
				leaveIn(item, 3600 + n * 160)
				draw(item)
			}
			wake()
		},
		destroy() {
			sleep()
			window.clearInterval(life)
			window.clearTimeout(resizing)
			seen.disconnect()
			resized.disconnect()
			document.removeEventListener("visibilitychange", onVisibility)
			for (const item of items) {
				window.clearTimeout(item.timer)
				item.element.remove()
			}
			items.length = 0
			Engine.clear(engine)
		},
	}
}
