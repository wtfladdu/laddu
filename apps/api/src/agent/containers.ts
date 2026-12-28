import { layOut } from "../plugins/layout"
/**
 * One Docker container per Slack user. Codex runs inside it (see launch.ts),
 * so commands it executes can't see the host: no home directory, keys, tokens or this repo.
 * A named volume keeps each user's workspace, Codex sessions and ChatGPT login across restarts.
 */
import type { BotConfig } from "../config"
import { instance, paths } from "../config"
import { writePrivate } from "../files"
import { selectedAgents } from "../preferences"
import { extrasOf, hasTool, writePersona } from "./persona"
import {
	CONTAINER_PROVIDERS_DIR,
	ensureProviders,
	providerCacheDir,
	configureProviders,
	resetProviders,
} from "./providers"
import { ensureRuntimeImage, imageArch } from "./runtime-image"
import {
	COMMAND_BUNDLES,
	CONTAINER_TOOLS_CACHE_DIR,
	configureToolBundles,
	resetToolBundles,
	toolCacheDir,
} from "./tool-bundles"
import { inContainer, runningContainer } from "./docker"
import { reachContainer } from "./exec"
import { helperIn, outputInside, runInside } from "./inside"
import { readyAgent } from "./launch"
import { limitWarm } from "./warm"
import { codexConfig } from "./codex-config"
import { MOVE_FILES, MOVED } from "./legacy-files"
import { botApiUrl } from "./bot-api"
import { ensurePersonDir, personDir, SHARED_MOUNT } from "./shared"

const appRoot = Bun.fileURLToPath(new URL("../../", import.meta.url))

/** Paths inside the container. */
export const CONTAINER_HOME = "/home/laddu"
export const CONTAINER_WORKDIR = `${CONTAINER_HOME}/workspace`

/** Commands for agents (`memory`, `recall`…) in runtime/, copied into the runtime mount. */
export const TOOLS_DIR = `${appRoot}runtime`
/** The same commands in the runtime mount; runtime/inside/launch.py puts them on PATH. */
export const CONTAINER_TOOLS_DIR = "/opt/laddu/runtime/bin"

/**
 * Where each conversation's workspace and agent sessions are, by scope (memory.ts). It's in the home
 * volume, mounted a second time here and hidden in the home folder: runtime/confine can only close a
 * folder to a turn when it isn't inside an open one.
 */
export const CONTAINER_CONVERSATIONS = "/laddu/.conversations"
const CONFINE = `${CONTAINER_TOOLS_DIR}/confine`

/**
 * `docker exec` arguments for running something in a container as one conversation, or as none (null).
 * Everything the bot runs there on files or settings a turn could have changed goes through this: the
 * bot isn't confined itself, so a link left in an outbox could make it post another channel's file.
 */
export const inConversation = (container: string, scope: string | null) => [
	"-e",
	`LADDU_CONVERSATION=${scope ?? ""}`,
	container,
	CONFINE,
]

/** The folder a conversation's turns work in. */
export const workspaceOf = (scope: string) =>
	`${CONTAINER_CONVERSATIONS}/${scope}/workspace`

/** Port of the desktop's web viewer inside each container (runtime/desktop). */
export const DESKTOP_VIEWER_PORT = 6901

const runtimeDir = `${paths.dataDir}/runtime`
const hostConfigToml = `${runtimeDir}/config.toml`
const cacheDirOf = (config: BotConfig) =>
	config.cacheDir || `${paths.dataDir}/cache`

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
		{ offline: config.offline },
	)
	const arch = await imageArch(tag)
	const cacheDir = cacheDirOf(config)
	await Bun.$`mkdir -p ${providerCacheDir(cacheDir)} ${toolCacheDir(cacheDir)}`.quiet()
	configureProviders({ cacheDir, arch, offline: Boolean(config.offline) })
	configureToolBundles({
		cacheDir,
		arch,
		image: tag,
		offline: Boolean(config.offline),
	})
	if (config.agent || config.providers?.length) {
		const initial = new Set([
			...(config.providers ?? []),
			...(config.agent ? [config.agent] : []),
			...(await selectedAgents().catch(() => [])),
		])
		if (initial.size) await ensureProviders(initial)
	}

	// Copied, not linked: the mount can't follow a symlink out of runtimeDir. Cleared first so
	// renamed or removed commands don't linger.
	await Bun.$`rm -rf ${runtimeDir}/bin`.quiet()
	const extras = extrasOf(config)
	await writePersona(config.workdir, runtimeDir, extras)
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
	// Repository-bound GitHub channels use the same command as the optional repository plugins.
	const commands = [`${runtimeDir}/bin/code`]
	await Bun.write(commands[0]!, Bun.file(`${appRoot}plugins/lib/code`), {
		createPath: true,
	})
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
	// Transparent shims for specialist CLI tools (pandoc, ffmpeg, magick, pdftotext, qpdf, gs…):
	// fast-path exec when already cached in /opt/laddu/tools, else request install via `tools run`.
	for (const [cmd, bundle] of Object.entries(COMMAND_BUNDLES)) {
		const shim = `${runtimeDir}/bin/${cmd}`
		await Bun.write(
			shim,
			`#!/bin/sh
for bin in ${CONTAINER_TOOLS_CACHE_DIR}/${bundle}/*/active/bin/${cmd}; do
  [ -x "$bin" ] && exec "$bin" "$@"
done
exec ${CONTAINER_TOOLS_DIR}/tools run ${bundle} ${cmd} "$@"
`,
			{ createPath: true },
		)
		commands.push(shim)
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
	if (config.isolateConversations) await checkConfine(tag)
	imageTag = tag
	return tag
}

/** Refuses to start where the kernel can't keep one person's conversations apart. */
async function checkConfine(image: string): Promise<void> {
	const check =
		await Bun.$`docker run --rm -i --network none --cap-drop ALL --entrypoint python3 ${image} -I - --check < ${Bun.file(`${TOOLS_DIR}/confine`)}`
			.quiet()
			.nothrow()
	if (check.exitCode === 0) return
	throw new Error(
		`${check.stderr.toString().trim().split("\n").at(-1)} To run without it, set ISOLATE_CONVERSATIONS="false": a command in one channel could then open files from the same person's other channels and DMs.`,
	)
}
/** For tests: as before prepareDocker(), when no container can be started. */
export function forgetDocker() {
	imageTag = null
	gateway = null
	prepared.clear()
	resetProviders()
	resetToolBundles()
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
	const local =
		config.localDir === config.workdir
			? []
			: Array.from(
					new Bun.Glob("{AGENTS.local.md,skills.local}").scanSync({
						cwd: config.localDir,
						onlyFiles: false,
						followSymlinks: false,
					}),
				)
					.filter(
						name =>
							name === "AGENTS.local.md" ||
							name === "skills.local",
					)
					.sort()
	const isolated = config.isolateNetwork
	const unlimited = isUnlimitedContainerUser(config, userId)
	const home = ["laddu-home", slug(instance), slug(teamId), slug(userId)]
		.filter(Boolean)
		.join("-")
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
		`${home}:${CONTAINER_HOME}`,
		// Again, for its conversations (CONTAINER_CONVERSATIONS), with an empty folder over them in the
		// home folder. Without that cover, every turn could open all of them there.
		"--volume",
		`${home}:${CONTAINER_CONVERSATIONS.replace(/\/[^/]+$/, "")}`,
		"--tmpfs",
		`${CONTAINER_HOME}/.conversations:size=4k,mode=0555`,
		...(config.isolateConversations
			? []
			: ["--env", "LADDU_CONVERSATIONS_OPEN=1"]),
		// Directories, not files: a file bind mount keeps the old inode when an editor replaces the
		// file. runtime/inside/launch.py reads these before every run.
		"--volume",
		`${config.workdir}:/opt/laddu/persona:ro`,
		// The deployment's AGENTS.local.md and skills.local/, when kept outside the persona folder.
		...local.flatMap(name => [
			"--mount",
			`type=bind,src=${config.localDir}/${name},dst=/opt/laddu/persona-local/${name},readonly`,
		]),
		"--volume",
		`${runtimeDir}:/opt/laddu/runtime:ro`,
		// Verified agent provider binaries and on-demand specialist tool bundles, read-only.
		"--volume",
		`${providerCacheDir(cacheDirOf(config))}:${CONTAINER_PROVIDERS_DIR}:ro`,
		"--volume",
		`${toolCacheDir(cacheDirOf(config))}:${CONTAINER_TOOLS_CACHE_DIR}:ro`,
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
	Bun.$`docker exec -d ${name} sh -c ${'if test -f "$HOME/.local/share/tailscale/ssh/authorized_keys"; then exec /opt/laddu/runtime/bin/confine /opt/laddu/runtime/bin/tailnet resume; fi'}`.quiet()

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
		// Their agent runs without them rather than not at all.
		await layOut({ teamId, userId }).catch(error =>
			console.warn(
				`[plugins] couldn't update ${teamId}-${userId}'s folder:`,
				error,
			),
		)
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
		await ensureFolders(name)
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
 * Makes sure laddu can write where it works. If ~/workspace goes missing from the volume (laddu
 * deleted it), Docker recreates the image's WORKDIR as root on the next start, and it makes the
 * conversations' folder as root the first time. The container has no capabilities, so a short-lived
 * root helper hands them back. Then files from before conversations had their own are moved, before
 * any turn runs.
 */
async function ensureFolders(name: string): Promise<void> {
	const ready =
		await Bun.$`docker exec ${name} sh -c ${`test -O ${CONTAINER_WORKDIR} && test -O ${CONTAINER_CONVERSATIONS} && test -e ${CONTAINER_CONVERSATIONS}/${MOVED}`}`
			.quiet()
			.nothrow()
	if (ready.exitCode === 0) return
	const folders = `${CONTAINER_WORKDIR} ${CONTAINER_CONVERSATIONS}`
	await Bun.$`docker run --rm --volumes-from ${name} --user root --cap-drop ALL --cap-add CHOWN --cap-add DAC_OVERRIDE --network none --entrypoint sh ${imageTag!} -c ${`mkdir -p ${folders} && chown laddu:laddu ${folders}`}`.quiet()
	await Bun.$`docker exec ${name} python3 -I -c ${MOVE_FILES}`.quiet()
	console.log(`[containers] ${name}: conversations have their own folders`)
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

/** Writes a file into one of a conversation's folders, creating parent directories. */
export async function writeIntoContainer(
	container: string,
	scope: string,
	path: string,
	data: Uint8Array,
): Promise<void> {
	await Bun.$`docker exec -i ${inConversation(container, scope)} sh -c ${'mkdir -p "$(dirname "$1")" && cat > "$1"'} sh ${path} < ${data}`.quiet()
}

export async function makeDirInContainer(
	container: string,
	scope: string,
	path: string,
): Promise<void> {
	await Bun.$`docker exec ${inConversation(container, scope)} mkdir -p ${path}`.quiet()
}

/** The regular files directly inside one of a conversation's folders, each read on demand. */
export async function listContainerDir(
	container: string,
	scope: string,
	dir: string,
) {
	const listing =
		await Bun.$`docker exec ${inConversation(container, scope)} find ${dir} -maxdepth 1 -type f -printf ${"%s %f\\n"}`
			.quiet()
			.nothrow()
			.text()
	return listing
		.split("\n")
		.filter(Boolean)
		.map(line => {
			const space = line.indexOf(" ")
			const name = line.slice(space + 1)
			// Up to 50 MB: not through the helper, where it would hold up the rest.
			const read = async () =>
				new Uint8Array(
					await Bun.$`docker exec ${inConversation(container, scope)} cat ${`${dir}/${name}`}`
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
