/**
 * One Docker container per Slack user. Codex runs inside it (see launch.ts),
 * so commands it executes can't see the host: no home directory, keys, tokens or this repo.
 * A named volume keeps each user's workspace, Codex sessions and ChatGPT login across restarts.
 */
import type { BotConfig } from "../config"
import { instance, paths } from "../config"
import { writePrivate } from "../files"
import { extrasOf, hasTool, renderPersona } from "./persona"
import { ensureRuntimeImage } from "./runtime-image"
import { inContainer, runningContainer } from "./docker"
import { reachContainer } from "./exec"
import { helperIn, outputInside, runInside } from "./inside"
import { readyAgent } from "./launch"
import { limitWarm } from "./warm"
import { codexConfig } from "./codex-config"
import { botApiUrl } from "./bot-api"
import { ensurePersonDir, personDir, SHARED_MOUNT } from "./shared"

const appRoot = Bun.fileURLToPath(new URL("../../", import.meta.url))

/** Paths inside the container. */
export const CONTAINER_HOME = "/home/laddu"
export const CONTAINER_WORKDIR = `${CONTAINER_HOME}/workspace`

/** Commands for Codex (`memory`, `recall`) in runtime/, copied into the runtime mount. */
export const TOOLS_DIR = `${appRoot}runtime`
/** The same commands in the runtime mount; runtime/inside/launch.py puts them on PATH. */
export const CONTAINER_TOOLS_DIR = "/opt/laddu/runtime/bin"

/** Port of the desktop's web viewer inside each container (runtime/desktop). */
export const DESKTOP_VIEWER_PORT = 6901

const runtimeDir = `${paths.dataDir}/runtime`
const hostConfigToml = `${runtimeDir}/config.toml`

let imageTag: string | null = null

/** The image containers run from: the one the bot started with, or before that the light one. */
export const runtimeImage = async (): Promise<string> =>
	imageTag ?? ensureRuntimeImage("light", runtimeDir)

/** The Docker bridge's address on this machine, where containers reach the bot API. */
let gateway: Promise<string> | null = null
export const bridgeGateway = () =>
	(gateway ??=
		Bun.$`docker network inspect bridge --format ${"{{(index .IPAM.Config 0).Gateway}}"}`
			.text()
			.then(text => text.trim()))

/** Gets the runtime image and writes what every container mounts; returns the image tag. */
export async function prepareDocker(config: BotConfig): Promise<string> {
	limitWarm(config.maxTurns)
	const tag = await ensureRuntimeImage(
		config.desktop ? "desktop" : "light",
		runtimeDir,
	)

	// Copied, not linked: the mount can't follow a symlink out of runtimeDir. Cleared first so
	// renamed or removed commands don't linger.
	await Bun.$`rm -rf ${runtimeDir}/bin`.quiet()
	const extras = extrasOf(config)
	await Bun.write(
		`${runtimeDir}/persona.md`,
		renderPersona(
			await Bun.file(`${config.workdir}/AGENTS.md`).text(),
			extras,
		),
		{ createPath: true },
	)
	// TypeScript helpers are imported by runtime commands from the read-only runtime mount. They
	// stay outside bin so they cannot be mistaken for user-facing shell commands.
	for await (const name of new Bun.Glob("*.ts").scan({
		cwd: TOOLS_DIR,
		onlyFiles: true,
	}))
		await Bun.write(
			`${runtimeDir}/${name}`,
			Bun.file(`${TOOLS_DIR}/${name}`),
			{
				createPath: true,
			},
		)
	// What the bot itself runs in there (inside.ts, launch.ts).
	for await (const name of new Bun.Glob("*.py").scan(`${TOOLS_DIR}/inside`))
		await Bun.write(
			`${runtimeDir}/inside/${name}`,
			Bun.file(`${TOOLS_DIR}/inside/${name}`),
			{ createPath: true },
		)
	const commands: string[] = []
	for await (const name of new Bun.Glob("*").scan({
		cwd: TOOLS_DIR,
		onlyFiles: true,
	})) {
		if (!hasTool(name, extras)) continue
		const command = `${runtimeDir}/bin/${name}`
		await Bun.write(command, Bun.file(`${TOOLS_DIR}/${name}`), {
			createPath: true,
		})
		commands.push(command)
	}
	// Bun-based tools run inside the same Linux container as Codex. Keep the executable in
	// the shared read-only runtime mount, so adding a helper doesn't rebuild every user's image.
	await Bun.write(`${runtimeDir}/bin/bun`, Bun.file(Bun.argv[0]!))
	commands.push(`${runtimeDir}/bin/bun`)
	await Bun.$`chmod 755 ${commands}`.quiet()

	// Bind-mounted into every container.
	await writePrivate(
		hostConfigToml,
		codexConfig({
			desktop: config.desktop
				? `${CONTAINER_TOOLS_DIR}/desktop`
				: undefined,
		}),
	)
	imageTag = tag
	return tag
}

/** For tests: as before prepareDocker(), when no container can be started. */
export function forgetDocker() {
	imageTag = null
	gateway = null
	prepared.clear()
}

const slug = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, "")

/** `docker ps` filter for this bot's containers: all laddu containers, or just this instance's. */
export const ownContainers = [
	"--filter",
	"label=laddu.bot=1",
	...(instance ? ["--filter", `label=laddu.instance=${instance}`] : []),
]

/** First name for a Slack user ID, set at startup (index.ts); only used to make names readable. */
let firstNameOf: (userId: string) => Promise<string> = async () => ""
export function nameContainersWith(
	lookup: (userId: string) => Promise<string>,
) {
	firstNameOf = lookup
}

/**
 * `laddu-[<instance>-]<first name>-<team>-<user>`, e.g. laddu-alex-t0123abcd-u0456efgh; the IDs keep
 * it unique.
 */
export const containerName = (
	teamId: string,
	userId: string,
	firstName = "",
) => {
	const name = slug(firstName.normalize("NFKD")).slice(0, 20)
	return ["laddu", slug(instance), name, slug(teamId), slug(userId)]
		.filter(Boolean)
		.join("-")
}

const isUnlimitedContainerUser = (config: BotConfig, userId: string) =>
	config.unlimitedContainerUsers === "*" ||
	(config.unlimitedContainerUsers?.has(userId) ?? false)

/** Docker `run` flags for one user's container; hashed into `laddu.spec` to trigger recreation on changes. */
export function containerOptions({
	config,
	teamId,
	userId,
	image,
}: {
	config: BotConfig
	teamId: string
	userId: string
	image: string
}): string[] {
	const isolated = config.isolateNetwork
	const unlimited = isUnlimitedContainerUser(config, userId)
	return [
		"--init", // PID 1 reaps finished child processes
		"--hostname",
		"laddu",
		"--label",
		"laddu.bot=1",
		"--label",
		`laddu.team=${teamId}`,
		"--label",
		`laddu.user=${userId}`,
		...(instance ? ["--label", `laddu.instance=${instance}`] : []),
		// Groups them as one "laddu" app in Docker Desktop and editor container views.
		"--label",
		"com.docker.compose.project=laddu",
		// Part of the spec, so turning isolation off recreates the container without the rules.
		"--label",
		`laddu.isolated=${isolated ? 1 : 0}`,
		"--restart",
		"unless-stopped",
		// Docker defaults soft nofile to 1024, which high-fanout Codex runs exhaust (EMFILE).
		"--ulimit",
		unlimited ? "nofile=524288:524288" : "nofile=65536:524288",
		...(unlimited
			? []
			: [
					"--memory",
					config.containerMemory || (config.desktop ? "3g" : "2g"),
					"--cpus",
					"2",
					// Counts threads, not processes: Chromium alone runs ~450, which starved a 512 limit.
					"--pids-limit",
					config.desktop ? "4096" : "512",
				]),
		// Chromium on the desktop needs more shared memory than Docker's 64 MB default.
		...(config.desktop ? ["--shm-size", "1g"] : []),
		"--cap-drop",
		"ALL",
		"--security-opt",
		"no-new-privileges",
		// Always networked: Codex reaches the model over the internet. With ISOLATE_NETWORK on,
		// it's limited to the internet (see isolate()).
		"--volume",
		`${["laddu-home", slug(instance), slug(teamId), slug(userId)].filter(Boolean).join("-")}:${CONTAINER_HOME}`,
		// Directories, not files: a file bind mount keeps the old inode when an editor replaces the
		// file. runtime/inside/launch.py reads these before every run.
		"--volume",
		`${config.workdir}:/opt/laddu/persona:ro`,
		// The deployment's AGENTS.local.md and skills.local/, when kept outside the persona folder.
		...(config.localDir !== config.workdir
			? ["--volume", `${config.localDir}:/opt/laddu/persona-local:ro`]
			: []),
		"--volume",
		`${runtimeDir}:/opt/laddu/runtime:ro`,
		// What others shared with them (agent/shared.ts), read-only.
		"--volume",
		`${personDir(teamId, userId)}:${SHARED_MOUNT}:ro`,
		image,
	]
}

const pending = new Map<string, Promise<string>>()

/**
 * They're about to ask for something: has the processes ready that answer it (inside.ts, launch.ts).
 * Only in a container already in use since this process started; it doesn't start one.
 */
export async function warmUp(
	config: BotConfig,
	teamId: string,
	userId: string,
): Promise<void> {
	if (!prepared.has(`${teamId}/${userId}`)) return
	const container = await ensureContainer(config, teamId, userId)
	helperIn(container)
	readyAgent(container)
}

/**
 * Containers this process has fully prepared, as they were then. While Docker still reports that very
 * one, running since the same moment, everything ensureContainer() does for it still holds: the
 * network rules and the workspace's owner only change with a start.
 */
const prepared = new Map<
	string,
	{
		id: string
		name: string
		startedAt: string
		spec: string
		checked: number
	}
>()
/** How often a container in use has its tailnet listener looked at, in case it died. */
const TAILNET_CHECK_MS = 60_000

async function stillPrepared(
	key: string,
	name: string,
	spec: string,
): Promise<boolean> {
	const known = prepared.get(key)
	if (!known || known.name !== name || known.spec !== spec) return false
	const [now, workspace] = await Promise.all([
		runningContainer(known.id),
		// laddu can delete its own workspace; no command starts in the container without it.
		inContainer(known.id, CONTAINER_WORKDIR),
	])
	if (
		!workspace ||
		now?.id !== known.id ||
		now.name !== name ||
		now.startedAt !== known.startedAt
	) {
		prepared.delete(key)
		return false
	}
	if (Date.now() - known.checked > TAILNET_CHECK_MS) {
		known.checked = Date.now()
		void resumeTailnet(name).catch(() => {})
	}
	return true
}

// Never start a tailnet listener from Docker's entrypoint. The network rules disappear on restart and
// must be back in place first.
const resumeTailnet = (name: string) =>
	Bun.$`docker exec -d ${name} sh -c ${'if test -f "$HOME/.local/share/tailscale/ssh/authorized_keys"; then exec /opt/laddu/runtime/bin/tailnet resume; fi'}`.quiet()

/** Returns the running container for this Slack user, creating or restarting it as needed. */
export function ensureContainer(
	config: BotConfig,
	teamId: string,
	userId: string,
): Promise<string> {
	const key = `${teamId}/${userId}`
	const inflight = pending.get(key)
	if (inflight) return inflight

	const isolated = config.isolateNetwork
	const task = (async () => {
		if (!imageTag)
			throw new Error("prepareDocker() must run before ensureContainer()")
		const name = containerName(
			teamId,
			userId,
			await firstNameOf(userId).catch(() => ""),
		)
		const options = containerOptions({
			config,
			teamId,
			userId,
			image: imageTag,
		})
		// Fingerprint of image + options; a container created from different ones gets recreated.
		const spec = Bun.hash(options.join("\n")).toString(16)
		if (await stillPrepared(key, name, spec)) return name

		// Found by its labels, so a container from before names had first names (or from before a
		// rename in Slack) is renamed in place rather than recreated.
		const existing = (
			await Bun.$`docker ps --all ${ownContainers} --filter ${`label=laddu.team=${teamId}`} --filter ${`label=laddu.user=${userId}`} --format ${"{{.Names}}"}`.text()
		)
			.trim()
			.split("\n")[0]
		if (existing && existing !== name) {
			await Bun.$`docker rename ${existing} ${name}`.quiet()
			console.log(`[containers] renamed ${existing} to ${name}`)
		}
		const format =
			'{{.State.Running}} {{index .Config.Labels "laddu.spec"}}'
		const inspect = await Bun.$`docker inspect --format ${format} ${name}`
			.quiet()
			.nothrow()
		const [running, currentSpec] = inspect.stdout
			.toString()
			.trim()
			.split(" ")
		if (inspect.exitCode === 0 && currentSpec === spec) {
			if (running !== "true") {
				await ensurePersonDir(teamId, userId)
				await Bun.$`docker start ${name}`.quiet()
			}
		} else {
			// Missing, or created from an older image/options: (re)create it. The volume keeps the user's files.
			if (inspect.exitCode === 0)
				await Bun.$`docker rm --force ${name}`.quiet()
			await ensurePersonDir(teamId, userId)
			await Bun.$`docker run --detach --name ${name} --label ${`laddu.spec=${spec}`} ${options}`.quiet()
			console.log(`[containers] started ${name} for ${userId}`)
		}
		// Read before preparing it: if it restarts meanwhile, the next use sees another start time and
		// prepares it again.
		const [id, startedAt] = (
			await Bun.$`docker inspect --format ${"{{.Id}} {{.State.StartedAt}}"} ${name}`.text()
		)
			.trim()
			.split(" ") as [string, string]
		// First: no other command starts in a container whose workspace is gone. It only looks, and has
		// a helper without a network put it back.
		await ensureWorkdir(name)
		if (isolated) await isolate(name, startedAt)
		await Promise.all([resumeTailnet(name), reachContainer(name, id)])
		prepared.set(key, { id, name, startedAt, spec, checked: Date.now() })
		return name
	})()

	pending.set(key, task)
	task.finally(() => pending.delete(key)).catch(() => {})
	return task
}

/**
 * If ~/workspace goes missing from the volume (laddu deleted it), Docker recreates the image's
 * WORKDIR as root on the next start, and laddu can't write there. The container has no
 * capabilities, so a short-lived root helper hands it back.
 */
async function ensureWorkdir(name: string): Promise<void> {
	const owner =
		await Bun.$`docker exec ${name} stat -c %U ${CONTAINER_WORKDIR}`
			.quiet()
			.nothrow()
	if (owner.exitCode === 0 && owner.stdout.toString().trim() === "laddu")
		return
	await Bun.$`docker run --rm --volumes-from ${name} --user root --cap-drop ALL --cap-add CHOWN --cap-add DAC_OVERRIDE --network none --entrypoint sh ${imageTag!} -c ${`mkdir -p ${CONTAINER_WORKDIR} && chown laddu:laddu ${CONTAINER_WORKDIR}`}`.quiet()
	console.log(`[containers] ${name}: gave ${CONTAINER_WORKDIR} back to laddu`)
}

/** Addresses that aren't the public internet: this machine, the home network, other containers. */
const PRIVATE_RANGES = [
	"0.0.0.0/8",
	"10.0.0.0/8",
	"100.64.0.0/10",
	"127.0.0.0/8",
	"169.254.0.0/16",
	"172.16.0.0/12",
	"192.168.0.0/16",
	"224.0.0.0/4",
	"240.0.0.0/4",
].join(",")

/** Container → the start time its rules were applied at; a restart (or reboot) clears them. */
const isolatedAt = new Map<string, string>()

/**
 * Internet only: blocks this machine's services (databases, SSH…), the home network and other
 * containers, except laddu's bot API, replies to the desktop viewer gateway, and
 * DNS to the container's nameservers.
 * The rules live in the container's own network namespace and are set from a short-lived root
 * helper with NET_ADMIN; the container itself has no capabilities, so it can't change them.
 * They're lost when the container restarts, so they're checked before every use.
 */
async function isolate(name: string, started: string): Promise<void> {
	if (isolatedAt.get(name) === started) return

	const host = await bridgeGateway()
	const api = botApiUrl()
	const nameservers = (
		await Bun.$`docker exec ${name} cat /etc/resolv.conf`.text()
	)
		.split("\n")
		.map(line => line.match(/^nameserver\s+(\d+\.\d+\.\d+\.\d+)/)?.[1])
		.filter(Boolean)
	const rules = [
		"*filter",
		":OUTPUT ACCEPT [0:0]",
		"-A OUTPUT -o lo -j ACCEPT",
		...(api
			? [
					`-A OUTPUT -d ${host} -p tcp --dport ${new URL(api).port} -j ACCEPT`,
				]
			: []),
		// Replies from the desktop's web viewer to the bot's gateway (see agent/desktop.ts).
		`-A OUTPUT -d ${host} -p tcp --sport ${DESKTOP_VIEWER_PORT} -j ACCEPT`,
		...nameservers.flatMap(server => [
			`-A OUTPUT -d ${server} -p udp --dport 53 -j ACCEPT`,
			`-A OUTPUT -d ${server} -p tcp --dport 53 -j ACCEPT`,
		]),
		`-A OUTPUT -d ${PRIVATE_RANGES} -j REJECT`,
		"COMMIT",
		"",
	].join("\n")
	await Bun.$`docker run --rm -i --network ${`container:${name}`} --user root --cap-drop ALL --cap-add NET_ADMIN --entrypoint iptables-restore ${imageTag!} < ${new Blob([rules])}`.quiet()
	isolatedAt.set(name, started)
	console.log(`[containers] ${name}: internet only`)
}

/** Writes a file into the container as its user, creating parent directories. */
export async function writeIntoContainer(
	container: string,
	path: string,
	data: Uint8Array,
): Promise<void> {
	await outputInside(
		container,
		["sh", "-c", 'mkdir -p "$(dirname "$1")" && cat > "$1"', "sh", path],
		{ stdin: data, again: true },
	)
}

export async function makeDirInContainer(
	container: string,
	path: string,
): Promise<void> {
	await outputInside(container, ["mkdir", "-p", path], { again: true })
}

/** The regular files directly inside a container directory, each read on demand. */
export async function listContainerDir(container: string, dir: string) {
	const { stdout } = await runInside(
		container,
		["find", dir, "-maxdepth", "1", "-type", "f", "-printf", "%s %f\\n"],
		{ again: true },
	)
	return new TextDecoder()
		.decode(stdout)
		.split("\n")
		.filter(Boolean)
		.map(line => {
			const space = line.indexOf(" ")
			const name = line.slice(space + 1)
			// Up to 50 MB: not through the helper, where it would hold up the rest.
			const read = async () =>
				new Uint8Array(
					await Bun.$`docker exec ${container} cat ${`${dir}/${name}`}`
						.quiet()
						.arrayBuffer(),
				)
			return { name, size: Number(line.slice(0, space)), read }
		})
}

/**
 * Ends one agent run inside a container (Stop): launch.py names it <agent>[turn=<id>]. Resolves once
 * it's gone (or a second later): until then it can hold its conversation's lock.
 */
export async function stopRun(
	container: string,
	turnId: string,
): Promise<void> {
	await runInside(
		container,
		[
			"sh",
			"-c",
			'pkill -f "$1" || exit 0; for i in $(seq 50); do pgrep -f "$1" >/dev/null || exit 0; sleep 0.02; done',
			"sh",
			`^[a-z]+\\[turn=${turnId}\\]`,
		],
		{ again: true },
	)
}

/** Runs whose answer is in but whose process is still ending, by the agent's own conversation. */
const ending = new Map<string, Promise<unknown>>()

/**
 * Ends a finished turn's process without holding up its answer. The next turn of the same
 * conversation must wait for it (runEnded): two processes can't have one conversation open.
 */
export function endInBackground(conversation: string, end: Promise<unknown>) {
	const done = Promise.all([ending.get(conversation), end])
		.catch(error => console.warn("[containers] couldn't end a run:", error))
		.finally(() => {
			if (ending.get(conversation) === done) ending.delete(conversation)
		})
	ending.set(conversation, done)
}

/** Resolves once no earlier run of this conversation is still ending. */
export const runEnded = async (conversation: string | null | undefined) => {
	if (conversation) await ending.get(conversation)
}

/**
 * Stops agent runs (Codex, Claude Code, Antigravity, OpenCode) left in this workspace's containers
 * by a previous bot process. Killing the bot only lets go of it; the run inside
 * keeps going and holds its thread's lock ("already has an active writer"). Call at startup,
 * before this process starts any turn.
 */
export async function stopOrphanedRuns(teamId: string): Promise<void> {
	const listing =
		await Bun.$`docker ps ${ownContainers} --filter ${`label=laddu.team=${teamId}`} --format ${"{{.Names}}"}`.text()
	await Promise.all(
		listing
			.split("\n")
			.filter(Boolean)
			.map(async name => {
				const killed =
					await Bun.$`docker exec ${name} pkill -f ${"^(codex(\\[turn=[^]]*\\])? (exec|app-server)|opencode\\[turn=[^]]*\\] acp|claude\\[turn=[^]]*\\] |agy\\[turn=[^]]*\\] )"}`
						.quiet()
						.nothrow()
				if (killed.exitCode === 0)
					console.warn(
						`[containers] stopped orphaned agent run in ${name}`,
					)
			}),
	)
}
