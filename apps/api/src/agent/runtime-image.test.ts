import { expect, test } from "bun:test"
import {
	ALL_PROVIDERS,
	PROVIDER_MANIFEST,
	resolvedCodexSdkVersion,
} from "./providers"
import { runtimeTag } from "./runtime-image"

test("the two slim base images have their own tags, valid for Docker and stable between runs", async () => {
	const [desktop, light] = [
		await runtimeTag("desktop"),
		await runtimeTag("light"),
	]
	expect(desktop).toMatch(/^base-[0-9a-f]{8}$/)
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

test("Dockerfile does not bake agent providers or heavy specialist packages", async () => {
	const dockerfile = await Bun.file(
		new URL("../../docker/Dockerfile", import.meta.url),
	).text()
	const commands = dockerfile.replace(/^#.*$/gm, "")
	for (const removed of [
		"faster-whisper",
		"python3-matplotlib",
		"python3-pandas",
		"python3-numpy",
		"python3-openpyxl",
		"python3-docx",
		"python3-reportlab",
		"python3-pypdf",
		"python3-bs4",
		"python3-requests",
		"python3-yaml",
		"poppler-utils",
		"ghostscript",
		"imagemagick",
		"ffmpeg",
		"pandoc",
		"@anthropic-ai/claude-code",
		"opencode-linux",
		"antigravity-cli",
	])
		expect(commands).not.toContain(removed)
})

test("provider manifest pins all four providers with digests and matching SDK/plugin versions", async () => {
	const sdkVersion = await resolvedCodexSdkVersion()
	expect(PROVIDER_MANIFEST.codex.version).toBe(sdkVersion)
	expect(PROVIDER_MANIFEST.opencode.plugin.version).toBe(
		PROVIDER_MANIFEST.opencode.version,
	)
	for (const provider of ALL_PROVIDERS) {
		const spec = PROVIDER_MANIFEST[provider]
		for (const arch of ["amd64", "arm64"] as const) {
			const artifact = spec[arch]
			expect(artifact.url).toStartWith("https://")
			expect(
				Boolean(artifact.integrity?.startsWith("sha512-")) ||
					/^[0-9a-f]{64}$/.test(artifact.sha256 ?? ""),
			).toBe(true)
		}
	}
	expect(PROVIDER_MANIFEST.opencode.plugin.integrity).toStartWith("sha512-")
})
