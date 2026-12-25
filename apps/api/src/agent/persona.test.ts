import { expect, test } from "bun:test"
import { type Extra, renderPersona } from "./persona"

const persona = await Bun.file(
	new URL("../../agent-home/AGENTS.md", import.meta.url),
).text()
const render = (...extras: Extra[]) => renderPersona(persona, new Set(extras))

test("a bot without the extras isn't told about them, nor about any product a plugin is for", () => {
	const plain = render()
	expect(plain).not.toMatch(
		/\bAzure DevOps\b|Microsoft 365|CodeCommit|KDE|`ado|`ms /,
	)
	expect(plain).not.toContain("## Your computer")
	expect(plain).not.toContain("<!--")
	// What everyone has is still there.
	for (const heading of ["## Memory", "## Skills", "## Scheduled tasks"])
		expect(plain).toContain(heading)
})

test("each extra brings its own part back, and with all of them nothing is lost", () => {
	const all = render("desktop")
	expect(all).toContain("## Your computer")
	for (const line of persona.split("\n"))
		if (!line.startsWith("<!--")) expect(all).toContain(line)
})

test("a mistake in the markers is an error, not missing instructions", () => {
	for (const text of [
		"<!-- if desktop -->\nx",
		"x\n<!-- end -->",
		"<!-- if desktop -->\n<!-- if desktop -->\n<!-- end -->",
	])
		expect(() => renderPersona(text, new Set())).toThrow("persona")
})
