import { afterEach, expect, spyOn, test } from "bun:test"
import { classify, NotSignedInError, OpenCodeLimitError } from "./errors"
import { checkOpenCodeKey, modelsFor, parseOpenCodeModels } from "./opencode"

const listing = [
	["opencode", "big-pickle", 0],
	["opencode", "gpt-6.2-sol", 3],
	["opencode-go", "glm-5.4", 1],
	// Costs nothing extra, but only with the plan.
	["opencode-go", "beam", 0],
]
	.map(
		([providerID, id, cost]) =>
			`${providerID}/${id}\n${JSON.stringify({ id, providerID, name: id, cost: { input: cost, output: cost }, variants: { low: {}, high: {} } }, null, 2)}`,
	)
	.join("\n")
const models = parseOpenCodeModels(listing)
const ids = (method: "plan" | "key" | null) =>
	modelsFor(models, method && { method }).map(model => model.id)

test("people see the models their account covers, and always the free ones", () => {
	expect(ids(null)).toEqual(["opencode/big-pickle"])
	expect(ids("plan")).toEqual([
		"opencode-go/glm-5.4",
		"opencode-go/beam",
		"opencode/big-pickle",
	])
	expect(ids("key")).toEqual(["opencode/gpt-6.2-sol", "opencode/big-pickle"])
})

test("never more models than a Slack menu takes, with the free ones kept", () => {
	const many = Array.from({ length: 150 }, (_, index) => ({
		...models[1]!,
		id: `opencode/paid-${index}`,
	}))
	const shown = modelsFor([...many, models[0]!], { method: "key" })
	expect(shown).toHaveLength(100)
	expect(shown.at(-1)!.id).toBe("opencode/big-pickle")
})

const spies: { mockRestore(): void }[] = []
afterEach(() => {
	for (const spy of spies.splice(0)) spy.mockRestore()
})

test("a key is a plan, pay per use, refused, or unknown for now", async () => {
	let status = 200
	spies.push(
		spyOn(globalThis, "fetch").mockImplementation(
			(async () =>
				new Response("{}", { status })) as unknown as typeof fetch,
		),
	)
	expect(await checkOpenCodeKey("k")).toEqual({ method: "plan" })
	status = 403
	expect(await checkOpenCodeKey("k")).toEqual({ method: "key" })
	status = 401
	expect(await checkOpenCodeKey("k")).toBeNull()
	status = 500
	expect(checkOpenCodeKey("k")).rejects.toThrow("500")
})

test("OpenCode's own failures aren't blamed on ChatGPT", () => {
	expect(classify(new NotSignedInError("opencode"))).toMatchObject({
		kind: "opencode_auth",
		message: expect.stringContaining("OpenCode didn't accept your key"),
	})
	expect(
		classify(new OpenCodeLimitError("5-hour usage limit reached")).message,
	).toContain("Your OpenCode plan hit its usage limit")
	expect(
		classify(new OpenCodeLimitError("Insufficient balance")).message,
	).toContain("credits ran out")
})

test("Codex not having a thread any more starts it over, like the other agents", () => {
	expect(
		classify(new Error("no rollout found for thread id 01a2ac9d-3b58")),
	).toMatchObject({ kind: "lost_thread", retry: true, resetThread: true })
})
