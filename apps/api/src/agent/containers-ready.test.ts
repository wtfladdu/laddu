/** ensureContainer() against a stand-in `docker` command and engine socket. */
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test"
import type { BotConfig } from "../config"
import {
	endInBackground,
	ensureContainer,
	forgetDocker,
	prepareDocker,
	runEnded,
} from "./containers"

const dir = (await Bun.$`mktemp -d`.text()).trim()
const log = `${dir}/calls`
const { PATH, DOCKER_HOST } = Bun.env
/** What the engine says about the one container there is. */
const engine = { running: true, startedAt: "", workspace: true, answers: true }
let server: ReturnType<typeof Bun.serve>

const config = {
	isolateNetwork: true,
	desktop: false,
	workdir: `${dir}/persona`,
	localDir: `${dir}/persona`,
	unlimitedContainerUsers: new Set<string>(),
} as unknown as BotConfig

const start = async (at: string) => {
	engine.startedAt = at
	await Bun.write(`${dir}/started`, at)
}
/** The docker commands run since the last look, by their first words. */
async function calls() {
	const text = await Bun.file(log).text()
	await Bun.write(log, "")
	return text.split("\n").filter(Boolean)
}
const ensure = (user = "U_READY") => ensureContainer(config, "T_READY", user)

beforeAll(async () => {
	await Bun.write(`${dir}/persona/AGENTS.md`, "Be kind.")
	await Bun.write(log, "")
	// `docker run --detach` keeps the spec, for `docker inspect` to report like the real one.
	await Bun.write(
		`${dir}/bin/docker`,
		`#!/bin/sh
echo "$*" >> ${log}
case "$*" in
	"network inspect"*) echo 172.17.0.1 ;;
	"inspect --format {{.State.Running}}"*) [ -f ${dir}/spec ] || exit 1; echo "true $(cat ${dir}/spec)" ;;
	"inspect --format {{.Id}}"*) echo "abc123 $(cat ${dir}/started)" ;;
	"run --detach"*) for word in "$@"; do case "$word" in laddu.spec=*) printf %s "\${word#laddu.spec=}" > ${dir}/spec ;; esac; done ;;
	*"test -O"*) echo laddu ;;
	*resolv.conf) echo "nameserver 1.1.1.1" ;;
esac
`,
	)
	await Bun.$`chmod 755 ${dir}/bin/docker`
	Bun.env.PATH = `${dir}/bin:${PATH}`
	Bun.$.env({ ...Bun.env })
	Bun.env.DOCKER_HOST = `unix://${dir}/docker.sock`
	server = Bun.serve({
		unix: `${dir}/docker.sock`,
		fetch(request) {
			if (!engine.answers) return new Response("busy", { status: 500 })
			const { pathname } = new URL(request.url)
			if (!pathname.startsWith("/containers/abc123/"))
				return new Response("no such container", { status: 404 })
			if (pathname.endsWith("/archive"))
				return new Response(null, {
					status: engine.workspace ? 200 : 404,
				})
			return Response.json({
				Id: "abc123",
				Name: "/laddu-tready-uready",
				State: {
					Running: engine.running,
					Paused: false,
					StartedAt: engine.startedAt,
				},
			})
		},
	})
	await prepareDocker(config)
})
afterAll(async () => {
	// Every test file shares this process: later ones must not be able to start containers.
	forgetDocker()
	Bun.env.PATH = PATH
	Bun.$.env({ ...Bun.env })
	if (DOCKER_HOST === undefined) delete Bun.env.DOCKER_HOST
	else Bun.env.DOCKER_HOST = DOCKER_HOST
	await server.stop(true)
	await Bun.$`rm -rf ${dir}`.quiet()
})
beforeEach(async () => {
	Object.assign(engine, { running: true, workspace: true, answers: true })
	await start(crypto.randomUUID())
	await ensure()
	await calls()
})

const isolated = (commands: string[]) =>
	commands.filter(command => command.includes("iptables-restore")).length

test("a container that's still as it was prepared needs no docker command", async () => {
	expect(await ensure()).toBe("laddu-tready-uready")
	expect(await ensure()).toBe("laddu-tready-uready")
	expect(await calls()).toEqual([])
})

test("a restarted container gets its network rules back before it's used", async () => {
	await start("later")
	await ensure()
	const commands = await calls()
	expect(isolated(commands)).toBe(1)
	// A tailnet listener must never be up without them.
	expect(
		commands.findIndex(command => command.includes("iptables-restore")),
	).toBeLessThan(commands.findIndex(command => command.includes("tailnet")))
	await ensure()
	expect(await calls()).toEqual([])
})

test("a stopped container, or one without its workspace, is prepared again", async () => {
	engine.running = false
	await ensure()
	expect((await calls()).length).toBeGreaterThan(0)
	engine.running = true
	await ensure()
	await calls()
	engine.workspace = false
	await ensure()
	const commands = await calls()
	const at = (part: string) =>
		commands.findIndex(command => command.includes(part))
	// Given back before anything else runs in there, as nothing can without it.
	expect(at("test -O")).toBeGreaterThan(-1)
	expect(at("test -O")).toBeLessThan(at("tailnet"))
})

test("without an answer from the engine, the docker command decides, as before", async () => {
	engine.answers = false
	expect(await ensure()).toBe("laddu-tready-uready")
	expect(await calls()).toContainEqual(
		expect.stringMatching(/^inspect --format {{.State.Running}}/),
	)
})

test("changed options recreate the container", async () => {
	await ensureContainer(
		{ ...config, containerMemory: "1200m" },
		"T_READY",
		"U_READY",
	)
	expect(await calls()).toContainEqual(expect.stringMatching(/^run --detach/))
})

test("the next turn of a conversation waits for the last one's process, others don't", async () => {
	const { promise, resolve } = Promise.withResolvers<void>()
	endInBackground("thread-1", promise)
	let waited = false
	const next = runEnded("thread-1").then(() => (waited = true))
	await runEnded("thread-2")
	await runEnded(undefined)
	await Bun.sleep(5)
	expect(waited).toBe(false)
	resolve()
	await next
	expect(waited).toBe(true)
	// One that couldn't be ended doesn't stop the conversation.
	endInBackground("thread-1", Promise.reject(new Error("no such container")))
	await runEnded("thread-1")
})
