export type Theme = "light" | "dark"

export const currentTheme = (): Theme =>
	document.documentElement.dataset.theme === "dark" ? "dark" : "light"

/** Remembers the choice. Head.astro applies it, here and before the first paint. */
export function setTheme(theme: Theme) {
	const root = document.documentElement
	// Every colour changes at once instead of each easing on its own clock.
	root.dataset.switching = ""
	try {
		localStorage.setItem("theme", theme)
	} catch {
		// Private window: it lasts until the page is left.
	}
	root.dataset.theme = theme
	window.dispatchEvent(new Event("themechange"))
	requestAnimationFrame(() =>
		requestAnimationFrame(() => delete root.dataset.switching),
	)
}

export const reducedMotion = () =>
	matchMedia("(prefers-reduced-motion: reduce)").matches
