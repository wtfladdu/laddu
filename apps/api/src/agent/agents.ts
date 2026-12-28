/**
 * The agents laddu can run a turn on, one per person (picked on the Home tab, see preferences.ts):
 * Codex on their own ChatGPT plan (native app-server), Claude Code on their own Claude plan
 * (headless `claude`), Antigravity on their own Google account (over ACP), or OpenCode on their own
 * account or its free models (over ACP).
 * Everything for a person runs on their pick, background memory reviews included.
 */
import { withReaction } from "./bot-api"
import { forgetAgyModels, listAgyModels, runAgyTurn } from "./agy"
import { forgetClaudeModels, listClaudeModels, runClaudeTurn } from "./claude"
import { forgetCodexModels, listCodexModels, runCodexTurn } from "./codex"
import {
	forgetOpenCodeModels,
	listOpenCodeModels,
	runOpenCodeTurn,
} from "./opencode"
import { beforeTurn, trackTurn } from "./shared"
import { withSlot } from "./slots"
import type { BotConfig } from "../config"
import {
	AudienceChangedError,
	type ModelOption,
	type TurnOptions,
	type TurnResult,
	type TurnUser,
} from "./turn"

export type AgentId = "codex" | "claude" | "agy" | "opencode"

export const AGENTS: Record<
	AgentId,
	{
		name: string
		/** What it runs on, for the Home tab. */
		plan: string
		/** The models this person can pick. */
		listModels: (
			config: BotConfig,
			user: TurnUser,
		) => Promise<ModelOption[]>
		/** Clears cached models so the next listModels() fetches fresh. */
		forgetModels: (user: TurnUser) => void
		runTurn: (options: TurnOptions) => Promise<TurnResult>
	}
> = {
	codex: {
		name: "Codex",
		plan: "Your ChatGPT plan",
		listModels: listCodexModels,
		forgetModels: forgetCodexModels,
		runTurn: runCodexTurn,
	},
	claude: {
		name: "Claude Code",
		plan: "Your Claude plan",
		listModels: listClaudeModels,
		forgetModels: forgetClaudeModels,
		runTurn: runClaudeTurn,
	},
	agy: {
		name: "Antigravity",
		plan: "Your Google account",
		listModels: listAgyModels,
		forgetModels: forgetAgyModels,
		runTurn: runAgyTurn,
	},
	opencode: {
		name: "OpenCode",
		plan: "Your OpenCode plan",
		listModels: listOpenCodeModels,
		forgetModels: forgetOpenCodeModels,
		runTurn: runOpenCodeTurn,
	},
}

export const isAgent = (value: unknown): value is AgentId =>
	typeof value === "string" && Object.hasOwn(AGENTS, value)

/**
 * Runs the turn on the agent its config names (configFor() in preferences.ts sets it per person),
 * after bringing what others shared with them in line with what they may have now.
 */
export function runTurn(options: TurnOptions): Promise<TurnResult> {
	// Every turn (in a thread, scheduled, an automation) is tracked, so revoking a key it could
	// read stops it.
	const unread = new AbortController()
	// It can't be read, or there's nothing to answer: over, also while it waits for a slot.
	options.reading?.catch(error => unread.abort(error))
	const signals = [options.signal, options.reading && unread.signal].filter(
		signal => signal !== undefined,
	)
	const either = signals.length > 1 ? AbortSignal.any(signals) : signals[0]
	return trackTurn(options.user, either, async signal => {
		await beforeTurn(options.user, options.slack?.keyChoice)
		signal.throwIfAborted()
		return withSlot(
			options.config.maxTurns,
			{
				background: !options.slack || !!options.slack.scheduled,
				signal,
				onWait: ahead =>
					options.onStep?.({
						id: "waiting-for-a-slot",
						title:
							ahead === null
								? "Waited for others to finish"
								: ahead === 0
									? "Waiting for others to finish · you're next"
									: `Waiting for others to finish · ${ahead} ahead of you`,
						status: ahead === null ? "complete" : "in_progress",
						notice: true,
					}),
			},
			() => {
				const agent = AGENTS[options.config.agent]
				const run = (turn: TurnOptions) =>
					agent.runTurn(turn).catch(error => {
						if (!(error instanceof AudienceChangedError))
							throw error
						// That run ended without being asked anything. All of what was read replaces what
						// was expected, also an audience that isn't known.
						const { input, files, audience } = error.asked
						return agent.runTurn({
							...turn,
							input,
							files,
							audience,
							reading: undefined,
						})
					})
				const { slack, user } = options
				if (!slack) return run({ ...options, signal })
				return withReaction(
					{
						...user,
						channel: slack.channel,
						threadTs: slack.threadTs,
						scheduled: !!slack.scheduled,
						answersIn: slack.answersIn,
					},
					credential =>
						run({
							...options,
							signal,
							slack: { ...slack, credential },
						}),
					options.onSlackPost,
				)
			},
		)
	})
}
