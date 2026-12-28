/** Whole Claude turns against a stand-in for `claude` that sends what 2.1.318 was seen to send. */
import { afterEach, expect, mock, spyOn, test } from "bun:test"
import type { BotConfig } from "../config"
import { runClaudeTurn } from "./claude"
import * as containers from "./containers"
import * as launch from "./launch"
import type { Step } from "./steps"
import * as tools from "./tools"

const spies: { mockRestore: () => void }[] = []
afterEach(() => {
	for (const spy of spies.splice(0)) spy.mockRestore()
})

const running = (...runs: string[]) => ({
	type: "system",
	subtype: "background_tasks_changed",
	tasks: runs.map(run => ({
		task_id: `task-${run}`,
		run_id: run,
		task_type: run.startsWith("shell") ? "local_bash" : "local_agent",
	})),
})
const result = (text: string, runId?: string) => ({
	type: "result",
	subtype: "success",
	is_error: false,
	result: text,
	queued_turn_count: 0,
	...(runId
		? { origin: { kind: "task-notification", runId } }
		: { answersPrompt: true }),
})

/**
 * Runs a turn. `before` is sent once the prompt arrives, `after` only once the turn closes
 * Claude Code's input; the input closing before `before` is through ends it, as it does for real.
 */
async function turn(before: object[], after: object[] = []) {
	let output!: ReadableStreamDefaultController<Uint8Array>
	let closed = false
	let open = true
	const send = (event: object, uuid?: string) => {
		const { answersPrompt, ...rest } = event as { answersPrompt?: true }
		output.enqueue(
			new TextEncoder().encode(
				`${JSON.stringify({ session_id: "session", ...rest, ...(answersPrompt ? { user_message_uuids: [uuid] } : {}) })}\n`,
			),
		)
	}
	const exit = () => {
		// The turn stops reading at its answer, which closes this too.
		if (open)
			try {
				output.close()
			} catch {}
		open = false
	}
	const process = {
		stdin: {
			write: (line: string) => {
				const { uuid } = JSON.parse(line) as { uuid: string }
				void (async () => {
					for (const event of before) {
						await Bun.sleep(2)
						if (closed || !open) return
						send(event, uuid)
					}
				})()
			},
			flush: async () => {},
			end: () => {
				if (closed) return
				closed = true
				for (const event of after) send(event)
				exit()
			},
		},
		stdout: new ReadableStream<Uint8Array>({
			start: controller => {
				output = controller
			},
		}),
		stderr: new ReadableStream<Uint8Array>({ start: c => c.close() }),
		exited: Promise.resolve(0),
		kill: exit,
	}
	spies.push(
		spyOn(containers, "ensureContainer").mockResolvedValue("container"),
		spyOn(containers, "makeDirInContainer").mockResolvedValue(undefined),
		spyOn(containers, "listContainerDir").mockResolvedValue([]),
		spyOn(containers, "stopRun").mockResolvedValue(undefined),
		spyOn(tools, "runTool").mockResolvedValue(""),
		spyOn(launch, "startAgent").mockImplementation(
			mock(() => process) as never,
		),
	)
	const steps: Step[] = []
	const { text } = await runClaudeTurn({
		config: {} as BotConfig,
		user: { teamId: "T", userId: "U" },
		input: "Research these companies",
		onStep: step => steps.push(step),
	})
	return { text, steps: steps.map(step => `${step.status}: ${step.title}`) }
}

test("a turn lasts until its helpers are done and their results are in the answer", async () => {
	const { text, steps } = await turn([
		running("a"),
		running("a", "b"),
		result("Both are still running."),
		running("b"),
		result("A is done, B is still running.", "a"),
		running(),
		result("A and B.", "b"),
	])
	expect(text).toBe("A and B.")
	expect(steps).toEqual([
		"in_progress: Waiting for 2 helpers to finish",
		"in_progress: Waiting for 1 helper to finish",
		"in_progress: Waiting for 1 helper to finish",
		"complete: Waited for helpers to finish",
	])
})

test("a helper that finishes as the turn ends still gets its answer in", async () => {
	const { text } = await turn(
		[running("a"), running(), result("Waiting for A.")],
		[result("A's findings.", "a")],
	)
	expect(text).toBe("A's findings.")
})

test("a helper whose result was already read doesn't hold up the answer", async () => {
	const { text } = await turn([
		running("a"),
		running(),
		result("A's findings."),
	])
	expect(text).toBe("A's findings.")
})

test("a background command doesn't hold the turn open", async () => {
	const { text } = await turn([
		running("shell"),
		result("The site is up."),
		result("Never reached.", "shell"),
	])
	expect(text).toBe("The site is up.")
})

test("an empty Claude result has a deterministic user-facing fallback", async () => {
	const { text, steps } = await turn([result("")])
	expect(text).toBe("_(Claude Code finished without a reply.)_")
	expect(steps).toEqual([])
})

test("Claude auth and usage fixtures become typed failures", async () => {
	await expect(
		turn([
			{ type: "assistant", error: "authentication_failed" },
			{
				...result("Authentication failed"),
				is_error: true,
			},
		]),
	).rejects.toThrow("Not signed in to Claude")

	await expect(
		turn([
			{ type: "assistant", error: "rate_limit" },
			{
				...result("Try again in 10 minutes."),
				is_error: true,
			},
		]),
	).rejects.toThrow("Try again in 10 minutes.")
})
