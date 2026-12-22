export async function copyText(text: string): Promise<boolean> {
	try {
		await navigator.clipboard.writeText(text)
		return true
	} catch {
		// No clipboard access, on http for one: copy a selection instead.
	}
	const area = document.createElement("textarea")
	area.value = text
	area.style.position = "fixed"
	area.style.opacity = "0"
	document.body.append(area)
	area.select()
	const copied = document.execCommand("copy")
	area.remove()
	return copied
}
