import { useCallback, useEffect, useRef, useState } from "react"
import { ARROW, createCursor } from "../lib/cursor"

const PAGES = [
	[
		["Paper and ink", "October", "$84.20"],
		["Office plants", "October", "$126.00"],
		["Team lunch", "November", "$212.75"],
		["Desk lamps", "November", "$97.40"],
	],
	[
		["Cloud hosting", "November", "$310.00"],
		["Train tickets", "November", "$58.90"],
		["Coffee beans", "December", "$41.25"],
		["Webcam", "December", "$79.00"],
	],
] as const

type Work = { page: number; ticked: number[]; saved: boolean }
const START: Work = { page: 0, ticked: [], saved: false }

/** From Lucide (ISC), as the product uses. */
const Icon = ({ d }: { d: string }) => (
	<svg
		viewBox="0 0 24 24"
		width="16"
		height="16"
		fill="none"
		stroke="currentColor"
		strokeWidth="2"
		strokeLinecap="round"
		strokeLinejoin="round"
		aria-hidden="true"
	>
		<path d={d} />
	</svg>
)
const HAND =
	"M18 11V6a2 2 0 0 0-4 0M14 10V4a2 2 0 0 0-4 0v2M10 10.5V6a2 2 0 0 0-4 0v8M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15"
const MONITOR_OFF =
	"M12 17v4M17 17H4a2 2 0 0 1-2-2V5a2 2 0 0 1 1.184-1.826M2 2l20 20M8 21h8M8.656 3H20a2 2 0 0 1 2 2v10a2 2 0 0 1-.293 1.042"
const TERMINAL =
	"m7 11 2-2-2-2M11 13h4M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2"
const FOLDER =
	"M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"

/**
 * laddu's Computer page with made-up content on the screen. How it looks and how control works are the
 * real page's (`apps/api/web/computer.tsx`): click the screen to take over, click anywhere else, or
 * leave, and laddu carries on from wherever you left things.
 */
export function ComputerDemo() {
	const root = useRef<HTMLDivElement>(null)
	const screen = useRef<HTMLDivElement>(null)
	const pointer = useRef<HTMLDivElement>(null)
	const turning = useRef<HTMLDivElement>(null)
	const button = useRef<HTMLButtonElement>(null)
	const cursor = useRef<ReturnType<typeof createCursor>>(null)
	const [control, setControl] = useState(false)
	const [work, setWork] = useState(START)
	const [seen, setSeen] = useState(false)
	const { page, ticked, saved } = work
	const files = `${ticked.length} ${ticked.length === 1 ? "file" : "files"}`

	const toggle = useCallback(
		(i: number) =>
			setWork(now => ({
				...now,
				saved: false,
				ticked: now.ticked.includes(i)
					? now.ticked.filter(n => n !== i)
					: [...now.ticked, i],
			})),
		[],
	)
	const save = useCallback(
		() =>
			setWork(now => (now.ticked.length ? { ...now, saved: true } : now)),
		[],
	)
	const turn = useCallback(
		() =>
			setWork(now => ({ ...START, page: (now.page + 1) % PAGES.length })),
		[],
	)

	useEffect(() => {
		cursor.current = createCursor(
			screen.current!,
			pointer.current!,
			turning.current!,
		)
		const watch = new IntersectionObserver(
			([entry]) => {
				setSeen(entry!.isIntersecting)
				if (!entry!.isIntersecting) setControl(false)
			},
			{ threshold: 0.3 },
		)
		watch.observe(root.current!)
		return () => {
			watch.disconnect()
			cursor.current?.destroy()
		}
	}, [])

	useEffect(() => {
		if (!control) return
		const outside = (event: PointerEvent) => {
			const at = event.target as Node
			if (!screen.current?.contains(at) && !button.current?.contains(at))
				setControl(false)
		}
		document.addEventListener("pointerdown", outside)
		return () => document.removeEventListener("pointerdown", outside)
	}, [control])

	// What laddu does next depends only on how the screen looks now, so it copes with whatever the
	// person did while they had control.
	useEffect(() => {
		if (!seen || control) return
		if (matchMedia("(prefers-reduced-motion: reduce)").matches) return
		const box = screen.current!
		const next = PAGES[page]!.findIndex((_, i) => !ticked.includes(i))
		const [name, act] =
			next >= 0
				? ([`row-${next}`, () => toggle(next)] as const)
				: !saved
					? (["save", save] as const)
					: (["next", turn] as const)
		let click = 0
		const look = window.setTimeout(
			() => {
				const target = box.querySelector(`[data-spot="${name}"]`)
				if (!target) return
				const a = target.getBoundingClientRect()
				const b = box.getBoundingClientRect()
				cursor.current?.go(
					{
						x: a.left - b.left + a.width * 0.55,
						y: a.top - b.top + a.height * 0.55,
					},
					() => {
						click = window.setTimeout(() => {
							cursor.current?.click()
							act()
						}, 160)
					},
				)
			},
			saved ? 2600 : 520,
		)
		return () => {
			window.clearTimeout(look)
			window.clearTimeout(click)
			cursor.current?.stop()
		}
	}, [seen, control, page, ticked, saved, toggle, save, turn])

	return (
		<div className="computer" ref={root}>
			<div className="computer-head">
				<strong>Computer</strong>
				<span
					role="status"
					className="computer-state"
					data-on={control || undefined}
				>
					{control ? "You have control" : "Watching"}
				</span>
				<button
					type="button"
					ref={button}
					className="computer-button"
					data-on={control || undefined}
					onClick={() => setControl(on => !on)}
				>
					<Icon d={control ? MONITOR_OFF : HAND} />
					{control ? "Give back" : "Take control"}
				</button>
			</div>
			<div className="computer-body">
				<div
					ref={screen}
					className="screen"
					data-control={control || undefined}
					role="group"
					aria-label="A recreation of laddu’s computer"
				>
					<div className="desk-bar" aria-hidden="true">
						<img
							src="/icons/chromium.svg"
							alt=""
							width="14"
							height="14"
						/>
						<Icon d={TERMINAL} />
						<Icon d={FOLDER} />
						<span>Tue 22 Dec 09:41</span>
					</div>
					<div className="desk" inert={!control}>
						<div className="window">
							<div className="window-bar">
								<img
									src="/icons/chromium.svg"
									alt=""
									width="16"
									height="16"
								/>
								<span>billing.example.com/invoices</span>
							</div>
							<div className="window-page">
								<div className="window-title">
									<h3>Invoices</h3>
									<button
										type="button"
										data-spot="next"
										onClick={turn}
									>
										{page + 1} of {PAGES.length}
										<Icon d="m9 18 6-6-6-6" />
									</button>
								</div>
								<ul>
									{PAGES[page]!.map(
										([name, month, amount], i) => (
											<li key={name}>
												<label>
													<input
														type="checkbox"
														data-spot={`row-${i}`}
														checked={ticked.includes(
															i,
														)}
														onChange={() =>
															toggle(i)
														}
													/>
													<span>{name}</span>
													<span className="invoice-month">
														{month}
													</span>
													<span className="invoice-amount">
														{amount}
													</span>
												</label>
											</li>
										),
									)}
								</ul>
								<div className="window-foot">
									<button
										type="button"
										className="window-button"
										data-spot="save"
										disabled={!ticked.length}
										onClick={save}
									>
										Download {files}
									</button>
									{saved && (
										<span className="window-saved">
											<Icon d="M20 6 9 17l-5-5" />
											Saved to Downloads
										</span>
									)}
								</div>
							</div>
						</div>
					</div>
					<div
						ref={pointer}
						className="demo-cursor"
						data-hidden={control || undefined}
						aria-hidden="true"
					>
						<div
							ref={turning}
							dangerouslySetInnerHTML={{ __html: ARROW }}
						/>
					</div>
					{!control && (
						<button
							type="button"
							className="screen-take"
							tabIndex={-1}
							aria-hidden="true"
							onClick={() => setControl(true)}
						>
							<span>
								<Icon d={HAND} /> Click to take control
							</span>
						</button>
					)}
				</div>
			</div>
		</div>
	)
}
