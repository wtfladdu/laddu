/*
 * Adapted from Winkfold (https://github.com/AdityaKodez/winkfold), lib/motion.ts.
 * Copyright (c) 2026 Aditya (adityakodez). MIT License, in apps/web/THIRD_PARTY_NOTICES.md.
 */
export interface SpringSpec {
	stiffness: number
	damping: number
	mass: number
	initial?: number
	precision?: number
}

export function createSpringSystem<K extends string>(
	specs: Record<K, SpringSpec>,
	onFrame: (values: Record<K, number>) => void,
) {
	const keys = Object.keys(specs) as K[]
	const count = keys.length
	const keyIndex = new Map<K, number>()
	const values = {} as Record<K, number>
	const pos = new Float64Array(count)
	const tgt = new Float64Array(count)
	const vel = new Float64Array(count)
	const stiff = new Float64Array(count)
	const damp = new Float64Array(count)
	const invMass = new Float64Array(count)
	const prec = new Float64Array(count)

	for (let i = 0; i < count; i++) {
		const k = keys[i]
		const spec = specs[k]
		const init = spec.initial ?? 0
		keyIndex.set(k, i)
		pos[i] = init
		tgt[i] = init
		stiff[i] = spec.stiffness
		damp[i] = spec.damping
		invMass[i] = 1 / spec.mass
		prec[i] = spec.precision ?? 0.005
		values[k] = init
	}

	let frame = 0
	let lastTime = 0

	function tick(now: number) {
		frame = 0
		const totalDt = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000))
		lastTime = now
		const steps = Math.max(1, Math.ceil(totalDt / 0.004))
		const dt = totalDt / steps
		let moving = false

		for (let i = 0; i < count; i++) {
			let x = pos[i]
			let v = vel[i]
			const target = tgt[i]
			const p = prec[i]
			if (x === target && v === 0) continue
			const kVal = stiff[i]
			const dVal = damp[i]
			const im = invMass[i]
			for (let s = 0; s < steps; s++) {
				v += (-kVal * (x - target) - dVal * v) * im * dt
				x += v * dt
			}
			if (Math.abs(x - target) < p && Math.abs(v) < p) {
				x = target
				v = 0
			} else moving = true
			pos[i] = x
			vel[i] = v
			values[keys[i]] = x
		}

		onFrame(values)
		if (moving) frame = window.requestAnimationFrame(tick)
	}

	function start() {
		if (!frame) {
			lastTime = performance.now()
			frame = window.requestAnimationFrame(tick)
		}
	}

	return {
		set(key: K, target: number) {
			const i = keyIndex.get(key)
			if (
				i === undefined ||
				(tgt[i] === target && pos[i] === target && vel[i] === 0)
			)
				return
			tgt[i] = target
			start()
		},
		jump(next: Partial<Record<K, number>>) {
			for (const k in next) {
				const v = next[k]
				const i = keyIndex.get(k)
				if (v !== undefined && i !== undefined) {
					pos[i] = tgt[i] = v
					vel[i] = 0
					values[k] = v
				}
			}
			onFrame(values)
		},
		stop() {
			if (frame) {
				window.cancelAnimationFrame(frame)
				frame = 0
			}
		},
	}
}
