/**
 * Small commands in someone's container, without a `docker exec` (about 45 ms) for each: a helper
 * (runtime/inside/helper.py) stays open there while they're around and runs them, each as its own
 * process. The helper ends with the container, with this process, or when it hasn't been used for a
 * while; the next command starts another. Where it can't run, commands go through `docker exec` as before.
 *
 * Only for containers from ensureContainer(): that's what puts the network rules in place.
 */
import { dockerEnv } from "./docker"
import { keepWarm } from "./warm"

/** Where prepareDocker() puts runtime/inside for every container. */
export const CONTAINER_INSIDE = "/opt/laddu/runtime/inside"
/** Python with nothing of the person's own loaded into it. */
export const CONTAINER_PYTHON = [
	"/usr/bin/python3",
	"-I",
	"-S",
	"-X",
	"utf8",
] as const

/** A command in a container that failed; `stderr` is what it said. */
export class ContainerCommandError extends Error {
	constructor(
		command: string[],
		readonly exitCode: number,
		readonly stderr: string,
	) {
		super(
			`${command[0]!.split("/").at(-1)} failed (exit ${exitCode})${stderr.trim() ? `: ${stderr.trim().slice(-500)}` : ""}`,
		)
	}
}

export type Ran = { exitCode: number; stdout: Uint8Array; stderr: string }

/** The helper ended without answering. `began`: the command may have run. */
class HelperGone extends Error {
	constructor(readonly began: boolean) {
		super("The container's helper stopped")
	}
}

/** Commands take milliseconds; one that takes this long is stuck, or the whole helper is. */
const ANSWER_MS = 30_000
/** More than this on stdin isn't worth holding up the others for. */
const MAX_STDIN = 1024 * 1024
const HEAD = 16

class Helper {
	private proc: Bun.Subprocess<"pipe", "pipe", "ignore">
	private next = 1
	private waiting = new Map<
		number,
		{ resolve: (ran: Ran) => void; reject: (error: Error) => void }
	>()
	private ready = false
	private closed = false
	readonly ended: Promise<void>

	constructor(container: string) {
		this.proc = Bun.spawn(
			[
				"docker",
				"exec",
				"-i",
				container,
				...CONTAINER_PYTHON,
				`${CONTAINER_INSIDE}/helper.py`,
			],
			{
				env: dockerEnv(),
				stdin: "pipe",
				stdout: "pipe",
				stderr: "ignore",
			},
		)
		this.ended = this.read()
			.catch(() => {})
			.then(() => {
				this.closed = true
				this.proc.kill()
				for (const { reject } of this.waiting.values())
					reject(new HelperGone(this.ready))
				this.waiting.clear()
			})
	}

	get open() {
		return !this.closed
	}

	/** Whether it ever answered: if not, it can't run in this container. */
	get worked() {
		return this.ready
	}

	run(command: string[], stdin: Uint8Array): Promise<Ran> {
		const id = this.next++
		const { promise, resolve, reject } = Promise.withResolvers<Ran>()
		const expiry = setTimeout(() => {
			// The next command gets another helper; what else runs in this one can finish.
			this.close()
			this.waiting.delete(id)
			reject(new HelperGone(true))
		}, ANSWER_MS)
		this.waiting.set(id, { resolve, reject })
		const json = new TextEncoder().encode(JSON.stringify(command))
		const head = new DataView(new ArrayBuffer(12))
		head.setUint32(0, id)
		head.setUint32(4, json.length)
		head.setUint32(8, stdin.length)
		const { stdin: input } = this.proc
		input.write(head.buffer as ArrayBuffer)
		input.write(json)
		if (stdin.length) input.write(stdin)
		void Promise.resolve(input.flush()).catch(() => {})
		return promise.finally(() => clearTimeout(expiry))
	}

	/** No more commands: it finishes what's running and ends. */
	close() {
		if (this.closed) return
		this.closed = true
		void Promise.resolve(this.proc.stdin.end()).catch(() => {})
	}

	private async read() {
		let chunks: Uint8Array[] = []
		let have = 0
		let need = HEAD
		for await (const chunk of this.proc.stdout) {
			chunks.push(chunk)
			have += chunk.length
			while (have >= need) {
				const all = chunks.length === 1 ? chunks[0]! : join(chunks)
				chunks = [all]
				const head = new DataView(all.buffer, all.byteOffset, HEAD)
				const [out, err] = [head.getUint32(8), head.getUint32(12)]
				need = HEAD + out + err
				if (have < need) break
				const id = head.getUint32(0)
				this.ready = true
				this.waiting.get(id)?.resolve({
					exitCode: head.getInt32(4),
					stdout: all.slice(HEAD, HEAD + out),
					stderr: new TextDecoder().decode(
						all.subarray(HEAD + out, need),
					),
				})
				this.waiting.delete(id)
				chunks = [all.subarray(need)]
				have -= need
				need = HEAD
			}
		}
	}
}

function join(chunks: Uint8Array[]): Uint8Array {
	const all = new Uint8Array(chunks.reduce((sum, one) => sum + one.length, 0))
	let at = 0
	for (const chunk of chunks) {
		all.set(chunk, at)
		at += chunk.length
	}
	return all
}

const helpers = keepWarm<Helper>(helper => helper.close())
/** Containers whose helper never got to run, and until when that isn't tried again. */
const without = new Map<string, number>()
const RETRY_MS = 60_000

/** Their container's helper, started if there's none; null where it can't run. */
export function helperIn(container: string): Helper | null {
	const known = helpers.get(container)
	if (known?.open) return known
	if (Date.now() < (without.get(container) ?? 0)) return null
	const helper = new Helper(container)
	helpers.set(container, helper)
	void helper.ended.then(() => {
		helpers.drop(container, helper)
		if (helper.worked) without.delete(container)
		else without.set(container, Date.now() + RETRY_MS)
	})
	return helper
}

async function dockerExec(
	container: string,
	command: string[],
	stdin: Uint8Array,
): Promise<Ran> {
	const ran = await Bun.$`docker exec -i ${container} ${command} < ${stdin}`
		.quiet()
		.nothrow()
	return {
		exitCode: ran.exitCode,
		stdout: ran.stdout,
		stderr: ran.stderr.toString(),
	}
}

/**
 * Runs a command in the container and gives its exit code and output, whatever they are. `again` says
 * running it twice does no harm (it only reads, or ends up the same), so it's simply run again if the
 * helper stops part way. Otherwise that's an error, as it may have run.
 */
export async function runInside(
	container: string,
	command: string[],
	{ stdin, again = false }: { stdin?: Uint8Array; again?: boolean } = {},
): Promise<Ran> {
	const input = stdin ?? new Uint8Array()
	const helper = input.length <= MAX_STDIN ? helperIn(container) : null
	if (helper)
		try {
			return await helper.run(command, input)
		} catch (error) {
			if (!(error instanceof HelperGone)) throw error
			if (error.began && !again)
				throw new ContainerCommandError(command, 125, error.message)
		}
	return dockerExec(container, command, input)
}

/** What the command printed; throws ContainerCommandError if it failed. */
export async function outputInside(
	container: string,
	command: string[],
	options?: { stdin?: Uint8Array; again?: boolean },
): Promise<Uint8Array> {
	const { exitCode, stdout, stderr } = await runInside(
		container,
		command,
		options,
	)
	if (exitCode !== 0)
		throw new ContainerCommandError(command, exitCode, stderr)
	return stdout
}
