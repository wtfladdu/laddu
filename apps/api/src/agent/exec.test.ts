/** Programs in a container over the engine's socket, with a stand-in engine that runs real ones here. */
import { afterAll, beforeAll, expect, test } from "bun:test"
import { type ContainerProcess, execIn, reachContainer } from "./exec"

const dir = (await Bun.$`mktemp -d`.text()).trim()
const { DOCKER_HOST, PATH } = Bun.env
const encoder = new TextEncoder()
type Exec = {
	cmd: string[]
	stderr: boolean
	proc?: Bun.Subprocess<"pipe", "pipe", "pipe">
	/** The bot's end of its input was closed. */
	closed?: boolean
}
const execs = new Map<string, Exec>()
/** How the stand-in misbehaves. */
let refuse = ""
/** Bytes per write to the bot, to break frames anywhere. */
let piece = Infinity
let engine: Bun.UnixSocketListener<{ got: string; exec?: Exec }>

const reply = (status: string, body: unknown) => {
	const text = JSON.stringify(body)
	return `HTTP/1.1 ${status}\r\nContent-Type: application/json\r\nContent-Length: ${text.length}\r\nConnection: close\r\n\r\n${text}`
}
const frame = (kind: number, data: Uint8Array) => {
	const all = new Uint8Array(8 + data.length)
	all[0] = kind
	new DataView(all.buffer).setUint32(4, data.length)
	all.set(data, 8)
	return all
}

beforeAll(async () => {
	engine = Bun.listen<{ got: string; exec?: Exec }>({
		unix: `${dir}/docker.sock`,
		allowHalfOpen: true,
		socket: {
			open: socket => void (socket.data = { got: "" }),
			async data(socket, received) {
				const { data } = socket
				if (data.exec) {
					data.exec.proc!.stdin.write(new Uint8Array(received))
					data.exec.proc!.stdin.flush()
					return
				}
				data.got += new TextDecoder().decode(received)
				const at = data.got.indexOf("\r\n\r\n")
				if (at < 0) return
				const length = Number(
					data.got.match(/content-length: (\d+)/i)?.[1] ?? 0,
				)
				if (data.got.length < at + 4 + length) return
				const [method, path] = data.got.split(" ") as [string, string]
				const body = length && JSON.parse(data.got.slice(at + 4))
				const answer = (status: string, value: unknown) => {
					socket.write(reply(status, value))
					socket.end()
				}
				if (path === "/containers/id1/json")
					return answer("200 OK", {
						Id: "id1",
						Name: "/box",
						State: { Running: true, StartedAt: "now" },
					})
				if (method === "POST" && path === "/containers/id1/exec") {
					if (refuse === "create")
						return answer("409 Conflict", {
							message: "it's paused",
						})
					const id = crypto.randomUUID()
					execs.set(id, { cmd: body.Cmd, stderr: body.AttachStderr })
					return answer("201 Created", { Id: id })
				}
				const [, id, what] = path.match(/^\/exec\/([^/]+)\/(.+)$/) ?? []
				const exec = execs.get(id ?? "")
				if (!exec) return answer("404 Not Found", { message: "gone" })
				if (what === "json")
					return answer("200 OK", {
						Running: exec.proc!.exitCode === null,
						ExitCode: exec.proc!.exitCode,
					})
				if (refuse === "start")
					return answer("500 Oops", { message: "no" })
				const proc = Bun.spawn(exec.cmd, {
					stdin: "pipe",
					stdout: "pipe",
					stderr: "pipe",
				})
				data.exec = exec
				exec.proc = proc
				// The headers and what follows can come in any pieces.
				socket.write("HTTP/1.1 101 UPGRADED\r\nConnection: Upgrade\r\n")
				await Bun.sleep(1)
				socket.write("Upgrade: tcp\r\n\r\n")
				const send = async (all: Uint8Array) => {
					for (let i = 0; i < all.length;) {
						const sent = socket.write(
							all.subarray(i, Math.min(all.length, i + piece)),
						)
						if (sent < 0) return
						i += sent
						await Bun.sleep(0)
					}
				}
				let writing = Promise.resolve()
				await Promise.all(
					[proc.stdout, proc.stderr].map(async (output, i) => {
						for await (const chunk of output)
							if (i === 0 || exec.stderr)
								writing = writing.then(() =>
									send(frame(i + 1, chunk)),
								)
					}),
				)
				await writing
				socket.end()
			},
			end(socket) {
				const { exec } = socket.data
				if (!exec) return void socket.end()
				exec.closed = true
				void exec.proc!.stdin.end()
			},
			close({ data: { exec } }) {
				if (exec?.proc) void exec.proc.stdin.end()
			},
		},
	})
	Bun.env.DOCKER_HOST = `unix://${dir}/docker.sock`
	// The `docker` command, for containers the engine doesn't have.
	await Bun.write(`${dir}/bin/docker`, `#!/bin/sh\necho "command: $*"\n`)
	await Bun.$`chmod 755 ${dir}/bin/docker`
	Bun.env.PATH = `${dir}/bin:${PATH}`
	Bun.$.env({ ...Bun.env })
	await reachContainer("box", "id1")
})
afterAll(async () => {
	engine.stop(true)
	Bun.env.DOCKER_HOST = DOCKER_HOST
	Bun.env.PATH = PATH
	Bun.$.env({ ...Bun.env })
	await reachContainer("box", "gone")
	await Bun.$`rm -rf ${dir}`.quiet()
})

const all = async (proc: ContainerProcess) => {
	const [stdout, stderr, code] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
		proc.exited,
	])
	return { stdout, stderr, code }
}

test("its input, both outputs and exit code come through, however they're cut up", async () => {
	for (piece of [Infinity, 3]) {
		const proc = execIn("box", [
			"sh",
			"-c",
			"cat; echo problem >&2; exit 7",
		])
		// Before there's a connection at all.
		proc.stdin.write("first ")
		proc.stdin.write(encoder.encode("≤ second"))
		proc.stdin.end()
		expect(await all(proc)).toEqual({
			stdout: "first ≤ second",
			stderr: "problem\n",
			code: 7,
		})
		expect([proc.exitCode, proc.killed]).toEqual([7, false])
	}
	piece = Infinity
})

test("it answers while its input stays open", async () => {
	const proc = execIn("box", [
		"sh",
		"-c",
		'while read -r line; do echo "got $line"; done',
	])
	const lines = proc.stdout.pipeThrough(new TextDecoderStream()).getReader()
	for (const word of ["one", "two"]) {
		proc.stdin.write(`${word}\n`)
		await proc.stdin.flush()
		expect((await lines.read()).value).toBe(`got ${word}\n`)
	}
	proc.stdin.end()
	expect(await proc.exited).toBe(0)
})

test("more than a socket takes at once arrives whole, both ways", async () => {
	const big = new Uint8Array(5_000_000).map((_, i) => (i * 31) % 251)
	const proc = execIn("box", ["cat"])
	proc.stdin.write(big)
	const flushed = proc.stdin.flush()
	const back = new Response(proc.stdout).bytes()
	await flushed
	proc.stdin.end()
	expect(Bun.hash(await back)).toBe(Bun.hash(big))
	expect(await proc.exited).toBe(0)
})

test("letting go of one closes its input, also before it started", async () => {
	const proc = execIn("box", ["cat"])
	proc.stdin.write("x")
	await proc.stdout.getReader().read()
	const exec = [...execs.values()].at(-1)!
	proc.kill()
	expect(await proc.exited).toBe(143)
	expect(proc.killed).toBe(true)
	expect(await exec.proc!.exited).toBe(0)
	// Nothing is thrown at whoever still writes to it.
	proc.stdin.write("late")
	await proc.stdin.flush()

	const before = execs.size
	const early = execIn("box", ["sh", "-c", "touch never"])
	early.kill()
	expect(await all(early)).toMatchObject({ stdout: "", code: 143 })
	await Bun.sleep(20)
	expect([...execs.values()].slice(before).filter(one => one.proc)).toEqual(
		[],
	)
})

test("one the engine won't start ends, and says why", async () => {
	for (const [how, why] of [
		["create", "it's paused"],
		["start", "HTTP/1.1 500 Oops"],
	] as const) {
		refuse = how
		const proc = execIn("box", ["true"])
		proc.stdin.write("anything")
		proc.stdin.end()
		expect(await all(proc)).toEqual({
			stdout: "",
			stderr: `Docker's engine: ${why}\n`,
			code: 125,
		})
	}
	refuse = ""
})

test("a container this engine doesn't have, or has under another name, gets the docker command", async () => {
	await reachContainer("other", "id1")
	await reachContainer("elsewhere", "id9")
	for (const name of ["other", "elsewhere", "never-prepared"])
		expect((await all(execIn(name, ["true"]))).stdout).toBe(
			`command: exec -i ${name} true\n`,
		)
})
