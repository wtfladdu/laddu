/**
 * Starts agents (Codex, Claude Code, Antigravity, OpenCode) in people's containers. The program that
 * sets one up and becomes it (runtime/inside/launch.py) is started ahead for people who are around and
 * waits there, so a turn doesn't wait for the container to start a process, which takes longer than the
 * agent itself.
 *
 * What a turn may use (who it's for, its audience, the keys of its channel) is only handed over when
 * it starts: one that's waiting knows nothing about any turn.
 */
import type { AgentId } from "./agents"
import { type ContainerProcess, execIn } from "./exec"
import { CONTAINER_INSIDE, CONTAINER_PYTHON } from "./inside"
import { activeProviderContainerDir } from "./providers"
import { keepWarm, warmLimit } from "./warm"

/** What waits in someone's container for their next turns. */
type Spares = {
	ready: ContainerProcess[]
	/** Of theirs, running now. */
	running: number
	/** How many should be ready: one, or more for someone who has several turns at once. */
	wanted: number
	/** When there last was none left. */
	missed: number
}
/** One person's, at most. */
const MOST = 4
/** Someone who hasn't needed more than one for this long is back to one. */
const CALM_MS = 10 * 60_000
/** Everyone's together. */
const everyone = new Set<ContainerProcess>()

// Its input closed, it ends by itself.
const close = (proc: ContainerProcess) => {
	everyone.delete(proc)
	void Promise.resolve(proc.stdin.end()).catch(() => {})
}
const spares = keepWarm<Spares>(({ ready }) => ready.splice(0).forEach(close))

const launcher = (container: string) =>
	execIn(container, [...CONTAINER_PYTHON, `${CONTAINER_INSIDE}/launch.py`])

function sparesIn(container: string): Spares {
	const known = spares.get(container)
	if (known) return known
	const none: Spares = { ready: [], running: 0, wanted: 1, missed: 0 }
	spares.set(container, none)
	return none
}

/** Has what they need ready in this container (one from ensureContainer()) for their next turns. */
export function readyAgent(container: string) {
	const mine = sparesIn(container)
	if (Date.now() - mine.missed > CALM_MS) mine.wanted = 1
	mine.ready.splice(mine.wanted).forEach(close)
	while (
		mine.ready.length < mine.wanted &&
		// Everyone gets one; more than that only while others leave room.
		(!mine.ready.length || everyone.size < warmLimit())
	) {
		const proc = launcher(container)
		mine.ready.push(proc)
		everyone.add(proc)
		void proc.exited.then(() => {
			everyone.delete(proc)
			const at = mine.ready.indexOf(proc)
			if (at >= 0) mine.ready.splice(at, 1)
		})
	}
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
 * Killing what this returns only lets go of it on this machine.
 */
export function startAgent(
	container: string,
	agent: AgentId,
	args: string[],
	env: Record<string, string>,
): ContainerProcess {
	const mine = sparesIn(container)
	const ready = mine.ready.shift()
	if (ready) everyone.delete(ready)
	else {
		mine.missed = Date.now()
		mine.wanted = Math.max(mine.wanted, Math.min(mine.running + 1, MOST))
	}
	const proc = ready ?? launcher(container)
	mine.running++
	const providerDir = activeProviderContainerDir(agent)
	const turnEnv =
		providerDir && !env.LADDU_PROVIDER_DIR
			? { ...env, LADDU_PROVIDER_DIR: providerDir }
			: env
	proc.stdin.write(launchMessage(agent, args, turnEnv))
	void Promise.resolve(proc.stdin.flush()).catch(() => {})
	// The next ones: once this has had time to start, so they don't slow it down.
	const next = setTimeout(() => readyAgent(container), 2000)
	next.unref()
	void proc.exited.then(code => {
		mine.running--
		// Not after a failed start: the container may be gone.
		if (code !== 0 && !proc.killed) return clearTimeout(next)
		// Others of theirs may still be starting.
		if (mine.running) return
		clearTimeout(next)
		readyAgent(container)
	})
	return proc
}
