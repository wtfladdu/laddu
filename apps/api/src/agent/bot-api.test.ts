import { afterAll, beforeEach, expect, spyOn, test } from "bun:test"
import type { App } from "@slack/bolt"
import type { BotConfig } from "../config"
import type { PendingContinuation } from "../slack/continuations"

// Keep sign-ins created by these tests away from any deployment's tokens.
const dataDir = (await Bun.$`mktemp -d`.text()).trim()
const previousDataDir = Bun.env.DATA_DIR
Bun.env.DATA_DIR = dataDir
const { callerCredential, startBotApi } = await import("./bot-api")
const { withReaction } = await import("./bot-api")
const { computerInUse, sendDesktopLink } = await import("./desktop")
const { oauthCallback } = await import("../slack/user-tokens")
const microsoft = await import("../../plugins/lib/microsoft")
const {
	clearApprovals,
	forgetWords,
	hearWords,
	registerApprovals,
	resetApprovalsCache,
} = await import("../slack/approvals")
const { sessionKey } = await import("../sessions")
const { setPreferences } = await import("../preferences")
const { clearTurnAttribution, setTurnAttribution } =
	await import("../attribution")
const { setSystemName } = await import("../slack/system")
const { repoChannel, setRepoChannel } = await import("../slack/repo-channels")
const inflight = await import("../inflight")
const { clearSignInContinuations, registerSignInResume } =
	await import("../slack/continuations")
if (previousDataDir === undefined) delete Bun.env.DATA_DIR
else Bun.env.DATA_DIR = previousDataDir

const caller = {
	teamId: "T00000001",
	userId: "U00000001",
	channel: "D00000001",
	threadTs: "1792100000.000001",
	scheduled: false,
}
const settings = {
	clientId: "test-client",
	clientSecret: "test-secret",
	redirectUrl: "https://laddu.example.com/slack/oauth",
}
const posts: Record<string, unknown>[] = []
const ephemerals: Record<string, unknown>[] = []
const updates: Record<string, unknown>[] = []
const opens: Record<string, unknown>[] = []
const slackCalls: { method: string; args: Record<string, unknown> }[] = []
const client = {
	apiCall: async (method: string, args: Record<string, unknown>) => {
		slackCalls.push({ method, args })
		return {
			ok: true,
			ts: "1792100000.000010",
			response_metadata: { next_cursor: "next" },
		}
	},
	users: {
		info: async ({ user }: { user: string }) => ({
			user: {
				id: user,
				team_id: caller.teamId,
				real_name: "Test Person",
				profile: { email: "person@example.com" },
			},
		}),
	},
	chat: {
		postMessage: async (args: Record<string, unknown>) => {
			posts.push(args)
			return {
				ok: true,
				ts: `1792100000.${String(posts.length).padStart(6, "0")}`,
			}
		},
		update: async (args: Record<string, unknown>) => {
			updates.push(args)
			return { ok: true }
		},
		postEphemeral: async (args: Record<string, unknown>) => {
			ephemerals.push(args)
			return { ok: true }
		},
	},
	conversations: {
		info: async () => ({
			channel: { id: caller.channel, is_member: true },
		}),
		members: async () => ({ members: [caller.userId] }),
		replies: async () => ({ messages: [] }),
		open: async (args: Record<string, unknown>) => {
			opens.push(args)
			return { channel: { id: "D00000002" } }
		},
	},
} as unknown as App["client"]
const { SlackAutomations } = await import("../slack/automations")
const { SlackForms } = await import("../slack/forms")
const slackFeatures = {
	automations: new SlackAutomations(client, "U_LADDU", {
		file: `${dataDir}/rules.json`,
	}),
	forms: new SlackForms(client, `${dataDir}/forms.json`),
}
// Set up in the environment, as on bots from before plugins: they're on without anyone doing anything.
const pluginEnv = {
	MICROSOFT_CLIENT_ID: "test-ms-client",
	CODECOMMIT_PROFILES: `${caller.userId}=test-aws`,
	AWS_CLI_PATH: `${dataDir}/aws`,
}
Object.assign(Bun.env, pluginEnv)
const { loadPlugins } = await import("../plugins/registry")
await loadPlugins({ localDir: dataDir })
const api = startBotApi("127.0.0.1", {
	client,
	slack: slackFeatures,
	config: {
		desktop: true,
		desktopViewer: {
			publicUrl: "https://desktop.example.com",
			tailnetUsers: new Map<string, string>(),
		},
		artifacts: {
			publicUrl: "https://desktop.example.com",
			ownHost: null,
			days: 90,
			s3: null,
		},
		slackSignIn: settings,
		proactiveDailyRuns: 48,
	} as unknown as BotConfig,
})
const credential = callerCredential(caller)

beforeEach(() => {
	posts.length = 0
	ephemerals.length = 0
	updates.length = 0
	opens.length = 0
	slackCalls.length = 0
})
afterAll(async () => {
	for (const name of Object.keys(pluginEnv)) delete Bun.env[name]
	await loadPlugins({ localDir: dataDir }, { dir: `${dataDir}/no-plugins` })
	await Bun.$`rm -rf ${dataDir}`.quiet()
})

function dm(
	scheduled = false,
	text = "Please send a status update.",
	asked = false,
) {
	return fetch(`${api.url}/slack/dm`, {
		method: "POST",
		headers: {
			"content-type": "application/json",
			"x-laddu-caller": callerCredential({ ...caller, scheduled }),
			...(asked ? { "x-laddu-asked": "1" } : {}),
		},
		body: JSON.stringify({ to: "U00000002", text }),
	})
}

test("unconnected DM exits cleanly and sends only the sender a sign-in link", async () => {
	const command = Bun.spawn(
		[
			"python3",
			Bun.fileURLToPath(new URL("../../runtime/slack", import.meta.url)),
			"dm",
			"U00000002",
			"Please send a status update.",
		],
		{
			env: { ...Bun.env, LADDU_API: api.url, LADDU_CALLER: credential },
			stdout: "pipe",
			stderr: "pipe",
		},
	)
	const output = await new Response(command.stdout).text()
	expect(await command.exited).toBe(0)
	expect(output).toContain("Not sent yet:")
	expect(posts).toHaveLength(1)
	// Where they asked (their DM with laddu here), not somewhere else.
	expect(posts[0]?.channel).toBe(caller.channel)
	expect(posts[0]?.text).toContain("https://slack.com/oauth/v2/authorize?")
	expect(opens).toHaveLength(0)
})

test("scheduled runs cannot start sign-in or send an unconnected DM", async () => {
	const response = await dm(true)
	expect(response.status).toBe(400)
	expect(posts).toHaveLength(0)
	expect(opens).toHaveLength(0)
})

test("invalid messages do not start sign-in", async () => {
	const response = await dm(false, " ")
	expect(response.status).toBe(400)
	expect(posts).toHaveLength(0)
	expect(opens).toHaveLength(0)
})

test("unsigned requests cannot send messages or sign-in links", async () => {
	const response = await fetch(`${api.url}/slack/dm`, { method: "POST" })
	expect(response.status).toBe(401)
	expect(posts).toHaveLength(0)
})

test("after sign-in, the DM uses the sender's token and their conversation", async () => {
	await dm()
	const link = /(https:\/\/slack\.com\/oauth\/v2\/authorize\?\S+)/.exec(
		String(posts[0]?.text),
	)![1]!
	const state = new URL(link).searchParams.get("state")!
	const exchange = spyOn(globalThis, "fetch").mockResolvedValueOnce(
		Response.json({
			ok: true,
			team: { id: caller.teamId },
			authed_user: {
				id: caller.userId,
				access_token: "test-user-token",
				scope: "chat:write,im:write",
			},
		}),
	)
	try {
		const resumed: PendingContinuation[] = []
		registerSignInResume(entry => {
			resumed.push(entry)
		})
		const response = await oauthCallback(
			new Request(
				`${settings.redirectUrl}?state=${state}&code=test-code`,
			),
			settings,
			client,
		)
		expect(response.status).toBe(200)
		expect(await response.text()).toContain("picking up your request now")
		expect(resumed).toHaveLength(1)
		expect(resumed[0]).toMatchObject({
			kind: "answer",
			provider: "slack",
			asker: {
				teamId: caller.teamId,
				userId: caller.userId,
				channel: caller.channel,
				threadTs: caller.threadTs,
			},
		})
	} finally {
		registerSignInResume(null)
		clearSignInContinuations()
		exchange.mockRestore()
	}
	posts.length = 0
	// Sent as them, so it waits for their OK: buttons in their thread, nothing sent yet.
	const response = await dm()
	expect(response.status).toBe(428)
	expect(((await response.json()) as { text: string }).text).toContain(
		"needs their OK",
	)
	expect(opens).toHaveLength(0)
	expect(posts).toHaveLength(1)
	expect(posts[0]).toMatchObject({
		channel: caller.channel,
		thread_ts: caller.threadTs,
		text: "Needs your OK: send a Slack DM as them to U00000002",
	})
	expect(JSON.stringify(posts[0]?.blocks)).toContain("laddu_ok_allow")
})

test("connected scheduled posts default to laddu, keep explicit user approval, and isolate receipts", async () => {
	const runner = { ...caller, scheduled: true }
	const received: string[] = []
	const send = (key: string, as: string) =>
		fetch(`${api.url}/slack/api`, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				"x-laddu-caller": key,
			},
			body: JSON.stringify({
				method: "chat.postMessage",
				args: {
					channel: caller.channel,
					thread_ts: caller.threadTs,
					text: "*scheduled report*",
				},
				as,
			}),
		})
	await withReaction(
		runner,
		async key => {
			await withReaction(
				runner,
				async other => {
					expect(other).not.toBe(key)
					expect((await send(key, "auto")).status).toBe(200)
					expect(slackCalls.at(-1)?.args.token).toBeUndefined()
					expect((await send(key, "user")).status).toBe(428)
				},
				() => received.push("other"),
			)
		},
		(channel, thread, text) =>
			received.push([channel, thread, text].join("/")),
	)
	expect(received).toEqual([
		caller.channel + "/" + caller.threadTs + "/*scheduled report*",
	])
	const approvalBlocks = posts.at(-1)?.blocks as Record<string, unknown>[]
	const approvalId = (approvalBlocks[1] as { elements: { value: string }[] })
		.elements[0]!.value

	// Simulate bot restart: drop in-memory approvals without touching disk.
	resetApprovalsCache()
	const decisions: string[] = []
	let onAllow!: (args: unknown) => Promise<void>
	registerApprovals(
		{
			action: (id: string, handler: typeof onAllow) => {
				if (id === "laddu_ok_allow") onAllow = handler
			},
		} as unknown as App,
		(_approval, request) => decisions.push(request),
	)

	const click = () =>
		onAllow({
			ack: async () => {},
			body: {
				type: "block_actions",
				user: { id: caller.userId },
				channel: { id: caller.channel },
			},
			action: { value: approvalId },
			client,
		})

	await click()
	await click()
	expect(decisions).toHaveLength(0)
	expect(
		slackCalls.filter(
			call =>
				call.args.token === "test-user-token" &&
				call.args.text === "*scheduled report*",
		),
	).toHaveLength(1)
	await clearApprovals()
})

test("--asked skips their OK only when their own words this turn name the recipient", async () => {
	const key = sessionKey(caller.channel, caller.threadTs, caller.userId)
	const sentAsThem = () =>
		opens.filter(open => open.token === "test-user-token").length
	const waits = async (response: Response) => {
		expect(response.status).toBe(428)
		expect(sentAsThem()).toBe(0)
		posts.length = 0
	}
	try {
		// The header alone, from anything in the container, isn't enough.
		await waits(await dm(false, "Status update", true))
		// Their words are about something else (the DM came from a file, page or someone else).
		hearWords(key, "summarize the incident doc for me")
		await waits(await dm(false, "Status update", true))
		// Their words name the recipient, but laddu didn't say they asked: its own step, so it asks.
		forgetWords(key)
		hearWords(key, "DM <@U00000002> a status update")
		await waits(await dm(false, "Status update"))
		// A scheduled run in the same thread has no live words of theirs.
		await waits(await dm(true, "Status update", true))
		// They asked for exactly this.
		const response = await dm(false, "Status update", true)
		expect(response.status).toBe(200)
		expect(sentAsThem()).toBe(1)
		expect(posts.map(post => post.text)).not.toContain(
			"Needs your OK: send a Slack DM as them to U00000002",
		)
	} finally {
		forgetWords(key)
	}
})

test("expanded Slack CLI commands reach signed API tools and persisted rules", async () => {
	async function command(args: string[], signed = credential) {
		const child = Bun.spawn(
			[
				"python3",
				Bun.fileURLToPath(
					new URL("../../runtime/slack", import.meta.url),
				),
				...args,
			],
			{
				env: { ...Bun.env, LADDU_API: api.url, LADDU_CALLER: signed },
				stdout: "pipe",
				stderr: "pipe",
			},
		)
		const [out, err, exit] = await Promise.all([
			new Response(child.stdout).text(),
			new Response(child.stderr).text(),
			child.exited,
		])
		return { out, err, exit }
	}
	expect((await command(["capabilities"])).out).toContain('"availableAs"')
	const sent = await command([
		"send",
		"C00000001",
		"Requested message",
		"--as",
		"laddu",
	])
	expect(sent.exit, sent.err).toBe(0)
	expect(slackCalls).toEqual([
		{
			method: "chat.postMessage",
			args: { channel: "C00000001", text: "Requested message" },
		},
	])
	const denied = await command([
		"api",
		"search.messages",
		'{"query":"x","token":"override"}',
	])
	expect(denied.exit).toBe(1)
	expect(denied.err).toContain("Unsupported argument token")
	const forged = await command(
		["send", "C00000001", "Not authorized"],
		credential.replace(caller.userId, "U00000099"),
	)
	expect(forged.exit).toBe(1)
	expect(slackCalls).toHaveLength(1)
	const welcome = await command([
		"automate",
		"welcome",
		"C00000001",
		"Welcome <@{user}>!",
	])
	expect(welcome.exit, welcome.err).toBe(0)
	expect((await command(["automate", "list"])).out).toContain(
		"member_joined_channel",
	)
	const background = await command(
		["automate", "welcome", "C00000002", "Welcome!"],
		callerCredential({ ...caller, scheduled: true }),
	)
	expect(background.exit).toBe(1)
	expect(background.err).toContain("Background tasks")
})

test("coding tasks share cached repos, isolate worktrees and update PRs in both providers", async () => {
	const root = `${dataDir}/git`
	const bare = `${root}/test/Project/_git/Repo`
	const seed = `${dataDir}/seed`
	const nativeFetch = globalThis.fetch
	const token = spyOn(microsoft, "accessToken").mockResolvedValue(
		"test-ms-token",
	)
	const account = spyOn(microsoft, "account").mockResolvedValue({
		name: "Test Person",
		email: "person@example.com",
		refreshToken: "unused",
		tokens: {},
		devops: { organizations: ["test"], defaultOrganization: "test" },
	})
	const pullRequests: {
		pullRequestId: number
		status: string
		[key: string]: unknown
	}[] = []
	let upstreamPushes = 0
	const upstreamHeaders: Headers[] = []
	const awsHeaders: Headers[] = []
	const upstream = spyOn(globalThis, "fetch").mockImplementation(
		Object.assign(
			async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
				const request =
					input instanceof Request
						? new Request(input, init)
						: new Request(String(input), init)
				const url = new URL(request.url)
				const isAws =
					url.hostname === "git-codecommit.us-east-2.amazonaws.com"
				if (url.hostname !== "dev.azure.com" && !isAws)
					return nativeFetch(input, init)
				;(isAws ? awsHeaders : upstreamHeaders).push(request.headers)
				if (url.pathname.includes("/_apis/git/repositories/")) {
					if (/\/pullrequests(\/42)?$/.test(url.pathname)) {
						if (request.method === "POST") {
							const body = (await request.json()) as Record<
								string,
								unknown
							>
							pullRequests.push({
								...body,
								pullRequestId: 42,
								status: "active",
							})
							return Response.json(
								{ pullRequestId: 42 },
								{ status: 201 },
							)
						}
						if (request.method === "PATCH") {
							Object.assign(
								pullRequests[0]!,
								await request.json(),
							)
							return Response.json(pullRequests[0])
						}
						return Response.json({ value: pullRequests })
					}
					return Response.json({
						id: "repo-id",
						defaultBranch: "refs/heads/main",
					})
				}
				if (url.pathname.includes("/_git/Redirect/"))
					return new Response(null, {
						status: 302,
						headers: { location: "https://other.example.com" },
					})
				if (
					request.method === "POST" &&
					url.pathname.endsWith("git-receive-pack")
				)
					upstreamPushes++
				// A real Git smart HTTP server, without any external repo or network writes.
				const child = Bun.spawn(["git", "http-backend"], {
					env: {
						...Bun.env,
						GIT_PROJECT_ROOT: root,
						GIT_HTTP_EXPORT_ALL: "1",
						PATH_INFO: decodeURIComponent(url.pathname),
						QUERY_STRING: url.search.slice(1),
						REQUEST_METHOD: request.method,
						CONTENT_TYPE: request.headers.get("content-type") ?? "",
						HTTP_CONTENT_ENCODING:
							request.headers.get("content-encoding") ?? "",
						GIT_PROTOCOL: request.headers.get("git-protocol") ?? "",
					},
					stdin: new Uint8Array(await request.arrayBuffer()),
					stdout: "pipe",
					stderr: "pipe",
				})
				const bytes = new Uint8Array(
					await new Response(child.stdout).arrayBuffer(),
				)
				const error = await new Response(child.stderr).text()
				expect(await child.exited, error).toBe(0)
				let split = 0
				while (
					split < bytes.length &&
					!(
						bytes[split] === 13 &&
						bytes[split + 1] === 10 &&
						bytes[split + 2] === 13 &&
						bytes[split + 3] === 10
					)
				)
					split++
				const headers = new Headers()
				for (const line of new TextDecoder()
					.decode(bytes.subarray(0, split))
					.split("\r\n")) {
					const at = line.indexOf(":")
					if (at !== -1)
						headers.set(
							line.slice(0, at),
							line.slice(at + 1).trim(),
						)
				}
				return new Response(bytes.subarray(split + 4), {
					headers,
					status: Number(headers.get("status")?.split(" ")[0] ?? 200),
				})
			},
			{ preconnect: nativeFetch.preconnect },
		),
	)
	// As in their container: every command of the plugins they have on, in one folder.
	const { layoutFor } = await import("../plugins/layout")
	for (const [path, text] of await layoutFor(caller))
		if (path.startsWith("bin/")) {
			await Bun.write(`${dataDir}/${path}`, text)
			await Bun.$`chmod +x ${dataDir}/${path}`.quiet()
		}
	const ado = `${dataDir}/bin/ado`
	const env = {
		...Bun.env,
		LADDU_API: api.url,
		LADDU_CALLER: credential,
		LADDU_CODE_DIR: `${dataDir}/code`,
	}
	async function command(args: string[], cwd?: string, extraEnv = env) {
		const child = Bun.spawn(args, {
			cwd,
			env: extraEnv,
			stdout: "pipe",
			stderr: "pipe",
		})
		const [out, err, exit] = await Promise.all([
			new Response(child.stdout).text(),
			new Response(child.stderr).text(),
			child.exited,
		])
		return { out, err, exit }
	}
	async function checked(args: string[], cwd?: string) {
		const result = await command(args, cwd)
		expect(result.exit, result.err || result.out).toBe(0)
		return result.out.trim()
	}
	try {
		await checked(["git", "init", "--bare", "--initial-branch=main", bare])
		await checked(["git", "-C", bare, "config", "http.receivepack", "true"])
		await checked(["git", "init", "--initial-branch=main", seed])
		await checked(["git", "config", "user.name", "Test Person"], seed)
		await checked(
			["git", "config", "user.email", "person@example.com"],
			seed,
		)
		await Bun.write(`${seed}/README.md`, "Original\n")
		await Bun.write(`${seed}/remove.txt`, "Remove this\n")
		await checked(["git", "add", "."], seed)
		await checked(["git", "commit", "-m", "Initial"], seed)
		await checked(["git", "push", bare, "main"], seed)
		const main = await checked(["git", "rev-parse", "main"], seed)
		const [clone, second] = await Promise.all([
			checked([
				"python3",
				ado,
				"checkout",
				"https://test@dev.azure.com/test/Project/_git/Repo",
			]),
			checked([
				"python3",
				ado,
				"checkout",
				"https://dev.azure.com/test/Project/_git/Repo",
			]),
		])
		const path = /^Checkout: (.+)$/m.exec(clone)![1]!
		const secondPath = /^Checkout: (.+)$/m.exec(second)![1]!
		expect(second).not.toContain(`Checkout: ${path}\n`)
		expect(await Bun.file(`${path}/README.md`).text()).toBe("Original\n")
		const commonDir = await checked(
			["git", "rev-parse", "--path-format=absolute", "--git-common-dir"],
			path,
		)
		expect(
			await checked(
				[
					"git",
					"rev-parse",
					"--path-format=absolute",
					"--git-common-dir",
				],
				secondPath,
			),
		).toBe(commonDir)
		expect((await Bun.file(`${path}/.git`).stat()).isFile()).toBe(true)
		const config = await Bun.file(`${commonDir}/config`).text()
		expect(config).toContain("https://dev.azure.com/test/Project/_git/Repo")
		expect(config).not.toContain(credential)
		expect(config).not.toContain("test-ms-token")
		expect(await checked(["git", "config", "user.email"], path)).toBe(
			"person@example.com",
		)
		await checked(
			[
				"git",
				"config",
				"--worktree",
				"user.email",
				"second-task@example.com",
			],
			secondPath,
		)
		expect(await checked(["git", "config", "user.email"], path)).toBe(
			"person@example.com",
		)
		const bodyFile = `${dataDir}/pr.md`
		await Bun.write(
			bodyFile,
			"Fix the example.\n\nValidation: fixture checks passed.",
		)
		const publish = [
			"python3",
			ado,
			"pr",
			"--title",
			"Fix example",
			"--body-file",
			bodyFile,
		]
		expect((await command(publish, path)).err).toContain(
			"no committed changes",
		)
		await Bun.write(`${path}/README.md`, "Fixed\n")
		await checked(["git", "mv", "remove.txt", "renamed ü.txt"], path)
		const binary = new Uint8Array([0, 255, 1, 128, 17])
		await Bun.write(`${path}/binary.dat`, binary)
		expect((await command(publish, path)).err).toContain("must be clean")
		await checked(["git", "add", "."], path)
		expect(
			await checked(
				["git", "diff", "--cached", "--name-only"],
				secondPath,
			),
		).toBe("")
		expect(await Bun.file(`${secondPath}/README.md`).text()).toBe(
			"Original\n",
		)
		await checked(["git", "commit", "-m", "Fix example"], path)
		expect((await command(publish, secondPath)).err).toContain(
			"no committed changes",
		)
		const clicks = new Map<string, (args: unknown) => Promise<void>>()
		registerApprovals(
			{
				action: (
					id: string,
					handler: (args: unknown) => Promise<void>,
				) => clicks.set(id, handler),
			} as unknown as App,
			() => {
				throw new Error("Git already has a waiting caller")
			},
		)
		let allow = false
		const cards: string[] = []
		const postMessage = client.chat.postMessage
		using approvalPosts = spyOn(
			client.chat,
			"postMessage",
		).mockImplementation(async args => {
			const result = await postMessage(args)
			const card = JSON.stringify("blocks" in args ? args.blocks : [])
			cards.push(card)
			const id = JSON.parse(card)[1].elements[0].value
			const click = clicks.get(
				allow ? "laddu_ok_allow" : "laddu_ok_deny",
			)!
			setTimeout(
				() =>
					void click({
						ack: async () => {},
						body: {
							type: "block_actions",
							user: { id: caller.userId },
							channel: { id: caller.channel },
						},
						action: { value: id },
						client,
					}),
				5,
			)
			return result
		})
		const before = upstreamPushes
		expect((await command(publish, path)).exit).not.toBe(0)
		expect(upstreamPushes).toBe(before)
		expect(cards[0]).toContain("test/Project/_git/Repo")
		expect(cards[0]).toContain(
			await checked(["git", "rev-parse", "HEAD"], path),
		)
		allow = true
		const result = await checked(publish, path)
		expect(upstreamPushes).toBe(before + 1)
		expect(result).toContain(
			"https://dev.azure.com/test/Project/_git/repo-id/pullrequest/42",
		)
		expect(pullRequests).toHaveLength(1)
		expect(pullRequests[0]).toMatchObject({
			isDraft: true,
			targetRefName: "refs/heads/main",
			title: "Fix example",
			description:
				"Fix the example.\n\nValidation: fixture checks passed.",
		})
		const branch = await checked(["git", "branch", "--show-current"], path)
		expect(pullRequests[0]?.sourceRefName).toBe(`refs/heads/${branch}`)
		expect(await checked(["git", "-C", bare, "rev-parse", branch])).toBe(
			await checked(["git", "rev-parse", "HEAD"], path),
		)
		expect(
			await checked([
				"git",
				"-C",
				bare,
				"show",
				`${branch}:renamed ü.txt`,
			]),
		).toBe("Remove this")
		const blob = Bun.spawn(
			["git", "-C", bare, "show", `${branch}:binary.dat`],
			{ stdout: "pipe" },
		)
		expect(
			new Uint8Array(await new Response(blob.stdout).arrayBuffer()),
		).toEqual(binary)
		expect(await blob.exited).toBe(0)
		await Bun.write(`${path}/README.md`, "Follow-up fix\n")
		await checked(["git", "add", "README.md"], path)
		await checked(["git", "commit", "-m", "Follow-up fix"], path)
		await Bun.write(
			bodyFile,
			"Follow-up fix.\n\nValidation: updated checks passed.",
		)
		expect(await checked(publish, path)).toContain("Updated PR:")
		expect(pullRequests).toHaveLength(1)
		expect(pullRequests[0]?.description).toBe(
			"Follow-up fix.\n\nValidation: updated checks passed.",
		)
		expect(await checked(["git", "-C", bare, "rev-parse", branch])).toBe(
			await checked(["git", "rev-parse", "HEAD"], path),
		)

		const gitEnv = {
			...env,
			GIT_CONFIG_COUNT: "2",
			GIT_CONFIG_KEY_0: `url.${api.url}/ado/git/test/Project/_git/Repo.insteadOf`,
			GIT_CONFIG_VALUE_0: "https://dev.azure.com/test/Project/_git/Repo",
			GIT_CONFIG_KEY_1: `http.${api.url}/ado/git/test/Project/_git/Repo.extraHeader`,
			GIT_CONFIG_VALUE_1: `x-laddu-caller: ${credential}`,
		}
		const pushesBefore = upstreamPushes
		for (const refspec of [
			"HEAD:main",
			`:refs/heads/${branch}`,
			"HEAD:refs/heads/laddu/another-user/task",
		])
			expect(
				(
					await command(
						["git", "push", "origin", refspec],
						path,
						gitEnv,
					)
				).exit,
			).not.toBe(0)
		expect(upstreamPushes).toBe(pushesBefore)
		expect(await checked(["git", "-C", bare, "rev-parse", "main"])).toBe(
			main,
		)
		expect(
			upstreamHeaders.every(
				headers =>
					headers.get("authorization") === "Bearer test-ms-token",
			),
		).toBe(true)
		expect(
			upstreamHeaders.every(headers => !headers.has("x-laddu-caller")),
		).toBe(true)
		const redirects = await fetch(
			`${api.url}/ado/git/test/Project/_git/Redirect/info/refs?service=git-upload-pack`,
			{ headers: { "x-laddu-caller": credential } },
		)
		expect(redirects.status).toBe(502)
		const unsigned = await fetch(
			`${api.url}/ado/git/test/Project/_git/Repo/info/refs?service=git-upload-pack`,
		)
		expect(unsigned.status).toBe(401)
		const post = (body: string) =>
			fetch(
				`${api.url}/ado/git/test/Project/_git/Repo/git-receive-pack`,
				{
					method: "POST",
					headers: {
						"x-laddu-caller": credential,
						"content-type":
							"application/x-git-receive-pack-request",
					},
					body,
				},
			)
		const packet = (line: string) =>
			`${(line.length + 4).toString(16).padStart(4, "0")}${line}`
		const hash = "1".repeat(40)
		const beforeRefusal = upstreamPushes
		expect(
			(
				await post(
					`${packet(`${hash} ${hash} refs/heads/${branch}\0report-status\n`)}${packet(`${hash} ${hash} refs/heads/main\n`)}0000PACK`,
				)
			).status,
		).toBe(403)
		expect((await post("zzzz0000PACK")).status).toBe(403)
		expect(upstreamPushes).toBe(beforeRefusal)

		// Each new task fetches the latest base, including a branch absent from the initial clone.
		await Bun.write(`${seed}/README.md`, "Updated base\n")
		await checked(["git", "add", "README.md"], seed)
		await checked(["git", "commit", "-m", "Update base"], seed)
		await checked(["git", "push", bare, "main", "HEAD:release"], seed)
		const fresh = /^Checkout: (.+)$/m.exec(
			await checked([
				"python3",
				ado,
				"checkout",
				"https://dev.azure.com/test/Project/_git/Repo",
			]),
		)![1]!
		expect(await Bun.file(`${fresh}/README.md`).text()).toBe(
			"Updated base\n",
		)
		const release = /^Checkout: (.+)$/m.exec(
			await checked([
				"python3",
				ado,
				"checkout",
				"https://dev.azure.com/test/Project/_git/Repo",
				"--base",
				"release",
			]),
		)![1]!
		expect(
			await checked(
				[
					"git",
					"rev-parse",
					"--path-format=absolute",
					"--git-common-dir",
				],
				release,
			),
		).toBe(commonDir)
		expect(await Bun.file(`${release}/README.md`).text()).toBe(
			"Updated base\n",
		)
		expect(await checked(["git", "rev-parse", "HEAD"], secondPath)).toBe(
			main,
		)
		expect(await Bun.file(`${secondPath}/README.md`).text()).toBe(
			"Original\n",
		)
		const anotherUser = await command(
			[
				"python3",
				ado,
				"checkout",
				"https://dev.azure.com/test/Project/_git/Repo",
			],
			undefined,
			{
				...env,
				LADDU_CALLER: callerCredential({
					...caller,
					userId: "U00000099",
				}),
			},
		)
		expect(anotherUser.exit, anotherUser.err).toBe(0)
		const otherPath = /^Checkout: (.+)$/m.exec(anotherUser.out)![1]!
		expect(
			await checked(
				[
					"git",
					"rev-parse",
					"--path-format=absolute",
					"--git-common-dir",
				],
				otherPath,
			),
		).not.toBe(commonDir)
		const legacy = `${dataDir}/legacy`
		await checked(["git", "clone", "--branch", "main", bare, legacy])
		const legacyBranch = `laddu/${caller.userId.toLowerCase()}/legacy`
		await checked(["git", "checkout", "-b", legacyBranch], legacy)
		const taskFile = await checked(
			[
				"git",
				"rev-parse",
				"--path-format=absolute",
				"--git-path",
				"laddu-task.json",
			],
			path,
		)
		const legacyTask = {
			...((await Bun.file(taskFile).json()) as object),
			branch: legacyBranch,
			start: await checked(["git", "rev-parse", "HEAD"], legacy),
		}
		await Bun.write(
			`${legacy}/.git/laddu-task.json`,
			JSON.stringify(legacyTask),
		)
		expect((await command(publish, legacy)).err).toContain(
			"no committed changes",
		)
		token.mockResolvedValueOnce(null)
		const disconnected = await fetch(
			`${api.url}/ado/git/test/Project/_git/Repo/info/refs?service=git-upload-pack`,
			{ headers: { "x-laddu-caller": credential } },
		)
		expect(disconnected.status).toBe(409)
		pullRequests[0]!.status = "completed"
		expect((await command(publish, path)).err).toContain("closed PR")
		expect(upstreamPushes).toBe(beforeRefusal)

		// Exercise the CodeCommit CLI adapter and the same real Git transport end to end.
		await Bun.$`mkdir -p ${`${root}/v1/repos`}`.quiet()
		await Bun.$`ln -s ${bare} ${`${root}/v1/repos/Repo`}`.quiet()
		const awsState = `${dataDir}/aws-state.json`
		await Bun.write(
			`${dataDir}/aws`,
			`#!/usr/bin/env bun
const args = Bun.argv.slice(2)
const option = name => args[args.indexOf(name) + 1]
const action = args[args.indexOf("codecommit") + 1]
if (option("--profile") !== "test-aws") throw new Error("Wrong AWS profile")
const file = Bun.file(${JSON.stringify(awsState)})
let pr = await file.exists() ? await file.json() : null
if (action === "credential-helper") console.log("username=test-aws-user\\npassword=test-aws-signature")
else if (action === "get-repository") console.log(JSON.stringify({repositoryMetadata:{repositoryId:"aws-repo",defaultBranch:"main"}}))
else if (action === "list-pull-requests") console.log(JSON.stringify({pullRequestIds:pr ? [pr.pullRequestId] : []}))
else if (action === "get-pull-request") console.log(JSON.stringify({pullRequest:pr}))
else if (action === "create-pull-request") {
  const target = JSON.parse(option("--targets"))[0]
  pr = {pullRequestId:"43",pullRequestStatus:"OPEN",title:option("--title"),description:option("--description"),pullRequestTargets:[target]}
  await Bun.write(file,JSON.stringify(pr)); console.log(JSON.stringify({pullRequest:pr}))
} else if (action === "update-pull-request-title" || action === "update-pull-request-description") {
  if(action.endsWith("title")) pr.title=option("--title"); else pr.description=option("--description")
  await Bun.write(file,JSON.stringify(pr)); console.log(JSON.stringify({pullRequest:pr}))
} else throw new Error("Unexpected CodeCommit action: " + action)
`,
		)
		await Bun.$`chmod 755 ${`${dataDir}/aws`}`.quiet()
		const code = `${dataDir}/bin/code`
		const awsClone = await checked([
			"python3",
			code,
			"checkout",
			"https://git-codecommit.us-east-2.amazonaws.com/v1/repos/Repo",
		])
		const awsPath = /^Checkout: (.+)$/m.exec(awsClone)![1]!
		await Bun.write(`${awsPath}/README.md`, "CodeCommit fix\n")
		await checked(["git", "add", "README.md"], awsPath)
		await checked(
			["git", "commit", "-m", "Fix CodeCommit example"],
			awsPath,
		)
		const awsPublish = [
			"python3",
			code,
			"pr",
			"--title",
			"Fix CodeCommit example",
			"--body-file",
			bodyFile,
		]
		expect(await checked(awsPublish, awsPath)).toContain(
			"/codecommit/repositories/Repo/pull-requests/43?region=us-east-2",
		)
		expect(cards.at(-1)).toContain(
			"git-codecommit.us-east-2.amazonaws.com/v1/repos/Repo",
		)
		const awsPr = (await Bun.file(awsState).json()) as {
			pullRequestId: string
			title: string
			description: string
			pullRequestStatus: string
		}
		expect(awsPr.pullRequestId).toBe("43")
		expect(awsPr.title).toBe("Fix CodeCommit example")
		await Bun.write(bodyFile, "Updated CodeCommit checks.")
		await checked(awsPublish, awsPath)
		expect((await Bun.file(awsState).json()).description).toBe(
			"Updated CodeCommit checks.",
		)
		expect(
			awsHeaders.every(
				headers =>
					headers.get("authorization") ===
					`Basic ${btoa("test-aws-user:test-aws-signature")}`,
			),
		).toBe(true)
		expect(
			awsHeaders.every(headers => !headers.has("x-laddu-caller")),
		).toBe(true)
		const awsCommonDir = await checked(
			["git", "rev-parse", "--path-format=absolute", "--git-common-dir"],
			awsPath,
		)
		const awsGitConfig = await Bun.file(`${awsCommonDir}/config`).text()
		expect(awsGitConfig).not.toContain("test-aws-signature")
		expect(awsGitConfig).not.toContain(credential)
		const unassigned = await fetch(`${api.url}/codecommit/repository`, {
			method: "POST",
			headers: {
				"x-laddu-caller": callerCredential({
					...caller,
					userId: "U00000099",
				}),
				"content-type": "application/json",
			},
			body: JSON.stringify({ region: "us-east-2", repository: "Repo" }),
		})
		expect(unassigned.status).toBe(502)
		expect(((await unassigned.json()) as { text: string }).text).toContain(
			"isn't connected for this Slack account",
		)
		await Bun.write(
			awsState,
			JSON.stringify({ ...awsPr, pullRequestStatus: "CLOSED" }),
		)
		expect((await command(awsPublish, awsPath)).err).toContain(
			"PR is closed",
		)
	} finally {
		upstream.mockRestore()
		token.mockRestore()
		account.mockRestore()
	}
}, 30_000)

/** A stand-in for GitHub's CLI: people by token, and pull requests kept in a file. */
const FAKE_GH = `#!/usr/bin/env python3
import json, os, subprocess, sys, urllib.parse
STATE = os.environ["FAKE_GITHUB"]
state = json.load(open(STATE))
args, token = sys.argv[1:], os.environ.get("GH_TOKEN")
state["calls"].append([token, args])
def done(value=None, error=None):
    json.dump(state, open(STATE, "w"))
    if error: sys.exit(error)
    if value is not None: print(json.dumps(value))
    sys.exit(0)
me = state["people"].get(token)
if not me: done(error="To get started with GitHub CLI, please run: gh auth login")
if args[:2] == ["pr", "ready"]:
    next(pr for pr in state["prs"] if str(pr["number"]) == args[2])["draft"] = False
    done()
method, path = args[args.index("--method") + 1], urllib.parse.urlsplit(args[args.index("--method") + 2])
query = dict(urllib.parse.parse_qsl(path.query))
body = json.load(sys.stdin) if "--input" in args else None
head = lambda branch: subprocess.run(["git", "-C", state["bare"], "rev-parse", branch], capture_output=True, text=True).stdout.strip()
if path.path == "user": done(me)
if not path.path.lower().startswith("repos/acme/web"): done(error="gh: Not Found (HTTP 404)")
rest = path.path[len("repos/acme/web"):]
if rest == "": done({"full_name": "acme/web", "default_branch": "main", "permissions": {"push": True}})
if rest.endswith("/check-runs"): done({"check_runs": [{"name": "ci", "status": "completed", "conclusion": "success"}, {"name": "e2e", "status": "in_progress", "conclusion": None}]})
if rest == "/pulls" and method == "GET":
    owner, branch = query["head"].split(":")
    done([{**pr, "head": {"sha": head(branch)}} for pr in reversed(state["prs"]) if owner == "acme" and pr["branch"] == branch])
if rest == "/pulls" and method == "POST":
    if not head(body["head"]): done(error="gh: Validation Failed (HTTP 422)")
    number = len(state["prs"]) + 1
    state["prs"].append({"number": number, "state": "open", "merged_at": None, "by": me["login"], "branch": body["head"], "base": body["base"],
        "title": body["title"], "body": body["body"], "draft": body["draft"], "html_url": f"https://github.com/acme/web/pull/{number}"})
    done(state["prs"][-1])
if rest.startswith("/pulls/") and method == "PATCH":
    pr = state["prs"][int(rest.split("/")[-1]) - 1]
    pr.update(body)
    done(pr)
done(error="gh: Unexpected request " + method + " " + path.path)
`

test("in a channel with a repository, each thread is a branch and pull request of its own", async () => {
	const root = `${dataDir}/repo-channel`
	const [bare, seed, github] = [
		`${root}/web.git`,
		`${root}/seed`,
		`${root}/github.json`,
	]
	await Bun.write(`${root}/bin/gh`, FAKE_GH)
	await Bun.$`chmod 755 ${root}/bin/gh`.quiet()
	await Bun.write(
		`${root}/gitconfig`,
		`[url "${bare}"]\n\tinsteadOf = https://github.com/acme/web.git\n[user]\n\tname = Seed\n\temail = seed@example.com\n[init]\n\tdefaultBranch = main\n`,
	)
	const state = () => Bun.file(github).json()
	await Bun.write(
		github,
		JSON.stringify({
			bare,
			prs: [],
			calls: [],
			people: {
				"token-ana": { id: 1, login: "ana", name: "Ana" },
				"token-ben": { id: 2, login: "ben", name: "Ben" },
			},
		}),
	)
	const channel = "C0CODEWEB"
	const [ana, ben] = [caller.userId, "U00000002"]
	type Who = { user?: string; thread?: string; channel?: string }
	const run = async (command: string[], cwd: string, who: Who = {}) => {
		const user = who.user ?? ana
		const child = Bun.spawn(command, {
			cwd,
			env: {
				PATH: `${root}/bin:${Bun.env.PATH}`,
				HOME: `${root}/home-${user}`,
				GIT_CONFIG_GLOBAL: `${root}/gitconfig`,
				GIT_CONFIG_NOSYSTEM: "1",
				FAKE_GITHUB: github,
				SETUP_LOG: `${root}/setup-${user}.log`,
				GH_TOKEN: user === ana ? "token-ana" : "token-ben",
				LADDU_API: api.url,
				LADDU_CALLER: callerCredential({
					...caller,
					userId: user,
					channel: who.channel ?? channel,
					threadTs: who.thread ?? "1797000000.000100",
				}),
			},
			stdout: "pipe",
			stderr: "pipe",
		})
		const [out, err, exit] = await Promise.all([
			new Response(child.stdout).text(),
			new Response(child.stderr).text(),
			child.exited,
		])
		return { out: out.trim(), err: err.trim(), exit }
	}
	const ok = async (command: string[], cwd: string, who?: Who) => {
		const result = await run(command, cwd, who)
		expect(result.exit, `${command.join(" ")}: ${result.err}`).toBe(0)
		return result.out
	}
	const code = (...args: string[]) => [
		"python3",
		Bun.fileURLToPath(new URL("../../plugins/lib/code", import.meta.url)),
		...args,
	]
	const checkout = (out: string) => /^Checkout: (.+)$/m.exec(out)![1]!
	const tip = (branch: string) => ok(["git", "rev-parse", branch], bare)
	const commit = async (
		path: string,
		file: string,
		text: string,
		who?: Who,
	) => {
		await Bun.write(`${path}/${file}`, text)
		await ok(["git", "add", file], path, who)
		await ok(["git", "commit", "-m", `Change ${file}`], path, who)
	}
	await Bun.$`mkdir -p ${seed} ${root}/home-${ana} ${root}/home-${ben}`
	await ok(["git", "init", "--bare", bare], root)
	await ok(["git", "init"], seed)
	await commit(seed, "README.md", "Original\n")
	await ok(["git", "push", bare, "main"], seed)
	const main = await tip("main")

	const members = spyOn(client.conversations, "members").mockResolvedValue({
		ok: true,
		members: [ana, ben],
	})
	const marked = spyOn(inflight, "markAction").mockResolvedValue(undefined)
	const setup = {
		repo: "https://github.com/Acme/web",
		base: "",
		setup: 'echo ran >> "$SETUP_LOG"',
		checks: 'test -f tested.txt && test -z "$LADDU_CALLER"',
		draft: false,
		everyMessage: true,
	}
	const team = { teamId: caller.teamId }
	try {
		// Nothing about another channel's repository is told anywhere else, or to a scheduled run.
		await setRepoChannel(channel, { ...team, userId: ana }, setup)
		const elsewhere = await run(code("start"), root, {
			channel: "C0OTHER11",
		})
		expect(elsewhere.err).toContain("has no repository")
		expect(elsewhere.err).not.toMatch(/acme/i)
		const scheduled = await fetch(`${api.url}/repo/binding`, {
			headers: {
				"x-laddu-caller": callerCredential({
					...caller,
					channel,
					scheduled: true,
				}),
			},
		})
		expect(scheduled.status).toBe(403)

		// Two threads: two checkouts and branches from one clone, apart from each other.
		const one = checkout(await ok(code("start"), root))
		const two = checkout(
			await ok(code("start"), root, { thread: "1797000000.000200" }),
		)
		expect(two).not.toBe(one)
		const branch = await ok(["git", "branch", "--show-current"], one)
		expect(branch).toBe("laddu/c0codeweb-1797000000-000100")
		expect(await ok(["git", "branch", "--show-current"], two)).toBe(
			"laddu/c0codeweb-1797000000-000200",
		)
		await Bun.write(`${one}/README.md`, "Fixed\n")
		expect(await Bun.file(`${two}/README.md`).text()).toBe("Original\n")
		expect(await ok(["git", "config", "user.email"], one)).toBe(
			"1+ana@users.noreply.github.com",
		)

		// Publishing needs commits, and the thread it belongs to; a plain push goes nowhere.
		const body = `${root}/pr.md`
		await Bun.write(body, "The title was wrong. Now it's right.")
		const publish = code("pr", "--title", "Fix title", "--body-file", body)
		expect((await run(publish, one)).err).toContain("must be clean")
		await commit(one, "README.md", "Fixed\n")
		expect(
			(await run(publish, one, { thread: "1797000000.000200" })).err,
		).toContain("another Slack thread")
		expect(
			(await run(publish, one, { channel: "C0OTHER11" })).err,
		).toContain("another Slack thread")
		expect(
			(await run(["git", "push", "origin", "HEAD:main"], one)).exit,
		).not.toBe(0)
		expect(marked).not.toHaveBeenCalled()

		// Checks that fail leave the pull request a draft that says so.
		expect((await run(code("check"), one)).err).toContain("checks failed")
		const opened = await ok(publish, one)
		expect(opened).toContain("https://github.com/acme/web/pull/1 (draft)")
		expect(opened).toContain("1 file changed")
		expect(opened).toContain("Say plainly that the checks failed.")
		expect((await state()).prs).toMatchObject([
			{
				branch,
				base: "main",
				draft: true,
				title: "Fix title",
				by: "ana",
			},
		])
		// On record with the bot before it happened, so a restart doesn't repeat it.
		expect(marked).toHaveBeenCalledWith(
			`${channel}:1797000000.000100:${ana}`,
			expect.stringContaining("GitHub"),
		)

		// A follow-up in the thread: same checkout, branch and pull request, and ready once checks pass.
		expect(checkout(await ok(code("start"), root))).toBe(one)
		await commit(one, "tested.txt", "yes\n")
		expect(await ok(code("status"), one)).toContain("not run")
		await ok(code("check"), one)
		const updated = await ok(code("pr"), one)
		expect(updated).toContain("https://github.com/acme/web/pull/1 (open)")
		expect(updated).toContain("passed on this version")
		expect(await ok(code("status"), one)).toContain("1 passed, 1 running")
		const [pr] = (await state()).prs
		expect(pr).toMatchObject({ draft: false, title: "Fix title" })
		expect(pr.body).toStartWith("The title was wrong.")
		expect(pr.body.match(/Checks:/g)).toHaveLength(1)
		expect(await tip(branch)).toBe(
			await ok(["git", "rev-parse", "HEAD"], one),
		)
		expect(await Bun.file(`${root}/setup-${ana}.log`).text()).toBe("ran\n")

		// Someone else carries on there: only once they've allowed it, on their own computer and
		// account, with the same branch.
		const asBen = { user: ben }
		expect((await run(code("start"), root, asBen)).err).toContain(
			"haven't allowed",
		)
		repoChannel(channel, caller.teamId)!.allowed.push(ben)
		const theirs = checkout(await ok(code("start"), root, asBen))
		expect(theirs).toStartWith(`${root}/home-${ben}/`)
		expect(await Bun.file(`${theirs}/tested.txt`).text()).toBe("yes\n")
		expect((await run(code("pr"), one, asBen)).err).toContain(
			"different person",
		)
		await commit(theirs, "ben.txt", "Ben\n", asBen)
		await ok(code("pr"), theirs, asBen)
		expect((await state()).calls.at(-1)[0]).toBe("token-ben")
		// Ana can't overwrite that, and gets it by starting again.
		await commit(one, "ana.txt", "Ana\n")
		expect((await run(code("pr"), one)).err).toContain(
			"someone else pushed",
		)
		expect(await ok(code("start"), root)).toContain("Others pushed")
		await ok(
			["git", "merge", "--no-edit", `refs/remotes/origin/${branch}`],
			one,
		)
		await ok(code("pr"), one)
		expect(await Bun.file(`${one}/ben.txt`).text()).toBe("Ben\n")
		expect(await ok(code("start"), root, asBen)).toContain("Brought in")
		expect(await Bun.file(`${theirs}/ana.txt`).text()).toBe("Ana\n")
		expect((await state()).prs).toHaveLength(1)
		expect(await tip("main")).toBe(main)

		// Merged: what's asked next in the thread is a new branch from the latest code.
		await ok(
			["git", "update-ref", "refs/heads/main", await tip(branch)],
			bare,
		)
		const merged = await state()
		merged.prs[0] = { ...pr, state: "closed", merged_at: "2026-12-25" }
		await Bun.write(github, JSON.stringify(merged))
		await commit(one, "late.txt", "late\n")
		expect((await run(code("pr"), one)).err).toContain("already merged")
		const next = checkout(await ok(code("start"), root))
		expect(await ok(["git", "branch", "--show-current"], next)).toBe(
			`${branch}-2`,
		)
		expect(await Bun.file(`${next}/ben.txt`).text()).toBe("Ben\n")

		// The channel moved to another repository, or they left it: nothing more goes out.
		await commit(next, "more.txt", "more\n")
		await setRepoChannel(
			channel,
			{ ...team, userId: ana },
			{ ...setup, repo: "acme/other" },
		)
		expect((await run(publish, next)).err).toContain("another repository")
		expect((await run(code("start"), root)).err).toContain("can't see")
		expect((await run(code("start"), root, asBen)).err).toContain(
			"haven't allowed",
		)
		members.mockResolvedValue({ ok: true, members: [ben] })
		expect((await run(code("start"), root)).err).toContain(
			"aren't a member",
		)
		expect(
			(await run(["git", "rev-parse", `${branch}-2`], bare)).exit,
		).not.toBe(0)
	} finally {
		members.mockRestore()
		marked.mockRestore()
		await setRepoChannel(
			channel,
			{ ...team, userId: ana },
			{ ...setup, repo: "" },
		)
	}
}, 30_000)

test("only bot-authored messages carry model attribution unless opted out", async () => {
	const person = { teamId: caller.teamId, userId: caller.userId }
	const key = sessionKey(caller.channel, caller.threadTs, caller.userId)
	setSystemName("dot")
	setTurnAttribution(caller, {
		agent: "codex",
		model: "gpt-6.2-astra",
		modelName: "6.2 Astra",
		effort: "high",
		fast: true,
	})
	hearWords(key, "DM <@U00000002> hello")
	try {
		// 1. DM as user (user token already connected by earlier test)
		const dmAsUser = await dm(false, "Hello from turn", true)
		expect(dmAsUser.status).toBe(200)
		expect(posts.at(-1)).toMatchObject({
			token: "test-user-token",
			text: "Hello from turn",
			blocks: [
				{ type: "markdown", text: "Hello from turn" },
				{
					type: "context",
					elements: [
						{
							type: "mrkdwn",
							text: "Sent by @dot",
						},
					],
				},
			],
		})

		// 2. DM from laddu (--from-laddu)
		posts.length = 0
		const dmFromBot = await fetch(`${api.url}/slack/dm`, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				"x-laddu-caller": credential,
			},
			body: JSON.stringify({
				to: "U00000002",
				text: "From dot",
				fromLaddu: true,
			}),
		})
		expect(dmFromBot.status).toBe(200)
		expect(posts.at(-1)).toMatchObject({
			blocks: [
				{
					type: "markdown",
					text: `<@${caller.userId}> asked dot to send you this:\n\nFrom dot`,
				},
				{
					type: "context",
					elements: [
						{
							type: "mrkdwn",
							text: `To answer, message them directly.\nCodex 6.2 Astra high fast`,
						},
					],
				},
			],
		})

		// 3. Channel message via slack send (`chat.postMessage`)
		slackCalls.length = 0
		const sent = await fetch(`${api.url}/slack/api`, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				"x-laddu-caller": credential,
			},
			body: JSON.stringify({
				method: "chat.postMessage",
				args: { channel: "C00000001", text: "Channel update" },
				as: "laddu",
			}),
		})
		expect(sent.status).toBe(200)
		expect(slackCalls.at(-1)).toEqual({
			method: "chat.postMessage",
			args: {
				channel: "C00000001",
				text: "Channel update",
				blocks: [
					{
						type: "section",
						text: { type: "mrkdwn", text: "Channel update" },
					},
					{
						type: "context",
						elements: [
							{
								type: "mrkdwn",
								text: "Codex 6.2 Astra high fast",
							},
						],
					},
				],
			},
		})

		// 4. Interim reply via `slack post` uses plain model attribution (not "Sent by @dot")
		posts.length = 0
		const interim = await fetch(`${api.url}/slack/post`, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				"x-laddu-caller": credential,
			},
			body: JSON.stringify({ text: "Part 1 done", files: [] }),
		})
		expect(interim.status).toBe(200)
		expect(posts.at(-1)).toMatchObject({
			text: "Part 1 done",
			blocks: [
				{ type: "markdown", text: "Part 1 done" },
				{
					type: "context",
					elements: [
						{ type: "mrkdwn", text: "Codex 6.2 Astra high fast" },
					],
				},
			],
		})

		// 5. Opted out: no attribution added
		await setPreferences(person, { attribution: false })
		posts.length = 0
		slackCalls.length = 0
		expect((await dm(false, "Quiet DM", true)).status).toBe(200)
		expect(posts.at(-1)).toEqual({
			token: "test-user-token",
			channel: "D00000002",
			markdown_text: "Quiet DM",
		})
		const quietSend = await fetch(`${api.url}/slack/api`, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				"x-laddu-caller": credential,
			},
			body: JSON.stringify({
				method: "chat.postMessage",
				args: { channel: "C00000001", text: "Quiet channel" },
				as: "laddu",
			}),
		})
		expect(quietSend.status).toBe(200)
		expect(slackCalls.at(-1)).toEqual({
			method: "chat.postMessage",
			args: { channel: "C00000001", text: "Quiet channel" },
		})
	} finally {
		clearTurnAttribution(caller)
		forgetWords(key)
		await setPreferences(person, { attribution: undefined })
		setSystemName("laddu")
	}
})

test("slack ask CLI reads stdin (-), styles --danger buttons, and supports --radio", async () => {
	const slackBin = Bun.fileURLToPath(
		new URL("../../runtime/slack", import.meta.url),
	)
	const prompt =
		"**Approve 100 lookups?**\n- Cost: ~$1.76\n- Balance: $111.00"
	const command = Bun.spawn(
		[
			"python3",
			slackBin,
			"ask",
			"-",
			"--choice",
			"Approve",
			"--danger",
			"Deny",
			"--no-other",
		],
		{
			env: { ...Bun.env, LADDU_API: api.url, LADDU_CALLER: credential },
			stdin: new Blob([prompt]),
			stdout: "pipe",
			stderr: "pipe",
		},
	)
	const out = await new Response(command.stdout).text()
	expect(await command.exited).toBe(0)
	expect(out).toContain("Asked in the thread.")
	const blocks = posts.at(-1)?.blocks as Record<string, unknown>[]
	expect(blocks[0]).toEqual({ type: "markdown", text: prompt })
	const actions = blocks[1] as { elements: Record<string, unknown>[] }
	expect(actions.elements).toEqual([
		expect.objectContaining({
			text: { type: "plain_text", text: "Approve" },
			style: "primary",
		}),
		expect.objectContaining({
			text: { type: "plain_text", text: "Deny" },
			style: "danger",
		}),
	])

	const radio = Bun.spawn(
		[
			"python3",
			slackBin,
			"ask",
			"Pick one",
			"--choice",
			"A",
			"--choice",
			"B",
			"--radio",
		],
		{
			env: { ...Bun.env, LADDU_API: api.url, LADDU_CALLER: credential },
			stdout: "pipe",
			stderr: "pipe",
		},
	)
	expect(await radio.exited).toBe(0)
	expect(JSON.stringify(posts.at(-1)?.blocks)).toContain('"radio_buttons"')
})

test("without a computer, a step that tries one sends no link to it", async () => {
	await computerInUse(
		client,
		{
			desktop: false,
			desktopViewer: {
				publicUrl: "https://laddu.example.com",
				tailnetUsers: new Map<string, string>(),
			},
		} as unknown as BotConfig,
		{
			teamId: caller.teamId,
			userId: caller.userId,
			channel: "D00000001",
		},
	)
	expect(posts).toHaveLength(0)
	expect(ephemerals).toHaveLength(0)
})

test("desktop link sends a durable DM from channels, posts in-thread in DMs, and falls back to ephemeral", async () => {
	const desktopConfig = {
		desktop: true,
		desktopViewer: {
			publicUrl: "https://desktop.example.com",
			tailnetUsers: new Map<string, string>(),
		},
	} as unknown as BotConfig
	setSystemName("dot")
	try {
		// 1. From a channel: sendDesktopLink opens a DM and posts durably (no ephemeral).
		const channelWhere = await sendDesktopLink(
			client,
			desktopConfig,
			{
				teamId: caller.teamId,
				userId: caller.userId,
				channel: "C00000001",
				threadTs: caller.threadTs,
			},
			"Sign in to Jira.",
		)
		expect(channelWhere).toBe("dm")
		expect(opens).toEqual([{ users: caller.userId }])
		expect(ephemerals).toHaveLength(0)
		expect(posts).toHaveLength(1)
		expect(posts[0]?.channel).toBe("D00000002")
		expect(posts[0]?.thread_ts).toBeUndefined()
		expect(String(posts[0]?.text)).toContain("Sign in to Jira.")
		expect(String(posts[0]?.text)).toContain(
			"https://desktop.example.com/open/",
		)

		// 2. From a DM: sendDesktopLink posts durably in that DM thread without opening a DM.
		posts.length = 0
		opens.length = 0
		const dmWhere = await sendDesktopLink(
			client,
			desktopConfig,
			{
				teamId: caller.teamId,
				userId: caller.userId,
				channel: "D00000001",
				threadTs: caller.threadTs,
			},
			"Sign in to Jira.",
		)
		expect(dmWhere).toBe("thread")
		expect(opens).toHaveLength(0)
		expect(ephemerals).toHaveLength(0)
		expect(posts).toHaveLength(1)
		expect(posts[0]?.channel).toBe("D00000001")
		expect(posts[0]?.thread_ts).toBe(caller.threadTs)

		// 3. From a channel when conversations.open fails: falls back to chat.postEphemeral.
		posts.length = 0
		opens.length = 0
		const failedOpen = spyOn(
			client.conversations,
			"open",
		).mockRejectedValueOnce(new Error("cannot_dm_bot"))
		try {
			const fallbackWhere = await sendDesktopLink(
				client,
				desktopConfig,
				{
					teamId: caller.teamId,
					userId: caller.userId,
					channel: "C00000001",
					threadTs: caller.threadTs,
				},
				"Sign in to Jira.",
			)
			expect(fallbackWhere).toBe("ephemeral")
			expect(posts).toHaveLength(0)
			expect(ephemerals).toHaveLength(1)
			expect(ephemerals[0]).toMatchObject({
				channel: "C00000001",
				user: caller.userId,
				thread_ts: caller.threadTs,
			})
		} finally {
			failedOpen.mockRestore()
		}

		// 4. From a channel when conversations.open returns no channel id: falls back to ephemeral.
		posts.length = 0
		ephemerals.length = 0
		const emptyOpen = spyOn(
			client.conversations,
			"open",
		).mockResolvedValueOnce({
			ok: true,
			channel: {},
		} as Awaited<ReturnType<typeof client.conversations.open>>)
		try {
			const emptyFallback = await sendDesktopLink(client, desktopConfig, {
				teamId: caller.teamId,
				userId: caller.userId,
				channel: "G00000001",
				threadTs: caller.threadTs,
			})
			expect(emptyFallback).toBe("ephemeral")
			expect(posts).toHaveLength(0)
			expect(ephemerals).toHaveLength(1)
			expect(ephemerals[0]).toMatchObject({
				channel: "G00000001",
				user: caller.userId,
				thread_ts: caller.threadTs,
			})
		} finally {
			emptyOpen.mockRestore()
		}

		// 5. POST /desktop/link tells the agent exactly where the link was sent.
		const postLink = async (channel: string) => {
			const response = await fetch(`${api.url}/desktop/link`, {
				method: "POST",
				headers: {
					"content-type": "application/json",
					"x-laddu-caller": callerCredential({ ...caller, channel }),
				},
				body: JSON.stringify({ reason: "Sign in" }),
			})
			return {
				status: response.status,
				body: (await response.json()) as { text: string },
			}
		}

		posts.length = 0
		ephemerals.length = 0
		opens.length = 0
		const fromChannel = await postLink("C00000001")
		expect(fromChannel.status).toBe(200)
		expect(fromChannel.body.text).toContain("in their DM with dot")
		expect(opens).toEqual([{ users: caller.userId }])
		expect(posts).toHaveLength(1)
		expect(ephemerals).toHaveLength(0)

		posts.length = 0
		opens.length = 0
		const fromDm = await postLink("D00000001")
		expect(fromDm.status).toBe(200)
		expect(fromDm.body.text).toContain("right here in this DM")
		expect(opens).toHaveLength(0)
		expect(posts).toHaveLength(1)
		expect(posts[0]?.channel).toBe("D00000001")
		expect(posts[0]?.thread_ts).toBe(caller.threadTs)

		posts.length = 0
		ephemerals.length = 0
		const failedApiOpen = spyOn(
			client.conversations,
			"open",
		).mockRejectedValueOnce(new Error("dm_unavailable"))
		try {
			const fromFallback = await postLink("C00000001")
			expect(fromFallback.status).toBe(200)
			expect(fromFallback.body.text).toContain(
				"only they can see in this thread",
			)
			expect(posts).toHaveLength(0)
			expect(ephemerals).toHaveLength(1)
		} finally {
			failedApiOpen.mockRestore()
		}
	} finally {
		setSystemName("laddu")
	}
})

test("risky bot-api approval survives a simulated restart and executes on Allow", async () => {
	const response = await dm(false, "After-restart DM")
	expect(response.status).toBe(428)
	const approvalBlocks = posts.at(-1)?.blocks as Record<string, unknown>[]
	const approvalId = (approvalBlocks[1] as { elements: { value: string }[] })
		.elements[0]!.value

	// Simulate bot restart: drop in-memory approvals without touching disk.
	resetApprovalsCache()
	const decisions: string[] = []
	let onAllow!: (args: unknown) => Promise<void>
	registerApprovals(
		{
			action: (id: string, handler: typeof onAllow) => {
				if (id === "laddu_ok_allow") onAllow = handler
			},
		} as unknown as App,
		(_approval, request) => decisions.push(request),
	)

	await onAllow({
		ack: async () => {},
		body: {
			type: "block_actions",
			user: { id: caller.userId },
			channel: { id: caller.channel },
		},
		action: { value: approvalId },
		client,
	})

	expect(opens.some(open => open.token === "test-user-token")).toBe(true)
	expect(
		posts.some(
			post =>
				post.channel === "D00000002" &&
				post.token === "test-user-token" &&
				JSON.stringify(post).includes("After-restart DM"),
		),
	).toBe(true)
	expect(JSON.stringify(updates.at(-1))).toContain(
		`Allowed by <@${caller.userId}> and done`,
	)
	expect(decisions[0]).toContain("They allowed you to send a Slack DM")
	expect(decisions[0]).toContain("Done:")
	await clearApprovals()
})

test("a scheduled run reading a task's history isn't counted as doing something outside", async () => {
	const { addJob } = await import("../scheduler")
	const { watchScheduled } = await import("../inflight")
	const job = await addJob({
		teamId: caller.teamId,
		userId: caller.userId,
		name: "Digest",
		task: "Summarize.",
		cron: "0 9 * * *",
		timezone: "UTC",
		post: "dm",
		channel: caller.channel,
		threadTs: caller.threadTs,
	})
	if (typeof job === "string") throw new Error(job)
	const watching = watchScheduled(
		sessionKey(caller.channel, caller.threadTs, caller.userId),
	)
	try {
		const response = await fetch(`${api.url}/schedule/${job.id}`, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				"x-laddu-caller": callerCredential({
					...caller,
					scheduled: true,
				}),
			},
			body: JSON.stringify({ operation: "history" }),
		})
		expect(response.status).toBe(200)
		expect(watching.actions).toEqual([])
	} finally {
		watching.stop()
	}
})

test("a scheduled run's request that isn't a known read counts as outside, whatever it answered", async () => {
	const { watchScheduled } = await import("../inflight")
	const watching = watchScheduled(
		sessionKey(caller.channel, caller.threadTs, caller.userId),
	)
	const send = (path: string, method: string, body?: unknown) =>
		fetch(`${api.url}${path}`, {
			method,
			headers: {
				"content-type": "application/json",
				"x-laddu-caller": callerCredential({
					...caller,
					scheduled: true,
				}),
			},
			...(body === undefined ? {} : { body: JSON.stringify(body) }),
		})
	try {
		// Reads leave it replayable.
		await send("/slack/status", "GET")
		expect(watching.actions).toEqual([])
		// An endpoint the classifier has no rule for, even one that refused, doesn't.
		await send("/ado/use", "POST", { organization: "contoso" })
		expect(watching.actions).toEqual(["POST /ado/use"])
	} finally {
		watching.stop()
	}
})

test("a plugin someone turned off answers nothing for them, not even what waited for their OK", async () => {
	const { turnOn, turnOnForAll } = await import("../plugins/registry")
	const { watchScheduled } = await import("../inflight")
	const send = (
		path: string,
		body: object,
		who = caller,
		scheduled = false,
	) =>
		fetch(`${api.url}${path}`, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				"x-laddu-caller": callerCredential({ ...who, scheduled }),
			},
			body: JSON.stringify(body),
		})
	const upstream = spyOn(globalThis, "fetch")
	const remove = { method: "DELETE", path: "me/events/1" }
	const account = spyOn(microsoft, "accessToken").mockResolvedValue("token")
	const answer = async (response: Response) =>
		((await response.json()) as { text: string }).text
	try {
		expect((await send("/ms/request", remove)).status).toBe(428)
		const value = JSON.stringify(posts.at(-1)?.blocks)
		expect(value).toContain("Delete a calendar event")

		await turnOn(caller, "microsoft-365", false)
		const watching = watchScheduled(
			sessionKey(caller.channel, caller.threadTs, caller.userId),
		)
		const refused = await send("/ms/request", remove, caller, true)
		expect(refused.status).toBe(403)
		expect(await answer(refused)).toContain(
			"turned the Microsoft 365 plugin off",
		)
		// Nothing was done, so nothing stops the run from starting over.
		expect(watching.actions).toEqual([])
		watching.stop()
		// Someone else still has it, and so does this person's other plugin.
		const other = { ...caller, userId: "U00000003" }
		expect((await send("/ms/request", remove, other)).status).toBe(428)
		expect((await send("/ado/nothing", {})).status).toBe(404)
		await turnOnForAll(caller, "aws-codecommit", false)
		const gone = await send("/codecommit/check", {})
		expect(gone.status).toBe(403)
		expect(await answer(gone)).toContain("An admin can turn it on")
		expect(
			upstream.mock.calls.filter(([url]) =>
				String(url).includes("graph.microsoft.com"),
			),
		).toEqual([])
	} finally {
		await turnOn(caller, "microsoft-365", true)
		await turnOnForAll(caller, "aws-codecommit", true)
		upstream.mockRestore()
		account.mockRestore()
	}
})

test("with no plugins at all the bot answers its own requests, and nothing else", async () => {
	const send = (path: string, method = "GET") =>
		fetch(`${api.url}${path}`, {
			method,
			headers: { "x-laddu-caller": credential },
		})
	await loadPlugins({ localDir: dataDir }, { dir: `${dataDir}/no-plugins` })
	try {
		expect((await send("/schedule")).status).toBe(200)
		expect((await send("/slack/status")).status).toBe(200)
		for (const path of ["/ms/status", "/ado/status", "/codecommit/pr"])
			expect((await send(path)).status).toBe(404)
	} finally {
		await loadPlugins({ localDir: dataDir })
	}
	expect((await send("/ms/nothing")).status).toBe(404)
	expect((await send("/ms/status")).status).toBe(200)
})

test("core never imports a plugin, so it can't need one", async () => {
	const src = Bun.fileURLToPath(new URL("../", import.meta.url))
	const found: string[] = []
	for await (const path of new Bun.Glob("**/*.ts").scan({ cwd: src }))
		if (
			!path.endsWith(".test.ts") &&
			new Bun.Transpiler({ loader: "ts" })
				.scanImports(await Bun.file(`${src}${path}`).text())
				.some(({ path }) =>
					/plugins\/(lib|aws-|azure-|kde-|microsoft-)/.test(path),
				)
		)
			found.push(path)
	expect(found).toEqual([])
})

test("slack react is scoped to one successful attempt, even in the same thread", async () => {
	const { withReaction } = await import("./bot-api")
	const react = (key: string, name: string) =>
		fetch(`${api.url}/slack/react`, {
			method: "POST",
			headers: { "x-laddu-caller": key },
			body: JSON.stringify({ name }),
		})
	let stale = ""
	const result = await withReaction(caller, async key => {
		stale = key
		expect((await react(key, ":eyes:")).status).toBe(400)
		const cmd = Bun.spawn(
			[
				"python3",
				`${import.meta.dir}/../../runtime/slack`,
				"react",
				"+1",
				"--only",
			],
			{
				env: {
					PATH: Bun.env.PATH,
					LADDU_API: api.url,
					LADDU_CALLER: key,
				},
			},
		)
		expect(await cmd.exited).toBe(0)
		expect(
			await withReaction(caller, async other => {
				expect(other).not.toBe(key)
				expect((await react(other, "Eyes")).ok).toBe(true)
				return {}
			}),
		).toEqual({ reaction: { name: "eyes", only: false } })
		return { text: "ok" }
	})
	expect(result).toMatchObject({
		text: "ok",
		reaction: { name: "+1", only: true },
	})
	expect((await react(stale, "eyes")).status).toBe(403)
	expect(
		(await react(callerCredential({ ...caller, scheduled: true }), "eyes"))
			.status,
	).toBe(403)
	await expect(
		withReaction(caller, async key => {
			stale = key
			await react(key, "eyes")
			throw new Error("stopped")
		}),
	).rejects.toThrow("stopped")
	expect((await react(stale, "eyes")).status).toBe(403)
})

/** Runs `schedule …` the way an agent in the container does. */
async function schedule(args: string[], scheduled = false) {
	const command = Bun.spawn(
		[
			"python3",
			Bun.fileURLToPath(
				new URL("../../runtime/schedule", import.meta.url),
			),
			...args,
		],
		{
			env: {
				...Bun.env,
				LADDU_API: api.url,
				LADDU_CALLER: callerCredential({ ...caller, scheduled }),
				LADDU_TIMEZONE: "UTC",
			},
			stdout: "pipe",
			stderr: "pipe",
		},
	)
	const [out, problem, code] = await Promise.all([
		new Response(command.stdout).text(),
		new Response(command.stderr).text(),
		command.exited,
	])
	return { code, out, problem }
}

test("an agent can start, see and stop a watch, within its bounds", async () => {
	const watch = ["watch", "--task", "Tell me when build 41 is live"]
	const started = await schedule([...watch, "--every", "10m", "--for", "2h"])
	expect(started.code).toBe(0)
	const id = /Watching (\w+):/.exec(started.out)![1]!
	expect(started.out).toContain("every 10 minutes")
	expect(started.out).toContain("0 of 12 checks used")
	const listed = await schedule(["background", "status"])
	expect(listed.out).toContain(id)
	expect(listed.out).toContain("of 48")
	expect((await schedule(["remove", id])).out).toContain(`Removed ${id}`)

	const tooOften = await schedule([...watch, "--every", "1m"])
	expect(tooOften.code).not.toBe(0)
	expect(tooOften.problem).toContain("Give --every as 5m")
	expect((await schedule([...watch, "--for", "30d"])).problem).toContain(
		"at most 14 days",
	)
})

test("an agent can set up the inbox, quiet hours and the pause", async () => {
	const on = await schedule([
		"inbox",
		"on",
		"--digest",
		"17:00",
		"--checklist",
		"Only deadlines.",
	])
	expect(on.out).toContain("daily at 17:00")
	expect(on.out).toContain("Only deadlines.")
	expect((await schedule(["inbox", "on", "--every", "3m"])).code).not.toBe(0)
	expect(
		(await schedule(["background", "quiet", "22:00-08:00"])).out,
	).toContain("Quiet from 22:00 to 08:00")
	expect((await schedule(["background", "quiet", "late"])).code).not.toBe(0)
	await schedule(["background", "pause"])
	const status = await schedule(["inbox", "status"])
	expect(status.out).toMatch(/^Background work .*: paused/)
	expect(status.out).toContain("22:00-08:00")
	await schedule(["background", "resume"])
	await schedule(["background", "quiet", "off"])
	expect((await schedule(["inbox", "off"])).out).toContain("inbox is off")
	expect((await schedule(["inbox", "status"])).out).toContain("No watches")
})

test("an agent can snooze, run and add a follow-up that waits for a reply", async () => {
	const add = ["add", "--at", "2099-01-01 09:00", "--task", "Remind them"]
	const added = await schedule(add)
	const id = /Scheduled (\w+):/.exec(added.out)![1]!
	expect((await schedule(["snooze", id, "tomorrow"])).out).toContain(
		`Snoozed ${id} until`,
	)
	expect((await schedule(["list"])).out).toContain("[snoozed]")
	expect((await schedule(["snooze", id, "ages"])).problem).toContain(
		"14 days at most",
	)
	expect((await schedule(["resume", id])).code).toBe(0)
	expect((await schedule(["run", id])).out).toContain("Running")
	await schedule(["remove", id])

	expect((await schedule(["background", "snooze", "1h"])).out).toContain(
		"off until",
	)
	expect((await schedule(["background", "status"])).out).toContain("snoozed")
	expect((await schedule(["background", "snooze"])).code).not.toBe(0)
	await schedule(["background", "resume"])

	const nudge = await schedule([
		...add,
		"--if-no-reply",
		"https://acme.slack.com/archives/C00000009/p1792100000000001",
		"--from",
		"U00000009",
	])
	expect(nudge.out).toContain("skipped if someone replies first")
	const { teamJobs } = await import("../scheduler")
	const [job] = (await teamJobs(caller.teamId)).filter(({ unless }) => unless)
	expect(job!.unless).toEqual({
		channel: "C00000009",
		since: "1792100000.000001",
		from: "U00000009",
	})
	expect((await schedule(["list"])).out).toContain(
		"only if <@U00000009> hasn't replied",
	)
	await schedule(["remove", job!.id])

	// Refused before anything is saved, so nobody counts on a check that can't work.
	const wrong = await schedule([...add, "--if-no-reply", "that message"])
	expect(wrong.problem).toContain("link of a Slack message")
	expect((await schedule([...add, "--from", "U123"])).problem).toContain(
		"--if-no-reply",
	)
	expect((await schedule(["list"])).out).not.toContain("Remind them")
})

test("a run nobody asked for can't start more proactive work", async () => {
	for (const args of [
		["background", "snooze", "1h"],
		["run", "abc"],
		["watch", "--task", "Keep going"],
		["inbox", "on"],
		["background", "resume"],
	]) {
		const refused = await schedule(args, true)
		expect(refused.code).not.toBe(0)
		expect(refused.problem).toContain("A scheduled run can't")
	}
	expect((await schedule(["background", "status"], true)).code).toBe(0)
})

test("laddu-artifact publishes a folder, updates it, lists it and takes it down", async () => {
	const folder = `${dataDir}/page`
	const run = async (as: typeof caller, ...args: string[]) => {
		const process = Bun.spawn(
			[
				"python3",
				new URL("../../runtime/laddu-artifact", import.meta.url)
					.pathname,
				...args,
			],
			{
				env: {
					PATH: Bun.env.PATH,
					LADDU_API: api.url,
					LADDU_CALLER: callerCredential(as),
				},
				stdout: "pipe",
				stderr: "pipe",
			},
		)
		const said =
			(await process.stdout.text()) + (await process.stderr.text())
		return { ok: (await process.exited) === 0, said }
	}
	const { openArtifact } = await import("../artifacts")
	const artifacts = {
		publicUrl: "https://desktop.example.com",
		ownHost: null,
		days: 90,
		s3: null,
	}
	const read = async (id: string, path = "") =>
		(await openArtifact(artifacts, id, path))?.body.text()

	await Bun.write(
		`${folder}/index.html`,
		'<title>Sales</title><img src="chart.png">',
	)
	await Bun.write(`${folder}/chart.png`, "png")
	await Bun.write(`${folder}/.env`, 'KEY="secret"')

	// On its own the page would come out without its picture.
	const alone = await run(caller, "publish", `${folder}/index.html`)
	expect(alone.ok).toBe(false)
	expect(alone.said).toContain("uses chart.png")

	const made = await run(caller, "publish", folder, "--expires", "7d")
	expect(made.said).toMatch(
		/^Published "Sales": https:\/\/desktop\.example\.com\/a\/[a-z2-7]{26}\/\n/,
	)
	const id = made.said.match(/ID ([a-z2-7]{26})/)![1]!
	expect(await read(id, "chart.png")).toBe("png")
	expect(await read(id, ".env")).toBeUndefined()

	await Bun.write(`${folder}/index.html`, "<title>Sales, March</title>")
	expect(
		(await run(caller, "publish", folder, "--update", id)).said,
	).toStartWith(
		`Updated "Sales, March": https://desktop.example.com/a/${id}/`,
	)

	// In another conversation, that it exists is all that's said unless they ask.
	const elsewhere = { ...caller, channel: "C00000009" }
	const there = (await run(elsewhere, "list")).said
	expect(there).toContain("1 more published")
	expect(there).not.toContain("Sales")
	expect((await run(elsewhere, "list", "--all")).said).toContain(id)
	expect((await run(caller, "list")).said).toContain("Sales, March")

	// Someone else's turn can't touch it.
	const other = { ...caller, userId: "U00000002" }
	expect((await run(other, "remove", id)).ok).toBe(false)
	expect((await run(other, "publish", folder, "--update", id)).ok).toBe(false)
	expect(await read(id)).toContain("March")

	expect((await run(caller, "remove", id)).said).toContain(
		"its link no longer works",
	)
	expect(await read(id)).toBeUndefined()

	// A link in the folder could point at a key.
	await Bun.write(`${dataDir}/key`, "secret")
	await Bun.$`ln -s ${dataDir}/key ${folder}/notes.txt`
	const linked = await run(caller, "publish", folder)
	expect(linked.ok).toBe(false)
	expect(linked.said).toContain("outside the folder")
})

test("native reply data stays with a single live attempt and never posts on its own", async () => {
	const queue = (key: string, body: unknown) =>
		fetch(api.url + "/slack/present", {
			method: "POST",
			headers: { "x-laddu-caller": key },
			body: JSON.stringify(body),
		})
	const details = { kind: "details", title: "Trace", text: "Done" }
	let stale = ""
	const result = await withReaction(caller, async key => {
		stale = key
		expect((await queue(key, details)).status).toBe(200)
		expect((await queue(key, { kind: "actions" })).status).toBe(400)
		const other = await withReaction(caller, async () => ({
			text: "other",
		}))
		expect(other.view).toBeUndefined()
		return { text: "ok" }
	})
	expect(result.view?.blocks[0]?.type).toBe("container")
	expect((await queue(stale, details)).status).toBe(403)
	await withReaction({ ...caller, scheduled: true }, async key => {
		expect((await queue(key, details)).status).toBe(403)
		return {}
	})
	expect(posts).toHaveLength(0)
})
