/**
 * Measures laddu's hot paths: `bun scripts/bench/run.ts [--json out.json] [--compare before.json]`.
 *
 * It runs the bot's own code against real containers (the light runtime image, which must already be
 * on this machine), with Slack replaced by a client that answers after SLACK_MS and the model by
 * codex-stub.py. Nothing reaches Slack or a model provider. Containers, volumes and data are its own
 * (LADDU_INSTANCE "perfbench", a temporary DATA_DIR) and are removed at the end; a running bot only
 * ever looks at its own instance's.
 *
 * Every number comes from two passes of the same scenarios: one timed, one with `docker` and `chmod`
 * wrapped on PATH to count the processes started (the wrapper costs time, so it isn't timed).
 */
import type { App } from "@slack/bolt"

const INSTANCE = "perfbench"
const TEAM = "TBENCH"
const BOT = "UBENCHBOT"
/** A round trip to Slack's Web API. Fixed, so a run only varies with laddu's own work. */
const SLACK_MS = 60
const here = Bun.fileURLToPath(new URL(".", import.meta.url))
const args = Bun.argv.slice(2)
const option = (name: string) => {
	const at = args.indexOf(name)
	return at < 0 ? undefined : args[at + 1]
}

type Result = {
	name: string
	unit: "ms" | "MB" | "KB"
	p50: number
	p95: number
	runs: number
	/** Per run, host processes included. */
	cpuMs?: number
	docker?: number
	processes?: number
	slack?: number
}

// ---- the parent: two passes, then the table -------------------------------------------------

async function cleanUp() {
	const names = (
		await Bun.$`docker ps --all --filter label=laddu.instance=${INSTANCE} --format ${"{{.Names}}"}`.text()
	)
		.split("\n")
		.filter(Boolean)
	if (names.length) await Bun.$`docker rm --force ${names}`.quiet()
	const volumes = (
		await Bun.$`docker volume ls --quiet --filter name=laddu-home-${INSTANCE}-`.text()
	)
		.split("\n")
		.filter(name => name.startsWith(`laddu-home-${INSTANCE}-`))
	if (volumes.length) await Bun.$`docker volume rm ${volumes}`.quiet()
}

async function pass(counting: boolean): Promise<Result[]> {
	const dir = (await Bun.$`mktemp -d`.text()).trim()
	try {
		const env: Record<string, string> = {
			PATH: Bun.env.PATH!,
			HOME: Bun.env.HOME!,
			DATA_DIR: `${dir}/data`,
			LADDU_INSTANCE: INSTANCE,
			SLACK_BOT_TOKEN: "xoxb-bench",
			SLACK_APP_TOKEN: "xapp-bench",
			OWNER_SLACK_USER_ID: "UBENCH0",
			ALLOWED_SLACK_USERS: "*",
			DESKTOP: "false",
			DESKTOP_VIEWER_PORT: "16900",
			MEMORY_REVIEW_EVERY: "0",
			BENCH_OUT: `${dir}/out.json`,
		}
		if (counting) {
			for (const name of ["docker", "chmod"]) {
				const real = Bun.which(name)!
				await Bun.write(
					`${dir}/bin/${name}`,
					`#!/bin/sh\necho ${name} >> ${dir}/spawned\nexec ${real} "$@"\n`,
				)
				await Bun.$`chmod 755 ${dir}/bin/${name}`
			}
			await Bun.write(`${dir}/spawned`, "")
			env.PATH = `${dir}/bin:${env.PATH}`
			env.BENCH_SPAWNED = `${dir}/spawned`
		}
		const child = Bun.spawn(
			[Bun.argv[0]!, "--no-env-file", `${here}run.ts`, "--child"],
			{ env, stdout: "ignore", stderr: "pipe" },
		)
		const errors = await new Response(child.stderr).text()
		if ((await child.exited) !== 0) throw new Error(errors.slice(-4000))
		return (await Bun.file(`${dir}/out.json`).json()) as Result[]
	} finally {
		await cleanUp()
		await Bun.$`rm -rf ${dir}`.quiet()
	}
}

async function parent() {
	await cleanUp()
	const timed = await pass(false)
	const counted = new Map((await pass(true)).map(one => [one.name, one]))
	const results = timed.map(one => ({
		...one,
		docker: counted.get(one.name)?.docker,
		processes: counted.get(one.name)?.processes,
	}))
	const out = option("--json")
	if (out) await Bun.write(out, JSON.stringify(results, null, "\t"))
	const baseline = option("--compare")
	const before = new Map(
		baseline
			? ((await Bun.file(baseline).json()) as Result[]).map(one => [
					one.name,
					one,
				])
			: [],
	)
	const n = (value: number | undefined) =>
		value === undefined
			? "–"
			: value >= 100
				? value.toFixed(0)
				: value >= 1
					? value.toFixed(1)
					: value.toFixed(3)
	const pair = (was: number | undefined, is: number | undefined) =>
		baseline ? `${n(was)} → ${n(is)}` : n(is)
	console.log(
		`| Scenario | p50 | p95 | ${baseline ? "p50 speedup | " : ""}CPU ms | docker processes | all processes | Slack calls |`,
	)
	console.log(`|---|---|---|${baseline ? "---|" : ""}---|---|---|---|`)
	for (const one of results) {
		const was = before.get(one.name)
		const cells = [
			`${one.name} (${one.unit})`,
			pair(was?.p50, one.p50),
			pair(was?.p95, one.p95),
			...(baseline
				? [
						was
							? `**${(was.p50 / Math.max(one.p50, 0.0001)).toFixed(1)}x**`
							: "new",
					]
				: []),
			pair(was?.cpuMs, one.cpuMs),
			pair(was?.docker, one.docker),
			pair(was?.processes, one.processes),
			pair(was?.slack, one.slack),
		]
		console.log(`| ${cells.join(" | ")} |`)
	}
}

// ---- the child: the scenarios ----------------------------------------------------------------

async function child() {
	const results: Result[] = []
	const { paths, loadBotConfig } = await import("../../src/config")
	const spawnLog = Bun.env.BENCH_SPAWNED
	const spawned = async () => {
		if (!spawnLog) return { docker: 0, processes: 0 }
		const lines = (await Bun.file(spawnLog).text())
			.split("\n")
			.filter(Boolean)
		return {
			docker: lines.filter(line => line === "docker").length,
			processes: lines.length,
		}
	}
	/** CPU of this process and of the processes it started and reaped, in ms. */
	const cpu = async () => {
		const stat = await Bun.file("/proc/self/stat").text()
		const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ")
		return fields.slice(11, 15).reduce((sum, t) => sum + Number(t), 0) * 10
	}
	const memory = async (kind: "VmRSS" | "VmHWM") =>
		(Number(
			(await Bun.file("/proc/self/status").text()).match(
				new RegExp(`${kind}:\\s+(\\d+)`),
			)![1],
		) *
			1024) /
		1e6

	let slackCalls = 0
	const record = (
		name: string,
		unit: Result["unit"],
		values: number[],
		extra: Partial<Result> = {},
	) => {
		const sorted = values.toSorted((a, b) => a - b)
		results.push({
			name,
			unit,
			p50: sorted[Math.floor((sorted.length - 1) * 0.5)]!,
			p95: sorted[Math.ceil((sorted.length - 1) * 0.95)]!,
			runs: sorted.length,
			...extra,
		})
	}
	/** Times `run`; what it returns, if a number, is the time instead (e.g. to the first token). */
	const measure = async (
		name: string,
		timedRuns: number,
		run: (index: number) => Promise<unknown>,
		/** Between runs, not timed. */
		after: () => Promise<unknown> = async () => {},
	) => {
		// Processes are the same every time; two runs are enough to count them.
		const runs = spawnLog ? Math.min(timedRuns, 2) : timedRuns
		const values: number[] = []
		const [cpuBefore, before] = [await cpu(), await spawned()]
		slackCalls = 0
		for (let i = 0; i < runs; i++) {
			const start = Bun.nanoseconds()
			const said = await run(i)
			values.push(
				typeof said === "number"
					? said
					: (Bun.nanoseconds() - start) / 1e6,
			)
			await after()
		}
		const [cpuAfter, now] = [await cpu(), await spawned()]
		record(name, "ms", values, {
			cpuMs: (cpuAfter - cpuBefore) / runs,
			docker: (now.docker - before.docker) / runs,
			processes: (now.processes - before.processes) / runs,
			slack: slackCalls / runs,
		})
	}

	// Slack: every method answers after SLACK_MS; `listeners` hear each call as it's made.
	const listeners = new Set<(method: string, args: any) => void>()
	let sequence = 0
	const answers: Record<string, (args: any) => unknown> = {
		"users.info": ({ user }) => ({
			user: { id: user, real_name: "Bench Person", tz: "Asia/Kolkata" },
		}),
		"users.list": () => ({
			members: [
				{ id: "UBENCH0", team_id: TEAM, real_name: "Bench Person" },
			],
		}),
		"conversations.info": ({ channel }) => ({
			channel: {
				id: channel,
				name: "bench",
				is_channel: true,
				is_private: false,
			},
		}),
		"conversations.members": () => ({
			members: ["UBENCH0", "UBENCH1", "UBENCH2"],
		}),
		"conversations.history": ({ latest }) => ({
			messages: [{ ts: latest, user: "UBENCH0", text: "How is it?" }],
		}),
		"conversations.replies": ({ ts }) => ({
			messages: [
				{ ts, user: "UBENCH0", text: "How is it?" },
				...(replies.get(ts) ?? []).map(reply => ({
					ts: reply,
					user: "UBENCH0",
					text: "And now?",
				})),
			],
		}),
	}
	/** What was said in each thread after its first message. */
	const replies = new Map<string, string[]>()
	const call = async (method: string, args: any) => {
		slackCalls++
		for (const listener of listeners) listener(method, args)
		await Bun.sleep(SLACK_MS)
		return {
			ok: true,
			ts: `1800000000.${String(++sequence).padStart(6, "0")}`,
			...(answers[method]?.(args) as object),
		}
	}
	const group = (prefix: string): any =>
		new Proxy(() => {}, {
			get: (_, name) =>
				name === "then"
					? undefined
					: group(
							prefix ? `${prefix}.${String(name)}` : String(name),
						),
			apply: (_, __, [first, second]) =>
				prefix === "apiCall"
					? call(first, second)
					: call(prefix, first ?? {}),
		})
	const client = group("") as App["client"]
	/** When Slack is next asked for one of these, in ms from now. */
	const next = (match: (method: string, args: any) => boolean) => {
		const start = Bun.nanoseconds()
		return new Promise<number>((resolve, reject) => {
			const expiry = setTimeout(
				() => reject(new Error("Slack was never asked")),
				60_000,
			)
			const listener = (method: string, args: any) => {
				if (!match(method, args)) return
				clearTimeout(expiry)
				listeners.delete(listener)
				resolve((Bun.nanoseconds() - start) / 1e6)
			}
			listeners.add(listener)
		})
	}

	// ---- state files, as a busy workspace's --------------------------------------------------

	const { writeJsonPrivate } = await import("../../src/files")
	const sessions = await import("../../src/sessions")
	const thread = (i: number) =>
		sessions.sessionKey(
			`C${1000 + (i % 40)}`,
			`17900${i}.000100`,
			"UBENCH0",
		)
	await writeJsonPrivate(
		paths.sessions,
		Object.fromEntries(
			Array.from({ length: 2000 }, (_, i) => [
				thread(i),
				{
					agent: "codex",
					threadId: crypto.randomUUID(),
					lastSeenTs: `17900${i}.000100`,
				},
			]),
		),
	)
	const minutes = ["*/15 * * * *", "0 9 * * 1", "30 18 * * 1-5", "0 9 1 * *"]
	const zones = ["Asia/Kolkata", "America/New_York", "Europe/London"]
	const jobs = Array.from({ length: 300 }, (_, i) => ({
		id: `job${i}`,
		teamId: TEAM,
		userId: i < 8 ? "UBENCH0" : `U${i}`,
		name: `Report ${i}`,
		task: "Summarize the channel. ".repeat(10),
		cron: minutes[i % minutes.length]!,
		timezone: zones[i % zones.length]!,
		post: "dm" as const,
		channel: "C1000",
		threadTs: "1790000000.000100",
		createdAt: "2026-10-01T00:00:00.000Z",
	}))
	await writeJsonPrivate(`${paths.dataDir}/schedules.json`, jobs)
	const rulesFile = `${paths.dataDir}/slack-automations.json`
	await writeJsonPrivate(rulesFile, {
		rules: Array.from({ length: 60 }, (_, i) => ({
			id: `rule${i}`,
			teamId: TEAM,
			userId: i < 4 ? "UBENCH0" : `U${i}`,
			name: `Rule ${i}`,
			event: "message",
			channel: `C${2000 + i}`,
			action: "message",
			text: "Thanks!",
			enabled: true,
			createdAt: "2026-10-01T00:00:00.000Z",
		})),
		deliveries: Array.from({ length: 1000 }, (_, i) => ({
			id: `delivery${i}`,
			ruleId: `rule${i % 60}`,
			event: {
				id: `Ev${i}`,
				type: "message",
				teamId: TEAM,
				channel: `C${2000 + (i % 60)}`,
				text: "A message someone wrote in a channel. ".repeat(6),
			},
			state: "done",
			attempts: 1,
			due: Date.now(),
			createdAt: Date.now(),
		})),
	})

	await sessions.getSession("load it")
	await measure("Save a conversation pointer (2,000 threads)", 40, i =>
		sessions.saveSession(thread(i), {
			agent: "codex",
			threadId: "changed",
			lastSeenTs: "1",
		}),
	)
	const inflight = await import("../../src/inflight")
	await Promise.all(
		Array.from({ length: 10 }, async (_, i) => {
			await inflight.markStarted(`busy${i}`, {
				channel: "C1000",
				ts: `17900${i}.1`,
				isDm: false,
				teamId: TEAM,
				userId: `UBUSY${i}`,
				text: "Work on this",
			})
			await inflight.beginCheckpoint(`busy${i}`, {
				agent: "codex",
				audience: "public",
				sourceTs: `17900${i}.1`,
				shown: "What it said so far. ".repeat(400),
			})
		}),
	)
	await measure("Checkpoint 50 progress updates at once", 20, i =>
		Promise.all(
			Array.from({ length: 50 }, (_, step) =>
				inflight.updateCheckpoint(`busy${step % 10}`, point => {
					point.steps = [
						{
							id: `${i}`,
							title: `Step ${step}`,
							status: "complete",
						},
					]
				}),
			),
		),
	)
	for (let i = 0; i < 10; i++) await inflight.markDone(`busy${i}`)

	// ---- schedules and automations -------------------------------------------------------------

	const { nextRun, dueNow } = await import("../../src/scheduler")
	await measure("Next run of a weekly task", 20, async i =>
		nextRun(
			{ cron: "0 9 * * 1", timezone: zones[i % 3]! },
			new Date("2026-12-22T00:00:00Z"),
		),
	)
	await measure("Next run of a task that has none soon", 5, async i =>
		nextRun(
			{ cron: "0 9 30 2 *", timezone: zones[i % 3]! },
			new Date("2026-12-22T00:00:00Z"),
		),
	)
	await measure("Scheduler check, 300 tasks", 50, async i => {
		const now = new Date(Date.UTC(2026, 11, 22, 3, i))
		for (const job of jobs) dueNow(job, now)
	})
	const { SlackAutomations } = await import("../../src/slack/automations")
	const automations = new SlackAutomations(client, BOT, {
		file: rulesFile,
		allowed: () => true,
	})
	await measure("Automations idle check (every 5 s)", 50, () =>
		automations.tick(),
	)
	await measure("Slack message no automation wants", 50, i =>
		automations.receive(TEAM, `EvNew${i}`, {
			type: "message",
			channel: "C1000",
			ts: `1800${i}.1`,
			user: "UBENCH1",
			text: "Lunch?",
		}),
	)

	// ---- containers ----------------------------------------------------------------------------

	const config = loadBotConfig()
	const containers = await import("../../src/agent/containers")
	const { startBotApi } = await import("../../src/agent/bot-api")
	const { runTool } = await import("../../src/agent/tools")
	await containers.prepareDocker(config)
	const { SlackForms } = await import("../../src/slack/forms")
	startBotApi(await containers.bridgeGateway(), {
		config,
		client,
		slack: { automations, forms: new SlackForms(client) },
	})
	const people = ["UBENCH0", "UBENCH1", "UBENCH2"].map(userId => ({
		teamId: TEAM,
		userId,
	}))
	const stub = Bun.file(`${here}codex-stub.py`)
	const startUp = async ({ teamId, userId }: (typeof people)[number]) => {
		const name = await containers.ensureContainer(config, teamId, userId)
		// This benchmark's own container: its codex becomes the stub.
		await Bun.$`docker exec --interactive --user root ${name} sh -c ${"rm -f /opt/codex/bin/codex && cat > /opt/codex/bin/codex && chmod 755 /opt/codex/bin/codex"} < ${stub}`.quiet()
	}
	await Promise.all(people.map(startUp))
	await measure("Startup: write the containers' commands", 5, () =>
		containers.prepareDocker(config),
	)
	await measure("Startup: end leftover runs (3 containers)", 5, () =>
		containers.stopOrphanedRuns(TEAM),
	)
	const me = people[0]!
	await measure("Find a running container", 20, () =>
		containers.ensureContainer(config, me.teamId, me.userId),
	)
	await measure("Run a laddu command (memory json)", 20, () =>
		runTool(config, me, ["memory", "json"]),
	)

	// ---- Slack: turns and the Home tab ---------------------------------------------------------

	type Handler = (args: any) => Promise<void>
	const events = new Map<string, Handler>()
	const actions: [string | RegExp, Handler][] = []
	let onMessage!: Handler
	const app = {
		client,
		event: (name: string, handler: Handler) => {
			const earlier = events.get(name)
			events.set(
				name,
				earlier
					? async args =>
							void (await Promise.all([
								earlier(args),
								handler(args),
							]))
					: handler,
			)
		},
		message: (handler: Handler) => (onMessage = handler),
		action: (id: string | RegExp, handler: Handler) =>
			actions.push([id, handler]),
		view: () => {},
		command: () => {},
		shortcut: () => {},
	} as unknown as App
	const { registerHandlers } = await import("../../src/slack/handlers")
	registerHandlers(app, config, BOT, {
		automations,
		forms: { register: () => {} } as never,
	})
	const names = await Promise.all(
		people.map(({ teamId, userId }) =>
			containers.ensureContainer(config, teamId, userId),
		),
	)
	const children = async () =>
		(
			await Promise.all(
				(
					await Array.fromAsync(
						new Bun.Glob("*/children").scan("/proc/self/task"),
					)
				).map(path =>
					Bun.file(`/proc/self/task/${path}`)
						.text()
						.catch(() => ""),
				),
			)
		)
			.join(" ")
			.split(" ")
			.filter(Boolean)
	/** Process IDs in the containers, from the engine: asking with `docker` would be a process itself. */
	const inside = () =>
		Promise.all(
			names.map(async name => {
				const answer = await fetch(
					`http://docker/containers/${name}/top?ps_args=-eo%20pid`,
					{ unix: "/var/run/docker.sock" },
				)
				return answer.text()
			}),
		)
	/**
	 * Waits until nothing this bot started comes or goes, here or in the containers: a turn's history,
	 * tabs built ahead. What stays is what it keeps ready for the next request.
	 */
	const settle = async () => {
		let before = ""
		for (let still = 0; still < 4;) {
			await Bun.sleep(50)
			const now = JSON.stringify(
				await Promise.all([children(), inside()]),
			)
			still = now === before ? still + 1 : 0
			before = now
		}
	}
	/** What stays open for each person between turns: `docker` commands here, helpers in their container. */
	const keptReady = async (when: string) => {
		const pss = (rollup: string) =>
			[...rollup.matchAll(/^Pss:\s+(\d+)/gm)].reduce(
				(sum, [, kb]) => sum + (Number(kb) * 1024) / 1e6,
				0,
			)
		const here = await Promise.all(
			(await children()).map(pid =>
				Bun.file(`/proc/${pid}/smaps_rollup`)
					.text()
					.catch(() => ""),
			),
		)
		const there = await Promise.all(
			names.map(name =>
				Bun.$`docker exec ${name} sh -c ${"for p in /proc/[0-9]*; do tr '\\0' ' ' < $p/cmdline | grep -q 'runtime/[i]nside/' && cat $p/smaps_rollup; done 2>/dev/null; true"}`.text(),
			),
		)
		const [onHost, inContainers] = [here, there].map(
			all => pss(all.join("\n")) / names.length,
		) as [number, number]
		record(`Kept ready per person, ${when}: on this machine`, "MB", [
			onHost,
		])
		record(`Kept ready per person, ${when}: in their container`, "MB", [
			inContainers,
		])
	}
	let asked = 0
	const finished: number[] = []
	const newTs = () => `18100${String(++asked).padStart(5, "0")}.000100`
	/** Someone asks something; when Slack is first given words of the answer. */
	const askIn = async ({
		channel = "DBENCH",
		person = me,
		thread,
		text = "How is it?",
	}: {
		channel?: string
		person?: typeof me
		thread?: string
		text?: string
	} = {}) => {
		const ts = newTs()
		if (thread) replies.set(thread, [...(replies.get(thread) ?? []), ts])
		const root = thread ?? ts
		const first = next(
			(method, args) =>
				/^chat\.(startStream|postMessage)$/.test(method) &&
				args.thread_ts === root,
		)
		const done = next(method => method === "chat.stopStream")
		const idle = next(
			(method, args) =>
				method === "agents.sessions.setStatus" &&
				args.status === "active" &&
				args.thread_ts === root,
		)
		const message = {
			ts,
			...(thread ? { thread_ts: thread } : {}),
			user: person.userId,
			channel,
			text,
		}
		const context = { teamId: person.teamId }
		if (channel.startsWith("D"))
			await onMessage({
				message: { ...message, channel_type: "im" },
				client,
				context,
			})
		else
			await events.get("app_mention")!({
				event: { ...message, text: `<@${BOT}> ${text}` },
				client,
				context,
			})
		const times = { first: await first, done: await done }
		await idle
		finished.push(times.done)
		return times.first
	}
	/** As after a while without anything from them: nothing is kept ready in the container. */
	const breakOff = async () => {
		await settle()
		await Bun.$`docker exec ${await containers.ensureContainer(config, me.teamId, me.userId)} pkill -f /runtime/inside/`
			.quiet()
			.nothrow()
		await settle()
	}
	await askIn()
	await settle()
	finished.length = 0
	await measure("DM → first words in Slack", 15, () => askIn(), settle)
	record("DM → finished answer", "ms", finished)
	await breakOff()
	await measure("DM after a break → first words", 5, () => askIn(), breakOff)
	const conversation = newTs()
	await askIn({ thread: conversation })
	await settle()
	await measure(
		"DM follow-up in a thread → first words",
		10,
		() => askIn({ thread: conversation }),
		settle,
	)
	await askIn({ channel: "C1000" })
	await settle()
	await measure(
		"Channel mention → first words",
		10,
		() => askIn({ channel: "C1000" }),
		settle,
	)
	await measure(
		"First mention in someone's thread → first words",
		10,
		() => askIn({ channel: "C1000", thread: newTs() }),
		settle,
	)
	const together: number[] = []
	await Promise.all(
		people.map(person => askIn({ person, channel: `D${person.userId}` })),
	)
	await settle()
	await keptReady("after a turn")
	await measure(
		"12 DMs at once, 3 people → all have first words",
		5,
		async () => {
			const all = await Promise.all(
				Array.from({ length: 12 }, (_, i) =>
					askIn({
						person: people[i % 3]!,
						channel: `D${people[i % 3]!.userId}`,
					}),
				),
			)
			together.push(...all)
			return Math.max(...all)
		},
		settle,
	)
	record("12 DMs at once, 3 people → first words, each", "ms", together)
	record(
		"12 DMs at once, the first time → first words, each",
		"ms",
		together.slice(0, 12),
	)
	await keptReady("after 4 turns at once")
	finished.length = 0
	await measure(
		"Answer of 4,000 pieces, written at once → finished",
		5,
		async () => {
			await askIn({ text: "Write it all out" })
			return finished.at(-1)!
		},
		settle,
	)

	const published = () => next(method => method === "views.publish")
	const openHome = (person: (typeof people)[number]) =>
		events.get("app_home_opened")!({
			event: { tab: "home", user: person.userId },
			client,
			context: { teamId: person.teamId },
		})
	const click = (id: string, value: string, person = me) =>
		actions.find(([known]) =>
			typeof known === "string" ? known === id : known.test(id),
		)![1]({
			ack: async () => {},
			client,
			action: { action_id: id, value },
			body: {
				type: "block_actions",
				user: { id: person.userId, team_id: person.teamId },
				team: { id: person.teamId },
				trigger_id: "bench",
				view: { id: "V1", type: "home" },
			},
		})
	await measure(
		"Home: first open, until something shows",
		3,
		async i => {
			const shown = published()
			void openHome(people[i]!)
			return shown
		},
		settle,
	)
	await measure("Home: open again", 10, () => openHome(me), settle)
	await click("home_tab_settings", "settings")
	await settle()
	await measure(
		"Home: open again on Settings",
		10,
		() => openHome(me),
		settle,
	)
	await measure(
		"Home: a click on Settings, until the page is redrawn",
		10,
		i => click("home_effort", i % 2 ? "low" : "high"),
		settle,
	)
	// Sign-in checks are kept for ten minutes; this is a visit after that.
	const clock = Date.now
	Date.now = () => clock() + 11 * 60_000
	await measure(
		"Home: open Settings after 11 minutes",
		1,
		() => openHome(me),
		settle,
	)
	Date.now = clock

	// ---- the web app ---------------------------------------------------------------------------

	const { startDesktopGateway } = await import("../../src/agent/desktop")
	const { createSession } = await import("../../src/web/sessions")
	const apis = await Promise.all([
		import("../../src/web/skills").then(found => found.skillsApi),
		import("../../src/web/keys").then(found => found.keysApi),
		import("../../src/web/automations").then(found => found.automationsApi),
		import("../../src/web/memory").then(found => found.memoryApi),
		import("../../src/web/settings").then(found => found.settingsApi),
	])
	const before = await memory("VmRSS")
	const gateway = startDesktopGateway(
		config,
		undefined,
		undefined,
		TEAM,
		async () => ({ active: true, name: "Bench" }),
		async (request, path, person) => {
			for (const api of apis) {
				const answer = await api(request, path, person, {
					config,
					client,
					automations,
					isAllowed: () => true,
				})
				if (answer) return answer
			}
			return null
		},
	)!
	const origin = "http://127.0.0.1:16900"
	const headers = {
		cookie: `laddu_session=${await createSession(me)}`,
		"accept-encoding": "gzip, deflate, br, zstd",
	}
	const get = async (path: string) => {
		const answer = await fetch(origin + path, {
			headers,
			decompress: false,
		})
		if (!answer.ok) throw new Error(`${path}: ${answer.status}`)
		return answer.bytes()
	}
	// As index.ts does once the bot is up, in versions that build the app ahead of the first visit.
	const web: { prepareApp?: () => Promise<void> } =
		await import("../../src/web/app")
	await web.prepareApp?.()
	await measure("Web: first page after a restart", 1, () => get("/skills"))
	const page = new TextDecoder().decode(
		await (await fetch(`${origin}/skills`, { headers })).bytes(),
	)
	const files = [...page.matchAll(/\/_laddu\/app-[^"]+/g)].map(
		([path]) => path,
	)
	let bytes = 0
	await measure("Web: page and its files, warm", 30, async () => {
		const all = await Promise.all(["/skills", ...files].map(get))
		bytes = all.reduce((sum, file) => sum + file.length, 0)
	})
	record("Web: page and its files, on the wire", "KB", [bytes / 1000])
	const reads = [
		"/api/me",
		"/api/skills",
		"/api/automations",
		"/api/keys",
		"/api/memory",
		"/api/skills/targets",
		"/api/settings/agent",
		"/api/settings/look",
		"/api/settings/connections",
		"/api/settings/tools",
	]
	await measure("Web: everything the app reads when opened", 10, () =>
		Promise.all(reads.map(get)),
	)
	await measure("Web: /api/memory", 10, () => get("/api/memory"))
	await measure("Web: /api/automations", 10, () => get("/api/automations"))
	Bun.gc(true)
	await Bun.sleep(500)
	record("Bot memory added by serving the web app", "MB", [
		(await memory("VmRSS")) - before,
	])
	record("Bot memory at the end", "MB", [await memory("VmRSS")])
	record("Bot memory at its peak", "MB", [await memory("VmHWM")])
	gateway.stop()

	await Bun.write(Bun.env.BENCH_OUT!, JSON.stringify(results))
	process.exit(0)
}

await (args.includes("--child") ? child() : parent())
