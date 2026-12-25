import { expect, test } from "bun:test"
import { type Extra, hasTool, renderPersona, TOOL_NEEDS } from "./persona"

const persona = await Bun.file(
	new URL("../../agent-home/AGENTS.md", import.meta.url),
).text()
const render = (...extras: Extra[]) => renderPersona(persona, new Set(extras))

test("a bot without the extras isn't told about them, nor given their commands", () => {
	const plain = render()
	expect(plain).not.toMatch(
		/\bAzure DevOps\b|Microsoft 365|CodeCommit|`ado|`ms /,
	)
	expect(plain).not.toContain("## Your computer")
	expect(plain).not.toContain("laddu-artifact")
	expect(plain).not.toContain("<!--")
	// What everyone has is still there.
	for (const heading of ["## Memory", "## Skills", "## Scheduled tasks"])
		expect(plain).toContain(heading)
	for (const tool of Object.keys(TOOL_NEEDS))
		expect(hasTool(tool, new Set())).toBe(false)
	expect(hasTool("memory", new Set())).toBe(true)
})

test("each extra brings its own part back, and with all of them nothing is lost", () => {
	expect(render("microsoft")).toContain("## Microsoft 365")
	expect(render("codecommit")).toContain("## Coding tasks")
	expect(render("codecommit")).not.toContain("## Microsoft 365")
	expect(hasTool("code", new Set(["codecommit"]))).toBe(true)
	const all = render("microsoft", "codecommit", "desktop", "artifacts")
	for (const line of persona.split("\n"))
		if (!line.startsWith("<!--")) expect(all).toContain(line)
})

test("a mistake in the markers is an error, not missing instructions", () => {
	for (const text of [
		"<!-- if desktop -->\nx",
		"x\n<!-- end -->",
		"<!-- if desktop -->\n<!-- if microsoft -->\n<!-- end -->",
	])
		expect(() => renderPersona(text, new Set())).toThrow("persona")
})
