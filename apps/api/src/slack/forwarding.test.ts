import { beforeEach, expect, mock, test } from "bun:test"
import type { App } from "@slack/bolt"
import { interactionForwarding } from "../config"
import { registerForwarding } from "./forwarding"

type Handler = (args: Record<string, unknown>) => Promise<void>
const actions: [RegExp, Handler][] = []
const views: [RegExp, Handler][] = []
const app = {
	action: (id: RegExp, handler: Handler) => actions.push([id, handler]),
	view: (id: RegExp, handler: Handler) => views.push([id, handler]),
} as unknown as App
const send = mock(async (_url: string, _init: RequestInit) => new Response())
registerForwarding(
	app,
	{
		routes: [{ prefix: "crm.", url: "http://127.0.0.1:9000/slack" }],
		secret: "shh",
	},
	send,
)
beforeEach(() => {
	send.mockReset()
	send.mockImplementation(async () => new Response())
})

test("matches only ids that start with the prefix", () => {
	const [pattern] = actions[0]!
	expect(pattern.test("crm.rate")).toBe(true)
	expect(pattern.test("crmXrate")).toBe(false)
	expect(pattern.test("laddu_crm.rate")).toBe(false)
})

test("forwards a click signed the way Slack signs requests", async () => {
	const ack = mock(async () => {})
	const body = { type: "block_actions", trigger_id: "t & 1" }
	await actions[0]![1]({ ack, body })
	const [url, init] = send.mock.calls[0]!
	const sent = String(init.body)
	const headers = new Headers(init.headers)
	expect(url).toBe("http://127.0.0.1:9000/slack")
	expect(JSON.parse(new URLSearchParams(sent).get("payload")!)).toEqual(body)
	expect(headers.get("x-slack-signature")).toBe(
		`v0=${new Bun.CryptoHasher("sha256", "shh")
			.update(`v0:${headers.get("x-slack-request-timestamp")}:${sent}`)
			.digest("hex")}`,
	)
	expect(ack).toHaveBeenCalledTimes(1)
})

test("passes a form's answer back to Slack", async () => {
	const ack = mock(async (_answer?: unknown) => {})
	const answer = { response_action: "errors", errors: { why: "Too long" } }
	send.mockImplementation(async () => Response.json(answer))
	await views[0]![1]({ ack, body: { type: "view_submission" } })
	expect(ack).toHaveBeenCalledWith(answer)
})

test("leaves it unacknowledged when the service fails, so Slack says so", async () => {
	const ack = mock(async () => {})
	send.mockImplementation(async () => new Response("no", { status: 500 }))
	await actions[0]![1]({ ack, body: {} })
	await views[0]![1]({ ack, body: {} })
	send.mockImplementation(async () => new Response("not json"))
	await views[0]![1]({ ack, body: {} })
	expect(ack).not.toHaveBeenCalled()
})

test("reads routes from the environment and refuses half a setup", () => {
	expect(interactionForwarding("", "")).toBeNull()
	expect(
		interactionForwarding("a_=http://x/1?k=v, b_=https://y/2", "shh"),
	).toEqual({
		routes: [
			{ prefix: "a_", url: "http://x/1?k=v" },
			{ prefix: "b_", url: "https://y/2" },
		],
		secret: "shh",
	})
	expect(() => interactionForwarding("a_=http://x", "")).toThrow("SECRET")
	expect(() => interactionForwarding("=http://x", "shh")).toThrow("prefix")
	expect(() => interactionForwarding("a_=nope", "shh")).toThrow("prefix")
})
