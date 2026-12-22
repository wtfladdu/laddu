/** Remembers the choice. `Head.astro` applies it, here and before the first paint. */
function flip() {
	const root = document.documentElement
	const next = root.dataset.theme === "dark" ? "light" : "dark"
	// Every colour changes at once instead of each easing on its own clock.
	root.dataset.switching = ""
	try {
		localStorage.setItem("theme", next)
		window.dispatchEvent(new Event("themechange"))
	} catch {
		root.dataset.theme = next
	}
	requestAnimationFrame(() =>
		requestAnimationFrame(() => delete root.dataset.switching),
	)
}

export function ThemeSwitch() {
	return (
		<button
			type="button"
			className="icon-button"
			aria-label="Switch between light and dark"
			onClick={flip}
		>
			<svg
				className="ico theme-moon"
				viewBox="0 0 24 24"
				aria-hidden="true"
			>
				<path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5z" />
			</svg>
			<svg
				className="ico theme-sun"
				viewBox="0 0 24 24"
				aria-hidden="true"
			>
				<circle cx="12" cy="12" r="4" />
				<path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4" />
			</svg>
		</button>
	)
}
