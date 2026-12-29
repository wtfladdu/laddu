import { afterEach, expect, spyOn, test } from "bun:test"
import { favicon } from "./favicon"
import { botPicture, findBotPicture } from "./bot-picture"

const spies: { mockRestore(): void }[] = []
afterEach(() => {
	for (const spy of spies.splice(0)) spy.mockRestore()
	findBotPicture(async () => undefined)
})
const slack = (answer: () => Response) =>
	spies.push(
		spyOn(globalThis, "fetch").mockImplementation((async () =>
			answer()) as unknown as typeof fetch),
	)
const isFallback = async () =>
	(await botPicture()).headers.get("content-type") === "image/webp"

test("shows the bot's picture from Slack, read once", async () => {
	let reads = 0
	slack(() => {
		reads++
		return new Response("face", {
			headers: { "content-type": "image/png" },
		})
	})
	findBotPicture(async () => "https://avatars.example/bot.png")
	for (let i = 0; i < 3; i++) {
		const shown = await botPicture()
		expect(shown.headers.get("content-type")).toBe("image/png")
		expect(await shown.text()).toBe("face")
	}
	expect(reads).toBe(1)
})

test("laddu's own stands in when Slack has none, fails, or sends something else", async () => {
	expect(await isFallback()).toBe(true)
	spies.push(spyOn(console, "warn").mockImplementation(() => {}))
	findBotPicture(async () => {
		throw new Error("slack is down")
	})
	expect(await isFallback()).toBe(true)
	slack(
		() =>
			new Response("<script>", {
				headers: { "content-type": "text/html" },
			}),
	)
	findBotPicture(async () => "https://avatars.example/bot.png")
	expect(await isFallback()).toBe(true)
})

test("the loading picture and browser icons share the sidebar picture", async () => {
	const source = Bun.file(
		new URL("../../assets/slack-app-icon.png", import.meta.url),
	)
	let reads = 0
	slack(() => {
		reads++
		return new Response(source)
	})
	findBotPicture(async () => "https://avatars.example/bot.png")
	const sidebar = await botPicture()
	expect(await (await botPicture("mascot")).bytes()).toEqual(
		await sidebar.bytes(),
	)
	for (const [path, size] of [
		["/favicon.png", 64],
		["/favicon.ico", 64],
		["/apple-touch-icon.png", 180],
	] as const) {
		const icon = (await favicon(path))!
		expect(icon.headers.get("content-type")).toBe("image/png")
		expect(
			await new Bun.Image(await icon.bytes()).metadata(),
		).toMatchObject({ width: size, height: size, format: "png" })
	}
	expect(reads).toBe(1)
})

test("the animated mascot and original browser icons remain available without a picture", async () => {
	findBotPicture(async () => undefined)
	expect(await (await botPicture("mascot")).text()).toContain(
		"@keyframes blink",
	)
	for (const path of [
		"/favicon.png",
		"/favicon.ico",
		"/apple-touch-icon.png",
	]) {
		expect(await (await favicon(path))!.bytes()).toEqual(
			await Bun.file(
				new URL("../../assets" + path, import.meta.url),
			).bytes(),
		)
	}
})
