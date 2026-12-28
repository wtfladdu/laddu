/** Commands and agents in a container, with a stand-in `docker` that runs the real programs here. */
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test"
import {
	ContainerCommandError,
	helperIn,
	outputInside,
	runInside,
} from "./inside"
import { readyAgent, startAgent } from "./launch"
import { limitWarm } from "./warm"

const root = (await Bun.$`mktemp -d`.text()).trim()
const { PATH } = Bun.env
let container = ""
let count = 0

beforeAll(async () => {
	const runtime = new URL("../../runtime/", import.meta.url)
	for (const [from, to] of [
		["share", "bin/share"],
		["plugins", "bin/plugins"],
		["connections", "bin/connections"],
		["inside/helper.py", "inside/helper.py"],
		["inside/launch.py", "inside/launch.py"],
	])
		await Bun.write(
			`${root}/opt/runtime/${to}`,
			(await Bun.file(new URL(from!, runtime)).text()).replaceAll(
				"/opt/laddu",
				`${root}/opt`,
			),
			{ createPath: true },
		)
	await Bun.write(`${root}/opt/runtime/bin/confine`, "def confine(): pass\n")
	await Bun.write(`${root}/opt/runtime/persona.md`, "persona")
	await Bun.write(`${root}/opt/runtime/config.toml`, "")
	await Bun.$`mkdir -p ${root}/bin ${root}/home/workspace && ln -s ${Bun.which("bash")} ${root}/bin/codex`
	// docker exec -i <container> <command…>
	await Bun.write(
		`${root}/bin/docker`,
		`#!/bin/bash
echo "$3 \${*: -1}" >> ${root}/calls
[ -f "${root}/broken-$3" ] && [[ "$*" == */helper.py ]] && exit 1
shift 3
cd ${root}/home/workspace
exec env HOME=${root}/home CODEX_HOME=${root}/home/.codex PYTHONDONTWRITEBYTECODE=1 "\${@//\\/opt\\/laddu/${root}/opt}"
`,
	)
	await Bun.$`chmod 755 ${root}/opt/runtime/bin/plugins ${root}/bin/docker ${root}/opt/runtime/bin/share ${root}/opt/runtime/bin/connections`
	Bun.env.PATH = `${root}/bin:${PATH}`
	Bun.$.env({ ...Bun.env })
})
afterAll(async () => {
	Bun.env.PATH = PATH
	Bun.$.env({ ...Bun.env })
	await Bun.$`rm -rf ${root}`.quiet()
})
beforeEach(async () => {
	container = `container-${++count}`
	await Bun.write(`${root}/calls`, "")
})

const calls = async () =>
	(await Bun.file(`${root}/calls`).text()).split("\n").filter(Boolean)
const text = (data: Uint8Array) => new TextDecoder().decode(data)
const sh = (script: string, options?: Parameters<typeof runInside>[2]) =>
	runInside(container, ["sh", "-c", script], options)
const connections = `${root}/opt/runtime/bin/connections`

test("commands share one docker exec, each with its own input, output and exit code", async () => {
	const all = await Promise.all(
		Array.from({ length: 20 }, (_, i) =>
			sh(`sleep 0.0${i % 5}; cat; echo problem ${i} >&2; exit ${i}`, {
				stdin: new TextEncoder().encode(`input ${i}`),
			}),
		),
	)
	all.forEach((ran, i) =>
		expect([ran.exitCode, text(ran.stdout), ran.stderr]).toEqual([
			i,
			`input ${i}`,
			`problem ${i}\n`,
		]),
	)
	expect((await calls()).length).toBe(1)
})

test("large and binary output arrives whole", async () => {
	const data = crypto.getRandomValues(new Uint8Array(60_000))
	const big = new Uint8Array(600_000).map((_, i) => data[i % data.length]!)
	expect(await outputInside(container, ["cat"], { stdin: big })).toEqual(big)
	// More than the helper takes: through docker itself.
	const huge = new Uint8Array(2_000_000).fill(7)
	expect(await outputInside(container, ["cat"], { stdin: huge })).toEqual(
		huge,
	)
	expect((await calls()).length).toBe(2)
})

test("laddu's own commands run as they would by themselves, and don't affect each other", async () => {
	const run = (...args: string[]) =>
		runInside(container, [connections, ...args])
	expect(JSON.parse(text((await run("json")).stdout)).keys).toEqual([])
	expect(
		(
			await runInside(
				container,
				[connections, "key", "save", "TEST_KEY"],
				{ stdin: new TextEncoder().encode("hello") },
			)
		).exitCode,
	).toBe(0)
	const refused = await run("badcommand")
	expect(refused).toMatchObject({
		exitCode: 2,
		stderr: expect.stringContaining("usage"),
	})
	expect(text((await run("json")).stdout)).toContain("TEST_KEY")
	expect((await calls()).length).toBe(1)
	expect(
		await outputInside(container, [
			connections,
			"forget",
			"user",
			"9",
		]).catch(error => error),
	).toBeInstanceOf(ContainerCommandError)
	expect((await runInside(container, ["no-such-command"])).exitCode).toBe(127)
})

test("a helper that's killed is replaced; only what's safe to repeat is run again", async () => {
	const parent = "echo $PPID; tr '\\0' ' ' < /proc/$PPID/cmdline"
	const [pid, name] = text((await sh(parent)).stdout).split("\n")
	// Never this process, whatever went wrong.
	expect(name).toContain("helper.py")
	const reading = sh("sleep 0.2; echo read", { again: true })
	const writing = sh("sleep 0.2; echo wrote").catch(error => error)
	await Bun.sleep(50)
	await Bun.$`kill -9 ${pid!}`
	expect(text((await reading).stdout)).toBe("read\n")
	expect(await writing).toBeInstanceOf(ContainerCommandError)
	const [next] = text((await sh(parent)).stdout).split("\n")
	expect(next).not.toBe(pid!)
	expect((await calls()).filter(call => /helper/.test(call)).length).toBe(2)
})

test("where the helper can't run, docker runs each command, and it isn't tried every time", async () => {
	await Bun.write(`${root}/broken-${container}`, "")
	for (const word of ["one", "two"])
		expect(text((await sh(`echo ${word}`)).stdout)).toBe(`${word}\n`)
	expect(helperIn(container)).toBeNull()
	expect((await calls()).map(call => call.includes("helper"))).toEqual([
		true,
		false,
		false,
	])
})

test("one that isn't used any more finishes what it's running", async () => {
	const running = sh("sleep 0.1; echo done")
	await Bun.sleep(40)
	const helper = helperIn(container)!
	helper.close()
	expect(text((await running).stdout)).toBe("done\n")
	await helper.ended
	expect(text((await sh("echo again")).stdout)).toBe("again\n")
})

test("an agent that's ready is used once, and learns about the turn only then", async () => {
	readyAgent(container)
	readyAgent(container)
	const run = (turn: string) => {
		const proc = startAgent(
			container,
			"codex",
			["-c", 'echo "$LADDU_AUDIENCE $LADDU_CALLER"; cat'],
			{ LADDU_TURN: turn, LADDU_AUDIENCE: `for-${turn}` },
		)
		proc.stdin.write("the agent's own input")
		proc.stdin.end()
		return Promise.all([new Response(proc.stdout).text(), proc.exited])
	}
	const waiting = await calls()
	expect(waiting.length).toBeLessThanOrEqual(1)
	const [first, second] = await Promise.all([run("one"), run("two")])
	expect(first).toEqual(["for-one \nthe agent's own input", 0])
	expect(second).toEqual(["for-two \nthe agent's own input", 0])
	// Both, and as many again for their next turns.
	await Bun.sleep(100)
	expect((await calls()).length).toBe(4)
})

test("someone with several turns at once has as many agents ready, but not at others' expense", async () => {
	const turns = (where: string, many: number) =>
		Promise.all(
			Array.from({ length: many }, async (_, i) => {
				const proc = startAgent(
					where,
					"codex",
					["-c", "read; echo $LADDU_TURN"],
					{ LADDU_TURN: `${where}-${i}` },
				)
				await Bun.sleep(50)
				proc.stdin.write("\n")
				expect(await new Response(proc.stdout).text()).toBe(
					`${where}-${i}\n`,
				)
				await proc.exited
			}),
		)
	const started = async (where: string) => {
		await Bun.sleep(100)
		return (await calls()).filter(call => call.startsWith(`${where} `))
			.length
	}
	await turns(container, 1)
	// One by one, one ready is enough.
	expect(await started(container)).toBe(2)
	await turns(container, 6)
	// One was ready, five weren't; then as many as are ever kept for one person.
	expect(await started(container)).toBe(2 + 5 + 4)
	await turns(container, 4)
	expect(await started(container)).toBe(11 + 4)
	limitWarm(2)
	try {
		// Someone else gets one of their own, but no more than that while there's no room.
		const other = `${container}-other`
		await turns(other, 3)
		expect(await started(other)).toBe(3 + 1)
	} finally {
		limitWarm(0)
	}
})

test("an agent that ended while it waited isn't used", async () => {
	readyAgent(container)
	await Bun.$`pkill -f ${`${root}/opt/runtime/inside/launch.py`}`.nothrow()
	await Bun.sleep(100)
	const proc = startAgent(container, "codex", ["-c", "echo here"], {})
	expect(await new Response(proc.stdout).text()).toBe("here\n")
})
