/**
 * A small API for laddu's commands inside a container that need the bot itself: `schedule`, `slack`
 * (find people, DM them as the person or from laddu, ask them questions), `desktop link` and
 * `appearance` (the name and picture they give laddu). Plugins add their own (plugins/registry.ts):
 * their sign-ins stay here, and the container only asks.
 *
 * Each Codex turn gets a caller credential signed by this process: who the turn runs for and the
 * Slack thread it came from. The command sends it back, so a request can only act as that person,
 * in that conversation; changing any part of it breaks the signature. The variable is named
 * LADDU_CALLER (no KEY/TOKEN/SECRET) so Codex passes it to the commands it runs. Listens on the
 * Docker bridge address, where containers can reach it.
 */
import { presentation, type Presentation } from "../slack/presentation"
import type { App } from "@slack/bolt"
import {
	appearance,
	cleanName,
	nameProblem,
	postAs,
	picturesWork,
	savePicture,
	setAppearance,
	type Appearance,
} from "../appearance"
import {
	ArtifactError,
	artifactUrl,
	listArtifacts,
	publishArtifact,
	removeArtifact,
	type Artifact,
} from "../artifacts"
import { formatAttribution, getTurnAttribution } from "../attribution"
import type { BotConfig } from "../config"
import { attributionEnabled, configFor } from "../preferences"
import type { Caller, Person } from "../plugins/contract"
import {
	apiPlugin,
	isOn,
	problemOf,
	readsBody,
	serverOf,
	workspaceOn,
} from "../plugins/registry"
import {
	findPeople,
	namesFor,
	recipient,
	sendOnBehalf,
} from "../slack/messaging"
import * as slackSignIn from "../slack/user-tokens"
import {
	callSlack,
	capabilities,
	identityFor,
	methods,
	object,
	slackFailure,
} from "../slack/api"
import {
	checkFile,
	checkRead,
	mayRead,
	onlyReadable,
	readerOf,
} from "../slack/boundary"
import {
	registerApprovalRunner,
	requestOk,
	confirmGitPush,
	wordsFor,
	type ApprovalPayload,
} from "../slack/approvals"
import {
	beginPost,
	unsentFiles,
	markAction,
	markScheduledAction,
} from "../inflight"
import { sessionKey } from "../sessions"
import * as memory from "../memory"
import { slackDestination } from "../slack/context"
import { adoptLegacy } from "./legacy-memory"
import {
	askedFor,
	changedOutside,
	needsOk,
	targetsOf,
	type ApiRequest,
	type Known,
	type Target,
} from "./actions"
import {
	closeCodeChannel,
	openCodeChannel,
	showInCodeChannel,
} from "../slack/code-channels"
import { repoForTurn } from "../slack/repo-channels"
import { transfer } from "../slack/transfers"
import * as questions from "../slack/questions"
import * as keys from "../slack/keys"
import { handleShareApi } from "../slack/shares"
import { rememberToolSignIn } from "../slack/continuations"
import { uploadFiles } from "../slack/attachments"
import { chunkMarkdown, postMarkdownMessage, showTodos } from "../slack/reply"
import type { SlackAutomations } from "../slack/automations"
import type { SlackForms } from "../slack/forms"
import { requestShare } from "../slack/channel-share-card"
import { ruleRevision, ruleShareSummary } from "../slack/automations"
import {
	jobRevision,
	jobShareable,
	jobShareSummary,
	listForPerson,
	manageJob,
	runnerCheck,
} from "../slack/shared-schedules"
import {
	manageProactive,
	proactiveStatus,
	startWatch,
} from "../slack/proactive"
import { noReplyCondition } from "../slack/no-reply"
import { userTimezone } from "../slack/context"
import { systemName } from "../slack/system"
import { sendDesktopLink, startDesktop } from "./desktop"
import {
	ALL_TOOL_BUNDLES,
	ensureToolBundles,
	isToolBundle,
	isToolBundlesConfigured,
	listToolBundles,
	type ToolBundleId,
} from "./tool-bundles"
import { refreshHome } from "../slack/home"
import {
	addJob,
	cronProblem,
	describeWhen,
	listJobs,
	removeJob,
	validTimezone,
	zonedToUtc,
	type Job,
} from "../scheduler"

export type { Caller }

const secret = crypto.getRandomValues(new Uint8Array(32))
const sign = (payload: string) =>
	new Bun.CryptoHasher("sha256", secret).update(payload).digest("base64url")

// Keep seven dot-separated fields for runtime/share. The nonce binds a reaction
// to one attempt, even when a later request reuses the same Slack thread.
export function callerCredential(caller: Caller, nonce?: string): string {
	const payload = [
		caller.teamId,
		caller.userId,
		caller.channel,
		// An automation answering in a channel has no thread; still two fields.
		caller.threadTs || ".",
		[
			caller.scheduled ? "1" : "0",
			nonce ?? "",
			caller.answersIn ?? "",
			caller.review ? "review" : "",
		]
			.join(":")
			.replace(/:+$/, ""),
	].join(".")
	return `${payload}.${sign(payload)}`
}

export type Reaction = { name: string; only: boolean }
const displays = new Map<string, (view: Presentation) => void>()
const responses = new Map<string, (reaction: Reaction) => void>()

type PostListener = (
	channel: string,
	threadTs: string | undefined,
	text: string,
) => void
const postListeners = new Map<string, PostListener>()

export async function withReaction<T>(
	caller: Caller,
	run: (credential: string) => Promise<T>,
	onPost?: PostListener,
) {
	const credential = callerCredential(caller, crypto.randomUUID())
	let reaction: Reaction | undefined
	let view: Presentation | undefined
	displays.set(credential, value => {
		view = value
	})
	if (onPost) postListeners.set(credential, onPost)
	responses.set(credential, value => {
		reaction = value
	})
	try {
		const result = await run(credential)
		return {
			...result,
			...(reaction ? { reaction } : {}),
			...(view ? { view } : {}),
		}
	} finally {
		displays.delete(credential)
		responses.delete(credential)
		postListeners.delete(credential)
	}
}

/** Constant-time comparison, so response timing doesn't leak how much of a signature was right. */
function sameString(a: string, b: string): boolean {
	if (a.length !== b.length) return false
	let difference = 0
	for (let i = 0; i < a.length; i++)
		difference |= a.charCodeAt(i) ^ b.charCodeAt(i)
	return difference === 0
}

function verify(credential: string | null): Caller | null {
	const parts = credential?.split(".") ?? []
	if (parts.length !== 7) return null
	const payload = parts.slice(0, 6).join(".")
	const expected = sign(payload)
	if (!sameString(parts[6]!, expected)) return null
	// threadTs contains a dot ("1792065097.615079"), hence 6 payload parts.
	const [teamId, userId, channel, tsSeconds, tsMicros, turn] = parts as [
		string,
		string,
		string,
		string,
		string,
		string,
	]
	const [scheduled, , answersIn, review] = turn.split(":")
	return {
		teamId,
		userId,
		channel,
		threadTs: tsSeconds ? `${tsSeconds}.${tsMicros}` : "",
		scheduled: scheduled === "1",
		...(answersIn ? { answersIn } : {}),
		...(review ? { review: true } : {}),
	}
}

const reply = (status: number, text: string) =>
	Response.json({ ok: status < 400, text }, { status })

type NewJob = {
	name?: string
	task?: string
	cron?: string
	at?: string
	post?: string
	timezone?: string
	/** Only if nobody replied: to the message with this link, or ("") in this thread. */
	ifNoReply?: unknown
	/** With `ifNoReply`: only this person's reply counts. */
	from?: unknown
	/** `schedule watch`: how often, for how long and how many checks at most. */
	watch?: unknown
}

async function handleSchedule(
	request: Request,
	caller: Caller,
	id: string | undefined,
	deps: Deps,
): Promise<Response> {
	const { teamId, userId } = caller
	const person = { teamId, userId }
	const place = { channel: caller.channel, threadTs: caller.threadTs }
	if (id === "inbox" || id === "background") {
		const timezone = await userTimezone(deps.client, userId)
		if (request.method === "GET")
			return reply(
				200,
				await proactiveStatus(deps.config, person, timezone),
			)
		if (caller.scheduled)
			return reply(403, "A scheduled run can't change proactive work.")
		const body = await request.json().catch(() => null)
		try {
			return reply(
				200,
				await manageProactive(
					deps.client,
					deps.config,
					person,
					place,
					id,
					{
						...(object(body) ? body : {}),
						timezone,
					},
				),
			)
		} catch (error) {
			const failure = slackFailure(error)
			return reply(failure.status, failure.message)
		}
	}
	if (request.method === "GET") {
		return reply(
			200,
			await listForPerson(deps.client, person, destination(caller)),
		)
	}
	if (request.method === "DELETE" && id) {
		if (
			(await listJobs(teamId, userId)).some(
				job => job.id === id && !job.shared,
			)
		)
			return (await removeJob(teamId, userId, id))
				? reply(200, `Removed ${id}.`)
				: reply(404, `No task ${id} of yours.`)
		if (caller.scheduled)
			return reply(403, "A scheduled run can't change shared tasks.")
		return sharedJob(deps, caller, id, { operation: "remove" })
	}
	if (request.method !== "POST") return reply(405, "Use list, add or remove.")
	// `schedule pause|resume|share|backup|takeover|maintainers|unshare|history <id>`
	if (id) {
		const body = (await request.json().catch(() => ({}))) as Record<
			string,
			unknown
		>
		if (caller.scheduled && body.operation !== "history")
			return reply(403, "A scheduled run can't change scheduled tasks.")
		return sharedJob(deps, caller, id, body)
	}

	if (caller.scheduled)
		return reply(403, "A scheduled run can't schedule more tasks.")
	const body = (await request.json().catch(() => ({}))) as NewJob & {
		allowDuplicate?: boolean
	}
	const task = body.task?.trim()
	if (!task)
		return reply(
			400,
			"Give the task: what to do when it runs, written to stand on its own.",
		)
	const timezone =
		body.timezone && validTimezone(body.timezone) ? body.timezone : "UTC"
	if (object(body.watch)) {
		const started = await startWatch(deps.config, person, place, {
			task,
			name: body.name,
			post: body.post,
			timezone,
			watch: body.watch,
		})
		return typeof started === "string"
			? reply(400, started)
			: reply(200, started.text)
	}
	const post = (["thread", "channel", "dm"] as const).find(
		where => where === (body.post ?? "thread"),
	)
	if (!post) return reply(400, 'post must be "thread", "channel" or "dm".')
	if (Boolean(body.cron) === Boolean(body.at))
		return reply(
			400,
			"Give exactly one of --cron (recurring) or --at (once).",
		)

	let when: Pick<Job, "cron" | "at">
	if (body.cron) {
		const problem = cronProblem(body.cron)
		if (problem) return reply(400, `Bad cron: ${problem}.`)
		when = { cron: body.cron.trim().split(/\s+/).join(" ") }
	} else {
		const at = zonedToUtc(body.at!, timezone)
		if (!at)
			return reply(
				400,
				'Give --at as "YYYY-MM-DD HH:MM" in the person\'s time zone.',
			)
		if (at.getTime() < Date.now() - 60_000)
			return reply(400, `That time is in the past (${timezone}).`)
		when = { at: at.toISOString() }
	}

	let unless: Job["unless"]
	if (typeof body.ifNoReply === "string")
		try {
			unless = await noReplyCondition(deps.client, person, place, {
				message: body.ifNoReply,
				from: body.from,
			})
		} catch (error) {
			const failure = slackFailure(error)
			return reply(failure.status, failure.message)
		}

	const job = await addJob(
		{
			teamId,
			userId,
			...(unless ? { unless } : {}),
			name: body.name?.trim() || task.slice(0, 60),
			task,
			...when,
			timezone,
			post,
			channel: caller.channel,
			threadTs: caller.threadTs,
		},
		{ allowDuplicate: body.allowDuplicate === true },
	)
	if (typeof job === "string") return reply(409, job)
	return reply(
		200,
		`Scheduled ${job.id}: ${job.name} — ${describeWhen(job)}; posts to ${job.post}.${unless ? " It's skipped if someone replies first." : ""}`,
	)
}

const allowedBy = (config: BotConfig) => (userId: string) =>
	config.allowedUsers === "*" || config.allowedUsers.has(userId)

/** Shared-channel operations on one scheduled task; sharing itself asks first, on a private card. */
async function sharedJob(
	deps: Deps,
	caller: Caller,
	id: string,
	body: Record<string, unknown>,
): Promise<Response> {
	const person = { teamId: caller.teamId, userId: caller.userId }
	try {
		if (body.operation === "share") {
			const job = await jobShareable(deps.client, person, id)
			return reply(
				200,
				await requestShare(
					deps.client,
					caller,
					"schedule",
					id,
					jobShareSummary(job),
					jobRevision(job),
				),
			)
		}
		return reply(
			200,
			await manageJob(
				deps.client,
				person,
				id,
				body,
				runnerCheck(deps.client, deps.config, allowedBy(deps.config)),
			),
		)
	} catch (error) {
		const failure = slackFailure(error)
		return reply(failure.status, failure.message)
	}
}

function failed(error: unknown, what: string): Response {
	console.warn(`[${what}]`, error)
	return reply(
		502,
		`${what} request failed: ${error instanceof Error ? error.message : error}`,
	)
}

/** Why this person can't use the plugin that answers `resource` now; null when they can. */
function pluginRefusal(resource: string, person: Person): Response | null {
	const plugin = apiPlugin(resource)
	if (!plugin) return null
	const { id, name } = plugin.manifest
	if (!isOn(id, person))
		return reply(
			403,
			workspaceOn(plugin)
				? `They've turned the ${name} plugin off. They can turn it on again on the Plugins page.`
				: `The ${name} plugin is off on this bot. An admin can turn it on on the Plugins page.`,
		)
	const problem =
		problemOf(plugin) ??
		(serverOf(id)?.hooks.api ? null : "It isn't running.")
	return problem
		? reply(501, `The ${name} plugin can't be used yet. ${problem}`)
		: null
}

async function handlePlugin(
	request: Request,
	caller: Caller,
	resource: string,
	action: string | undefined,
	deps: Deps,
): Promise<Response> {
	const plugin = apiPlugin(resource)
	if (!plugin) return reply(404, "Unknown endpoint.")
	// Again: it may have been turned off while the request waited for their OK.
	const refused = pluginRefusal(resource, caller)
	if (refused) return refused
	const { hooks, settings } = serverOf(plugin.manifest.id)!
	try {
		return await hooks.api!({
			request,
			resource,
			action,
			caller,
			person: { teamId: caller.teamId, userId: caller.userId },
			settings,
			client: deps.client,
			confirmPush: (repository, updates) =>
				confirmGitPush(
					deps.client,
					caller,
					repository,
					updates,
					request.signal,
				),
		})
	} catch (error) {
		return failed(error, plugin.manifest.name)
	}
}

/** The desktop's first use in a turn, which can't start it itself (runtime/confine). */
async function handleDesktopStart(
	request: Request,
	caller: Caller,
	deps: Deps,
): Promise<Response> {
	if (request.method !== "POST") return reply(405, "Use POST.")
	if (!deps.config.desktop)
		return reply(
			501,
			`${systemName()}'s computer is turned off on this bot (DESKTOP).`,
		)
	try {
		await startDesktop(deps.config, caller)
	} catch (error) {
		return failed(error, "Desktop")
	}
	return reply(200, "started")
}

/** `desktop link`: sends the person's link to your computer privately (in their DM with laddu). */
async function handleDesktopLink(
	request: Request,
	caller: Caller,
	deps: Deps,
): Promise<Response> {
	if (request.method !== "POST") return reply(405, "Use POST.")
	if (!deps.config.desktop)
		return reply(
			501,
			`${systemName()}'s computer is turned off on this bot (DESKTOP).`,
		)
	if (caller.scheduled)
		return reply(
			403,
			"A scheduled run can't send links; nobody is in the conversation.",
		)
	const { reason } = (await request.json().catch(() => ({}))) as {
		reason?: string
	}
	let sentTo: Awaited<ReturnType<typeof sendDesktopLink>>
	try {
		sentTo = await sendDesktopLink(
			deps.client,
			deps.config,
			{
				teamId: caller.teamId,
				userId: caller.userId,
				channel: caller.channel,
				threadTs: caller.threadTs,
			},
			reason?.trim() || undefined,
		)
	} catch (error) {
		return failed(error, "Desktop link")
	}
	const summary =
		sentTo === "dm"
			? `Sent them a private link to your computer in their DM with ${systemName()}`
			: sentTo === "thread"
				? "Sent them a private link to your computer right here in this DM"
				: "Sent them a private link only they can see in this thread"
	return reply(
		200,
		`${summary}: they can watch it and take control from there. Don't repeat or invent the link.`,
	)
}

/** `slack`: look people up, DM them (as the person once they've connected Slack, or from laddu). */
async function handleSlack(
	request: Request,
	caller: Caller,
	action: string | undefined,
	deps: Deps,
	attribution?: string,
): Promise<Response> {
	const person = { teamId: caller.teamId, userId: caller.userId }
	if (action === "present") {
		const record = displays.get(request.headers.get("x-laddu-caller") ?? "")
		if (!record || caller.scheduled)
			return reply(
				403,
				"Only a live Slack reply can include a presentation.",
			)
		if (request.method !== "POST") return reply(405, "Use POST.")
		try {
			record(presentation(await request.json()))
			return reply(
				200,
				"Queued for this answer. Finish with a short summary. Do not post separately.",
			)
		} catch (error) {
			return reply(
				400,
				error instanceof SyntaxError ? "Invalid JSON." : String(error),
			)
		}
	}
	if (action === "react") {
		const record = responses.get(
			request.headers.get("x-laddu-caller") ?? "",
		)
		if (caller.scheduled || !record)
			return reply(403, "Only an active Slack reply can react.")
		if (request.method !== "POST") return reply(405, "Use POST.")
		const body = (await request.json().catch(() => null)) as {
			name?: unknown
			only?: unknown
		} | null
		if (
			typeof body?.name !== "string" ||
			!/^[a-z0-9_+'-]{1,100}$/i.test(body.name) ||
			(body.only !== undefined && typeof body.only !== "boolean")
		)
			return reply(400, "Use an emoji name without colons.")
		record({ name: body.name.toLowerCase(), only: body.only === true })
		return reply(
			200,
			body.only
				? "Reaction queued. End your turn now. Only the reaction and any files will be posted."
				: "Reaction queued alongside your answer.",
		)
	}
	if (action === "ask") return handleAsk(request, caller, deps)
	if (action === "post") return handlePost(request, caller, deps, attribution)
	if (action === "todo") return handleTodo(request, caller)
	try {
		if (
			["methods", "capabilities"].includes(action ?? "") &&
			request.method === "GET"
		)
			return reply(
				200,
				JSON.stringify(
					await capabilities(
						deps.client,
						person,
						new URL(request.url).searchParams.get("method") ??
							undefined,
					),
				),
			)
		if (
			(action === "upload" && request.method === "PUT") ||
			(action === "download" && request.method === "GET")
		)
			return await transfer(deps.client, person, request, action, file =>
				checkFile(
					deps.client,
					readerOf(caller, destination(caller)),
					file,
				),
			)
		if (
			["api", "automate", "form", "code"].includes(action ?? "") &&
			request.method === "POST"
		) {
			const input = await request.json().catch(() => null)
			if (!object(input)) return reply(400, "Give a JSON object.")
			if (action === "code") {
				if (caller.scheduled)
					return reply(
						403,
						"Background tasks can't use code channels.",
					)
				const run = {
					open: openCodeChannel,
					show: showInCodeChannel,
					close: closeCodeChannel,
				}[String(input.operation)]
				if (!run) return reply(400, "Use open, show or close.")
				return reply(200, await run(deps.client, caller, input))
			}
			if (action === "api") {
				if (
					typeof input.method !== "string" ||
					(input.as !== undefined && typeof input.as !== "string")
				)
					return reply(
						400,
						"Give a method and optional identity (auto, user, laddu).",
					)
				const reader = readerOf(caller, destination(caller))
				await checkRead(deps.client, reader, input.method, input.args)
				const slackResult = await callSlack(deps.client, person, {
					method: input.method,
					args: input.args,
					as: input.as as string | undefined,
					// Replayed approvals lack a live credential. Preserve their original auto identity.
					scheduled:
						caller.scheduled &&
						request.headers.has("x-laddu-caller"),
					footer: attribution,
				})
				if (
					slackResult.identity === "laddu" &&
					input.method === "chat.postMessage" &&
					object(input.args) &&
					typeof input.args.text === "string" &&
					typeof input.args.channel === "string" &&
					!input.args.blocks &&
					!input.args.attachments
				)
					postListeners.get(
						request.headers.get("x-laddu-caller") ?? "",
					)?.(
						input.args.channel,
						typeof input.args.thread_ts === "string"
							? input.args.thread_ts
							: undefined,
						input.args.text,
					)
				await onlyReadable(
					deps.client,
					reader,
					input.method,
					slackResult.result as Record<string, unknown>,
				)
				const result = JSON.stringify(slackResult)
				if (result.length > 400_000)
					return reply(
						413,
						"Slack result exceeds 400 KB. Request a smaller page with limit/count and continue with its cursor/page.",
					)
				return reply(200, result)
			}
			if (!deps.slack)
				return reply(503, "Slack events and forms aren't configured.")
			if (action === "form")
				return reply(
					200,
					JSON.stringify(
						await deps.slack.forms.create(person, input),
					),
				)
			if (
				caller.scheduled &&
				!["list", "history"].includes(String(input.operation))
			)
				return reply(
					403,
					"Background tasks can't create or modify event automations.",
				)
			if (input.operation === "share") {
				const rule = await deps.slack.automations.shareable(
					person,
					input.id,
				)
				return reply(
					200,
					await requestShare(
						deps.client,
						caller,
						"automation",
						rule.id,
						ruleShareSummary(rule),
						ruleRevision(rule),
					),
				)
			}
			const managed = await deps.slack.automations.manage(person, input)
			if (["list", "history"].includes(String(input.operation)))
				return reply(
					200,
					await hereOnly(
						deps,
						caller,
						managed as Record<string, unknown>[],
					),
				)
			return reply(200, JSON.stringify(managed))
		}
	} catch (error) {
		const failure = slackFailure(error)
		return reply(failure.status, failure.message)
	}
	if (action === "status" && request.method === "GET")
		return reply(200, await slackSignIn.status(person))
	if (action === "connect" && request.method === "DELETE")
		return reply(
			200,
			(await slackSignIn.disconnect(deps.client, person))
				? `Disconnected; ${systemName()} no longer keeps their Slack sign-in, and DMs come from ${systemName()}.`
				: "They weren't connected.",
		)
	if (request.method !== "POST") return reply(405, "Use POST.")
	const body = (await request.json().catch(() => ({}))) as {
		query?: string
		lists?: boolean
		groups?: boolean
		to?: string
		text?: string
		fromLaddu?: boolean
	}
	try {
		if (action === "connect") {
			if (!deps.config.slackSignIn)
				return reply(
					501,
					`Sending as people isn't set up on this bot (the person running it needs to add SLACK_CLIENT_ID and SLACK_CLIENT_SECRET; see docs/SETUP.md). DMs can still come from ${systemName()}.`,
				)
			if (caller.scheduled)
				return reply(403, "A scheduled run can't start a sign-in.")
			const text = await slackSignIn.connect(
				deps.config.slackSignIn,
				deps.client,
				person,
				{ channel: caller.channel, threadTs: caller.threadTs },
				[
					...(body?.lists === true
						? (["lists:read", "lists:write"] as const)
						: []),
					...(body?.groups === true
						? (["usergroups:read", "usergroups:write"] as const)
						: []),
				],
			)
			rememberToolSignIn(
				"slack",
				caller,
				"They've connected their Slack account. Carry on with their request.",
			)
			return reply(200, text)
		}
		if (action === "find")
			return reply(
				200,
				await findPeople(deps.client, caller.teamId, body.query ?? ""),
			)
		if (action === "dm") {
			const { slackSignIn: signIn } = deps.config
			const result = await sendOnBehalf(
				deps.client,
				{ teamId: caller.teamId, userId: caller.userId },
				body.to ?? "",
				body.text ?? "",
				// Without sign-in set up on this bot, DMs can only come from laddu.
				body.fromLaddu === true || !signIn,
				attribution,
			)
			// Not connected yet is a step, not a failure: send them the link and say so.
			if (
				!result.ok &&
				result.notConnected &&
				signIn &&
				!caller.scheduled
			) {
				const text = await slackSignIn.connect(
					signIn,
					deps.client,
					person,
					{ channel: caller.channel, threadTs: caller.threadTs },
				)
				rememberToolSignIn(
					"slack",
					caller,
					"They've connected their Slack account. Carry on with their request.",
				)
				return reply(
					200,
					`Not sent yet: their Slack account isn't connected, so it can't come from them. ${text} (Or send it from ${systemName()} now with \`slack dm --from-laddu\`.)`,
				)
			}
			return reply(result.ok ? 200 : 400, result.text)
		}
		return reply(404, "Use find, dm, status or connect.")
	} catch (error) {
		return failed(error, "Slack")
	}
}

/**
 * `slack ask`: POST puts the question in the thread and returns its ID; GET ?id= is one long poll
 * for the answer (the command repeats it while the turn waits).
 */
async function handleAsk(
	request: Request,
	caller: Caller,
	deps: Deps,
): Promise<Response> {
	if (caller.scheduled)
		return reply(
			403,
			"A scheduled run can't ask; nobody is in the conversation.",
		)
	if (request.method !== "POST") return reply(405, "Use POST.")
	try {
		const input = await request.json().catch(() => null)
		if (!object(input)) return reply(400, "Give a JSON object.")
		return reply(200, await questions.ask(deps.client, caller, input))
	} catch (error) {
		if (error instanceof questions.QuestionError)
			return reply(400, error.message)
		return failed(error, "Slack question")
	}
}

const TODO_STATUSES = ["pending", "in_progress", "completed"] as const

/** `slack todo`: the to-do list shown in the thread while the turn works through it. */
async function handleTodo(request: Request, caller: Caller): Promise<Response> {
	if (request.method !== "POST") return reply(405, "Use POST.")
	if (caller.scheduled)
		return reply(
			409,
			"There's no reply in progress here to show a to-do list in (e.g. a scheduled run). Carry on without it.",
		)
	const input = await request.json().catch(() => null)
	if (!object(input) || !Array.isArray(input.items))
		return reply(400, "Give the list's items.")
	const items = input.items.flatMap(item =>
		object(item) &&
		typeof item.text === "string" &&
		item.text.trim() &&
		TODO_STATUSES.includes(item.status as never)
			? [
					{
						text: item.text.trim(),
						status: item.status as (typeof TODO_STATUSES)[number],
					},
				]
			: [],
	)
	if (
		!items.length ||
		items.length !== input.items.length ||
		items.length > 12
	)
		return reply(400, "Give 1 to 12 items, each with text and a status.")
	const title =
		typeof input.title === "string" ? input.title.trim() : undefined
	if (!showTodos(caller, { title: title || undefined, items }))
		return reply(
			409,
			"There's no reply in progress here to show a to-do list in (e.g. a scheduled run). Carry on without it.",
		)
	return reply(
		200,
		"Shown in the thread. Run it again with the whole list each time an item starts or is done.",
	)
}

/** `slack post`: part of the answer in the turn's own thread, as laddu, while the turn goes on. */
async function handlePost(
	request: Request,
	caller: Caller,
	deps: Deps,
	attribution?: string,
): Promise<Response> {
	if (request.method !== "POST") return reply(405, "Use POST.")
	// It has the DM's memory, and `channel` is where the task was set up.
	if (caller.answersIn && caller.answersIn !== caller.channel)
		return reply(
			403,
			"This task's answer goes somewhere else than the thread it was set up in. Put everything in your final reply.",
		)
	const input = await request.json().catch(() => null)
	if (!object(input)) return reply(400, "Give a JSON object.")
	const text = typeof input.text === "string" ? input.text.trim() : ""
	const files = Array.isArray(input.files) ? input.files : []
	if (
		files.length > 10 ||
		files.some(
			file =>
				!object(file) ||
				typeof file.name !== "string" ||
				!file.name ||
				typeof file.data !== "string",
		)
	)
		return reply(400, "Give up to 10 files, each with a name and data.")
	if (!text && !files.length) return reply(400, "Give some text or a file.")
	const person = { teamId: caller.teamId, userId: caller.userId }
	try {
		const as = await postAs(person)
		const post = caller.scheduled ? undefined : await beginPost(caller)
		const freshText = post?.point?.postedText?.includes(text) ? "" : text
		const freshFiles = unsentFiles(
			(files as { name: string; data: string }[]).map(file => ({
				name: file.name,
				data: Uint8Array.fromBase64(file.data),
			})),
			post?.point,
		)
		const parts = freshText ? chunkMarkdown(freshText) : []
		for (let i = 0; i < parts.length; i++)
			await postMarkdownMessage(deps.client, {
				channel: caller.channel,
				thread_ts: caller.threadTs,
				text: parts[i]!,
				footer: i === parts.length - 1 ? attribution : undefined,
				...as,
			})
		await uploadFiles(
			deps.client,
			caller.channel,
			caller.threadTs,
			freshFiles,
			as,
		)
		await post?.confirm(freshText, freshFiles)
		return reply(
			200,
			"Posted in the thread. Carry on; don't repeat it in your final reply.",
		)
	} catch (error) {
		return failed(error, "Slack")
	}
}

/** `connections key request`: asks the person for a key with a private form (slack/keys.ts). */
async function handleKeyRequest(
	request: Request,
	caller: Caller,
	deps: Deps,
): Promise<Response> {
	if (caller.scheduled)
		return reply(
			403,
			"A scheduled run can't ask for a key; nobody is in the conversation. Ask in a conversation with them.",
		)
	if (request.method !== "POST") return reply(405, "Use POST.")
	try {
		const input = await request.json().catch(() => null)
		if (!object(input)) return reply(400, "Give a JSON object.")
		return reply(200, await keys.requestKey(deps.client, caller, input))
	} catch (error) {
		if (error instanceof keys.KeyError) return reply(400, error.message)
		return failed(error, "Slack")
	}
}

/** `appearance`: the name and picture the person gave laddu (appearance.ts). */
async function handleAppearance(
	request: Request,
	caller: Caller,
	id: string | undefined,
	deps: Deps,
): Promise<Response> {
	const person = { teamId: caller.teamId, userId: caller.userId }
	const describe = async () => {
		const { name, picture } = await appearance(person)
		const shown = picture
			? "a picture of theirs"
			: `${systemName()}'s own picture`
		return `Name: ${name ?? `${systemName()} (its own)`}. Picture: ${shown}.${picture && !picturesWork() ? " (Pictures don't show on this bot: it has no public HTTPS address, DESKTOP_PUBLIC_URL.)" : ""}`
	}
	if (request.method === "GET" && !id) return reply(200, await describe())
	if (caller.scheduled)
		return reply(
			403,
			`A scheduled run can't change ${systemName()}'s name or picture.`,
		)
	let change: Appearance
	if (request.method === "PUT" && id === "picture") {
		if (!picturesWork())
			return reply(
				501,
				"Pictures need the bot's public HTTPS address (DESKTOP_PUBLIC_URL), and this bot has none. Names still work.",
			)
		const saved = await savePicture(await request.bytes())
		if ("problem" in saved) return reply(400, saved.problem)
		change = { picture: saved.picture }
	} else if (request.method === "POST" && !id) {
		const body = (await request.json().catch(() => ({}))) as {
			name?: string
			reset?: string
		}
		if (body.reset)
			change = {
				...(body.reset !== "picture" ? { name: undefined } : {}),
				...(body.reset !== "name" ? { picture: undefined } : {}),
			}
		else if (body.name !== undefined) {
			const name = cleanName(body.name)
			const problem = await nameProblem(deps.client, name)
			if (problem) return reply(400, problem)
			change = { name }
		} else return reply(400, "Give a name, a picture or a reset.")
	} else return reply(405, "Use name, picture or reset.")
	await setAppearance(person, change)
	void refreshHome(deps.client, person).catch(() => {})
	return reply(
		200,
		`Saved; your next messages for them show it. ${await describe()}`,
	)
}

const day = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium" })
const until = ({ expiresAt }: Artifact) =>
	expiresAt === null
		? "until it's removed"
		: `until ${day.format(new Date(expiresAt))}`

/** `laddu-artifact`: pages published at a link anyone can open (artifacts.ts). */
async function handleArtifacts(
	request: Request,
	caller: Caller,
	id: string | undefined,
	deps: Deps,
): Promise<Response> {
	const settings = deps.config.artifacts
	if (!settings)
		return reply(501, "Publishing pages is turned off on this bot.")
	const person = { teamId: caller.teamId, userId: caller.userId }
	try {
		if (request.method === "GET") {
			// What they published elsewhere isn't for everyone in this conversation.
			const all = await listArtifacts(person)
			const shown = new URL(request.url).searchParams.has("all")
				? all
				: all.filter(({ channel }) => channel === caller.channel)
			const hidden = all.length - shown.length
			return reply(
				200,
				[
					...shown.map(
						artifact =>
							`${artifact.id}  ${artifact.title}  ${artifactUrl(settings, artifact)}  (up ${until(artifact)})`,
					),
					...(shown.length ? [] : ["Nothing published from here."]),
					...(hidden
						? [
								`${hidden} more published from other conversations: --all lists them, only if they ask for those here.`,
							]
						: []),
				].join("\n"),
			)
		}
		if (request.method === "DELETE" && id) {
			const { title } = await removeArtifact(settings, person, id)
			return reply(200, `Removed "${title}": its link no longer works.`)
		}
		if (request.method !== "POST")
			return reply(405, "Use publish, list or remove.")
		const input = await request.json().catch(() => null)
		const files =
			object(input) && Array.isArray(input.files) ? input.files : []
		if (
			!object(input) ||
			files.some(
				file =>
					!object(file) ||
					typeof file.path !== "string" ||
					typeof file.data !== "string",
			)
		)
			return reply(400, "Give files, each with a path and data.")
		const artifact = await publishArtifact(settings, person, {
			files: (files as { path: string; data: string }[]).map(file => ({
				path: file.path,
				bytes: Uint8Array.fromBase64(file.data),
			})),
			title: typeof input.title === "string" ? input.title : undefined,
			days: input.days as number | null | undefined,
			channel: caller.channel,
			update: id,
		})
		const url = artifactUrl(settings, artifact)
		return reply(
			200,
			[
				`${id ? "Updated" : "Published"} "${artifact.title}": ${url}`,
				`ID ${artifact.id}. Anyone with the link can open it, without signing in, ${until(artifact)}.`,
				/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])[:/]/.test(url)
					? "This bot has no public address (DESKTOP_PUBLIC_URL), so the link only opens on the machine it runs on: say so, and send the file too."
					: "Put the link in your reply.",
			].join("\n"),
		)
	} catch (error) {
		if (error instanceof ArtifactError)
			return reply(error.status, error.message)
		if (error instanceof SyntaxError)
			return reply(400, "A file's data isn't base64.")
		return failed(error, "Publishing")
	}
}

type Deps = {
	config: BotConfig
	client: App["client"]
	slack?: { automations: SlackAutomations; forms: SlackForms }
}

const destination = (caller: Caller) => caller.answersIn ?? caller.channel

/** Automations (or their runs) of the conversations this turn may read, and how many are elsewhere. */
async function hereOnly(
	deps: Deps,
	caller: Caller,
	found: Record<string, unknown>[],
): Promise<string> {
	const reader = readerOf(caller, destination(caller))
	const channels = new Map<unknown, string>()
	if (found.some(item => item.channel === undefined))
		for (const rule of (await deps.slack!.automations.manage(
			{ teamId: caller.teamId, userId: caller.userId },
			{ operation: "list" },
		)) as Record<string, unknown>[])
			channels.set(rule.id, String(rule.channel))
	const kept = []
	for (const item of found) {
		const channel = item.channel ?? channels.get(item.ruleId)
		if (
			typeof channel === "string" &&
			(await mayRead(deps.client, reader, channel))
		)
			kept.push(item)
	}
	const elsewhere = found.length - kept.length
	return `${JSON.stringify(kept)}${elsewhere ? `\n${elsewhere} more in other conversations; they can see those in their DM with you or on the Automations page.` : ""}`
}

const KINDS = ["rule", "fact", "note"] as const

/** One change an agent asked for, with the entry it quotes found. `saved` collects what's there now. */
async function readChange(
	person: memory.Person,
	here: string,
	asked: unknown,
	saved: Map<string, string[]>,
): Promise<memory.Change> {
	if (!object(asked))
		throw new memory.MemoryProblem("Each change is an object.")
	const text = (key: string) =>
		typeof asked[key] === "string" ? asked[key] : ""
	// "user" and "notes" are what they were called; conversations from then still say so.
	const scope =
		{ global: memory.GLOBAL, user: memory.GLOBAL }[text("scope")] ??
		{ channel: here, notes: here }[text("scope")]
	if (!scope)
		throw new memory.MemoryProblem(
			"Say which memory: global (every conversation) or channel (only this one).",
		)
	const entries = saved.get(scope) ?? (await memory.list(person, scope))
	saved.set(scope, entries)
	const kind = KINDS.find(one => one === asked.kind)
	if (asked.kind !== undefined && !kind)
		throw new memory.MemoryProblem("A kind is rule, fact or note.")
	const extra = {
		...(kind ? { kind } : {}),
		...(text("about").trim() ? { topic: text("about") } : {}),
	}
	const op = text("op")
	if (op === "add") return { op, scope, text: text("entry"), ...extra }
	if (op !== "replace" && op !== "remove")
		throw new memory.MemoryProblem("Use show, add, replace or remove.")
	const quoted = text("was").trim()
	const found = entries.includes(quoted)
		? [quoted]
		: entries.filter(entry => quoted && entry.includes(quoted))
	if (found.length !== 1)
		throw new memory.MemoryProblem(
			`${found.length || "No"} entries contain that text; quote text from exactly one.`,
		)
	const was = found[0]!
	return op === "remove"
		? { op, scope, was }
		: { op, scope, was, text: text("entry"), ...extra }
}

/** What a change did, for the agent: what it replaced, and what it may still have to sort out. */
function outcome(done: memory.Changed): string {
	const where =
		done.scope === memory.GLOBAL
			? "Global memory"
			: "this conversation's memory"
	const said = {
		added: `Saved in ${where}. Don't repeat it.`,
		kept: `Already saved in ${where} as “${done.text}”; nothing to do.`,
		replaced: `Saved in ${where}. Don't repeat it.`,
		removed: `Removed from ${where}.`,
	}[done.did]
	return [
		said,
		...done.instead.map(
			({ text, why }) =>
				`  Replaced “${text}” (${why}). If both hold, add it back worded so they differ.`,
		),
		...done.dropped.map(
			text => `  Dropped an old note to make room: “${text}”`,
		),
		...(done.related.length
			? [
					`  Maybe about the same thing; if one is out of date, replace or remove it: ${done.related.map(text => `“${text}”`).join(", ")}`,
				]
			: []),
	].join("\n")
}

/** `memory`: Global, and the memory of the conversation the turn's credential names. No other. */
async function handleMemory(
	request: Request,
	caller: Caller,
	deps: Deps,
): Promise<Response> {
	if (request.method !== "POST") return reply(405, "Use POST.")
	const body = await request.json().catch(() => null)
	if (!object(body)) return reply(400, "Give a JSON object.")
	const person = { teamId: caller.teamId, userId: caller.userId }
	const here = memory.scopeOf(destination(caller))
	try {
		await adoptLegacy(deps.config, person)
		if (body.operation === "show")
			return reply(
				200,
				(await memory.render(person, here)) || "(memory is empty)",
			)
		if (body.operation === "why")
			return reply(200, await memory.why(person, here, body.limit))
		if (body.operation === "history")
			return reply(200, await memory.history(person, here, body.limit))
		const batch = body.operation === "batch"
		const asked = batch ? body.changes : [{ ...body, op: body.operation }]
		if (!Array.isArray(asked) || !asked.length || asked.length > 40)
			return reply(400, "Give a list of 1 to 40 changes.")
		const saved = new Map<string, string[]>()
		const changes: memory.Change[] = []
		try {
			for (const one of asked)
				changes.push(await readChange(person, here, one, saved))
			const done = await memory.apply(
				person,
				changes,
				caller.review ? "review" : "agent",
			)
			if (here !== memory.DM && done.some(({ scope }) => scope === here))
				await memory.namePlace(
					person,
					here,
					(await slackDestination(deps.client, here)).place,
				)
			return reply(200, done.map(outcome).join("\n"))
		} catch (error) {
			if (!(error instanceof memory.MemoryProblem)) throw error
			// Only what's in the memories it asked to change, so it can fix the request.
			const now = [...saved].map(
				([scope, entries]) =>
					`${scope === memory.GLOBAL ? "Global" : "Channel"} entries now:\n${entries.map((entry, index) => `  ${index + 1}. ${entry}`).join("\n") || "  (empty)"}`,
			)
			return reply(
				error.status,
				[
					`${error.message}${batch ? " Nothing in the batch was changed." : ""}`,
					...now,
				].join("\n"),
			)
		}
	} catch (error) {
		return failed(error, "Memory")
	}
}

/** `recall`: past turns of the conversation the turn's credential names. No other, and no way to ask. */
async function handleRecall(
	request: Request,
	caller: Caller,
	deps: Deps,
): Promise<Response> {
	if (request.method !== "POST") return reply(405, "Use POST.")
	const body = await request.json().catch(() => null)
	if (!object(body)) return reply(400, "Give a JSON object.")
	const person = { teamId: caller.teamId, userId: caller.userId }
	const here = memory.scopeOf(destination(caller))
	try {
		await adoptLegacy(deps.config, person)
		if (body.operation === "search")
			return reply(
				200,
				await memory.searchTurns(
					person,
					here,
					String(body.query ?? ""),
					body.limit,
				),
			)
		if (body.operation === "recent")
			return reply(
				200,
				await memory.recentTurns(person, here, body.limit),
			)
		if (body.operation === "show")
			return reply(
				200,
				await memory.showTurn(person, here, Number(body.id)),
			)
		return reply(400, "Use search, recent or show.")
	} catch (error) {
		if (error instanceof memory.MemoryProblem)
			return reply(error.status, error.message)
		return failed(error, "Recall")
	}
}
/**
 * `code` in a channel set up for a repository: which one, for this person, in this thread. `publish`
 * asks again right before a push, and by then it's on record (`guarded`), so a restart never repeats
 * it.
 */
async function handleRepo(
	request: Request,
	caller: Caller,
	action: string | undefined,
	deps: Deps,
): Promise<Response> {
	try {
		if (action === "binding" && request.method === "GET")
			return reply(
				200,
				JSON.stringify(await repoForTurn(deps.client, caller)),
			)
		if (action === "publish" && request.method === "POST") {
			const { repo } = (await request.json().catch(() => ({}))) as {
				repo?: string
			}
			if ((await repoForTurn(deps.client, caller)).repo !== repo)
				return reply(
					409,
					"This channel works on another repository now, so nothing was pushed. Run `code start` again.",
				)
			return reply(200, "Go ahead.")
		}
		return reply(404, "Use binding or publish.")
	} catch (error) {
		const failure = slackFailure(error)
		return reply(failure.status, failure.message)
	}
}

/** Resolves the model attribution label for this caller's turn, or undefined when opted out. */
async function resolveAttribution(
	caller: Caller,
	deps: Deps,
): Promise<string | undefined> {
	const person = { teamId: caller.teamId, userId: caller.userId }
	if (!(await attributionEnabled(person))) return undefined
	const active = getTurnAttribution(caller)
	if (active) return formatAttribution(active)
	if (!deps.config.agent) return undefined
	const personal = await configFor(deps.config, person)
	return formatAttribution({
		agent: personal.agent,
		model: personal.model || undefined,
		effort: personal.reasoningEffort || undefined,
		fast: personal.fast,
	})
}

async function handleTools(
	request: Request,
	action: string | undefined,
): Promise<Response> {
	if (request.method === "GET" && (!action || action === "list")) {
		const bundles = await listToolBundles()
		return Response.json({ ok: true, bundles })
	}
	if (request.method === "POST" && action === "ensure") {
		if (!isToolBundlesConfigured())
			return reply(
				503,
				"Specialist tool bundles are not configured on this host.",
			)
		const body = await request.json().catch(() => null)
		const raw =
			object(body) && Array.isArray(body.bundles)
				? body.bundles
				: object(body) && typeof body.bundle === "string"
					? [body.bundle]
					: []
		const names = raw
			.map(item => (typeof item === "string" ? item.trim() : ""))
			.filter(Boolean)
		if (names.length === 0)
			return reply(
				400,
				`Give at least one tool bundle: ${ALL_TOOL_BUNDLES.join(", ")}.`,
			)
		const unknown = names.filter(name => !isToolBundle(name))
		if (unknown.length > 0)
			return reply(
				400,
				`Unknown tool bundle: ${unknown.join(", ")}. Available: ${ALL_TOOL_BUNDLES.join(", ")}.`,
			)
		try {
			const installed = await ensureToolBundles(names as ToolBundleId[])
			return Response.json({
				ok: true,
				bundles: installed.map(item => ({
					id: item.bundle,
					version: item.version,
					containerDir: item.containerDir,
					cached: item.cached,
					ms: item.ms,
				})),
			})
		} catch (error) {
			const message =
				error instanceof Error ? error.message : String(error)
			return reply(
				502,
				`Couldn't install specialist tools (${names.join(", ")}): ${message}. You can retry this command.`,
			)
		}
	}
	return reply(404, "Use GET /tools or POST /tools/ensure.")
}

function dispatch(
	request: Request,
	caller: Caller,
	deps: Deps,
	attribution?: string,
): Promise<Response> | Response {
	const [, resource, id] = new URL(request.url).pathname.split("/")
	if (resource === "schedule")
		return handleSchedule(request, caller, id, deps)
	if (resource === "repo") return handleRepo(request, caller, id, deps)
	if (resource === "slack")
		return handleSlack(request, caller, id, deps, attribution)
	if (resource === "appearance")
		return handleAppearance(request, caller, id, deps)
	if (resource === "artifacts")
		return handleArtifacts(request, caller, id, deps)
	if (resource === "keys" && id === "request")
		return handleKeyRequest(request, caller, deps)
	if (resource === "desktop" && id === "start")
		return handleDesktopStart(request, caller, deps)
	if (resource === "desktop" && id === "link")
		return handleDesktopLink(request, caller, deps)
	if (resource === "share") return handleShareApi(request, caller, id, deps)
	if (resource === "memory") return handleMemory(request, caller, deps)
	if (resource === "recall") return handleRecall(request, caller, deps)
	if (resource === "tools") return handleTools(request, id)
	return handlePlugin(request, caller, resource ?? "", id, deps)
}

/** Requests whose rules in actions.ts read the JSON body (small ones; uploads aren't read twice). */
const READS_BODY = new Set([
	"slack/dm",
	"slack/api",
	"slack/automate",
	"share/skill",
	"share/key",
	"share/revoke",
])

/**
 * Every request goes through here: a risky one waits for the person's OK (approvals.ts) instead of
 * being sent, and one that changed something outside the conversation is noted on the turn, so a
 * restart won't start that turn over and do it again (inflight.ts).
 */
async function guarded(
	request: Request,
	caller: Caller,
	deps: Deps,
): Promise<Response> {
	const url = new URL(request.url)
	const [, resource = "", action] = url.pathname.split("/")
	// Before anything is asked or noted down: a plugin that's off does nothing.
	const refused = pluginRefusal(resource, caller)
	if (refused) return refused
	// Schedule operations too: `schedule history <id>` only reads, so it isn't something done outside.
	const raw =
		READS_BODY.has(`${resource}/${action}`) ||
		readsBody(resource, action) ||
		(resource === "schedule" && request.method === "POST")
			? await request.text()
			: undefined
	let body: Record<string, unknown> | null = null
	try {
		const parsed: unknown = raw ? JSON.parse(raw) : null
		if (object(parsed)) body = parsed
	} catch {
		/* The handler reports the bad body. */
	}
	const person = { teamId: caller.teamId, userId: caller.userId }
	const described: ApiRequest = {
		resource,
		action,
		method: request.method,
		path: url.pathname,
		body,
		asPerson: await goesOutAsPerson(
			resource,
			action,
			body,
			person,
			deps,
			caller.scheduled,
		),
		slackWrite:
			resource === "slack" &&
			action === "api" &&
			Boolean(methods[String(body?.method)]?.write),
		slackRead:
			resource === "slack" &&
			action === "api" &&
			methods[String(body?.method)]?.write === false,
	}
	const session = sessionKey(caller.channel, caller.threadTs, caller.userId)
	// A scheduled run that stops part way is started over as a backup only if it did nothing
	// outside (#106): every request not known to only read counts, whatever it answers.
	if (caller.scheduled) {
		const touched = changedOutside(described)
		if (touched) markScheduledAction(session, touched)
	}
	// The body was read above, so the handler gets a fresh copy of the request.
	const fresh = () =>
		raw === undefined
			? request
			: new Request(request.url, {
					method: request.method,
					headers: request.headers,
					body: raw,
				})
	// They asked for exactly this themselves: no need to ask again. The command's --asked is only
	// laddu's word for it, and anything in the container can send that, so the bot checks it against
	// what they wrote themselves in this turn.
	const risky = needsOk(described)
	const said = risky !== null && request.headers.get("x-laddu-asked") === "1"
	const asked =
		said &&
		(await namedInTheirWords(described, caller, deps).catch(error => {
			console.warn("[approval] couldn't check their words", error)
			return false
		}))
	if (risky && said)
		console.log(
			`[approval] ${caller.teamId}-${caller.userId}: --asked, and their own words ${asked ? "name it, so no OK needed" : "this turn don't name everyone and everything it acts on, so asking anyway"} to ${risky.label}`,
		)
	const attribution =
		resource === "slack" &&
		(action === "dm" || action === "api" || action === "post")
			? await resolveAttribution(caller, deps).catch(() => undefined)
			: undefined
	if (risky && !asked)
		try {
			const payload: ApprovalPayload = {
				url: request.url,
				method: request.method,
				headers: [...request.headers.entries()].filter(
					([name]) => name.toLowerCase() !== "x-laddu-caller",
				),
				...(raw !== undefined ? { raw } : {}),
				caller,
				...(attribution !== undefined ? { attribution } : {}),
			}
			const waiting = await requestOk(deps.client, caller, risky, payload)
			return reply(428, waiting)
		} catch (error) {
			return failed(error, "Slack (asking for their OK)")
		}
	// Record the intent before dispatch. A crash or lost response cannot prove a write failed.
	const actionTaken =
		!caller.scheduled &&
		!(resource === "slack" && action === "post") &&
		changedOutside(described)
	if (actionTaken) await markAction(session, actionTaken)
	return dispatch(fresh(), caller, deps, attribution)
}

/**
 * Whether what the person wrote themselves in the turn running now names everyone and everything
 * the request acts on (actions.ts). A scheduled run or automation has no words of theirs, so it
 * never does; a name the bot can't look up just doesn't count.
 */
async function namedInTheirWords(
	described: ApiRequest,
	caller: Caller,
	deps: Deps,
): Promise<boolean> {
	if (caller.scheduled) return false
	const words = wordsFor(
		sessionKey(caller.channel, caller.threadTs, caller.userId),
	)
	const targets = targetsOf(described)
	if (!words.length || !targets) return false
	const known = await Promise.all(
		targets.map(target =>
			identify(target, caller.teamId, deps).catch(() => ({
				target,
				names: [],
			})),
		),
	)
	return askedFor(words, known, caller.channel)
}

/** A target with its names: a person's that nobody else has, a channel's; a DM is who it's with. */
async function identify(
	target: Target,
	teamId: string,
	deps: Deps,
): Promise<Known> {
	if (target.kind === "person")
		return { target, names: await namesFor(deps.client, teamId, target) }
	if (target.kind !== "channel" || !target.id) return { target, names: [] }
	// Slack's types leave out a DM's `user`.
	const { channel } = (await deps.client.conversations.info({
		channel: target.id,
	})) as { channel?: { is_im?: boolean; user?: string; name?: string } }
	if (channel?.is_im && channel.user) {
		const person: Target = { kind: "person", id: channel.user }
		return {
			target: person,
			names: await namesFor(deps.client, teamId, person),
		}
	}
	return { target, names: channel?.name ? [channel.name] : [] }
}

/** Whether a DM or Slack call would go out as the person rather than as laddu. */
async function goesOutAsPerson(
	resource: string,
	action: string | undefined,
	body: Record<string, unknown> | null,
	person: { teamId: string; userId: string },
	deps: Deps,
	scheduled = false,
): Promise<boolean> {
	if (resource !== "slack") return false
	if (action === "dm") {
		if (
			!deps.config.slackSignIn ||
			body?.fromLaddu === true ||
			!(await slackSignIn.userToken(person))
		)
			return false
		// To themselves ("DM me") laddu sends it as itself; an unknown recipient is just an error.
		const found = await recipient(
			deps.client,
			person.teamId,
			String(body?.to ?? ""),
		)
		return "id" in found && found.id !== person.userId
	}
	if (action === "api") {
		const spec = methods[String(body?.method)]
		if (!spec) return false
		const as = typeof body?.as === "string" ? body.as : undefined
		return (
			identityFor(
				spec,
				as,
				Boolean(await slackSignIn.userToken(person)),
				scheduled,
				String(body?.method),
			) === "user"
		)
	}
	return false
}

export type BotApi = { url: string; stop: () => void }
let api: BotApi | null = null

/** The API's address once started (null before, or if this runtime doesn't use it). */
export const botApiUrl = () => api?.url ?? null

/** For tests: ends it, so the next start gets its own dependencies. */
export const stopBotApi = () => api?.stop()

export function startBotApi(hostname: string, deps: Deps): BotApi {
	registerApprovalRunner(async payload => {
		const request = new Request(payload.url, {
			method: payload.method,
			headers: payload.headers,
			...(payload.raw !== undefined ? { body: payload.raw } : {}),
		})
		const scheduledApi =
			payload.caller.scheduled &&
			new URL(request.url).pathname === "/slack/api"
				? await request
						.clone()
						.json()
						.catch(() => null)
				: null
		const scheduledPost =
			object(scheduledApi) && scheduledApi.method === "chat.postMessage"
		const response = await dispatch(
			request,
			payload.caller,
			deps,
			payload.attribution,
		)
		const { text } = (await response.json().catch(() => ({}))) as {
			text?: string
		}
		return {
			ok: response.ok,
			scheduledPostDelivered: scheduledPost && response.ok,
			text: text ?? `HTTP ${response.status}`,
		}
	})
	if (api) return api
	const server = Bun.serve({
		hostname,
		port: 0,
		// Repository transfers can be quiet while the other side prepares a pack.
		idleTimeout: 255,
		maxRequestBodySize: 52 * 1024 * 1024,
		async fetch(request) {
			const caller = verify(request.headers.get("x-laddu-caller"))
			if (!caller)
				return reply(
					401,
					"Not signed by this bot (the credential is per turn).",
				)
			// Nobody asked for a review, so it can't do anything but look back and remember.
			if (
				caller.review &&
				!/^\/(memory|recall)$/.test(new URL(request.url).pathname)
			)
				return reply(
					403,
					"A background review only has memory and recall.",
				)
			return guarded(request, caller, deps)
		},
	})
	api = {
		url: `http://${hostname}:${server.port}`,
		stop: () => {
			void server.stop(true)
			api = null
		},
	}
	return api
}
