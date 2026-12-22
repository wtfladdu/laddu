import { expect, test } from "bun:test"
import { runtimeTag } from "./runtime-image"

test("the two images have their own tags, valid for Docker and stable between runs", async () => {
	const [desktop, light] = [
		await runtimeTag("desktop"),
		await runtimeTag("light"),
	]
	expect(desktop).toMatch(/^\d+\.\d+\.\d+-[0-9a-f]{8}$/)
	expect(light).toBe(`${desktop}-light`)
	expect(await runtimeTag("desktop")).toBe(desktop)
})

test("the computer is only in the desktop image", async () => {
	const dockerfile = await Bun.file(
		new URL("../../docker/Dockerfile", import.meta.url),
	).text()
	const stage = (name: string) =>
		dockerfile
			.split(/^(?=FROM )/m)
			.find(part => part.split("\n")[0]!.endsWith(` AS ${name}`))!
	const commands = (text: string) => text.replace(/^#.*$/gm, "")
	for (const name of ["base", "light"])
		expect(commands(stage(name))).not.toMatch(/chromium|kasmvnc|xfce/i)
	expect(stage("light")).toStartWith("FROM base ")
	expect(commands(stage("desktop-base"))).toMatch(/chromium/)
	expect(stage("desktop")).toStartWith("FROM desktop-base ")
})

test("OpenCode's plugin package is OpenCode's version, so it never installs its own", async () => {
	const dockerfile = await Bun.file(
		new URL("../../docker/Dockerfile", import.meta.url),
	).text()
	// One version, set once, for the program and the package.
	expect(dockerfile.match(/^ARG OPENCODE=.+$/gm)).toHaveLength(1)
	expect(dockerfile).toContain("@opencode-ai/plugin@${OPENCODE}")
	expect(dockerfile).toContain("opencode-linux-${platform}-${OPENCODE}.tgz")
})
