import { afterEach, expect, spyOn, test } from "bun:test"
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
