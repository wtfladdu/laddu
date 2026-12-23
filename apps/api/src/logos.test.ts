import { afterEach, beforeEach, expect, test } from "bun:test"
import { paths } from "./config"
import {
	logoFinder,
	logoPicture,
	moveLogo,
	saveLogoPicture,
	setLogo,
} from "./logos"

const person = { teamId: "TLOGO1111", userId: "ULOGO1111" }
const named = (name: string) => ({ kind: "key" as const, person, name })
const png = (text: string) =>
	new Uint8Array([
		0x89,
		0x50,
		0x4e,
		0x47,
		0x0d,
		0x0a,
		0x1a,
		0x0a,
		...new TextEncoder().encode(text),
	]).toBase64()
const originalDir = paths.dataDir
beforeEach(async () => {
	paths.dataDir = (await Bun.$`mktemp -d`.text()).trim()
})
afterEach(async () => {
	await Bun.$`rm -rf ${paths.dataDir}`.quiet()
	paths.dataDir = originalDir
})
const status = async (picture: string) => (await logoPicture(picture)).status

test("a picture stays until nothing uses it, and follows a rename", async () => {
	const picture = (await saveLogoPicture(png("one")))!
	await setLogo(named("A"), { picture })
	await setLogo(named("B"), { picture })
	await moveLogo(named("A"), named("C"))
	const find = await logoFinder()
	expect(find(named("A"))).toEqual({})
	expect(find(named("C"))).toEqual({ picture })
	await setLogo(named("B"), { picture: null })
	expect(await status(picture)).toBe(200)
	await setLogo(named("C"), { picture: null })
	expect(await status(picture)).toBe(404)
	expect(await Bun.file(`${paths.dataDir}/logos.json`).json()).toEqual({})
})

test("a picture that moves is kept whole", async () => {
	const bytes = new TextEncoder().encode("GIF89a and its frames")
	const picture = (await saveLogoPicture(bytes.toBase64()))!
	expect(picture).toEndWith(".gif")
	const served = await logoPicture(picture)
	expect(served.headers.get("content-type")).toBe("image/gif")
	expect(await served.bytes()).toEqual(bytes)
})

test("only pictures that aren't huge are kept, and only pictures are served", async () => {
	expect(await saveLogoPicture(btoa("<svg onload=alert(1)>"))).toBeNull()
	expect(await saveLogoPicture("not base64!")).toBeNull()
	expect(await saveLogoPicture(png("x".repeat(5_300_000)))).toBeNull()
	for (const name of ["../logos.json", "logos.json", ""])
		expect(await status(name)).toBe(404)
})
