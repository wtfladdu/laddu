/**
 * Starts agents (Codex, Claude Code, Antigravity, OpenCode) in people's containers. The program that
 * sets one up and becomes it (runtime/inside/launch.py) is started ahead for people who are around and
 * waits there, so a turn doesn't wait for `docker exec`, which takes longer than the agent itself.
 *
 * What a turn may use (who it's for, its audience, the keys of its channel) is only handed over when
 * it starts: one that's waiting knows nothing about any turn.
 */
import type { AgentId } from "./agents"
import { dockerEnv } from "./docker"
import { CONTAINER_INSIDE, CONTAINER_PYTHON } from "./inside"
import { keepWarm } from "./warm"

export type AgentProcess = Bun.Subprocess<"pipe", "pipe", "pipe">

const waiting = keepWarm<AgentProcess>(proc => {
	// Its input closed, it ends by itself.
	void Promise.resolve(proc.stdin.end()).catch(() => {})
})

const launcher = (container: string): AgentProcess =>
	Bun.spawn(
		[
			"docker",
			"exec",
			"-i",
			container,
			...CONTAINER_PYTHON,
			`${CONTAINER_INSIDE}/launch.py`,
		],
		{
			env: dockerEnv(),
			stdin: "pipe",
			stdout: "pipe",
			stderr: "pipe",
		},
	)

/** Has one ready in this container (one from ensureContainer()) for their next turn. */
export function readyAgent(container: string) {
	if (waiting.get(container)) return
	const proc = launcher(container)
	waiting.set(container, proc)
	void proc.exited.then(() => waiting.drop(container, proc))
}

/** What launch.py reads: which agent, its arguments, and the environment of this run. */
export function launchMessage(
	agent: AgentId,
	args: string[],
	env: Record<string, string>,
): Uint8Array {
	const json = new TextEncoder().encode(JSON.stringify({ agent, args, env }))
	const message = new Uint8Array(4 + json.length)
	new DataView(message.buffer).setUint32(0, json.length)
	message.set(json, 4)
	return message
}

/**
 * Runs an agent in this container (one from ensureContainer()), with its own stdin, stdout and stderr.
 * `env` is all it gets besides the container's own; LADDU_TURN names the process, for stopRun().
 * Killing what this returns only ends `docker exec` on this machine.
 */
export function startAgent(
	container: string,
	agent: AgentId,
	args: string[],
	env: Record<string, string>,
): AgentProcess {
	const ready = waiting.drop(container)
	const proc =
		ready && ready.exitCode === null && !ready.killed
			? ready
			: launcher(container)
	proc.stdin.write(launchMessage(agent, args, env))
	void Promise.resolve(proc.stdin.flush()).catch(() => {})
	// The next one: once this has had time to start, so it doesn't slow it down.
	const next = setTimeout(again, 2000)
	next.unref()
	function again() {
		clearTimeout(next)
		if (!done) readyAgent(container)
		done = true
	}
	let done = false
	void proc.exited.then(code => {
		// Not after a failed start: the container may be gone.
		if (code === 0 || proc.killed) again()
		else clearTimeout(next)
	})
	return proc
}
