/**
 * Slack → Codex → Slack. Every Slack thread maps to one Codex thread; replies always go in-thread.
 */
import type { App } from "@slack/bolt"
import { ruleEvents, type SlackAutomations } from "./automations"
import { registerShareCard } from "./channel-share-card"
import { runnerOf } from "./channel-sharing"
import { emailTurn } from "../email/message"
import { answerByEmail } from "../email/send"
import { registerRevisionCard } from "./revision-card"
import { decideJobRevision, shareJob } from "./shared-schedules"
import type { SlackForms } from "./forms"
import { firstJobEnded, registerOnboarding, startFirstJob } from "./onboarding"
import { collectMessage } from "./proactive"
import type { BotConfig } from "../config"
import { runTurn } from "../agent/agents"
import {
	earlyStopContinuation,
	MAX_CONTINUATIONS,
	resolveContinuationFiles,
} from "../agent/continuation"
import type { Asked, Steer, TurnResult } from "../agent/turn"
import { codexAccount, signIn } from "../agent/account"
import { agyAccount, signInAgy } from "../agent/agy"
import { claudeAccount, signInClaude } from "../agent/claude"
import { sendNotice, systemName, type Where } from "./system"
import {
	classify,
	clearUsagePause,
	markUsagePauseNotified,
	pauseForUsageLimit,
	retryStepTitle,
	shouldNotifyUsagePause,
	usagePause,
	type Failure,
} from "../agent/errors"
import { afterTurn } from "../agent/learning"
import { standingIn } from "../memory-text"
import { doneHere, heardHere } from "./boundary"
import {
	deleteSession,
	getSession,
	hasQueued,
	saveSession,
	serialize,
	sessionKey,
} from "../sessions"
import {
	answerMark,
	buildTurnInput,
	expectedAudience,
	justArrived,
	readThread,
	mentionsAsNames,
	slackDestination,
	SKIP,
	steerInput,
	threadMembers,
	userName,
	userTimezone,
	type ArrivedMessage,
	type ThreadRead,
	type Trigger,
	type TurnInput,
} from "./context"
import { downloadAttachments, uploadFiles } from "./attachments"
import { userToken } from "./user-tokens"
import {
	isTheirCodeChannel,
	onCodeChannel,
	WHOLE_CHANNEL,
} from "./code-channels"
import {
	allowedRepo,
	askToAllow,
	openRepoForm,
	registerRepoChannels,
	repoChannel,
	repoNote,
} from "./repo-channels"
import { slackFailure } from "./api"
import { keyMask, maskReply } from "./key-mask"
import {
	closeInterrupted,
	keepList,
	openReply,
	postMarkdownMessage,
	type Reply,
} from "./reply"
import {
	blockedReason,
	cannotResume,
	continuationMention,
	continueHint,
	missingText,
} from "./recovery"
import { readReaction } from "./reaction"
import { AgentSessions } from "./agent-sessions"
import {
	beginEngineRetryRequest,
	cancelEngineRetry,
	engineAvailable,
	finishEngineRetryRequest,
	isCurrentRetryRequest,
	offerEngineRetry,
	registerEngineRetry,
	type EngineRetry,
} from "./engine-retry"
import {
	attributionEnabled,
	configFor,
	preferences,
	switchAgent,
} from "../preferences"
import {
	clearTurnAttribution,
	formatAttribution,
	setTurnAttribution,
	type Attribution,
} from "../attribution"
import { nameNote, postAs } from "../appearance"
import {
	closeWithMessage,
	hasOpenQuestion,
	registerQuestions,
	withdrawQuestions,
} from "./questions"
import { computerInUse } from "../agent/desktop"
import { refreshHome, registerHome } from "./home"
import { askedForKey, registerKeys } from "./keys"
import { forgetChannels } from "./my-channels"
import { registerShares } from "./shares"
import {
	cancelSignInContinuations,
	hasPendingSignIn,
	registerSignInResume,
	rememberAnyAgentSignIn,
	rememberTriggerSignIn,
} from "./continuations"
import type { Step } from "../agent/steps"
import {
	beginCheckpoint,
	cancelInterrupted,
	currentTurn,
	interruptedFor,
	updateCheckpoint,
	type Interruption,
	markDone,
	markReply,
	markRunning,
	markStarted,
	recordedNoActions,
	recordedEffects,
	unsentFiles,
	takeInterrupted,
	watchScheduled,
} from "../inflight"
import {
	forgetWords,
	hasOpenApproval,
	pendingApprovalsInThread,
	hearWords,
	registerApprovals,
	withdrawApprovals,
	wordsFor,
} from "./approvals"
import { chunkMarkdown } from "./reply"
import {
	describeWhen,
	willRetry,
	type Job,
	type RunHooks,
	type RunOutcome,
} from "../scheduler"

type WebClient = App["client"]

const DEDUPE_MS = 10 * 60 * 1000
/** A turn is tried at most this many times when its failure is worth retrying (see errors.ts). */
const MAX_ATTEMPTS = 2
const agentSessions = new AgentSessions()

/** Finds an already connected provider before showing a first-time sign-in picker. */
export async function existingAgent(
	config: BotConfig,
	user: { teamId: string; userId: string },
	failed: BotConfig["agent"],
): Promise<BotConfig["agent"] | undefined> {
	const signal = AbortSignal.timeout(5_000)
	const checks: [BotConfig["agent"], () => Promise<unknown>][] = [
		["codex", () => codexAccount(config, user, signal)],
		["claude", () => claudeAccount(config, user, signal)],
		[
			"agy",
			async () => {
				const account = await agyAccount(config, user, signal)
				return account && !account.rejected
			},
		],
	]
	for (const [agent, check] of checks) {
		if (agent === failed) continue
		try {
			if (await check()) return agent
		} catch {
			// A provider that cannot be probed now is not a reason to block the picker.
		}
	}
	return undefined
}

/**
 * Prompts a first-time user (no saved agent yet) or someone who hit OpenCode's free limit to
 * connect ChatGPT, Claude, or Antigravity privately where they asked.
 */
export async function sendAgentConnectPicker(
	client: WebClient,
	user: { teamId: string; userId: string },
	where: Where,
	reason: "first_time" | "free_limit",
): Promise<void> {
	const name = systemName()
	await sendNotice(client, user, where, {
		icon: ":key:",
		title:
			reason === "free_limit"
				? "OpenCode's free limit is reached"
				: "Connect an AI account",
		text:
			reason === "free_limit"
				? "OpenCode's shared free tier hit its usage limit. Connect your own ChatGPT, Claude, or Antigravity plan and your request will pick up automatically:"
				: `${name} runs on your own ChatGPT, Claude, or Antigravity plan. Pick one to connect and your request will pick up automatically:`,
		buttons: [
			{
				label: "Connect ChatGPT",
				action: "home_chatgpt",
				value: "signin",
				primary: true,
			},
			{
				label: "Connect Claude",
				action: "home_claude_connect",
				value: "connect",
			},
			{
				label: "Connect Antigravity",
				action: "home_agy_connect",
				value: "connect",
			},
		],
		footer: `Only you can see this. You can also connect with an API key under Settings on ${name}'s Home tab.`,
	})
}

/** Waits `ms`, rejecting immediately if `signal` aborts (e.g. user clicked Stop during retry backoff). */
function sleepWithSignal(ms: number, signal: AbortSignal): Promise<void> {
	if (signal.aborted) return Promise.reject(signal.reason)
	if (ms <= 0) return Promise.resolve()
	return new Promise((resolve, reject) => {
		const onAbort = () => {
			clearTimeout(timer)
			reject(signal.reason)
		}
		const timer = setTimeout(() => {
			signal.removeEventListener("abort", onAbort)
			resolve()
		}, ms)
		signal.addEventListener("abort", onAbort, { once: true })
	})
}

/** A turn that failed for good, already classified and logged. */
class TurnFailed extends Error {
	constructor(readonly failure: Failure) {
		super(failure.message)
	}
}

/**
 * One request: a message, or someone's reaction, /laddu or shortcut on it. An answer with its own
 * ID (a share card's) is keyed by that, since several can come back to the same thread.
 */
export const triggerKey = (trigger: Trigger) =>
	trigger.via === "answer" && trigger.answerId
		? `${trigger.channel}:${trigger.ts}:answer:${trigger.answerId}:${trigger.userId}`
		: trigger.via
			? `${trigger.channel}:${trigger.ts}:${trigger.via}:${trigger.userId}`
			: `${trigger.channel}:${trigger.ts}`

/** Slack can deliver an event twice (e.g. after a socket reconnect); answer each request once. */
const handled = new Map<string, number>()
function firstDelivery(trigger: Trigger): boolean {
	const now = Date.now()
	for (const [id, at] of handled) if (now - at > DEDUPE_MS) handled.delete(id)
	const id = triggerKey(trigger)
	if (handled.has(id)) return false
	handled.set(id, now)
	return true
}

/** Messages added to a running turn: the newest one's ts, and each as Codex got it. */
type Steered = {
	seen: string
	lines: string[]
	/** Just what they wrote to laddu in them. */
	said: string[]
}
/**
 * Turns running now that can take more input, by session (channel:thread:user): what the person
 * says in the thread meanwhile goes into the turn instead of waiting for it to end.
 */
const steering = new Map<
	string,
	{
		steer: Steer
		steered: Steered
		promote: () => Promise<void>
		isQuiet: () => boolean
	}
>()

/**
 * Threads laddu has looked at, by channel:thread: whether it's part of each and who wrote there,
 * so untagged replies are checked without reading the thread every time.
 */
const threads = new Map<string, { laddu: boolean; people: Set<string> }>()
/** Threads laddu was explicitly invoked in, so early untagged replies don't cache laddu: false. */
const joinedThreads = new Set<string>()
const MAX_THREADS = 5000

/** laddu was asked something in this thread: it's part of it from now on. */
function joinThread(trigger: Trigger) {
	const key = `${trigger.channel}:${trigger.threadTs ?? trigger.ts}`
	joinedThreads.add(key)
	if (joinedThreads.size > MAX_THREADS)
		joinedThreads.delete(joinedThreads.values().next().value!)
	const known = threads.get(key)
	if (!known) return
	known.laddu = true
	known.people.add(trigger.userId)
}

/** Who's in the thread, and the thread itself if it had to be read for that. */
async function threadFor(client: WebClient, channel: string, threadTs: string) {
	const key = `${channel}:${threadTs}`
	const seen = threads.get(key)
	if (seen) return { thread: seen }
	const read = await readThread(client, channel, threadTs)
	const thread = threadMembers(read.messages)
	if (joinedThreads.has(key)) thread.laddu = true
	threads.set(key, thread)
	if (threads.size > MAX_THREADS) threads.delete(threads.keys().next().value!)
	return { thread, read }
}

/** A mention or DM's own words, without mentions. */
const ownWords = (trigger: Trigger) =>
	trigger.via
		? ""
		: (trigger.text ?? "").replace(/<@[A-Z0-9]+(?:\|[^>]*)?>/g, "").trim()

/**
 * What they wrote themselves to ask for this turn: their message, or what they typed with /laddu or
 * the shortcut. Not the emoji of a reaction, nor an answer to a question laddu asked.
 */
const typedRequest = (trigger: Trigger) =>
	!trigger.via
		? trigger.text
		: trigger.via === "command" || trigger.via === "shortcut"
			? trigger.request
			: undefined

/** "STOP" on its own, in capitals (a mention of laddu around it is fine, not someone else). */
const isStop = (trigger: Trigger, botUserId: string) =>
	!trigger.via &&
	(trigger.text ?? "")
		.replace(new RegExp(`<@${botUserId}(?:\\|[^>]*)?>`, "g"), "")
		.trim() === "STOP"

/** Ordinary mention, DM or thread-reply triggers (not answers, reactions, shortcuts or commands). */
const isPlainMessageTrigger = (trigger: Trigger) =>
	!trigger.via && !trigger.request?.trim()

/** Keeps the newer Slack timestamp so older callbacks or out-of-order events never rewind lastSeenTs. */
function newerTs(a: string | undefined, b: string | undefined): string {
	if (!a) return b ?? ""
	if (!b) return a
	const na = Number(a)
	const nb = Number(b)
	if (Number.isNaN(na)) return b
	if (Number.isNaN(nb)) return a
	return nb > na ? b : a
}

/** Adds a reaction; false if Slack refused it (unknown emoji, no access). */
async function react(
	client: WebClient,
	channel: string,
	ts: string,
	name: string,
): Promise<boolean> {
	return client.reactions.add({ channel, timestamp: ts, name }).then(
		() => true,
		() => false,
	)
}

/** Reading a turn's messages showed there's nothing for the agent to do; `end` closes the reply. */
class NothingToAnswer extends Error {
	constructor(readonly end: () => Promise<unknown>) {
		super("Nothing to answer")
	}
}

async function handle(
	client: WebClient,
	config: BotConfig,
	botUserId: string,
	trigger: Trigger,
	options?: {
		skipDedupe?: boolean
		retry?: EngineRetry
		arrived?: ArrivedMessage
		/** The thread, if it was just read. */
		thread?: ThreadRead
	},
) {
	if (!options?.skipDedupe && !firstDelivery(trigger)) return
	const retry = options?.retry
	const threadTs = trigger.threadTs ?? trigger.ts
	// A new message in a channel with a repository may be people talking: laddu is part of its thread
	// only once it answers.
	const unasked = trigger.untagged === "group" && !trigger.threadTs
	if (!unasked) joinThread(trigger)
	// Untagged in a thread with others: laddu may decide it isn't for it, so it shows nothing
	// (no status, no reply, no errors) until it starts working on it (or they explicitly address it).
	let quiet = trigger.untagged === "group"
	// Per user: each person in a shared thread has their own Codex thread, in their own container.
	const key = sessionKey(trigger.channel, threadTs, trigger.userId)
	// STOP ends this person's work in this thread (running and queued), nobody else's; their reply
	// there says Stopped.
	if (isStop(trigger, botUserId)) {
		const stopped = agentSessions.stop(
			trigger.channel,
			threadTs,
			trigger.userId,
		)
		// Also what's waiting on them here: requests for their OK, questions, and pending sign-ins.
		const withdrawn = [
			withdrawApprovals(client, key),
			cancelInterrupted(trigger.teamId, key),
			withdrawQuestions(client, key),
			cancelSignInContinuations(key),
			cancelEngineRetry(key),
		].some(Boolean)
		if (stopped || withdrawn)
			await react(client, trigger.channel, trigger.ts, "white_check_mark")
		else
			await client.chat
				.postMessage({
					channel: trigger.channel,
					thread_ts: threadTs,
					markdown_text: "_Nothing to stop._",
					...(await postAs(trigger)),
				})
				.catch(() => {})
		return
	}
	// This channel works on a repository they haven't allowed on their computer yet: ask first.
	const repo = repoChannel(trigger.channel, trigger.teamId)
	if (repo && !quiet && !allowedRepo(trigger.channel, trigger)) {
		await askToAllow(client, trigger, repo).catch(error =>
			console.warn(`[${key}] couldn't ask about the repository`, error),
		)
		return
	}
	const retryRequest = retry?.request ?? beginEngineRetryRequest(key, trigger)
	const staleRetry =
		"This retry is no longer available. Send a new message to try again."
	// laddu asked them something here (`slack ask`): a typed reply answers it, as their next message.
	// For quiet group replies, defer closing until the model accepts the message (doesn't [SKIP]).
	const nudge = !retry && continuationMention(trigger, botUserId)
	const hasTypedWords = Boolean(ownWords(trigger))
	if (!retry && !quiet && !nudge && hasTypedWords)
		closeWithMessage(client, key)
	// laddu is already working on something of theirs here: this message goes into that turn.
	if (
		!retry &&
		!trigger.keyChoice &&
		steering.has(key) &&
		(await steerInto(client, config, botUserId, trigger, key))
	) {
		finishEngineRetryRequest(retryRequest)
		return
	}
	// Keyed by request, not session: several can be queued for one thread.
	const inflightKey = retry
		? `${triggerKey(trigger)}:engine-retry`
		: triggerKey(trigger)
	const agent = agentSessions.track(client, {
		channel: trigger.channel,
		threadTs,
		userId: trigger.userId,
		teamId: trigger.teamId,
	})
	const accepted = await (
		retry
			? markStarted(inflightKey, trigger, false)
			: markStarted(inflightKey, trigger)
	).catch(async () => {
		if (!quiet)
			await sendNotice(
				client,
				trigger,
				{ channel: trigger.channel, threadTs },
				{
					title: "Couldn’t save this request",
					text: "Please try again later.",
				},
			).catch(() => {})
		return false
	})
	if (accepted === false) {
		await agent.finish()
		finishEngineRetryRequest(retryRequest)
		return
	}
	agent.signal.addEventListener(
		"abort",
		() => cancelInterrupted(trigger.teamId, key),
		{ once: true },
	)

	await serialize(key, async () => {
		await markRunning(inflightKey).catch(() => {})
		// Only this turn's own words count when a risky request says they asked for it (approvals.ts).
		forgetWords(key)
		hearWords(key, typedRequest(trigger))
		let reply: Reply | undefined
		let started = false
		let agentName: BotConfig["agent"] | undefined
		let replaySafe = true
		let sourceVersion: string | undefined
		let interruption: Interruption | undefined
		let checkpointed = false
		let answered = false
		const saveProgress = (update: Parameters<typeof updateCheckpoint>[1]) =>
			updateCheckpoint(inflightKey, update).catch(() => {})
		const onOutbox = (path: string) =>
			void saveProgress(point => {
				point.outboxes = [...(point.outboxes ?? []), path].slice(-6)
			})
		const onThread = (threadId: string) =>
			void saveProgress(point => {
				point.threadId = threadId
			})
		const user = { teamId: trigger.teamId, userId: trigger.userId }
		const turnTarget = {
			...user,
			channel: trigger.channel,
			threadTs,
			scheduled: false,
		}
		// An emailed request is answered by email too, or only there.
		const emailId = trigger.emailId
		const mail =
			emailId && config.email && config.email.reply !== "slack"
				? config.email
				: undefined
		let masking: ReturnType<typeof keyMask> | undefined
		const sendMail = async (text: string, files?: TurnResult["files"]) => {
			if (!mail) return null
			try {
				const mask = await (masking ??= keyMask(config, user))
				return await answerByEmail(
					mail,
					emailId!,
					await mentionsAsNames(client, mask(text)),
					files,
				)
			} catch (error) {
				console.warn(`[${key}] couldn't answer by email`, error)
				return null
			}
		}
		try {
			agent.signal.throwIfAborted()
			if (retry && !isCurrentRetryRequest(retryRequest))
				return await retry.explain(staleRetry)
			if (
				retry &&
				!(await engineAvailable(
					config,
					user,
					retry.engine,
					agent.signal,
				))
			)
				return await retry.explain(
					"That engine is unavailable. Send a new message to try again.",
				)
			const interrupted = nudge
				? await interruptedFor(trigger)
				: undefined
			if (interrupted) replaySafe = false
			// A scheduled runner’s card can outlive the bot and the provider session.
			// A tag from a colleague must never transfer that session or authorize the action.
			if (nudge && interrupted && hasOpenApproval(key)) {
				const pending = pendingApprovalsInThread(turnTarget)
				if (pending) {
					await sendNotice(client, user, turnTarget, {
						title: "Waiting for approval",
						text: pending,
					})
					return
				}
			}
			const personal = await configFor(config, user, retry?.engine)
			agentName = personal.agent
			// Their agent's own conversation; one from another agent (they switched) starts over.
			let session = retry
				? undefined
				: await getSession(key).then(found =>
						found?.agent === personal.agent ? found : undefined,
					)
			// An earlier turn already included this message (out-of-order delivery or steering).
			if (
				isPlainMessageTrigger(trigger) &&
				session &&
				Number(trigger.ts) <= Number(session.lastSeenTs)
			)
				return
			const recovery = interrupted?.checkpoint
			// Read back from Slack after all if the turn has to start over.
			let arrived = retry || interrupted ? undefined : options?.arrived
			let thread = retry || interrupted ? undefined : options?.thread
			const readInput = async () => {
				const email = emailId
					? await emailTurn(
							emailId,
							await userName(client, trigger.userId),
							config.email?.reply ?? "slack",
						)
					: undefined
				const input = await buildTurnInput({
					arrived,
					read: thread,
					client,
					trigger,
					session: nudge ? undefined : session,
					nudge,
					recovery,
					botUserId,
					contextMessages: config.contextMessages,
					email,
				})
				return email ? { ...input, files: email.files } : input
			}
			const pending =
				nudge && !interrupted && pendingApprovalsInThread(turnTarget)
			const nudgeInput = pending ? await readInput() : undefined
			if (pending && !trigger.untagged && !nudgeInput?.hasPriorReply) {
				await sendNotice(client, user, turnTarget, {
					title: "Waiting for approval",
					text: pending,
				})
				return
			}
			const retryInput = retry ? await readInput() : undefined
			if (
				retry &&
				(retryInput?.sourceVersion !== retry.sourceVersion ||
					!isCurrentRetryRequest(retryRequest))
			)
				return await retry.explain(staleRetry)
			if (retry) quiet = false
			const as = await postAs(user)
			agent.signal.throwIfAborted()
			if (!quiet) {
				// Slack is told, and the turn gets on with it: Slack's answer changes nothing here.
				started = true
				agent.start(as).catch(() => {})
			}
			masking ??= keyMask(config, user)
			reply = maskReply(
				await openReply(
					client,
					{
						channel: trigger.channel,
						threadTs,
						...user,
						as,
						onStreamed: text =>
							saveProgress(point => {
								point.shown = (
									(point.shown ?? "") + text
								).slice(-24000)
							}),
						onTodos: todos =>
							void saveProgress(point => {
								point.todos = todos
							}),
						onStep: ({ id, title, status }) =>
							void saveProgress(point => {
								const steps = (point.steps ?? []).filter(
									step => step.id !== id,
								)
								point.steps = [
									...steps,
									{ id, title, status },
								].slice(-20)
							}),
					},
					message => markReply(inflightKey, message).catch(() => {}),
				),
				masking,
			)
			// The first time this turn uses laddu's computer: a fresh link in their Home tab (and, the very
			// first time ever, a note saying where it is).
			let linkSent = false
			let subturnSteps = 0
			let activeTurnRetry: { id: string; title: string } | null = null
			const suppressedNotices = new Map<string, Step>()
			const clearTurnRetry = () => {
				if (!activeTurnRetry) return
				notifyStep({
					id: activeTurnRetry.id,
					title: activeTurnRetry.title,
					status: "complete",
					notice: true,
				})
				activeTurnRetry = null
			}
			const turnStarted = Date.now()
			let questionClosed = !quiet
			const closeDeferredQuestions = () => {
				if (questionClosed || !hasTypedWords) return
				questionClosed = true
				closeWithMessage(client, key, turnStarted)
			}
			const promote = async () => {
				if (!quiet) return
				quiet = false
				closeDeferredQuestions()
				if (!started) {
					started = true
					await agent.start(as).catch(() => {})
				}
				for (const step of suppressedNotices.values()) reply!.step(step)
				suppressedNotices.clear()
			}
			const notifyStep = (step: Step) => {
				if (step.notice && step.status !== "in_progress")
					suppressedNotices.delete(step.id)
				if (step.notice && quiet && !started) {
					if (step.status === "in_progress")
						suppressedNotices.set(step.id, step)
					return
				}
				if (!step.notice) closeDeferredQuestions()
				if (!started) {
					started = true
					suppressedNotices.clear()
					agent.start(as).catch(() => {})
				}
				reply!.step(step)
				if (!step.computer || linkSent) return
				linkSent = true
				computerInUse(client, config, {
					...user,
					channel: trigger.channel,
					threadTs,
				}).catch(error =>
					console.warn(
						`[${key}] couldn't send the desktop link`,
						error,
					),
				)
			}
			const onStep = (step: Step) => {
				if (!step.notice) {
					replaySafe = false
					clearTurnRetry()
					subturnSteps++
					resetTextGuard()
				}
				notifyStep(step)
			}
			// Buffer leading characters only while they could still be a `[SKIP]` or `[REACT:...]`
			// control marker, so quiet/reaction-only turns never leak a marker into Slack.
			let textGuardBuffer = ""
			let textGuardPassed = false
			const resetTextGuard = () => {
				textGuardBuffer = ""
				textGuardPassed = false
			}
			const isControlPrefix = (value: string) => {
				const trimmed = value.trimStart()
				if (!trimmed) return true
				if (!trimmed.startsWith("[")) return false
				const upper = trimmed.toUpperCase()
				if ("[SKIP]".startsWith(upper) || "[REACT:".startsWith(upper))
					return true
				return /^\[REACT:[a-z0-9_+'-]*\]?\s*$/i.test(trimmed)
			}
			const direct = directReplies({ channel: trigger.channel, threadTs })
			const onText = (delta: string) => {
				if (!delta || quiet) return
				if (!textGuardPassed) {
					textGuardBuffer += delta
					if (isControlPrefix(textGuardBuffer)) return
					textGuardPassed = true
					delta = textGuardBuffer.replace(
						/^\s*\[REACT:[a-z0-9_+'-]+\]\s*\n/i,
						"",
					)
					textGuardBuffer = ""
					if (!delta) return
				}
				replaySafe = false
				clearTurnRetry()
				closeDeferredQuestions()
				if (!started) {
					started = true
					suppressedNotices.clear()
					agent.start(as).catch(() => {})
				}
				// Recovered providers may replay the entire answer in arbitrarily split deltas.
				// Compare the final masked answer before showing any of it.
				if (!recovery && !direct.any() && mail?.reply !== "email")
					reply!.text?.(delta)
			}
			const showAttribution = await attributionEnabled(user)
			let currentAttribution: Attribution = {
				agent: personal.agent,
				model: personal.model || undefined,
				effort: personal.reasoningEffort || undefined,
				fast: personal.fast,
			}
			setTurnAttribution(turnTarget, currentAttribution)
			const onAttribution = (next: Attribution) => {
				currentAttribution = next
				setTurnAttribution(turnTarget, next)
			}
			let turn!: TurnInput
			// Messages added to this turn while it runs (steerInto).
			const steered: Steered = {
				seen: newerTs(session?.lastSeenTs, trigger.ts),
				lines: [],
				said: [],
			}
			const onSteerable =
				retry || trigger.keyChoice
					? undefined
					: (steer: Steer | null) => {
							if (steer)
								steering.set(key, {
									steer,
									steered,
									promote,
									isQuiet: () => quiet,
								})
							else if (steering.get(key)?.steered === steered)
								steering.delete(key)
						}
			const findingTimezone = userTimezone(client, trigger.userId)
			let result: TurnResult
			for (let attempt = 1; ; attempt++) {
				let reading: Promise<Asked> | undefined
				try {
					agent.signal.throwIfAborted()
					subturnSteps = 0
					resetTextGuard()
					const threadId = recovery
						? recovery.agent === personal.agent
							? recovery.threadId
							: undefined
						: session?.threadId
					// Everything Slack has on it, and the checks on that. Until this is done the agent is
					// told nothing (asked() in agent/turn.ts).
					const read = async () => {
						// Rebuilt each attempt: after a thread reset the fresh thread needs the whole conversation.
						turn =
							retryInput ??
							(attempt === 1 ? nudgeInput : undefined) ??
							(await readInput())
						heardHere(turnTarget, turn.said ?? [])
						if (interrupted) {
							const blocked = blockedReason(interrupted)
							if (
								blocked ||
								!recovery ||
								recovery.audience !== turn.audience ||
								!turn.recoveryVerified ||
								!turn.sourceVersion ||
								turn.empty ||
								hasOpenApproval(key) ||
								hasOpenQuestion(key) ||
								hasPendingSignIn(key) ||
								askedForKey(turnTarget, interrupted.startedAt)
							)
								throw new NothingToAnswer(() =>
									reply!.fail(blocked ?? cannotResume),
								)
						}
						if (isPlainMessageTrigger(trigger) && turn.empty)
							throw new NothingToAnswer(() => reply!.discard())
						const files = [
							...(turn.files ?? []),
							...(await downloadAttachments(
								config.slackBotToken,
								turn.attachments,
								turn.attachments.length
									? await userToken(user)
									: null,
							)),
						]
						const input = [
							await nameNote(user),
							repo && repoNote(repo),
							turn.text,
						]
							.filter(Boolean)
							.join("\n\n")
						if (retry && !isCurrentRetryRequest(retryRequest))
							throw new NothingToAnswer(async () => {
								await reply!.discard()
								await retry.explain(staleRetry)
							})
						sourceVersion = turn.sourceVersion
						await beginCheckpoint(inflightKey, {
							sourceTs: trigger.ts,
							sourceVersion,
							...recovery,
							agent: personal.agent,
							audience: turn.audience ?? "unknown",
							threadId,
						})
						checkpointed = true
						return {
							input,
							files,
							request: turn.request,
							standing: turn.standing,
							audience: turn.audience,
						}
					}
					reading = read()
					// Looked at below, also when the turn ends before it.
					reading.catch(() => {})
					const timezone = await findingTimezone
					// Reading takes Slack a while: an ordinary turn's agent starts meanwhile, for the audience
					// this place had last time.
					const expected =
						attempt === 1 &&
						!retry &&
						!interrupted &&
						!nudge &&
						// Then there's nothing to wait for.
						!trigger.via &&
						!arrived &&
						!thread?.destination
							? expectedAudience(trigger.channel, trigger.isDm)
							: undefined
					const asked = expected
						? { input: "", audience: expected, reading }
						: await reading
					agent.signal.throwIfAborted()
					result = await runTurn({
						signal: agent.signal,
						config: personal,
						user,
						threadId,
						onThread,
						onOutbox,
						...asked,
						slack: {
							channel: trigger.channel,
							threadTs,
							timezone,
							...(trigger.keyChoice
								? { keyChoice: trigger.keyChoice }
								: {}),
						},
						onStep,
						onText,
						onSlackPost: direct.record,
						onTodos: todos => reply!.todos(todos),
						onAttribution,
						onSteerable,
					})
					await reading
					replaySafe = false
					clearUsagePause(user, personal.agent)
					clearTurnRetry()
					break
				} catch (ended) {
					// Nothing below may run while it's still being read, and what went wrong there explains
					// more than the agent it ended.
					const unread = await reading?.then(
						() => undefined,
						(error: unknown) => error,
					)
					const error = unread ?? ended
					if (error instanceof NothingToAnswer) {
						await error.end()
						return
					}
					if (agent.signal.aborted) throw error
					arrived = thread = undefined
					const failure = classify(error)
					console.error(
						`[${key}] attempt ${attempt} failed (${failure.kind}):`,
						error,
					)
					if (failure.resetThread && session) {
						await deleteSession(key)
						session = undefined
						steered.seen = trigger.ts
					}
					if (
						retry ||
						!replaySafe ||
						(await recordedEffects(inflightKey)) ||
						!failure.retry ||
						attempt >= MAX_ATTEMPTS ||
						hasOpenApproval(key) ||
						hasOpenQuestion(key)
					)
						throw new TurnFailed(failure)
					const retryId = `turn-retry-${attempt}`
					const waitingTitle = retryStepTitle(failure)
					const detail =
						error instanceof Error ? error.message : String(error)
					activeTurnRetry = { id: retryId, title: waitingTitle }
					notifyStep({
						id: retryId,
						title: waitingTitle,
						status: "in_progress",
						details: detail,
						notice: true,
					})
					await sleepWithSignal(failure.retryAfterMs, agent.signal)
					const retryingTitle = retryStepTitle(failure, {
						retrying: true,
						attempt: attempt + 1,
						maxAttempts: MAX_ATTEMPTS,
					})
					activeTurnRetry = { id: retryId, title: retryingTitle }
					notifyStep({
						id: retryId,
						title: retryingTitle,
						status: "in_progress",
						notice: true,
					})
				}
			}
			const timezone = await findingTimezone
			// If the agent stopped mid-task with unfinished to-dos or self-reported incomplete work
			// and no run-wide blocker, resume the same thread before posting a partial reply.
			for (let continuations = 0; ; continuations++) {
				// Yield immediately if the person already queued a follow-up message in this thread.
				if (hasQueued(key) || result.reaction?.only) break
				const nudge = earlyStopContinuation({
					text: result.text,
					steps: subturnSteps,
					todos: reply.latestTodos?.(),
					requests: wordsFor(key),
					waitingOnUser:
						hasOpenQuestion(key, turnStarted) ||
						hasOpenApproval(key, turnStarted) ||
						hasPendingSignIn(key, turnStarted) ||
						askedForKey(
							{ ...user, channel: trigger.channel, threadTs },
							turnStarted,
						),
					continuations,
					withheldFiles: result.files.map(file => file.name),
				})
				if (!nudge) break
				agent.signal.throwIfAborted()
				console.log(
					`[${key}] auto-continuing (${continuations + 1}/${MAX_CONTINUATIONS}): ${nudge.reason}`,
				)
				const noteId = `continue-${continuations + 1}`
				notifyStep({
					id: noteId,
					title: "Continuing unfinished work",
					status: "in_progress",
				})
				const previous = result
				await saveProgress(point => {
					point.threadId = previous.threadId
					point.files = previous.files.map(file => file.name)
				})
				let next: TurnResult
				let resumeId: string | undefined = previous.threadId
				for (let attempt = 1; ; attempt++) {
					try {
						agent.signal.throwIfAborted()
						subturnSteps = 0
						resetTextGuard()
						next = await runTurn({
							signal: agent.signal,
							config: personal,
							user,
							threadId: resumeId,
							onThread,
							onOutbox,
							input: nudge.prompt,
							slack: {
								channel: trigger.channel,
								threadTs,
								timezone,
								...(trigger.keyChoice
									? { keyChoice: trigger.keyChoice }
									: {}),
							},
							onStep,
							onText,
							onSlackPost: direct.record,
							onTodos: todos => reply!.todos(todos),
							onAttribution,
							onSteerable,
						})
						clearTurnRetry()
						break
					} catch (error) {
						if (agent.signal.aborted) throw error
						const failure = classify(error)
						console.error(
							`[${key}] continuation ${continuations + 1} attempt ${attempt} failed (${failure.kind}):`,
							error,
						)
						if (!retry && failure.resetThread) {
							await deleteSession(key)
							session = undefined
							resumeId = undefined
						}
						if (
							retry ||
							interrupted ||
							subturnSteps ||
							textGuardPassed ||
							!failure.retry ||
							attempt >= MAX_ATTEMPTS ||
							hasOpenApproval(key) ||
							hasOpenQuestion(key) ||
							!(await recordedNoActions(inflightKey))
						)
							throw new TurnFailed(failure)
						const retryId = `continue-${continuations + 1}-retry-${attempt}`
						const waitingTitle = retryStepTitle(failure)
						const detail =
							error instanceof Error
								? error.message
								: String(error)
						activeTurnRetry = { id: retryId, title: waitingTitle }
						notifyStep({
							id: retryId,
							title: waitingTitle,
							status: "in_progress",
							details: detail,
							notice: true,
						})
						await sleepWithSignal(
							failure.retryAfterMs,
							agent.signal,
						)
						const retryingTitle = retryStepTitle(failure, {
							retrying: true,
							attempt: attempt + 1,
							maxAttempts: MAX_ATTEMPTS,
						})
						activeTurnRetry = { id: retryId, title: retryingTitle }
						notifyStep({
							id: retryId,
							title: retryingTitle,
							status: "in_progress",
							notice: true,
						})
					}
				}
				notifyStep({
					id: noteId,
					title: "Continuing unfinished work",
					status: "complete",
				})
				const resolved = resolveContinuationFiles(previous, next, {
					reason: nudge.reason,
					steps: subturnSteps,
				})
				result = { ...next, ...resolved }
			}
			agent.signal.throwIfAborted()
			if (recovery) {
				const mask = await masking
				let text = missingText(recovery.shown, mask(result.text))
				const latest =
					(await currentTurn(inflightKey))?.checkpoint ?? recovery
				for (const prior of [
					...(latest.postedText ?? []),
					...(turn.priorReplies ?? []),
				])
					text = missingText(prior, text)
				const files = unsentFiles(result.files, latest)
				result = {
					...result,
					files,
					text:
						text ||
						(files.length
							? ""
							: "I have no new results to add. What’s still missing?"),
				}
			}
			// Fence final delivery before saving the session cursor or writing to Slack. A
			// restart between posting text and uploading files must never replay either.
			await updateCheckpoint(inflightKey, point => {
				point.threadId = result.threadId
				point.files = result.files.map(file => file.name)
				point.delivery = "sending"
			})
			if (!retry)
				await saveSession(key, {
					agent: personal.agent,
					threadId: result.threadId,
					lastSeenTs: newerTs(session?.lastSeenTs, steered.seen),
					linked: [
						...new Set([
							...(session?.linked ?? []),
							...turn.linked,
						]),
					],
					replied: answerMark(readReaction(result.text).text),
				})
			// Untagged and not for laddu: it stays out of it. An explicit mention or
			// DM must never expose the model's quiet-turn control marker, though. A
			// stale or confused model can still return [SKIP] after being promoted.
			if (result.text.trim() === SKIP) {
				if (quiet && !result.files.length) {
					await reply.discard()
					return
				}
				console.warn(
					`[${key}] model returned ${SKIP} for an explicit request`,
				)
				result = {
					...result,
					text: "I couldn't answer that request. Please send it again.",
				}
			}
			closeDeferredQuestions()
			if (unasked) joinThread(trigger)
			// Older sessions can still answer with a reaction marker.
			// Files still upload below.
			// Asking them for a key: the private request is its message, and it carries on once they've
			// added it.
			const answer = readReaction(result.text)
			const keyRequested = askedForKey(
				{ ...user, channel: trigger.channel, threadTs },
				turnStarted,
			)
			const reaction = keyRequested
				? "speech_balloon"
				: (result.reaction?.name ?? answer.reaction)
			const only =
				keyRequested || !!answer.reaction || !!result.reaction?.only
			// In the footer, not the answer: the answer may be on screen already, and text put before it
			// would make it a different answer, posted again.
			const boundaryNote = trigger.handoff
				? await userName(client, trigger.userId).then(
						name =>
							`Working for ${name}, with only their memory and files`,
						() => "",
					)
				: ""
			if (reaction) {
				if (
					!(await react(
						client,
						trigger.channel,
						trigger.ts,
						reaction,
					))
				)
					await react(client, trigger.channel, trigger.ts, "+1")
			}
			const waiting =
				keyRequested ||
				hasOpenApproval(key, turnStarted) ||
				hasOpenQuestion(key, turnStarted) ||
				hasPendingSignIn(key, turnStarted)
			const mailed = await sendMail(
				[
					only && !answer.text
						? keyRequested || result.files.length
							? ""
							: "Got it."
						: answer.text,
					waiting
						? `${systemName()} needs something from you before it can go on. Open your direct message with it in Slack to answer there; a reply by email doesn't count as an OK.`
						: "",
				]
					.filter(Boolean)
					.join("\n\n") || "The files are attached.",
				result.files,
			)
			const onlyMailed = mail?.reply === "email" && !!mailed
			if (only || direct.matches(answer.text)) await reply.discard()
			else {
				const footer = [
					showAttribution
						? formatAttribution(
								result.attribution ?? currentAttribution,
							)
						: "",
					boundaryNote,
				]
					.filter(Boolean)
					.join(" · ")
				await reply.finish(
					onlyMailed ? "_Answered by email._" : answer.text,
					footer || undefined,
					onlyMailed || waiting ? undefined : result.view,
				)
			}
			// Waiting for a sign-in isn't a result yet, nor is a reaction.
			answered = !only && !hasPendingSignIn(key, turnStarted)
			void afterTurn(
				config,
				{ teamId: trigger.teamId, userId: trigger.userId },
				{
					place: turn.place,
					channel: trigger.channel,
					thread: `${trigger.channel}:${threadTs}`,
					messages: [turn.transcript, ...steered.lines].join("\n"),
					startedAt: turnStarted,
					standing:
						turn.standing ?? standingIn(steered.said.join("\n")),
					reply: only
						? `(reacted :${reaction}:)`
						: answer.text ||
							`(sent files: ${result.files.map(file => file.name).join(", ")})`,
				},
			).catch(error =>
				console.warn(`[${key}] after-turn work failed`, error),
			)

			// After the answer is posted, so a failed upload doesn't replace it with an error.
			const problems: string[] = []
			if (mail && !mailed)
				problems.push(
					"Couldn't send this by email, so the answer is only here.",
				)
			await uploadFiles(
				client,
				trigger.channel,
				threadTs,
				onlyMailed && mailed?.attached ? [] : result.files,
				as,
			).catch(error => {
				console.error(`[${key}] upload failed`, error)
				problems.push(
					`Couldn't upload ${result.files.map(file => file.name).join(", ")}: ${error instanceof Error ? error.message : error}`,
				)
			})
			if (result.skipped.length)
				problems.push(
					`Not uploaded (empty, over 50 MB, or past 10 files): ${result.skipped.join(", ")}`,
				)
			if (!problems.length)
				await saveProgress(point => {
					point.delivery = "sent"
				})
			for (const problem of problems) {
				await client.chat.postMessage({
					channel: trigger.channel,
					thread_ts: threadTs,
					markdown_text: `:warning: ${problem}`,
				})
			}
		} catch (error) {
			if (agent.signal.aborted) {
				if (reply)
					await reply
						.cancel()
						.catch(failed =>
							console.warn(
								`[${key}] couldn't confirm stop`,
								failed,
							),
						)
				return
			}
			const failure =
				error instanceof TurnFailed ? error.failure : classify(error)
			if (!(error instanceof TurnFailed)) console.error(`[${key}]`, error)
			if (
				(failure.kind === "usage_limit" ||
					failure.kind === "free_limit") &&
				agentName
			)
				pauseForUsageLimit(user, failure, agentName)
			// A quiet group reply may be for someone else. Keep ordinary failures quiet, while still
			// giving the requester a private recovery path for failures they can act on.
			const quietActionable =
				failure.kind === "auth" ||
				failure.kind === "claude_auth" ||
				failure.kind === "agy_auth" ||
				failure.kind === "opencode_auth" ||
				failure.kind === "usage_limit" ||
				failure.kind === "free_limit" ||
				failure.kind === "workspace" ||
				failure.kind === "context_full" ||
				failure.kind === "lost_thread"
			if (quiet && !started && !quietActionable) return
			// Not signed in to ChatGPT, Claude or Antigravity, or hit OpenCode's free-tier limit:
			// bring the sign-in to them privately where they asked. First-time users without a
			// saved agent (and OpenCode free-limit hits) get a picker for all three plans.
			if (
				!retry &&
				replaySafe &&
				!(await recordedEffects(inflightKey)) &&
				(failure.kind === "auth" ||
					failure.kind === "claude_auth" ||
					failure.kind === "agy_auth" ||
					failure.kind === "free_limit")
			) {
				const where = { channel: trigger.channel, threadTs }
				const picked =
					failure.kind === "free_limit"
						? null
						: await preferences(user).catch(() => null)
				const usePicker =
					failure.kind === "free_limit" || !picked?.agent
				const provider =
					failure.kind === "auth"
						? "codex"
						: failure.kind === "claude_auth"
							? "claude"
							: "agy"
				if (usePicker && failure.kind !== "free_limit") {
					const available = await existingAgent(
						config,
						user,
						provider,
					)
					if (available) {
						// A first-time user may already have a usable integration in their
						// container. Select it and resume after this serialized turn exits,
						// instead of asking them to authenticate again.
						const switched = await switchAgent(
							config,
							user,
							available,
						).then(
							() => true,
							() => false,
						)
						if (switched) {
							await reply?.discard().catch(() => {})
							setTimeout(
								() =>
									void handle(
										client,
										config,
										botUserId,
										trigger,
										{ skipDedupe: true },
									),
								0,
							)
							return
						}
					}
				}
				const sent = await (
					usePicker
						? sendAgentConnectPicker(
								client,
								user,
								where,
								failure.kind === "free_limit"
									? "free_limit"
									: "first_time",
							)
						: provider === "codex"
							? signIn(config, client, user, where)
							: provider === "claude"
								? signInClaude(client, user, where)
								: signInAgy(client, user, where)
				).then(
					() => true,
					error => {
						console.warn(
							`[${key}] couldn't start the sign-in`,
							error,
						)
						return false
					},
				)
				if (sent) {
					await sendMail(
						`${systemName()} needs you to connect your AI account first. Open your direct message with it in Slack and press the button there; it then starts on this email by itself.`,
					)
					if (usePicker) rememberAnyAgentSignIn(key, trigger)
					else rememberTriggerSignIn(provider, key, trigger)
					await reply?.discard().catch(() => {})
					return
				}
			}
			if (quiet && !started) {
				await sendNotice(
					client,
					user,
					{
						channel: trigger.channel,
						threadTs,
					},
					{
						icon: ":warning:",
						title:
							failure.kind === "usage_limit"
								? "Usage limit reached"
								: "Your agent needs attention",
						text: failure.message,
						footer: "Only you can see this. Send the message again after fixing it.",
					},
				).catch(error =>
					console.warn(
						`[${key}] couldn't send private failure notice`,
						error,
					),
				)
				await reply?.discard().catch(() => {})
				return
			}
			if (checkpointed && !retry && !trigger.via && !quiet) {
				interruption = failure.kind
				if (failure.resetThread)
					await saveProgress(point => {
						point.threadId = undefined
					})
			}
			const saved = interruption && (await currentTurn(inflightKey))
			const message =
				saved && failure.kind !== "safety"
					? `${failure.message.replace(/ Send your message again\.$/, "")} ${blockedReason(saved) ?? continueHint}`
					: !retry && failure.resetThread
						? `${failure.message} It starts fresh now; send your message again.`
						: failure.message
			await sendMail(
				`${systemName()} couldn't finish this. ${message.replace(/(send your) message again/gi, "$1 email again")}`,
			)
			if (reply)
				await reply
					.fail(message)
					.catch(failed =>
						console.error(
							`[${key}] couldn't report the error`,
							failed,
						),
					)
			// Couldn't even post there (e.g. not in that channel): tell them directly.
			else await notifyDirectly(client, trigger, message)
			await react(client, trigger.channel, trigger.ts, "x")
			// A callback from an approval or sign-in can already have completed work.
			if (
				!retry &&
				trigger.via !== "answer" &&
				replaySafe &&
				sourceVersion &&
				agentName &&
				failure.kind === "usage_limit" &&
				isCurrentRetryRequest(retryRequest) &&
				(await recordedNoActions(inflightKey))
			)
				await offerEngineRetry(
					client,
					config,
					retryRequest,
					agentName,
					failure.message,
					sourceVersion,
					agent.signal,
				).catch(failed =>
					console.warn(
						`[${key}] couldn't offer an engine retry`,
						failed,
					),
				)
		} finally {
			clearTurnAttribution(turnTarget)
			forgetWords(key)
			doneHere(turnTarget)
			if (agent.signal.aborted) {
				withdrawQuestions(client, key)
				withdrawApprovals(client, key)
				cancelSignInContinuations(key)
			}
			await agent.finish()
			await markDone(
				inflightKey,
				agent.signal.aborted ? undefined : interruption,
			).catch(() => {})
			finishEngineRetryRequest(retryRequest)
			if (trigger.firstJob)
				await firstJobEnded(client, config, trigger, answered).catch(
					error =>
						console.warn("[onboarding] couldn't carry on", error),
				)
		}
	})
}

/**
 * Adds the message to this person's running turn in the thread, if there is one that takes it;
 * laddu reacts with :eyes: so they know it got through. False: it starts its own turn as usual.
 */
async function steerInto(
	client: WebClient,
	config: BotConfig,
	botUserId: string,
	trigger: Trigger,
	key: string,
): Promise<boolean> {
	const running = steering.get(key)
	if (!running || trigger.via) return false
	if (Number(trigger.ts) <= Number(running.steered.seen)) return false
	try {
		const input = await steerInput({ client, trigger, botUserId })
		if (!input) return false
		const files = await downloadAttachments(
			config.slackBotToken,
			input.attachments,
			input.attachments.length
				? await userToken({
						teamId: trigger.teamId,
						userId: trigger.userId,
					})
				: null,
		)
		// It may have ended while the message was read.
		const explicit = trigger.untagged !== "group"
		const steerText =
			explicit && running.isQuiet()
				? `${input.text}\nThey explicitly addressed you — this request is definitely for you; do not reply ${SKIP}.`
				: input.text
		if (
			steering.get(key) !== running ||
			!(await running.steer(steerText, files))
		)
			return false
		running.steered.seen = newerTs(running.steered.seen, trigger.ts)
		hearWords(key, trigger.text)
		running.steered.lines.push(input.line)
		if (explicit) {
			running.steered.said.push(input.said)
			await running.promote()
			await react(client, trigger.channel, trigger.ts, "eyes")
		}
		return true
	} catch (error) {
		console.warn(
			`[${key}] couldn't add the message to the running turn`,
			error,
		)
		return false
	}
}

async function notifyDirectly(
	client: WebClient,
	trigger: Trigger,
	message: string,
) {
	const notInChannel = /not_in_channel|channel_not_found/.test(message)
	const text = notInChannel
		? `${systemName()} couldn't answer in <#${trigger.channel}>: it isn't in that channel. Add it with \`/invite @${systemName()}\`, or ask here.`
		: `${systemName()} couldn't answer in <#${trigger.channel}>. ${message}`
	const { channel } = await client.conversations
		.open({ users: trigger.userId })
		.catch(() => ({ channel: undefined }))
	if (channel?.id)
		await client.chat
			.postMessage({ channel: channel.id, markdown_text: text })
			.catch(() => {})
}

/** Close orphaned streams once. Never start an interrupted request over on the user's behalf. */
export async function resumeInterrupted(
	client: WebClient,
	config: BotConfig,
	botUserId: string,
): Promise<void> {
	for (const entry of await takeInterrupted()) {
		const { trigger, reply, list, checkpoint } = entry
		if (
			trigger.userId === botUserId ||
			(config.allowedUsers !== "*" &&
				!config.allowedUsers.has(trigger.userId))
		)
			continue
		const target = {
			channel: trigger.channel,
			threadTs: trigger.threadTs ?? trigger.ts,
		}
		if (list) keepList(target, list)
		if (
			checkpoint?.delivery === "sent" ||
			(trigger.untagged === "group" && !reply)
		)
			continue
		const note = `_${systemName()} restarted mid-answer. ${blockedReason(entry) ?? (entry.interrupted ? continueHint : cannotResume)}_`
		// A non-stream reply may already contain the final result. Never edit it away.
		if (reply && (!checkpoint?.delivery || reply.streaming)) {
			await closeInterrupted(client, target, reply, "\n\n" + note).catch(
				error => console.warn("[resume] couldn't close reply:", error),
			)
		} else {
			await client.chat
				.postMessage({
					channel: target.channel,
					thread_ts: target.threadTs,
					markdown_text: note,
				})
				.catch(error =>
					console.warn(
						"[resume] couldn't report interruption:",
						error,
					),
				)
		}
	}
}

/** Runs an emailed request (email/intake.ts) like a message in the person's DM. */
export const emailRunner =
	(client: WebClient, config: BotConfig, botUserId: string) =>
	(trigger: Trigger) =>
		handle(client, config, botUserId, trigger)

export function registerHandlers(
	app: App,
	config: BotConfig,
	botUserId: string,
	features?: { automations: SlackAutomations; forms: SlackForms },
) {
	const isAllowed = (userId: string | undefined): userId is string =>
		userId !== undefined &&
		userId !== botUserId &&
		(config.allowedUsers === "*" || config.allowedUsers.has(userId))
	registerEngineRetry(app, isAllowed, (client, retry) =>
		handle(client, config, botUserId, retry.request.trigger, {
			skipDedupe: true,
			retry,
		}),
	)

	// A new person's welcome and the first job they pick from it.
	const onboarding = {
		config,
		isAllowed,
		start: (trigger: Trigger) =>
			handle(app.client, config, botUserId, trigger),
	}
	registerOnboarding(app, onboarding)

	// Answers to `slack ask`, and decisions on risky actions: a turn of their own, or into theirs if
	// one is running here.
	const answer = (
		question: Parameters<Parameters<typeof registerQuestions>[1]>[0] & {
			answerId?: string
			keyChoice?: Trigger["keyChoice"]
		},
		request: string,
	) =>
		void handle(app.client, config, botUserId, {
			teamId: question.teamId,
			userId: question.userId,
			channel: question.channel,
			ts: question.ts,
			threadTs: question.threadTs,
			isDm: question.channel.startsWith("D"),
			via: "answer",
			request,
			...(question.keyChoice ? { keyChoice: question.keyChoice } : {}),
			...(question.answerId ? { answerId: question.answerId } : {}),
		})
	registerQuestions(app, answer)
	registerApprovals(app, answer)
	// Sharing an automation or scheduled task to its channel: their decision on the private card.
	registerShareCard(
		app,
		async (kind, person, id, revision) => {
			if (kind === "schedule") {
				const job = await shareJob(app.client, person, id, revision)
				return `scheduled task "${job.name}" is now shared in <#${job.channel}>.`
			}
			if (!features) throw new Error("Automations aren't configured.")
			const rule = await features.automations.share(person, id, revision)
			return `automation "${rule.name}" is now shared in <#${rule.channel}>.`
		},
		answer,
	)
	// The runner's OK on new instructions someone else gave a shared automation or scheduled task.
	registerRevisionCard(app, async (kind, person, id, revision, approve) => {
		if (kind === "schedule")
			return decideJobRevision(app.client, person, id, revision, approve)
		if (!features) throw new Error("Automations aren't configured.")
		return features.automations.decideRevision(
			person,
			id,
			revision,
			approve,
		)
	})

	// Keys they add when asked (`connections key request`): carry on like an answer.
	registerKeys(app, { config, isAllowed }, (request, message) => {
		void handle(app.client, config, botUserId, {
			teamId: request.teamId,
			userId: request.userId,
			channel: request.channel,
			ts: request.ts,
			threadTs: request.threadTs,
			isDm: request.channel.startsWith("D"),
			via: "answer",
			request: message,
		})
	})

	// Shares (`share skill …`): the publisher's decision goes back to laddu like an answer.
	registerShares(app, { config, isAllowed }, answer)

	// The channels the web app offers to share into.
	const moved = async (user: string, teamId?: string) =>
		forgetChannels(
			// Where the bot is counts for everyone.
			user === botUserId || !teamId
				? undefined
				: { teamId, userId: user },
		)
	app.event("member_joined_channel", ({ event, context }) =>
		moved(event.user, context.teamId),
	)
	app.event("member_left_channel", ({ event, context }) =>
		moved(event.user, context.teamId),
	)
	app.event("channel_rename", async () => forgetChannels())
	app.event("channel_archive", async () => forgetChannels())
	// Channels set up for a repository: their form, and each person's OK to work on it.
	registerRepoChannels(app, isAllowed, (client, trigger) => {
		void handle(client, config, botUserId, trigger, { skipDedupe: true })
	})

	// Sign-ins laddu asked for mid-request: carry on once they finish connecting.
	registerSignInResume(entry => {
		const userId =
			entry.kind === "trigger" ? entry.trigger.userId : entry.asker.userId
		if (!isAllowed(userId)) return false
		if (entry.kind === "trigger") {
			void (async () => {
				if (entry.switchAgent) {
					await switchAgent(config, entry.person, entry.provider)
					void refreshHome(app.client, entry.person).catch(() => {})
				}
				await handle(app.client, config, botUserId, entry.trigger, {
					skipDedupe: true,
				})
			})().catch(error =>
				console.warn("[sign-in] couldn't resume request", error),
			)
			return true
		}
		if (entry.firstJob) {
			void startFirstJob(app.client, onboarding, entry.person).catch(
				error => console.warn("[onboarding] couldn't resume", error),
			)
			return true
		}
		void handle(
			app.client,
			config,
			botUserId,
			{
				teamId: entry.asker.teamId,
				userId: entry.asker.userId,
				channel: entry.asker.channel,
				ts: entry.asker.threadTs,
				threadTs: entry.asker.threadTs,
				isDm: entry.asker.channel.startsWith("D"),
				via: "answer",
				request: entry.prompt,
			},
			{ skipDedupe: true },
		)
		return true
	})

	// Slack's Stop button: anyone in the thread sees it, so it only stops the clicker's own work.
	// Slack ends the progress message on any click (a reply carries on in a new one on its next
	// update) and shows "Stopping…" until the status changes: it goes back to working for anyone
	// else's, and a click that stopped nothing tells the clicker whose work it is.
	app.event("agent_session_stopped", async ({ event, client, context }) => {
		if (!isAllowed(event.user)) return
		// Without one, it was the Stop of a code channel.
		const threadTs = event.thread_ts ?? WHOLE_CHANNEL
		const stopped = agentSessions.stop(event.channel, threadTs, event.user)
		const key = sessionKey(event.channel, threadTs, event.user)
		const cancelled = [
			context?.teamId && cancelInterrupted(context.teamId, key),
			cancelSignInContinuations(key),
			cancelEngineRetry(key),
		].some(Boolean)
		console.log(
			`[agent session] Stop from ${event.user} in ${event.channel}:${threadTs}: stopped ${stopped}`,
		)
		await agentSessions.resume(event.channel, threadTs)
		if (stopped || cancelled) return
		const askers = agentSessions.askers(event.channel, threadTs)
		if (!askers.length) return
		await client.chat
			.postEphemeral({
				channel: event.channel,
				user: event.user,
				thread_ts: threadTs,
				text: `Only ${askers.map(id => `<@${id}>`).join(" or ")} can stop this. ${systemName()} keeps working.`,
			})
			.catch(() => {})
	})

	if (features) {
		for (const name of ruleEvents)
			app.event(name, async ({ event, body, context }) => {
				try {
					await features.automations.receive(
						context.teamId!,
						body.event_id,
						event as unknown as Record<string, unknown>,
					)
				} catch (error) {
					console.error(`[slack rules] ${name} failed`, error)
				}
				if (name === "message")
					await collectMessage(
						app.client,
						context.teamId!,
						event as unknown as Record<string, unknown>,
						isAllowed,
					).catch(error =>
						console.error("[inbox] couldn't collect", error),
					)
			})
		features.forms.register(
			app,
			isAllowed,
			(person, channel, ts, threadTs, request) => {
				void handle(app.client, config, botUserId, {
					...person,
					channel,
					ts,
					threadTs,
					request,
					via: "shortcut",
					isDm: channel.startsWith("D"),
				})
			},
		)
	}

	// laddu's Home tab: their settings page (home.ts).
	registerHome(app, {
		config,
		agentSessions,
		automations: features?.automations,
		isAllowed,
	})

	/** The conversation a message in a code channel of theirs belongs to; undefined anywhere else. */
	const wholeChannel = (channel: string, teamId: string, userId: string) =>
		isTheirCodeChannel(channel, { teamId, userId })
			? WHOLE_CHANNEL
			: undefined
	/** Whether they're new to a thread others are in, and the thread if it was read for that. */
	const handoffFor = async (
		client: WebClient,
		channel: string,
		threadTs: string | undefined,
		userId: string,
	): Promise<{ handoff: boolean; read?: ThreadRead }> => {
		if (!threadTs) return { handoff: false }
		// Their turn needs to know where it is too: asked meanwhile, instead of after.
		const destination = threads.has(`${channel}:${threadTs}`)
			? undefined
			: slackDestination(client, channel, false)
		destination?.catch(() => {})
		const found = await threadFor(client, channel, threadTs).catch(
			() => null,
		)
		if (!found) return { handoff: false }
		const { people } = found.thread
		const handoff = people.size > 0 && !people.has(userId)
		people.add(userId)
		return { handoff, read: found.read && { ...found.read, destination } }
	}
	onCodeChannel((client, person, channel, ts, request) => {
		void handle(client, config, botUserId, {
			...person,
			channel,
			ts,
			threadTs: WHOLE_CHANNEL,
			isDm: false,
			via: "command",
			request,
		})
	})

	// @mentions in channels (and in threads inside channels).
	app.event("app_mention", async ({ event, client, context }) => {
		if (!isAllowed(event.user)) return
		const { handoff, read } = await handoffFor(
			client,
			event.channel,
			event.thread_ts,
			event.user,
		)
		void handle(
			client,
			config,
			botUserId,
			{
				channel: event.channel,
				ts: event.ts,
				threadTs:
					event.thread_ts ??
					wholeChannel(event.channel, context.teamId!, event.user),
				isDm: false,
				teamId: context.teamId!,
				userId: event.user,
				text: event.text,
				handoff,
			},
			{ thread: read },
		)
	})

	// Every message in a DM with the bot (no mention needed), mentions in group DMs, where Slack
	// sends no app_mention, and untagged replies in threads laddu is part of.
	app.message(async ({ message, client, context }) => {
		// Plain messages, attachments ("file_share") and replies also sent to the channel
		// ("thread_broadcast"); edits, joins etc. carry other subtypes.
		if (
			message.subtype !== undefined &&
			message.subtype !== "file_share" &&
			message.subtype !== "thread_broadcast"
		)
			return
		if (!isAllowed(message.user)) return
		const text = message.text ?? ""
		const threadTs =
			message.thread_ts ??
			(message.subtype === "thread_broadcast"
				? message.root?.thread_ts
				: undefined)
		const tagged = text.includes(`<@${botUserId}>`)
		const groupMention = message.channel_type === "mpim" && tagged
		if (message.channel_type !== "im" && !groupMention) {
			// Tagged ones come as app_mention.
			if (tagged) return
			// In a code channel of theirs, everything they say is for it.
			const whole =
				!threadTs &&
				wholeChannel(message.channel, context.teamId!, message.user)
			if (whole)
				return void handle(client, config, botUserId, {
					channel: message.channel,
					ts: message.ts,
					threadTs: whole,
					isDm: false,
					teamId: context.teamId!,
					userId: message.user,
					text,
				})
			// Other top-level messages aren't laddu's business, except where the channel works on a
			// repository and they've used it there: laddu decides whether it's something to do.
			if (!threadTs || threadTs === message.ts) {
				const person = { teamId: context.teamId!, userId: message.user }
				if (
					!allowedRepo(message.channel, person)?.everyMessage ||
					text.trim() === "STOP"
				)
					return
				return void handle(client, config, botUserId, {
					...person,
					channel: message.channel,
					ts: message.ts,
					isDm: false,
					text,
					untagged: "group",
				})
			}
			const found = await threadFor(
				client,
				message.channel,
				threadTs,
			).catch(error => {
				console.warn("[untagged] couldn't read the thread", error)
				return null
			})
			if (!found?.thread.laddu) return
			const { thread, read } = found
			const handoff =
				thread.people.size > 0 && !thread.people.has(message.user)
			thread.people.add(message.user)
			// Once laddu is in the thread, never drop untagged replies up front: let the model
			// decide when other people are in the thread or mentioned in the message.
			const mentionsOther = /<@[UW][A-Z0-9]+(?:\|[^>]*)?>/.test(text)
			void handle(
				client,
				config,
				botUserId,
				{
					channel: message.channel,
					ts: message.ts,
					threadTs,
					isDm: false,
					teamId: context.teamId!,
					userId: message.user,
					text,
					handoff,
					untagged:
						thread.people.size > 1 || mentionsOther
							? "group"
							: "alone",
				},
				{ thread: read },
			)
			return
		}
		void handle(
			client,
			config,
			botUserId,
			{
				channel: message.channel,
				ts: message.ts,
				threadTs,
				isDm: message.channel_type === "im",
				teamId: context.teamId!,
				userId: message.user,
				text: message.text,
			},
			{ arrived: justArrived(message) },
		)
	})

	// Reacting with the trigger emoji to a user message asks laddu to handle that message.
	app.event("reaction_added", async ({ event, client, context }) => {
		if (
			event.reaction !== config.triggerEmoji ||
			event.item.type !== "message"
		)
			return
		if (!isAllowed(event.user)) return
		const { channel, ts } = event.item
		// Answer in the message's thread: find out whether it's a reply.
		const found = await client.conversations
			.replies({ channel, ts, limit: 1 })
			.catch(() => null)
		const message = found?.messages?.find(candidate => candidate.ts === ts)
		// Only user-authored messages can trigger a turn; bot replies would allow endless loops.
		if (
			!message?.user ||
			message.user === botUserId ||
			message.bot_id ||
			message.bot_profile ||
			("subtype" in message && message.subtype === "bot_message")
		)
			return
		const threadTs =
			message.thread_ts && message.thread_ts !== ts
				? message.thread_ts
				: undefined
		void handle(client, config, botUserId, {
			channel,
			ts,
			threadTs,
			isDm: channel.startsWith("D"),
			teamId: context.teamId!,
			userId: event.user,
			via: "reaction",
			request: event.reaction,
		})
	})

	// `/laddu <request>`: laddu posts the request where it was typed and answers in its thread. Any
	// command name: `laddu setup` names it after the bot, and Slack only sends this app's own.
	app.command(/^\//, async ({ command, ack, respond, client, context }) => {
		await ack()
		if (!isAllowed(command.user_id)) {
			await respond({
				response_type: "ephemeral",
				text: `You don't have access to ${systemName()}. Ask whoever runs it to add you.`,
			})
			return
		}
		const request = command.text.trim()
		if (request.toLowerCase() === "code") {
			await openRepoForm(
				client,
				{ teamId: context.teamId!, userId: command.user_id },
				command.channel_id,
				command.trigger_id,
			).catch(error =>
				respond({
					response_type: "ephemeral",
					text: slackFailure(error).message,
				}),
			)
			return
		}
		if (!request) {
			await respond({
				response_type: "ephemeral",
				text: `Add your request after the command, e.g. \`/${command.command.replace(/^\//, "")} summarize this channel's last week\`.`,
			})
			return
		}
		const echo = await client.chat
			.postMessage({
				channel: command.channel_id,
				markdown_text: `<@${command.user_id}> asked: ${request}`,
				...(await postAs({
					teamId: context.teamId!,
					userId: command.user_id,
				})),
			})
			.catch(() => null)
		if (!echo?.ts) {
			await respond({
				response_type: "ephemeral",
				text: `${systemName()} can't post here. Add it with \`/invite @${systemName()}\`, or use the command in your DM with ${systemName()}.`,
			})
			return
		}
		void handle(client, config, botUserId, {
			channel: command.channel_id,
			ts: echo.ts,
			isDm: command.channel_id.startsWith("D"),
			teamId: context.teamId!,
			userId: command.user_id,
			via: "command",
			request,
		})
	})

	// Message shortcut "Ask laddu": asks what to do with the message, then answers in its thread.
	app.shortcut("ask_laddu", async ({ shortcut, ack, client }) => {
		await ack()
		if (shortcut.type !== "message_action") return
		await client.views.open({
			trigger_id: shortcut.trigger_id,
			view: {
				type: "modal",
				callback_id: "ask_laddu",
				title: { type: "plain_text", text: "Ask laddu" },
				submit: { type: "plain_text", text: "Ask" },
				close: { type: "plain_text", text: "Cancel" },
				private_metadata: JSON.stringify({
					channel: shortcut.channel.id,
					ts: shortcut.message.ts,
					threadTs: shortcut.message.thread_ts,
				}),
				blocks: [
					{
						type: "input",
						block_id: "question",
						optional: true,
						label: {
							type: "plain_text",
							text: `What should ${systemName()} do with this message?`,
						},
						element: {
							type: "plain_text_input",
							action_id: "text",
							multiline: true,
							placeholder: {
								type: "plain_text",
								text: "Leave empty to let it work out how to help.",
							},
						},
					},
				],
			},
		})
	})
	app.view("ask_laddu", async ({ ack, view, body, client, context }) => {
		await ack()
		if (!isAllowed(body.user.id)) return
		const { channel, ts, threadTs } = JSON.parse(view.private_metadata) as {
			channel: string
			ts: string
			threadTs?: string
		}
		void handle(client, config, botUserId, {
			channel,
			ts,
			threadTs: threadTs && threadTs !== ts ? threadTs : undefined,
			isDm: channel.startsWith("D"),
			teamId: context.teamId!,
			userId: body.user.id,
			via: "shortcut",
			request: view.state.values.question?.text?.value ?? "",
		})
	})
}

// Keep receipts local to this run, including its continuations. A post elsewhere
// or a partial match must never hide the requested answer.
function directReplies(target: { channel: string; threadTs?: string }) {
	const posts = new Set<string>()
	return {
		record(channel: string, threadTs: string | undefined, text: string) {
			if (
				channel === target.channel &&
				threadTs === target.threadTs &&
				text.trim()
			)
				posts.add(text.trim())
		},
		any: () => posts.size > 0,
		matches: (text: string) => posts.has(text.trim()),
	}
}

/** Where a scheduled task's answer goes. */
async function jobTarget(
	client: WebClient,
	job: Job,
): Promise<{ channel: string; threadTs?: string }> {
	if (job.post === "thread")
		return { channel: job.channel, threadTs: job.threadTs }
	if (job.post === "channel") return { channel: job.channel }
	const { channel } = await client.conversations.open({ users: job.userId })
	return { channel: channel!.id! }
}

/** Posts for the person who set the task up, with the name and picture they gave laddu. */
async function postTo(
	client: WebClient,
	target: { channel: string; threadTs?: string },
	text: string,
	person: { teamId: string; userId: string },
	footer?: string,
) {
	const as = await postAs(person)
	const parts = chunkMarkdown(text)
	for (let i = 0; i < parts.length; i++) {
		await postMarkdownMessage(client, {
			channel: target.channel,
			...(target.threadTs ? { thread_ts: target.threadTs } : {}),
			text: parts[i]!,
			footer: i === parts.length - 1 ? footer : undefined,
			...as,
		})
	}
}

const SCHEDULED_MAX_ATTEMPTS = 3

/**
 * Runs scheduled tasks (see scheduler.ts): a fresh Codex turn for the person who set the task up,
 * with their memory, posted where they asked unless it replies [SILENT].
 */
export function scheduledRunner(
	client: WebClient,
	config: BotConfig,
	options: { sleep?: (ms: number) => Promise<void> } = {},
) {
	const sleep = options.sleep ?? (ms => Bun.sleep(ms))
	const run = async (job: Job, hooks: RunHooks = {}): Promise<RunOutcome> => {
		// A shared task runs as its runner (shared-schedules.ts picks them), on their plan.
		const user = { teamId: job.teamId, userId: runnerOf(job) }
		const label = hooks.label ?? `_:alarm_clock: ${job.name}_`
		const target = await jobTarget(client, job)
		const direct = directReplies(target)
		const where =
			job.post === "dm"
				? "to them in a direct message"
				: job.post === "channel"
					? "in the channel"
					: "in the thread where it was set up"
		const requester = await userName(client, job.userId)
		const input =
			hooks.input ??
			[
				`Scheduled task "${job.name}", set up by ${requester} (<@${job.userId}>) on ${job.createdAt.slice(0, 10)}; ${describeWhen(job)}.${job.shared ? ` It's shared with everyone in <#${job.channel}>; you're running it for the channel as <@${user.userId}>.` : ""}`,
				"",
				`Task: ${job.task}`,
				"",
				`Do it now. Your reply is posted ${where} as-is${job.post === "dm" ? "" : `; mention <@${job.userId}> if it's a reminder or needs their attention`}. Do not call slack send or chat.postMessage to publish the report; return the report as your final reply so laddu posts it once. If there's nothing worth posting this time (e.g. nothing changed), reply exactly [SILENT].`,
			].join("\n")
		let agentName: BotConfig["agent"] | undefined
		// What this run does outside: a usage pause after any of it means it can't simply run again.
		const scheduledKey = sessionKey(job.channel, job.threadTs, user.userId)
		const startedAt = Date.now()
		const watched = watchScheduled(scheduledKey)
		// Whether the agent took any step (a command, a tool, an edit), in any attempt: it could have
		// changed something the bot never saw, so the run only counts as having done nothing outside
		// while this stays false and nothing outside was recorded.
		let acted = false
		const turnTarget = {
			...user,
			channel: job.channel,
			threadTs: job.threadTs,
			scheduled: true,
		}
		// The task is what they asked for, so the channels it names are ones they pointed to.
		heardHere(turnTarget, [job.said ?? job.task])
		const notifyPauseOnce = async (
			pauseAgent: BotConfig["agent"],
			message: string,
		) => {
			if (hooks.onProblem) return hooks.onProblem(message)
			if (willRetry(job) || !shouldNotifyUsagePause(user, pauseAgent))
				return
			markUsagePauseNotified(user, pauseAgent)
			const dmTarget =
				job.post === "dm"
					? target
					: await jobTarget(client, {
							...job,
							userId: user.userId,
							post: "dm",
						}).catch(() => null)
			if (dmTarget)
				await postTo(
					client,
					dmTarget,
					`${label}\n\n:warning: Paused scheduled tasks and automations for now. ${message}`,
					user,
				).catch(() => {})
		}
		try {
			const personal = await configFor(config, user)
			const showAttribution = await attributionEnabled(user)
			agentName = personal.agent
			let currentAttribution: Attribution = {
				agent: personal.agent,
				model: personal.model || undefined,
				effort: personal.reasoningEffort || undefined,
				fast: personal.fast,
			}
			setTurnAttribution(turnTarget, currentAttribution)
			const onAttribution = (next: Attribution) => {
				currentAttribution = next
				setTurnAttribution(turnTarget, next)
			}
			const paused = usagePause(user, personal.agent)
			if (paused) {
				console.info(
					`[scheduler] ${job.id} "${job.name}" skipped (paused for ${personal.agent})`,
				)
				await notifyPauseOnce(personal.agent, paused)
				return "paused"
			}
			let subturnSteps = 0
			const runScheduledTurn = async (
				turnInput: string,
				initialThreadId?: string,
			) => {
				let resumeId = initialThreadId
				for (let attempt = 1; ; attempt++) {
					try {
						subturnSteps = 0
						return await runTurn({
							signal: hooks.signal,
							config: personal,
							user,
							threadId: resumeId,
							input: turnInput,
							request: job.said ?? job.task,
							onSlackPost: direct.record,
							slack: {
								channel: job.channel,
								threadTs: job.threadTs,
								timezone: job.timezone,
								scheduled: true,
								answersIn: target.channel,
							},
							onAttribution,
							onStep: step => {
								if (step.notice) return
								subturnSteps++
								acted = true
							},
						})
					} catch (error) {
						if (hooks.signal?.aborted) throw error
						const failure = classify(error)
						if (failure.resetThread) resumeId = undefined
						if (
							hasOpenApproval(scheduledKey, startedAt) ||
							watched.actions.length ||
							!failure.retry ||
							attempt >= SCHEDULED_MAX_ATTEMPTS
						)
							throw new TurnFailed(failure)
						const delayMs = failure.retryAfterMs * attempt
						console.warn(
							`[scheduler] ${job.id} "${job.name}" attempt ${attempt}/${SCHEDULED_MAX_ATTEMPTS} failed (${failure.kind}); retrying in ${delayMs}ms:`,
							error,
						)
						if (delayMs > 0) await sleep(delayMs)
					}
				}
			}
			let result = await runScheduledTurn(
				[await nameNote(user), input].filter(Boolean).join("\n\n"),
			)

			clearUsagePause(user, personal.agent)
			for (let continuations = 0; ; continuations++) {
				// "The deploy is still incomplete" is a watch's finding, not work left undone.
				if (hooks.read) break
				const nudge = earlyStopContinuation({
					text: result.text,
					steps: subturnSteps,
					requests: [job.task],
					waitingOnUser: hasOpenApproval(scheduledKey, startedAt),
					continuations,
					withheldFiles: result.files.map(file => file.name),
				})
				if (!nudge) break
				console.log(
					`[scheduler] ${job.id} auto-continuing (${continuations + 1}/${MAX_CONTINUATIONS}): ${nudge.reason}`,
				)
				const previous = result
				const next = await runScheduledTurn(
					nudge.prompt,
					previous.threadId,
				)
				const resolved = resolveContinuationFiles(previous, next, {
					reason: nudge.reason,
					steps: subturnSteps,
				})
				result = { ...next, ...resolved }
			}
			// Paused or removed while it ran: they don't want to hear from it any more.
			if (hooks.signal?.aborted) return "held"
			const read = hooks.read?.(result.text)
			if (read)
				result = {
					...result,
					text: read.text || (result.files.length ? "" : "[SILENT]"),
				}
			const outcome = read?.outcome ?? "done"
			// The card is the reply while approval is outstanding. Do not post a
			// provider's premature completion or ask again on a retry.
			const duplicate = direct.matches(result.text)
			const silent =
				!result.files.length &&
				(duplicate ||
					result.text.trim() === "[SILENT]" ||
					(job.post === "thread" &&
						hasOpenApproval(scheduledKey, startedAt)))
			console.log(
				`[scheduler] ${job.id} "${job.name}" ran${silent ? " (silent)" : ""}`,
			)
			if (silent) return outcome
			const footer = showAttribution
				? formatAttribution(result.attribution ?? currentAttribution)
				: undefined
			if (!duplicate)
				await postTo(
					client,
					target,
					`${label}\n\n${readReaction(result.text).text || result.text}`,
					user,
					footer,
				)
			await uploadFiles(
				client,
				target.channel,
				target.threadTs,
				result.files,
				await postAs(user),
			).catch(error =>
				console.error(`[scheduler] ${job.id} upload failed`, error),
			)
			void afterTurn(config, user, {
				place: `scheduled task "${job.name}"`,
				channel: target.channel,
				thread: `${job.channel}:${job.threadTs}`,
				messages: `[scheduled] ${job.task}`,
				reply: result.text,
			}).catch(() => {})
			return outcome
		} catch (error) {
			if (hooks.signal?.aborted) return "held"
			const failure =
				error instanceof TurnFailed ? error.failure : classify(error)
			console.error(
				`[scheduler] ${job.id} "${job.name}" failed (${failure.kind}):`,
				error,
			)
			if (hasOpenApproval(scheduledKey, startedAt)) return "partial"
			const pauseable =
				failure.kind === "usage_limit" ||
				failure.kind === "free_limit" ||
				failure.kind === "auth" ||
				failure.kind === "claude_auth" ||
				failure.kind === "opencode_auth" ||
				failure.kind === "agy_auth"
			if (pauseable) {
				const pauseAgent = agentName ?? config.agent
				pauseForUsageLimit(user, failure, pauseAgent)
				await notifyPauseOnce(pauseAgent, failure.message)
				// Replayed (as a backup) only when it's known to have done nothing outside.
				if (acted || watched.actions.length) {
					console.warn(
						`[scheduler] ${job.id} "${job.name}" stopped part way after: ${watched.actions.join("; ") || "the agent had started working"}`,
					)
					return "partial"
				}
				return "paused"
			}
			if (hooks.onProblem) hooks.onProblem(failure.message)
			else if (!willRetry(job))
				await postTo(
					client,
					target,
					`${label}\n\n:warning: This scheduled task failed. ${failure.message}`,
					user,
				).catch(() => {})
			return "failed"
		} finally {
			watched.stop()
			clearTurnAttribution(turnTarget)
			doneHere(turnTarget)
		}
	}

	const missed = async (job: Job) => {
		const target = await jobTarget(client, job)
		const due = new Intl.DateTimeFormat("en-GB", {
			timeZone: job.timezone,
			dateStyle: "medium",
			timeStyle: "short",
		}).format(new Date(job.at!))
		await postTo(
			client,
			target,
			`_:alarm_clock: ${job.name}_\n\n:warning: Didn't run: ${systemName()} was offline when this was due (${due}). Ask again if you still need it.`,
			{ teamId: job.teamId, userId: job.userId },
		)
	}

	return { run, missed }
}
