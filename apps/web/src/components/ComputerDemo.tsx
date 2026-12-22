import { useEffect, useRef, useState } from "react"

const INVOICES = [
	{ name: "Paper and ink", month: "October", amount: "$84.20" },
	{ name: "Office plants", month: "October", amount: "$126.00" },
	{ name: "Team lunch", month: "November", amount: "$212.75" },
	{ name: "Desk lamps", month: "November", amount: "$97.40" },
]

/**
 * laddu's Computer page, redrawn with made-up content. The words and the way control works are the
 * real page's (`apps/api/web/computer.tsx`): watching by default, and laddu waits while you have it.
 */
export function ComputerDemo() {
	const root = useRef<HTMLDivElement>(null)
	const [control, setControl] = useState(false)
	const [ticked, setTicked] = useState<number[]>([0])
	const [target, setTarget] = useState(1)
	const [running, setRunning] = useState(false)
	const done = ticked.length === INVOICES.length

	useEffect(() => {
		if (matchMedia("(prefers-reduced-motion: reduce)").matches) return
		const seen = new IntersectionObserver(
			([entry]) => setRunning(entry!.isIntersecting),
			{ threshold: 0.3 },
		)
		seen.observe(root.current!)
		return () => seen.disconnect()
	}, [])

	useEffect(() => {
		if (!running || control) return
		if (done) {
			const again = window.setTimeout(() => {
				setTicked([])
				setTarget(0)
			}, 4500)
			return () => window.clearTimeout(again)
		}
		const next = INVOICES.findIndex((_, i) => !ticked.includes(i))
		const look = window.setTimeout(() => setTarget(next), 700)
		const click = window.setTimeout(
			() => setTicked(list => [...list, next]),
			1700,
		)
		return () => {
			window.clearTimeout(look)
			window.clearTimeout(click)
		}
	}, [running, control, ticked, done])

	const toggle = (i: number) =>
		setTicked(list =>
			list.includes(i) ? list.filter(n => n !== i) : [...list, i],
		)

	return (
		<div className="computer" ref={root}>
			<div
				className="computer-screen"
				data-control={control || undefined}
				role="group"
				aria-label="A recreation of laddu’s computer"
			>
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
						<h3>Invoices</h3>
						<ul inert={!control}>
							{INVOICES.map((invoice, i) => (
								<li key={invoice.name}>
									<label>
										<input
											type="checkbox"
											checked={ticked.includes(i)}
											onChange={() => toggle(i)}
										/>
										<span>{invoice.name}</span>
										<span className="invoice-month">
											{invoice.month}
										</span>
										<span className="invoice-amount">
											{invoice.amount}
										</span>
									</label>
								</li>
							))}
						</ul>
						<p className="window-button">
							Download {ticked.length}{" "}
							{ticked.length === 1 ? "file" : "files"}
						</p>
					</div>
					{!control && (
						<span
							className="computer-cursor"
							aria-hidden="true"
							style={{
								translate: `0 calc(${done ? INVOICES.length : target} * var(--row))`,
							}}
						>
							<svg viewBox="0 0 24 24" width="22" height="22">
								<path
									d="M4 3l6.5 17 2.6-7 7-2.6z"
									fill="#f47654"
									stroke="#fff"
									strokeWidth="1.5"
									strokeLinejoin="round"
								/>
							</svg>
							<span>laddu</span>
						</span>
					)}
				</div>
			</div>
			<div className="computer-controls">
				<div role="status">
					<strong>{control ? "You have control" : "Watching"}</strong>
					<span>
						{control
							? "Laddu waits until you give it back."
							: "Take control to use the mouse and keyboard."}
					</span>
				</div>
				<button
					type="button"
					className="button"
					data-on={control || undefined}
					onClick={() => setControl(on => !on)}
				>
					{control ? "Give back" : "Take control"}
				</button>
			</div>
		</div>
	)
}
