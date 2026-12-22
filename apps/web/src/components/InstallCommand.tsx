/*
 * Adapted from Winkfold (https://github.com/AdityaKodez/winkfold), components/install-command.tsx
 * and components/icons.tsx.
 * Copyright (c) 2026 Aditya (adityakodez). MIT License, in apps/web/THIRD_PARTY_NOTICES.md.
 */
import { useEffect, useRef, useState } from "react"
import { INSTALL_COMMAND } from "../data/site"
import { copyText } from "../lib/copy"

/** A command in a pill. The whole pill copies it. */
export function InstallCommand({
	command = INSTALL_COMMAND,
	onHover,
	onCopied,
}: {
	command?: string
	onHover?: (over: boolean) => void
	onCopied?: () => void
}) {
	const code = useRef<HTMLElement>(null)
	const reset = useRef(0)
	const [status, setStatus] = useState<"idle" | "copied" | "error">("idle")
	const [program, ...rest] = command.split(" ")

	useEffect(() => () => window.clearTimeout(reset.current), [])

	async function copy() {
		const copied = await copyText(command)
		if (copied) onCopied?.()
		else if (code.current)
			window.getSelection()?.selectAllChildren(code.current)
		setStatus(copied ? "copied" : "error")
		window.clearTimeout(reset.current)
		reset.current = window.setTimeout(
			() => setStatus("idle"),
			copied ? 1600 : 4000,
		)
	}

	return (
		<div className="ld-install" data-status={status}>
			<button
				type="button"
				className="ld-command"
				data-collider-pill=""
				onClick={() => void copy()}
				onMouseEnter={() => onHover?.(true)}
				onMouseLeave={() => onHover?.(false)}
				aria-label="Copy install command"
				title={command}
			>
				<span className="ld-pill-content ld-command-inner">
					<code ref={code} className="ld-command-code">
						<span className="ld-command-prefix">{program} </span>
						<span className="ld-command-package">
							{rest.join(" ")}
						</span>
					</code>
					<span className="ld-copy-badge" aria-hidden="true">
						<span className="ld-copy-icon">
							<svg
								className="ld-sheets ld-copy-sheets"
								viewBox="0 0 18 18"
								fill="none"
							>
								<rect
									x="6"
									y="6"
									width="9"
									height="9"
									rx="1.75"
								/>
								<path d="M11.5 3.75A1.75 1.75 0 0 0 9.75 2H4a2 2 0 0 0-2 2v5.75a1.75 1.75 0 0 0 1.75 1.75" />
							</svg>
							<svg
								className="ld-tick ld-copy-check"
								viewBox="0 0 18 18"
								fill="none"
							>
								<path
									pathLength="1"
									d="m4 9.25 3.25 3.25L14 5.75"
								/>
							</svg>
						</span>
					</span>
				</span>
			</button>
			<span className="ld-copy-status" role="status">
				{status === "copied"
					? "Copied"
					: status === "error"
						? "Command selected. Copy it manually."
						: ""}
			</span>
		</div>
	)
}
