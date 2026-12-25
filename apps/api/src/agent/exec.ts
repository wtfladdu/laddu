/**
 * Programs that stay open in a container: an agent, the helper (inside.ts), a log being followed.
 *
 * `docker exec -i` would do, but the `docker` command then stays open on this machine with each of them,
 * at about 20 MB every time. All it does is pass bytes on, so this asks the engine itself, over its socket:
 * the program's input and outputs are one connection, and nothing else runs here. Where the engine can't be
 * asked, it's the command after all.
 */
import { ask, dockerEnv, engineSocket, runningContainer } from "./docker"

type Bytes = Uint8Array<ArrayBuffer>

/** What both ways give: the parts of Bun.Subprocess that are used. */
export type ContainerProcess = {
	readonly stdin: {
		write(data: string | Uint8Array): unknown
		flush(): unknown
		end(): unknown
	}
	readonly stdout: ReadableStream<Bytes>
	/** Nothing to read if it was started without. */
	readonly stderr: ReadableStream<Bytes>
	readonly exited: Promise<number>
	readonly exitCode: number | null
	readonly killed: boolean
	/** Lets go of the program; it only ends by itself (its input is closed) or with stopRun(). */
	kill(): void
}

/**
 * Containers the engine behind the socket has, by name. By ID from there on: the `docker` command may be
 * set up for another engine, with another container by that name and no network rules in it.
 */
const known = new Map<string, string>()

/** Finds out whether programs in this container can be started over the socket (ensureContainer()). */
export async function reachContainer(name: string, id: string) {
	if ((await runningContainer(id))?.name === name) known.set(name, id)
	else known.delete(name)
}

/** Starts a program in a container (one from ensureContainer()), as its own user in its own folder. */
export function execIn(
	container: string,
	command: string[],
	{ stderr = true }: { stderr?: boolean } = {},
): ContainerProcess {
	const id = known.get(container)
	const unix = engineSocket()
	if (id && unix) return new EngineProcess(unix, id, command, stderr)
	const proc = Bun.spawn(["docker", "exec", "-i", container, ...command], {
		env: dockerEnv(),
		stdin: "pipe",
		stdout: "pipe",
		stderr: stderr ? "pipe" : "ignore",
	})
	return proc as ContainerProcess
}

/** As the `docker` command says that it, not the program, failed. */
const ENGINE_FAILED = 125
/** Each piece of output comes after 8 bytes: which output it is, 3 empty ones, and its length. */
const FRAME = 8
const STDERR = 2

/** An engine with a lot to do is still quicker than giving up and starting over. */
const ENGINE_MS = 30_000

const encoder = new TextEncoder()

class EngineProcess implements ContainerProcess {
	readonly stdin = {
		write: (data: string | Uint8Array) => this.write(data),
		flush: () => this.flushed(),
		end: () => {
			this.ending = true
			this.send()
			return this.flushed()
		},
	}
	readonly stdout: ReadableStream<Bytes>
	readonly stderr: ReadableStream<Bytes>
	readonly exited: Promise<number>
	exitCode: number | null = null
	killed = false

	private out: Output
	private err: Output
	private finish: (code: number) => void
	private socket: Bun.Socket | null = null
	/** The engine passes on what's written to the socket from now on. */
	private attached = false
	/** Written, but not taken by the socket yet (or there's none yet). */
	private queue: Uint8Array[] = []
	private ending = false
	private inputClosed = false
	private flushing: (() => void)[] = []

	constructor(
		private unix: string,
		container: string,
		command: string[],
		stderr: boolean,
	) {
		this.out = new Output()
		this.err = new Output()
		this.stdout = this.out.stream
		this.stderr = this.err.stream
		const { promise, resolve } = Promise.withResolvers<number>()
		this.exited = promise
		this.finish = code => {
			if (this.exitCode !== null) return
			this.exitCode = code
			this.queue = []
			this.settleFlushes()
			this.out.close()
			this.err.close()
			resolve(code)
		}
		this.run(container, command, stderr).then(this.finish, error => {
			this.err.add(encoder.encode(`Docker's engine: ${error.message}\n`))
			this.finish(ENGINE_FAILED)
		})
	}

	kill() {
		if (this.exitCode !== null) return
		this.killed = true
		this.socket?.terminate()
		// As for a command that's told to stop.
		this.finish(143)
	}

	private async run(
		container: string,
		command: string[],
		stderr: boolean,
	): Promise<number> {
		const created = await ask(
			`/containers/${encodeURIComponent(container)}/exec`,
			{
				method: "POST",
				body: {
					AttachStdin: true,
					AttachStdout: true,
					AttachStderr: stderr,
					Cmd: command,
				},
				wait: ENGINE_MS,
			},
		)
		const answer = (await created?.json().catch(() => null)) as {
			Id?: string
			message?: string
		} | null
		if (!created?.ok || !answer?.Id)
			throw new Error(answer?.message ?? "no answer")
		if (this.killed) return 143
		await this.attach(answer.Id)
		return this.killed ? 143 : this.result(answer.Id)
	}

	/** Starts it, and passes its input and outputs on until it closes them. */
	private async attach(exec: string) {
		const { promise, resolve, reject } = Promise.withResolvers<void>()
		const body = JSON.stringify({ Detach: false, Tty: false })
		const request = encoder.encode(
			`POST /exec/${exec}/start HTTP/1.1\r\nHost: docker\r\nConnection: Upgrade\r\nUpgrade: tcp\r\nContent-Type: application/json\r\nContent-Length: ${body.length}\r\n\r\n${body}`,
		)
		const frames = new Frames((kind, data) =>
			(kind === STDERR ? this.err : this.out).add(data),
		)
		let head: Bytes | null = new Uint8Array()
		const ended = () =>
			head ? reject(new Error("it closed the connection")) : resolve()
		const socket = await Bun.connect({
			unix: this.unix,
			// Its input can be closed while it still has things to say.
			allowHalfOpen: true,
			socket: {
				data: (_, received) => {
					// A copy: what's passed on is read later.
					let data = new Uint8Array(received)
					if (head) {
						data = joinBytes([head, data])
						const at = endOfHead(data)
						if (at < 0) return void (head = data)
						const status = new TextDecoder().decode(
							data.subarray(0, at),
						)
						if (!/^HTTP\/1\.1 101 /.test(status))
							return reject(
								new Error(status.split("\r\n")[0] || "refused"),
							)
						head = null
						data = data.subarray(at)
						this.attached = true
						this.send()
					}
					frames.add(data)
				},
				drain: () => this.send(),
				end: ended,
				close: ended,
				error: (_, error) => reject(error),
			},
		})
		this.socket = socket
		try {
			if (this.killed) return
			// Small enough for any socket's buffer.
			socket.write(request)
			await promise
		} finally {
			this.attached = false
			socket.terminate()
		}
	}

	/** Its exit code. The outputs can close just before it ends. */
	private async result(exec: string): Promise<number> {
		let unanswered = 0
		for (let wait = 5; !this.killed; wait = Math.min(wait * 2, 1000)) {
			const answer = await ask(`/exec/${exec}/json`, { wait: ENGINE_MS })
			const { Running, ExitCode } = ((await answer
				?.json()
				.catch(() => null)) ?? {}) as {
				Running?: boolean
				ExitCode?: number | null
			}
			if (Running === false) return ExitCode ?? ENGINE_FAILED
			// Gone with its container, or the engine is.
			if (answer?.status === 404 || (!Running && ++unanswered > 5)) break
			await Bun.sleep(wait)
		}
		return ENGINE_FAILED
	}

	private write(data: string | Uint8Array) {
		if (this.ending || this.exitCode !== null) return
		// A copy: the caller may use its own again.
		this.queue.push(
			typeof data === "string"
				? encoder.encode(data)
				: new Uint8Array(data),
		)
		this.send()
	}

	private send() {
		const { socket } = this
		if (!socket || !this.attached) return
		while (this.queue.length) {
			const next = this.queue[0]!
			const sent = next.length ? socket.write(next) : 0
			// Closed: whoever waits hears it from `exited`.
			if (sent < 0) return
			if (sent < next.length) {
				this.queue[0] = next.subarray(sent)
				return
			}
			this.queue.shift()
		}
		this.settleFlushes()
		if (this.ending && !this.inputClosed) {
			this.inputClosed = true
			socket.shutdown()
		}
	}

	private flushed(): Promise<void> {
		if (!this.queue.length || this.exitCode !== null)
			return Promise.resolve()
		return new Promise(resolve => this.flushing.push(resolve))
	}

	private settleFlushes() {
		for (const resolve of this.flushing.splice(0)) resolve()
	}
}

/** One output, as a stream. */
class Output {
	private controller!: ReadableStreamDefaultController<Bytes>
	private open = true
	readonly stream = new ReadableStream<Bytes>({
		start: controller => {
			this.controller = controller
		},
		cancel: () => {
			this.open = false
		},
	})

	add(data: Bytes) {
		if (this.open && data.length) this.controller.enqueue(data)
	}

	close() {
		if (!this.open) return
		this.open = false
		this.controller.close()
	}
}

/** Takes the two outputs apart again. Pieces are passed on as they come, whole or not. */
class Frames {
	private head = new Uint8Array(FRAME)
	private have = 0
	private kind = 0
	private left = 0

	constructor(private pass: (kind: number, data: Bytes) => void) {}

	add(data: Bytes) {
		while (data.length) {
			if (this.left) {
				const piece = data.subarray(0, this.left)
				this.left -= piece.length
				this.pass(this.kind, piece)
				data = data.subarray(piece.length)
				continue
			}
			const piece = data.subarray(0, FRAME - this.have)
			this.head.set(piece, this.have)
			this.have += piece.length
			data = data.subarray(piece.length)
			if (this.have < FRAME) return
			this.have = 0
			this.kind = this.head[0]!
			this.left = new DataView(this.head.buffer).getUint32(4)
		}
	}
}

/** Where what follows an answer's headers starts, or -1. */
function endOfHead(data: Uint8Array) {
	for (let i = 3; i < data.length; i++)
		if (
			data[i] === 10 &&
			data[i - 1] === 13 &&
			data[i - 2] === 10 &&
			data[i - 3] === 13
		)
			return i + 1
	return -1
}

export function joinBytes(chunks: Uint8Array[]): Bytes {
	const all = new Uint8Array(chunks.reduce((sum, one) => sum + one.length, 0))
	let at = 0
	for (const chunk of chunks) {
		all.set(chunk, at)
		at += chunk.length
	}
	return all
}
