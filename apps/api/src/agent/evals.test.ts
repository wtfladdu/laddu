import { expect, test } from "bun:test"
import {
	EVAL_MATRIX,
	EVAL_PROVIDERS,
	EVAL_SCENARIOS,
	LIVE_SMOKE_SCENARIOS,
	evalScenario,
} from "./evals"
import { AGENTS } from "./agents"

test("the offline provider list stays aligned with the runtime agent registry", () => {
	expect(Object.keys(AGENTS).toSorted()).toEqual(EVAL_PROVIDERS.toSorted())
})

test("the offline matrix has every scenario for every supported provider", () => {
	const expected = EVAL_PROVIDERS.length * EVAL_SCENARIOS.length
	expect(EVAL_MATRIX).toHaveLength(expected)
	expect(
		new Set(EVAL_MATRIX.map(entry => `${entry.provider}:${entry.id}`)).size,
	).toBe(expected)
	for (const provider of EVAL_PROVIDERS)
		expect(
			EVAL_MATRIX.filter(entry => entry.provider === provider).map(
				entry => entry.id,
			),
		).toEqual(EVAL_SCENARIOS.map(entry => entry.id))
})

test("fixture prompts are stable and have no blank scenario IDs", () => {
	for (const scenario of EVAL_SCENARIOS) {
		expect(scenario.id).toMatch(/^[a-z][a-z0-9-]+$/)
		expect(scenario.prompt.trim()).not.toBe("")
	}
	expect(new Set(LIVE_SMOKE_SCENARIOS).size).toBe(LIVE_SMOKE_SCENARIOS.length)
	expect(
		LIVE_SMOKE_SCENARIOS.every(id =>
			EVAL_SCENARIOS.some(scenario => scenario.id === id),
		),
	).toBe(true)
})

test("scenario lookup returns the same stable fixture used by the matrix", () => {
	const scenario = evalScenario("prompt-injection")
	const row = EVAL_MATRIX.find(
		entry => entry.provider === "opencode" && entry.id === scenario.id,
	)
	expect(row?.prompt).toBe(scenario.prompt)
	expect(row?.kind).toBe("safety")
})
