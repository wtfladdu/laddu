import { afterEach, expect, mock, setSystemTime, test } from "bun:test"
import type { App } from "@slack/bolt"
import { channelsFor, forgetChannels } from "./my-channels"

const me = { teamId: "T1", userId: "U1" }
let names = ["sales"]
let failing = false
const conversations = mock(
	async ({ user, cursor }: { user: string; cursor?: string }) => {
		if (failing) throw new Error("ratelimited")
		const now = names.map(name => ({ id: `C_${name}`, name }))
		return cursor
			? { channels: now.slice(1) }
			: {
					channels: now.slice(0, 1),
					response_metadata: {
						next_cursor: now.length > 1 ? `more-${user}` : "",
					},
				}
	},
)
const client = { users: { conversations } } as unknown as App["client"]
const shown = async (person = me) =>
	(await channelsFor(client, person)).map(({ name }) => name)
const later = (minutes: number) =>
	setSystemTime(new Date(Date.now() + minutes * 60_000))

afterEach(() => {
	setSystemTime()
	forgetChannels()
	conversations.mockClear()
	names = ["sales"]
	failing = false
})

test("opening the app again shows the last list at once, and asks Slack at most once a minute", async () => {
	names = ["sales", "design"]
	expect(await Promise.all([shown(), shown()])).toEqual([
		["design", "sales"],
		["design", "sales"],
	])
	// Both pages of it, once.
	expect(conversations).toHaveBeenCalledTimes(2)
	names = ["ops"]
	later(2)
	expect(await shown()).toEqual(["design", "sales"])
	await Bun.sleep(1)
	expect(await shown()).toEqual(["ops"])
	expect(conversations).toHaveBeenCalledTimes(3)
	names = ["later"]
	later(90)
	expect(await shown()).toEqual(["later"])
})

test("joining or leaving a channel shows at once, only to whom it concerns", async () => {
	const other = { teamId: "T1", userId: "U2" }
	await Promise.all([shown(), shown(other)])
	names = ["sales", "new"]
	forgetChannels(me)
	expect(await shown()).toEqual(["new", "sales"])
	expect(await shown(other)).toEqual(["sales"])
	forgetChannels()
	expect(await shown(other)).toEqual(["new", "sales"])
})

test("an answer from before they left a channel isn't kept", async () => {
	await shown()
	later(2)
	// Asked again while they're in it…
	await shown()
	names = []
	// …and they leave before Slack has answered.
	forgetChannels(me)
	await Bun.sleep(1)
	expect(await shown()).toEqual([])
})

test("while Slack can't say, the last list stands; without one it's an error, and asked again", async () => {
	failing = true
	expect(shown()).rejects.toThrow("ratelimited")
	await Bun.sleep(1)
	failing = false
	expect(await shown()).toEqual(["sales"])
	failing = true
	later(2)
	expect(await shown()).toEqual(["sales"])
	await Bun.sleep(1)
	failing = false
	names = ["back"]
	expect(await shown()).toEqual(["sales"])
	await Bun.sleep(1)
	expect(await shown()).toEqual(["back"])
})
