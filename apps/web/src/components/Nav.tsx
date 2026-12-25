/*
 * Adapted from Winkfold (https://github.com/AdityaKodez/winkfold), components/site-nav.tsx and
 * lib/github.ts.
 * Copyright (c) 2026 Aditya (adityakodez). MIT License, in apps/web/THIRD_PARTY_NOTICES.md.
 */
import { type CSSProperties, useEffect, useRef, useState } from "react"
import { flushSync } from "react-dom"
import { DOCS_URL, REPO, SOURCE_URL } from "../data/site"
import { currentTheme, reducedMotion, setTheme, type Theme } from "../lib/theme"
import { Laddu } from "./Laddu"

const LINKS = [
	{ href: "/#how", label: "How it works" },
	{ href: "/plugins", label: "Plugins" },
	{ href: DOCS_URL, label: "Docs" },
	{ href: "/setup", label: "Setup" },
]
/** Links to other pages open in a new tab; only the logo and Home go there in this one. */
const inNewTab = (href: string, home: boolean) =>
	href !== "/" && !(home && href.startsWith("/#"))
		? { target: "_blank", rel: "noopener noreferrer" }
		: {}
const STARS_KEY = "laddu:github-stars"
const STARS_FOR = 10 * 60 * 1000
/** Somebody copied the command: a good moment to point at the star. */
export const COPIED_EVENT = "laddu:copied"
/** The logo was clicked, with where it is. The homepage's pile answers. */
export const LOGO_EVENT = "laddu:logo"

const compact = new Intl.NumberFormat("en-US", {
	notation: "compact",
	maximumFractionDigits: 1,
})

/** The real count from GitHub, or null. Never a guess. */
function useStars() {
	const [stars, setStars] = useState<number | null>(null)
	useEffect(() => {
		try {
			const saved = JSON.parse(
				sessionStorage.getItem(STARS_KEY) ?? "null",
			)
			if (
				typeof saved?.count === "number" &&
				Date.now() - saved.at < STARS_FOR
			) {
				setStars(saved.count)
				return
			}
		} catch {
			// Unreadable: ask again.
		}
		const controller = new AbortController()
		fetch(`https://api.github.com/repos/${REPO}`, {
			headers: { Accept: "application/vnd.github+json" },
			signal: controller.signal,
		})
			.then(response => (response.ok ? response.json() : null))
			.then((repo: { stargazers_count?: unknown } | null) => {
				const count = repo?.stargazers_count
				if (typeof count !== "number" || count < 0) return
				setStars(count)
				sessionStorage.setItem(
					STARS_KEY,
					JSON.stringify({ count, at: Date.now() }),
				)
			})
			.catch(() => {})
		return () => controller.abort()
	}, [])
	return stars
}

const STAR =
	"M8 1.75c.3 0 .57.17.7.44l1.55 3.14 3.47.5c.63.09.88.87.43 1.31l-2.51 2.45.59 3.45c.11.63-.55 1.11-1.12.81L8 12.22l-3.11 1.63c-.57.3-1.23-.18-1.12-.81l.59-3.45L1.85 7.14c-.45-.44-.2-1.22.43-1.31l3.47-.5L7.3 2.19c.13-.27.4-.44.7-.44Z"

function GitHub() {
	const stars = useStars()
	const [hint, setHint] = useState<"open" | "closing" | null>(null)
	const [round, setRound] = useState(0)

	useEffect(() => {
		let timers: number[] = []
		const show = () => {
			timers.forEach(timer => window.clearTimeout(timer))
			setHint("open")
			setRound(n => n + 1)
			timers = [
				window.setTimeout(() => setHint("closing"), 4800),
				window.setTimeout(() => setHint(null), 5000),
			]
		}
		window.addEventListener(COPIED_EVENT, show)
		return () => {
			window.removeEventListener(COPIED_EVENT, show)
			timers.forEach(timer => window.clearTimeout(timer))
		}
	}, [])

	const label =
		stars === null
			? "laddu on GitHub"
			: `laddu on GitHub (${stars.toLocaleString("en-US")} ${stars === 1 ? "star" : "stars"})`
	return (
		<div className="ld-nav-github-wrap">
			<a
				href={SOURCE_URL}
				target="_blank"
				rel="noopener noreferrer"
				className="ld-nav-github"
				data-has-count={stars === null ? undefined : "true"}
				data-nudge-hit={hint === "open" ? "true" : undefined}
				data-star-peek={hint === "open" ? "true" : undefined}
				aria-label={label}
				title={label}
				onClick={() => setHint(null)}
			>
				<img
					className="ld-nav-github-mark on-light"
					src="/icons/github-light.svg"
					alt=""
				/>
				<img
					className="ld-nav-github-mark on-dark"
					src="/icons/github.svg"
					alt=""
				/>
				{stars !== null && (
					<>
						<span
							className="ld-nav-github-sep"
							aria-hidden="true"
						/>
						<span className="ld-nav-github-star-group">
							<span
								className="ld-nav-github-star-wrap"
								aria-hidden="true"
							>
								<svg
									className="ld-nav-github-sparks"
									viewBox="0 0 22 22"
									fill="none"
								>
									<path d="M11 1.1V3.3M19.2 6.8L17.3 7.9M2.8 6.8L4.7 7.9M16.8 18.4L15.5 16.6M5.2 18.4L6.5 16.6" />
								</svg>
								<svg
									className="ld-nav-github-star"
									viewBox="0 0 16 16"
									fill="none"
								>
									<path
										className="ld-nav-github-star-fill"
										d={STAR}
									/>
									<path
										className="ld-nav-github-star-outline"
										d={STAR}
									/>
								</svg>
							</span>
							<span className="ld-nav-github-value">
								{stars < 1000
									? stars
									: compact.format(stars).toLowerCase()}
							</span>
						</span>
					</>
				)}
			</a>
			{hint && stars !== null && (
				<span
					key={round}
					className="ld-nav-star-hint"
					data-phase={hint}
					aria-hidden="true"
				>
					<span className="ld-nav-star-hint-text">
						Like it? Leave a star
					</span>
					<svg
						className="ld-nav-star-hint-arrow"
						viewBox="0 0 50 40"
						fill="none"
					>
						<path
							className="ld-nav-star-hint-shaft"
							d="M 3 28 C 20 29.5, 36.5 22, 38.5 5.5"
							pathLength={1}
						/>
						<path
							className="ld-nav-star-hint-head ld-nav-star-hint-head-l"
							d="M 38.5 5.5 Q 35.5 8.8 32.5 11.8"
							pathLength={1}
						/>
						<path
							className="ld-nav-star-hint-head ld-nav-star-hint-head-r"
							d="M 38.5 5.5 Q 41.2 9.0 43.8 12.2"
							pathLength={1}
						/>
					</svg>
				</span>
			)}
		</div>
	)
}

// Matching cubic segments let the sun's right edge fold into the crescent.
const SUN =
	"M9 5.9C10.7 5.9 12.1 7.3 12.1 9C12.1 10.7 10.7 12.1 9 12.1C7.3 12.1 5.9 10.7 5.9 9C5.9 7.3 7.3 5.9 9 5.9Z"
const MOON =
	"M8.6 3C7.2 7.6 10.9 11.4 15 10.2C14.5 13.1 12 15.1 9 15.1C5.6 15.1 2.9 12.4 2.9 9C2.9 5.8 5.4 3.2 8.6 3Z"

function ThemeButton() {
	const icon = useRef<SVGSVGElement>(null)
	const [theme, setShown] = useState<Theme | null>(null)

	useEffect(() => {
		const read = () => setShown(currentTheme())
		read()
		// Head.astro changes the attribute when the system does.
		const watch = new MutationObserver(read)
		watch.observe(document.documentElement, {
			attributeFilter: ["data-theme"],
		})
		const key = (e: KeyboardEvent) => {
			if (
				e.key.toLowerCase() !== "d" ||
				e.repeat ||
				e.isComposing ||
				e.altKey ||
				e.ctrlKey ||
				e.metaKey ||
				e.shiftKey ||
				(e.target instanceof Element &&
					e.target.closest(
						"input, textarea, select, [contenteditable]",
					))
			)
				return
			flip()
		}
		window.addEventListener("keydown", key)
		return () => {
			watch.disconnect()
			window.removeEventListener("keydown", key)
		}
	}, [])

	function flip() {
		const dark = currentTheme() === "dark"
		setTheme(dark ? "light" : "dark")
		if (!icon.current || reducedMotion()) return
		const [disc, rays] = icon.current.querySelectorAll("path")
		const direction = dark ? "reverse" : "normal"
		if (CSS.supports("d", `path("${SUN}")`))
			disc!.animate(
				[
					{ d: `path("${SUN}")` },
					{ d: `path("${MOON}")` },
				] as Keyframe[],
				{ duration: 310, direction, easing: "ease-in-out" },
			)
		rays!.animate(
			[
				{ transform: "none", opacity: 1 },
				{
					transform: "rotate(-26deg) scale(.5)",
					opacity: 0,
					offset: 0.52,
				},
				{ transform: "rotate(-26deg) scale(.5)", opacity: 0 },
			],
			{ duration: 310, direction, easing: "ease-in-out" },
		)
	}

	const dark = theme === "dark"
	const label = theme
		? `Switch to ${dark ? "light" : "dark"} mode`
		: "Switch between light and dark"
	return (
		<button
			type="button"
			className="ld-nav-theme"
			data-theme-mode={theme ?? undefined}
			onClick={flip}
			aria-label={label}
			aria-keyshortcuts="D"
			title={`${label} (D)`}
		>
			{theme && (
				<svg
					ref={icon}
					className="ld-nav-theme-icon"
					aria-hidden="true"
					width="16"
					height="16"
					viewBox="0 0 18 18"
					fill="none"
					stroke="currentColor"
					strokeWidth="1.65"
					strokeLinecap="round"
					strokeLinejoin="round"
				>
					<path d={dark ? MOON : SUN} />
					<path
						opacity={dark ? 0 : 1}
						style={{ transformOrigin: "9px 9px" }}
						d="m9 2.1.1 1.4M9 14.6l-.1 1.3M2.1 9.1l1.3-.1M14.6 8.9l1.3.1M4.1 4.1l1 1m7.8 7.8 1 1m.1-9.8-1 1m-7.9 7.8-1 1"
					/>
				</svg>
			)}
		</button>
	)
}

function Brand({ home }: { home: boolean }) {
	const [happy, setHappy] = useState(false)
	const mark = useRef<HTMLSpanElement>(null)
	const joy = useRef<SVGSVGElement>(null)

	const hop = () => {
		if (!mark.current || !joy.current) return
		window.dispatchEvent(
			new CustomEvent(LOGO_EVENT, {
				detail: mark.current.getBoundingClientRect(),
			}),
		)
		if (reducedMotion()) return
		mark.current.animate(
			[
				{ transform: "none" },
				{
					transform:
						"translateY(2.8px) rotate(6deg) scale(1.13, .84)",
					offset: 0.14,
				},
				{
					transform:
						"translateY(-8.5px) rotate(-11deg) scale(.95, 1.1)",
					offset: 0.42,
				},
				{
					transform: "translateY(1.8px) rotate(5deg) scale(1.08, .9)",
					offset: 0.66,
				},
				{ transform: "none" },
			],
			{ duration: 640, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
		)
		for (const [i, shape] of [...joy.current.children].entries())
			shape.animate(
				[
					{
						opacity: 0,
						transform:
							"translate(-7px, 10px) rotate(-20deg) scale(.1)",
					},
					{
						opacity: 1,
						transform: "rotate(12deg) scale(1.18)",
						offset: 0.32,
					},
					{
						opacity: 1,
						transform: "translate(1.5px, -3.5px) rotate(6deg)",
						offset: 0.66,
					},
					{
						opacity: 0,
						transform:
							"translate(4px, -10px) rotate(16deg) scale(.5)",
					},
				],
				{ duration: 600 - i * 170, delay: 140 + i * 90 },
			)
	}

	return (
		<a
			href="/"
			className="ld-nav-brand"
			aria-label="laddu home"
			aria-current={home ? "page" : undefined}
			onPointerEnter={() => setHappy(true)}
			onPointerLeave={() => setHappy(false)}
			onClick={e => {
				if (!home || e.metaKey || e.ctrlKey) return
				e.preventDefault()
				window.scrollTo({ top: 0 })
				hop()
			}}
		>
			<span className="ld-nav-logo">
				<span ref={mark} style={{ display: "block" }}>
					<span className="ld-nav-mark" style={{ display: "block" }}>
						<Laddu face={happy ? "happy" : "plain"} />
					</span>
				</span>
				<svg ref={joy} viewBox="-2 -1.4 42 42" aria-hidden="true">
					<path
						className="ld-nav-heart"
						fill="#ff637f"
						d="M44 6C41 4 35 0 36-5 37-10 42-10 44-6 47-10 52-9 52-5 53-1 48 4 44 6Z"
					/>
					<path
						className="ld-nav-spark"
						fill="#ffba24"
						d="M57 0Q58 5 62 6 58 7 57 12 56 7 52 6 56 5 57 0Z"
					/>
				</svg>
			</span>
			<span className="ld-nav-wordmark" aria-hidden="true">
				laddu
			</span>
		</a>
	)
}

export function Nav({ page }: { page: "home" | "plugins" | "setup" }) {
	const home = page === "home"
	const nav = useRef<HTMLElement>(null)
	const toggle = useRef<HTMLButtonElement>(null)
	const [open, setOpen] = useState(false)
	const [scrolled, setScrolled] = useState(false)
	const active = home ? "/" : `/${page}`

	useEffect(() => {
		const read = () => setScrolled(window.scrollY > 40)
		// In the same frame as the scroll: after a jump (a link, Back) the pile would otherwise show
		// through the bar for a moment.
		const now = () => flushSync(read)
		read()
		window.addEventListener("scroll", now, { passive: true })
		return () => window.removeEventListener("scroll", now)
	}, [])

	useEffect(() => {
		if (!open) return
		const key = (e: KeyboardEvent) => {
			if (e.key !== "Escape") return
			setOpen(false)
			toggle.current?.focus()
		}
		const outside = (e: PointerEvent) => {
			if (e.target instanceof Node && !nav.current?.contains(e.target))
				setOpen(false)
		}
		const wide = matchMedia("(min-width: 561px)")
		const close = () => setOpen(false)
		document.documentElement.dataset.navMenuOpen = "true"
		window.addEventListener("keydown", key)
		document.addEventListener("pointerdown", outside)
		wide.addEventListener("change", close)
		return () => {
			delete document.documentElement.dataset.navMenuOpen
			window.removeEventListener("keydown", key)
			document.removeEventListener("pointerdown", outside)
			wide.removeEventListener("change", close)
		}
	}, [open])

	return (
		<header
			ref={nav}
			className="ld-nav"
			data-home={home ? "true" : undefined}
			data-scrolled={scrolled ? "true" : undefined}
			data-menu-open={open ? "true" : undefined}
		>
			<div className="ld-nav-inner">
				<div className="ld-nav-brand-area">
					<Brand home={home} />
				</div>
				<nav className="ld-nav-links" aria-label="Primary">
					{LINKS.map(({ href, label }) => (
						<a
							key={href}
							href={href}
							{...inNewTab(href, home)}
							className="ld-nav-tab"
							data-label={label}
							data-active={href === active ? "true" : undefined}
							aria-current={href === active ? "page" : undefined}
						>
							<span className="ld-nav-tab-label">
								<span className="ld-nav-tab-text">
									{label}
									<svg
										className="ld-nav-rays"
										viewBox="0 0 14 14"
										fill="none"
										stroke="currentColor"
										strokeWidth="2"
										strokeLinecap="round"
										aria-hidden="true"
									>
										<path d="M2 6 3 1.5M6 8l5-5M8 12l4.5-1" />
									</svg>
								</span>
								{href === active && (
									<span
										className="ld-nav-underline"
										aria-hidden="true"
									>
										<svg
											viewBox="0 0 48 7"
											preserveAspectRatio="none"
										>
											<path
												fill="currentColor"
												d="M1 1.5C14 4.3 32 3.8 46.4.6c1.4-.3 1.9 1.2.6 1.9C35 8 12 8.5.6 3.2c-1.1-.5-.8-2 .4-1.7Z"
											/>
										</svg>
									</span>
								)}
							</span>
						</a>
					))}
				</nav>
				<div className="ld-nav-actions">
					<GitHub />
					<ThemeButton />
					<button
						ref={toggle}
						type="button"
						className="ld-nav-menu-toggle"
						data-open={open ? "true" : undefined}
						onClick={() => setOpen(on => !on)}
						aria-label={open ? "Close menu" : "Open menu"}
						aria-expanded={open}
						aria-controls="nav-menu"
					>
						<span className="ld-nav-menu-icon" aria-hidden="true">
							<span className="ld-nav-menu-bar ld-nav-menu-bar-top" />
							<span className="ld-nav-menu-bar ld-nav-menu-bar-bottom" />
						</span>
					</button>
				</div>
			</div>
			<div
				id="nav-menu"
				className="ld-nav-mobile-panel"
				data-open={open ? "true" : undefined}
				inert={!open}
				onClick={() => setOpen(false)}
			>
				<nav className="ld-nav-mobile-links" aria-label="Menu">
					{[{ href: "/", label: "Home" }, ...LINKS].map(
						({ href, label }, i) => (
							<a
								key={href}
								href={href}
								{...inNewTab(href, home)}
								className="ld-nav-mobile-link"
								style={{ "--i": i } as CSSProperties}
								data-active={
									href === active ? "true" : undefined
								}
								aria-current={
									href === active ? "page" : undefined
								}
							>
								{href === active && (
									<span
										className="ld-nav-mobile-dot"
										aria-hidden="true"
									/>
								)}
								<span className="ld-nav-mobile-label">
									{label}
								</span>
							</a>
						),
					)}
				</nav>
			</div>
		</header>
	)
}
