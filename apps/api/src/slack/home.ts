/**
 * laddu's Home tab: each person's own page, split into tabs (Slack allows apps no tabs of their
 * own, so these are buttons that switch what the page shows). Overview: what laddu is working on,
 * scheduled tasks and automations. Skills: the how-to guides laddu keeps for them. Memory: what
 * laddu remembers. Settings: agent and model, name and picture, connected accounts (ChatGPT,
 * Claude, Slack, plugins' sign-ins), and everything else it can use for them (keys, MCP servers, accounts
 * on its computer). Redrawn whenever they open it and after every change made here; only they can
 * see it, and every control acts only on their own things.
 */
import type { App, types } from "@slack/bolt"
import type { BotConfig } from "../config"
import { codexAccount, signIn, signOut, useCodexKey } from "../agent/account"
import { onAccountChange } from "../agent/account-cache"
import { AGENTS, isAgent } from "../agent/agents"
import { warmUp } from "../agent/containers"
import { ensureAgentReady } from "../agent/providers"
import {
	AGY_KEY,
	agyAccount,
	agySignIn,
	connectedAgy,
	geminiKeyProblem,
	signOutAgy,
} from "../agent/agy"
import {
	CLAUDE_KEY,
	claudeAccount,
	connectedClaude,
	claudeSignIn,
	signOutClaude,
	wholeClaudeCode,
} from "../agent/claude"
import {
	appearance,
	cleanName,
	MAX_NAME,
	MAX_PICTURE_BYTES,
	nameProblem,
	pictureUrl,
	picturesWork,
	savePicture,
	setAppearance,
	type Appearance,
} from "../appearance"
import type { ModelOption } from "../agent/turn"
import { computerUrl, sendDesktopLink } from "../agent/desktop"
import { adoptLegacy } from "../agent/legacy-memory"
import { runTool } from "../agent/tools"
import * as memory from "../memory"
import { accountsFor, accountStates } from "../plugins/registry"
import {
	agentFor,
	effective,
	preferences,
	resetPreferences,
	setPreferences,
	switchAgent,
} from "../preferences"
import { controls, offNow, quietOf, runsToday, setQuiet } from "../proactive"
import {
	editJob,
	listJobs,
	nextRun,
	removeJob,
	snoozed,
	snoozeEnd,
	type Job,
} from "../scheduler"
import { sessionKey } from "../sessions"
import type { AgentSessions } from "./agent-sessions"
import {
	ruleRevision,
	type AutomationRule,
	type SlackAutomations,
} from "./automations"
import { SlackToolError } from "./api"
import { userFirstName, userTimezone } from "./context"
import {
	describeProactive,
	inboxJob,
	switchBackground,
	turnOnInbox,
} from "./proactive"
import {
	cronAt,
	DAYS,
	existingReady,
	READY_MADE,
	readyMade,
	setUpReady,
	timeAndDays,
	type ReadyMade,
} from "./ready-made"
import { cancelSignInContinuations, resumeAfterSignIn } from "./continuations"
import { noticeClicked, systemName, type Where } from "./system"
import * as slackSignIn from "./user-tokens"
import { keyView, readKeyForm, removeKey, saveKey } from "./keys"
import {
	isAdmin,
	shareKeyView,
	shareView,
	sharedKeysSection,
	sharedSkillsSection,
} from "./shares"
import { canMaintain, runnerOf } from "./channel-sharing"
import {
	jobRevision,
	manageJob,
	mayRun,
	runnerCheck,
	visibleSharedJobs,
} from "./shared-schedules"

type WebClient = App["client"]
type Block = types.KnownBlock
type Person = { teamId: string; userId: string }

type Deps = {
	config: BotConfig
	agentSessions: AgentSessions
	automations?: SlackAutomations
	isAllowed: (userId: string) => boolean
}

let deps: Deps | null = null

/** A line shown once at the top, after something done here (e.g. "check your DMs"). */
const notices = new Map<string, string>()

const TABS = {
	overview: "Overview",
	skills: "Skills",
	memory: "Memory",
	settings: "Settings",
} as const
type Tab = keyof typeof TABS
const isTab = (value: string): value is Tab => value in TABS
/** The tab each person last opened; the page comes back to it. */
const tabs = new Map<string, Tab>()
const personKey = (person: Person) => `${person.teamId}-${person.userId}`

// ---- building blocks ----------------------------------------------------------------------

const plain = (text: string) => ({
	type: "plain_text" as const,
	text,
	emoji: true,
})
const md = (text: string) => ({ type: "mrkdwn" as const, text })
const escape = (text: string) =>
	text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
/** Escaped, with channels still shown by name. */
const readable = (text: string) =>
	escape(text).replace(/&lt;#(\w+)&gt;/g, "<#$1>")
const clip = (text: string, max: number) =>
	text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text
const header = (text: string): Block => ({ type: "header", text: plain(text) })
const context = (...texts: string[]): Block => ({
	type: "context",
	elements: texts.map(md),
})
const divider: Block = { type: "divider" }

function row(text: string, accessory?: unknown): Block {
	return {
		type: "section",
		text: md(text),
		...(accessory ? { accessory } : {}),
	} as Block
}

function button(
	text: string,
	actionId: string,
	value: string,
	extra: {
		style?: "primary" | "danger"
		confirm?: { title: string; text: string; yes: string }
		url?: string
	} = {},
) {
	return {
		type: "button" as const,
		action_id: actionId,
		text: plain(text),
		value,
		...(extra.style ? { style: extra.style } : {}),
		...(extra.url ? { url: extra.url } : {}),
		...(extra.confirm
			? {
					confirm: {
						title: plain(extra.confirm.title),
						text: md(extra.confirm.text),
						confirm: plain(extra.confirm.yes),
						deny: plain("Cancel"),
						...(extra.style === "danger"
							? { style: "danger" as const }
							: {}),
					},
				}
			: {}),
	}
}

function select(
	actionId: string,
	choices: { text: string; value: string }[],
	selected: string,
) {
	const options = choices.map(choice => ({
		text: plain(choice.text),
		value: choice.value,
	}))
	const initial = options.find(option => option.value === selected)
	return {
		type: "static_select" as const,
		action_id: actionId,
		options,
		...(initial ? { initial_option: initial } : {}),
	}
}

/** Slack shows it in the reader's own time zone and format. */
const slackTime = (date: Date) =>
	`<!date^${Math.floor(date.getTime() / 1000)}^{date_short_pretty} at {time}|${date.toISOString().slice(0, 16).replace("T", " ")} UTC>`

function ago(ms: number): string {
	const minutes = Math.floor(ms / 60_000)
	if (minutes < 1) return "just started"
	if (minutes < 60) return `${minutes} min`
	const hours = Math.floor(minutes / 60)
	return `${hours} h ${minutes % 60} min`
}

export const EFFORTS: Record<string, string> = {
	none: "None",
	minimal: "Minimal",
	low: "Low",
	medium: "Medium",
	high: "High",
	xhigh: "Extra high",
	max: "Max",
	ultra: "Ultra",
	persistent: "Persistent",
}

// ---- sections -------------------------------------------------------------------------------
// Each section is a large header and compact rows: a short bold label on the left, its control
// on the right, and a grey hint underneath only where it helps. Dividers separate sections.

/** ChatGPT plans as people know them (Codex's planType). */
export const PLANS: Record<string, string> = {
	free: "Free",
	go: "Go",
	plus: "Plus",
	pro: "Pro",
	team: "Business",
	business: "Business",
	enterprise: "Enterprise",
	edu: "Edu",
}

/** The API key form for Codex ("Use an API key"); Codex keeps it, not `connections`. */
const OPENAI_KEY_FORM = {
	name: "OPENAI_API_KEY",
	note: "Your OpenAI API key, for Codex (platform.openai.com/api-keys)",
}

/**
 * The API key form for Claude Code ("Use an API key"). A function: claude.ts imports this module
 * back (through the turn helpers), so CLAUDE_KEY isn't there yet while modules load.
 */
const claudeKeyForm = () => ({
	name: CLAUDE_KEY,
	note: "Your Anthropic API key, for Claude Code (console.anthropic.com/settings/keys)",
})

/**
 * Shared two-step paste-code sign-in modal (Claude Code and Antigravity): full-width Step 1 with a
 * neutral sign-in button, a divider, then Step 2's input so Connect is the sole primary button.
 */
function pasteCodeConnectView(
	spec: {
		callbackId: string
		title: string
		step1Title: string
		step1Instruction: string
		buttonLabel: string
		placeholder: string
		targetName: string
	},
	link: string | null,
	problem?: string,
): types.ModalView {
	const steps: types.KnownBlock[] = link
		? [
				row(`*Step 1 · ${spec.step1Title}*`),
				context(spec.step1Instruction),
				{
					type: "actions",
					elements: [
						{
							type: "button",
							action_id: "system_link",
							text: plain(spec.buttonLabel),
							url: link,
						},
					],
				},
				divider,
				{
					type: "input",
					block_id: "code",
					label: plain("Step 2 · Paste the code"),
					hint: plain(
						`Sent straight to ${spec.targetName} on ${systemName()}'s computer — ${systemName()} doesn't keep it.`,
					),
					element: {
						type: "plain_text_input",
						action_id: "value",
						max_length: 1000,
						placeholder: plain(spec.placeholder),
					},
				},
			]
		: [context(":hourglass_flowing_sand:  Getting your sign-in link…")]
	return {
		type: "modal",
		callback_id: spec.callbackId,
		title: plain(spec.title),
		...(link ? { submit: plain("Connect") } : {}),
		close: plain("Cancel"),
		blocks: [...(problem ? [row(`:warning:  ${problem}`)] : []), ...steps],
	}
}

/**
 * Connect Claude (claude.ts claudeSignIn): sign in with the link, paste the code Claude shows. With
 * no link yet, it says it's getting one; `problem` says why they're seeing it again.
 */
export function claudeConnectView(
	link: string | null,
	problem?: string,
): types.ModalView {
	return pasteCodeConnectView(
		{
			callbackId: "home_claude_code",
			title: "Connect Claude",
			step1Title: "Sign in with Claude",
			step1Instruction:
				"Approve in your browser, then copy the code shown at the end.",
			buttonLabel: "Open Claude sign-in ↗",
			placeholder: "Code from Claude",
			targetName: "Claude Code",
		},
		link,
		problem,
	)
}

/** The Connect Claude form after Connect: connecting, then the outcome. */
function claudeDoneView(text: string, done = true): types.ModalView {
	return {
		type: "modal",
		callback_id: "home_claude_done",
		title: plain("Connect Claude"),
		close: plain(done ? "Done" : "Close"),
		blocks: [row(text)],
	}
}

/** The API key form for Antigravity ("Use an API key"). */
const agyKeyForm = () => ({
	name: AGY_KEY,
	note: "Your Gemini API key, for Antigravity (aistudio.google.com/apikey)",
})

/**
 * Connect Antigravity (agy.ts agySignIn): sign in with the link, paste the code or callback URL
 * Antigravity shows. With no link yet, it says it's getting one; `problem` says why they're seeing
 * it again.
 */
export function agyConnectView(
	link: string | null,
	problem?: string,
): types.ModalView {
	return pasteCodeConnectView(
		{
			callbackId: "home_agy_code",
			title: "Connect Antigravity",
			step1Title: "Sign in with Google",
			step1Instruction:
				"Approve in your browser, then copy the code or callback URL shown at the end.",
			buttonLabel: "Open Google sign-in ↗",
			placeholder: "Code or callback URL",
			targetName: "Antigravity",
		},
		link,
		problem,
	)
}

/** The Connect Antigravity form after Connect: connecting, then the outcome. */
function agyDoneView(text: string, done = true): types.ModalView {
	return {
		type: "modal",
		callback_id: "home_agy_done",
		title: plain("Connect Antigravity"),
		close: plain(done ? "Done" : "Close"),
		blocks: [row(text)],
	}
}

/** Claude plans as people know them (Claude Code's subscriptionType). */
export const CLAUDE_PLANS: Record<string, string> = {
	pro: "Pro",
	max: "Max",
	team: "Team",
	enterprise: "Enterprise",
}

const ON = ":large_green_circle:"
const OFF = ":white_circle:"
/** An account whose status couldn't be read: it may well be connected, so don't say it isn't. */
const UNKNOWN =
	":warning:  Couldn't check this right now. Press Refresh to try again."
const unknown = (name: string) => (error: unknown) => {
	console.warn(`[home] couldn't check ${name}`, error)
	return undefined
}
const hint = (text: string) => context(text)

export async function agentSection(
	config: BotConfig,
	person: Person,
): Promise<Block[]> {
	const picked = await preferences(person)
	const agent = agentFor(config, picked)
	const models = await AGENTS[agent].listModels(config, person)
	const chosen = effective(config, agent, picked, models)
	const option: ModelOption | undefined = chosen.option
	const attributionRow: Block[] = [
		row(
			"*Model attribution*",
			select(
				"home_attribution",
				[
					{ text: "On", value: "on" },
					{ text: "Off", value: "off" },
				],
				chosen.attribution ? "on" : "off",
			),
		),
		hint(
			chosen.attribution
				? `Shows the model at the end of ${systemName()}'s replies and messages sent through it.`
				: "Replies and sent messages won't show which model wrote them.",
		),
	]
	const blocks: Block[] = [
		header(":brain:  Agent"),
		row(
			"*Agent*",
			select(
				"home_agent",
				Object.entries(AGENTS).map(([id, about]) => ({
					text: about.name,
					value: id,
				})),
				agent,
			),
		),
		// Slack trims a trailing line break; the zero-width space keeps an empty line under it.
		hint(
			`${AGENTS[agent].plan}${agent === "opencode" ? ", or free models without one, which may keep what they're sent" : ""}.\n\u200b`,
		),
	]
	if (
		!models.length &&
		agent === "claude" &&
		!(await claudeAccount(config, person).catch(() => true))
	)
		return [
			...blocks,
			hint(
				":key:  Connect Claude under Connections below to pick a model.",
			),
			...attributionRow,
		]
	if (
		!models.length &&
		agent === "agy" &&
		!(await agyAccount(config, person).catch(() => true))
	)
		return [
			...blocks,
			hint(
				":key:  Connect Antigravity under Connections below to pick a model.",
			),
			...attributionRow,
		]
	if (!models.length)
		return [
			...blocks,
			row(`*Model*\n\`${escape(chosen.model || "default")}\``),
			hint(":warning:  Couldn't load the model list right now."),
			...attributionRow,
		]
	blocks.push(
		row(
			"*Model*",
			select(
				"home_model",
				models.map(model => ({ text: model.name, value: model.id })),
				chosen.model,
			),
		),
	)
	if (option?.description) blocks.push(hint(escape(option.description)))
	const efforts = option?.efforts ?? []
	if (efforts.length) {
		blocks.push(
			row(
				"*Reasoning*",
				select(
					"home_effort",
					efforts.map(effort => ({
						text: EFFORTS[effort.id] ?? effort.id,
						value: effort.id,
					})),
					chosen.effort,
				),
			),
		)
		const about = efforts.find(effort => effort.id === chosen.effort)
		if (about?.description) blocks.push(hint(escape(about.description)))
	}
	if (option?.fast)
		blocks.push(
			row(
				"*Speed*",
				select(
					"home_speed",
					[
						{ text: "Standard", value: "standard" },
						{ text: ":zap:  Fast", value: "fast" },
					],
					chosen.fast ? "fast" : "standard",
				),
			),
			hint(
				chosen.fast
					? "About twice as fast; uses more of the plan."
					: "Normal speed and plan usage.",
			),
		)
	blocks.push(...attributionRow)
	blocks.push(
		Object.keys(picked).length
			? {
					type: "actions",
					elements: [
						button(
							"Refresh models",
							"home_models_refresh",
							"refresh",
						),
						button("Reset", "home_defaults", "defaults"),
					],
				}
			: row(
					"The bot's defaults. Changes apply from your next message.",
					button("Refresh models", "home_models_refresh", "refresh"),
				),
	)
	if (Object.keys(picked).length)
		blocks.push(hint("Your picks apply from your next message."))
	return blocks
}

async function appearanceSection(person: Person): Promise<Block[]> {
	const { name, picture } = await appearance(person)
	const icon = picture && pictureUrl(picture)
	const own = systemName()
	const text = `*${escape(name ?? own)}*\n${name || picture ? `On ${own}'s messages for you, for everyone in the conversation.` : `${own}'s own name and picture.`}`
	return [
		header(":art:  Name & picture"),
		icon
			? ({
					type: "section",
					text: md(text),
					accessory: {
						type: "image",
						image_url: icon,
						alt_text: name ?? own,
					},
				} as Block)
			: row(text),
		{
			type: "actions",
			elements: [
				button("Change", "home_look", "edit"),
				...(name || picture
					? [button("Reset", "home_look_reset", "reset")]
					: []),
			],
		},
		hint(
			`Or ask ${own}, e.g. _“call yourself Max”_. You still tag it as @${own}.`,
		),
	]
}

async function placeLabel(client: WebClient, channel: string): Promise<string> {
	const info = await client.conversations.info({ channel }).catch(() => null)
	const found = info?.channel
	if (!found) return "A conversation"
	if (found.is_im) return `Your DM with ${systemName()}`
	if (found.is_mpim) return "A group DM"
	return `#${found.name}`
}

async function workingSection(
	client: WebClient,
	sessions: AgentSessions,
	person: Person,
): Promise<Block[]> {
	const running = sessions.running(person.userId)
	const rows = await Promise.all(
		running.map(async run => {
			const [place, link] = await Promise.all([
				placeLabel(client, run.channel),
				client.chat
					.getPermalink({
						channel: run.channel,
						message_ts: run.threadTs,
					})
					.then(found => found.permalink)
					.catch(() => undefined),
			])
			return row(
				`*${link ? `<${link}|${escape(place)}>` : escape(place)}*\n:hourglass_flowing_sand:  ${ago(Date.now() - run.startedAt)}`,
				button("Stop", "home_stop", `${run.channel}|${run.threadTs}`, {
					style: "danger",
					confirm: {
						title: "Stop this?",
						text: `${systemName()} stops working on it there, along with anything else you asked there that hasn't started.`,
						yes: "Stop",
					},
				}),
			)
		}),
	)
	return [
		header(":zap:  Working now"),
		...(rows.length ? rows : [hint("Nothing running.")]),
	]
}

async function connectionsSection(
	config: BotConfig,
	person: Person,
): Promise<Block[]> {
	const connect = (value: string) =>
		button("Connect", "home_connect", value, { style: "primary" })
	const [account, claude, agy] = await Promise.all([
		codexAccount(config, person).catch(unknown("ChatGPT")),
		claudeAccount(config, person).catch(unknown("Claude")),
		agyAccount(config, person).catch(unknown("Antigravity")),
	])
	const rows: Block[] = [
		row(
			`*ChatGPT*\n${account === undefined ? UNKNOWN : account ? `${ON}  Connected${account.email ? ` as ${escape(account.email)}` : ""}${account.plan === "apiKey" ? "  ·  API key" : PLANS[account.plan] ? `  ·  ${PLANS[account.plan]}` : ""}` : `${OFF}  Not connected`}`,
			account
				? button("Disconnect", "home_chatgpt", "signout", {
						confirm: {
							title: "Disconnect ChatGPT?",
							text: `${systemName()} won't run on Codex for you until you connect it again.`,
							yes: "Disconnect",
						},
					})
				: undefined,
		),
	]
	if (account === null)
		rows.push({
			type: "actions",
			elements: [
				button("Sign in with ChatGPT", "home_chatgpt", "signin", {
					style: "primary",
				}),
				button("Use an API key", "home_chatgpt_key", "key"),
			],
		} as Block)
	rows.push(
		row(
			`*Claude*\n${claude === undefined ? UNKNOWN : claude ? `${ON}  Connected${claude.email ? ` as ${escape(claude.email)}` : ""}  ·  ${claude.method === "key" ? "API key" : (CLAUDE_PLANS[claude.plan ?? ""] ?? "Claude plan")}` : `${OFF}  Not connected`}`,
			claude
				? button("Disconnect", "home_claude", "signout", {
						confirm: {
							title: "Disconnect Claude?",
							text: `${systemName()} won't run on Claude Code for you until you connect it again.`,
							yes: "Disconnect",
						},
					})
				: undefined,
		),
	)
	if (claude === null)
		rows.push({
			type: "actions",
			elements: [
				button("Sign in with Claude", "home_claude", "signin", {
					style: "primary",
				}),
				button("Use an API key", "home_claude_key", "key"),
			],
		} as Block)
	const agyStatus = () => {
		if (agy === undefined) return UNKNOWN
		if (!agy) return `${OFF}  Not connected`
		if (agy.rejected)
			return `:warning:  Google didn't accept the ${agy.shared ? "shared API key" : "API key"}. Add a new one, or sign in with Google.`
		const how =
			agy.method === "plan"
				? "Google account"
				: agy.shared
					? "API key shared with you"
					: "API key"
		return `${ON}  Connected${agy.email ? ` as ${escape(agy.email)}` : ""}  ·  ${how}`
	}
	rows.push(
		row(
			`*Antigravity*\n${agyStatus()}`,
			// A shared key isn't theirs to remove.
			agy && !agy.shared
				? button("Disconnect", "home_agy", "signout", {
						confirm: {
							title: "Disconnect Antigravity?",
							text: `${systemName()} won't run on Antigravity for you until you connect it again.`,
							yes: "Disconnect",
						},
					})
				: undefined,
		),
	)
	if (agy === null || agy?.shared || agy?.rejected)
		rows.push({
			type: "actions",
			elements: [
				button("Sign in with Google", "home_agy", "signin", {
					style: "primary",
				}),
				button("Use an API key", "home_agy_key", "key"),
			],
		} as Block)
	if (config.slackSignIn) {
		const connection = await slackSignIn.connection(person)
		rows.push(
			row(
				`*Slack*\n${connection ? `${ON}  Connected` : `${OFF}  Not connected`}`,
				connection
					? button("Disconnect", "home_disconnect", "slack", {
							confirm: {
								title: "Disconnect Slack?",
								text: `${systemName()} will only be able to message people as itself.`,
								yes: "Disconnect",
							},
						})
					: connect("slack"),
			),
		)
	}
	// Ones set up by whoever runs the bot are listed with what's signed in on its computer.
	for (const { account, connected, note } of await accountStates(
		person,
		account => !!account.connect,
	)) {
		rows.push(
			row(
				`*${escape(account.name)}*\n${connected ? `${ON}  Connected as ${escape(connected)}` : `${OFF}  ${escape(note ?? "Not connected")}`}`,
				connected
					? button("Disconnect", "home_disconnect", account.id, {
							confirm: {
								title: `Disconnect ${clip(account.name, 25)}?`,
								text: escape(
									account.warning ??
										`${systemName()} won't be able to use it for you until you connect it again.`,
								),
								yes: "Disconnect",
							},
						})
					: connect(account.id),
			),
		)
	}
	return [
		header(":link:  Connections"),
		...rows,
		hint(
			`Connecting sends you a sign-in link in your DM with ${systemName()}. ChatGPT runs Codex on your own plan, Claude runs Claude Code on yours, and Antigravity runs on your Google account.`,
		),
	]
}

type Connections = {
	keys: { name: string; note: string; added: string }[]
	mcp: {
		name: string
		target: string
		keys: string[]
		note: string
		added: string
	}[]
	accounts: { name: string; detail: string }[]
}
const MAX_LISTED = 15

const readConnections = async (config: BotConfig, person: Person) =>
	JSON.parse(
		await runTool(config, person, ["connections", "json"]),
	) as Connections

/** Everything else laddu can use for them: keys, MCP servers, accounts on its computer. */
async function toolsSection(
	config: BotConfig,
	person: Person,
	reading: Promise<Connections>,
): Promise<Block[]> {
	const found = await reading
	const added = (when: string) =>
		when && !Number.isNaN(Date.parse(when))
			? `  ·  added ${slackTime(new Date(when))}`
			: ""
	const remove = (kind: "key" | "mcp", name: string, text: string) =>
		button("Remove", "home_connection_remove", `${kind}|${name}`, {
			confirm: {
				title: `Remove ${clip(name, 15)}?`,
				text,
				yes: "Remove",
			},
		})
	const saved = new Set(found.keys.map(key => key.name))
	const rows: Block[] = [
		...found.keys
			.slice(0, MAX_LISTED)
			.map(key =>
				row(
					`*\`${key.name}\`*  ·  key\n${key.note ? escape(key.note) : "_No note_"}${added(key.added)}`,
					remove(
						"key",
						key.name,
						`${systemName()} won't be able to use \`${key.name}\` any more.`,
					),
				),
			),
		...found.mcp.slice(0, MAX_LISTED).map(server => {
			const missing = server.keys.filter(key => !saved.has(key))
			return row(
				`*${escape(server.name)}*  ·  MCP server\n${escape(clip(server.target, 120))}${server.note ? ` · ${escape(server.note)}` : ""}${added(server.added)}${missing.length ? `\n:warning:  Needs ${missing.map(key => `\`${key}\``).join(", ")}` : ""}`,
				remove(
					"mcp",
					server.name,
					`${systemName()} won't have the *${escape(server.name)}* tools any more.`,
				),
			)
		}),
	]
	const accounts = [
		...(await accountStates(person, account => !account.connect))
			.filter(({ connected }) => connected)
			.map(
				({ account, connected }) =>
					`*${escape(account.name)}*: ${escape(connected!)}, set up by whoever runs ${systemName()}`,
			),
		...found.accounts.map(
			account => `*${escape(account.name)}*: ${escape(account.detail)}`,
		),
	]
	if (accounts.length)
		rows.push(
			row(
				`*Signed in on ${systemName()}'s computer*\n${clip(accounts.join("\n"), 2800)}`,
			),
		)
	const more =
		Math.max(0, found.keys.length - MAX_LISTED) +
		Math.max(0, found.mcp.length - MAX_LISTED)
	return [
		header(":key:  Keys & tools"),
		...(rows.length
			? rows
			: [hint("Nothing yet: no keys, MCP servers or other accounts.")]),
		...(more
			? [hint(`…and ${more} more. Ask ${systemName()} to list them.`)]
			: []),
		{
			type: "actions",
			elements: [
				button("Add a key", "home_key_add", "add", {
					style: "primary",
				}),
				...(found.keys.length
					? [button("Share a key…", "home_key_share", "share")]
					: []),
			],
		},
		hint(
			`Keys go in a private form, never in the chat. Or ask ${systemName()} to connect something, e.g. _“connect the Linear MCP server”_ or _“sign in to the AWS CLI”_.`,
		),
	]
}

function jobWhen(job: Job): string {
	const next = nextRun(job)
	if (job.at) return next ? `Once  ·  ${slackTime(next)}` : "Once  ·  done"
	return next
		? `Repeats  ·  next ${slackTime(next)}`
		: "Repeats  ·  nothing in the next 5 weeks"
}

/** "Paused" or "Snoozed until …" in front of what something does; nothing when it's on. */
const stateOf = (item: { paused: boolean; snoozedUntil?: string }) => {
	const until = snoozed(item)
	return item.paused
		? ":double_vertical_bar:  _Paused_  ·  "
		: until
			? `:zzz:  _Snoozed until ${slackTime(until)}_  ·  `
			: ""
}

/** What the menus on the Overview tab can do. Slack allows five choices in one. */
const CHOICES = {
	run: "Run now",
	hour: "Snooze 1 hour",
	tomorrow: "Snooze until tomorrow",
	pause: "Pause",
	resume: "Turn back on",
	edit: "Edit or remove…",
	remove: "Remove",
} as const
type Choice = keyof typeof CHOICES
const menu = (
	actionId: string,
	id: string,
	choices: Choice[],
	words: Partial<Record<Choice, string>> = {},
) => ({
	type: "overflow",
	action_id: actionId,
	options: choices.map(choice => ({
		text: plain(words[choice] ?? CHOICES[choice]),
		value: `${choice}|${id}`,
	})),
})
const isOff = (item: { paused: boolean; snoozedUntil?: string }) =>
	item.paused || !!snoozed(item)
/** A menu's snooze as manageJob and the automations take it; anything else stays as it is. */
const asOperation = (choice: string, timezone: string) =>
	choice === "hour" || choice === "tomorrow"
		? {
				operation: "snooze",
				for: choice === "hour" ? "1h" : "tomorrow",
				timezone,
			}
		: { operation: choice }

/** Automations call pausing "disable". */
const asRule = <T extends { operation: string }>(input: T) => ({
	...input,
	operation:
		{ pause: "disable", resume: "enable" }[input.operation] ??
		input.operation,
})

/** One of their jobs, with everything that can be done to it. */
function jobRow(job: Job, what: string): Block {
	const state = { ...job, paused: !!job.paused }
	const last: Choice = job.proactive?.kind === "watch" ? "remove" : "edit"
	return row(
		`*${escape(job.name)}*\n${stateOf(state)}${what}`,
		menu(
			"home_job",
			job.id,
			isOff(state)
				? ["resume", "run", last]
				: ["run", "hour", "tomorrow", "pause", last],
			{
				remove: "Stop watching",
				...(job.proactive
					? {
							run: "Check now",
							edit: "Edit what matters or turn off…",
						}
					: {}),
			},
		),
	)
}

/** Who an unless-replied follow-up waits for, in a few words. */
export const onlyIf = ({ unless }: Job) =>
	unless
		? `only if ${unless.from ? `<@${unless.from}> hasn't` : "nobody has"} replied in <#${unless.channel}>`
		: ""

async function scheduledSection(person: Person): Promise<Block[]> {
	// Shared ones are listed with the channel's, under "Shared in your channels".
	const jobs = (await listJobs(person.teamId, person.userId)).filter(
		job => !job.shared && !job.proactive,
	)
	return [
		header(":alarm_clock:  Scheduled"),
		...(jobs.length
			? jobs.map(job =>
					jobRow(
						job,
						[jobWhen(job), onlyIf(job)]
							.filter(Boolean)
							.join("  ·  "),
					),
				)
			: [
					hint(
						`Nothing scheduled. Set up a ready-made job above, or ask ${systemName()}, e.g. _“every Monday at 9, summarise #sales”_.`,
					),
				]),
	]
}

const QUIET = ["20:00-08:00", "22:00-07:00", "22:00-08:00", "23:00-07:00"]

/**
 * The one place to control what laddu does by itself (#28): everything off or on, quiet hours, what
 * it did lately, and ready-made jobs to add. Each thing it does is listed below with its own menu.
 */
export async function backgroundSection(
	config: BotConfig,
	client: WebClient,
	person: Person,
): Promise<Block[]> {
	const limit = config.proactiveDailyRuns
	const [mine, timezone] = await Promise.all([
		controls(person),
		userTimezone(client, person.userId),
	])
	const off = offNow(mine)
	const quiet = mine.quiet ? `${mine.quiet.from}-${mine.quiet.to}` : "off"
	const act = (text: string, value: string, style?: "primary") =>
		button(text, `home_background_${value}`, value, style ? { style } : {})
	return [
		header(":control_knobs:  Background work"),
		row(
			off === "paused"
				? ":double_vertical_bar:  *Everything is paused*\nNothing starts by itself until you turn it back on. Reminders that come due wait for that."
				: off
					? `:zzz:  *Everything is snoozed until ${slackTime(off)}*\nThen it carries on by itself. Shared tasks still run.`
					: `${ON}  *On*\nScheduled tasks, watches, your inbox check and automations.${limit ? ` ${runsToday(mine, timezone, limit)} of ${limit} watch and inbox checks used today.` : ""}`,
		),
		{
			type: "actions",
			elements: [
				...(off
					? [act("Turn everything back on", "resume", "primary")]
					: [
							act("Pause everything", "pause"),
							act("Snooze 1 hour", "hour"),
							act("Snooze until tomorrow", "tomorrow"),
						]),
				button(
					`What ${systemName()} did`,
					"home_background_log",
					"log",
				),
			],
		},
		...(limit
			? [
					row(
						"*Quiet hours*\nWatches and your inbox check wait then, and while Slack's Do Not Disturb is on. A task still runs at the time you gave it.",
						select(
							"home_quiet",
							[
								{ text: "None", value: "off" },
								...[
									...new Set([
										...QUIET,
										...(quiet === "off" ? [] : [quiet]),
									]),
								].map(value => ({
									text: value.replace("-", " to "),
									value,
								})),
							],
							quiet,
						),
					),
				]
			: []),
		row(
			"*Ready-made jobs*\nPick one, and say when. The answers come to your DMs.",
		),
		{
			type: "actions",
			elements: readyMade(config).map(([kind, { title }]) =>
				button(title, `home_ready_${kind}`, kind),
			),
		},
	]
}

/** Their inbox check and watches (#78). */
export async function proactiveSection(
	config: BotConfig,
	person: Person,
): Promise<Block[]> {
	if (!config.proactiveDailyRuns) return []
	const jobs = await listJobs(person.teamId, person.userId)
	const inbox = jobs.find(job => job.proactive?.kind === "inbox")
	const watches = jobs.filter(job => job.proactive?.kind === "watch")
	return [
		header(":eyes:  Watches and inbox"),
		inbox
			? jobRow(inbox, describeProactive(inbox))
			: row(
					`*Inbox check*\n${OFF}  Off. ${systemName()} can look through messages that mention you, in channels it's in, and DM you only the ones that need you.`,
					button("Turn on", "home_inbox_on", "on", {
						style: "primary",
					}),
				),
		...watches.map(job => jobRow(job, describeProactive(job))),
		...(watches.length
			? []
			: [
					hint(
						`No watches. Ask ${systemName()}, e.g. _“watch this deploy and tell me when it's done”_.`,
					),
				]),
	]
}

const checklistView = (job: Job): types.ModalView => ({
	type: "modal",
	callback_id: "home_checklist_save",
	title: plain("What matters"),
	submit: plain("Save"),
	close: plain("Cancel"),
	blocks: [
		{
			type: "input",
			block_id: "checklist",
			label: plain(`When should ${systemName()} tell you?`),
			element: {
				type: "plain_text_input",
				action_id: "value",
				multiline: true,
				max_length: 3000,
				initial_value: job.task.slice(0, 3000),
			},
		},
		removeButton(job, "Turn off inbox check"),
	],
})

const removeButton = (job: Job, label: string): Block => ({
	type: "actions",
	elements: [
		button(label, "home_job_remove", job.id, {
			style: "danger",
			confirm: {
				title: `${label}?`,
				text: `*${escape(job.name)}* won't run again.`,
				yes: label,
			},
		}),
	],
})

/** Slack's longest starting text for a field. */
const MAX_FIELD = 3000
const timeFields = (time: string, days: string): Block[] =>
	[
		{
			type: "input",
			block_id: "time",
			label: plain("Time"),
			element: {
				type: "timepicker",
				action_id: "value",
				initial_time: time,
			},
		},
		{
			type: "input",
			block_id: "days",
			label: plain("Days"),
			element: select("value", DAYS, days),
		},
	] as Block[]
const taskField = (task: string): Block => ({
	type: "input",
	block_id: "task",
	label: plain("What to do"),
	element: {
		type: "plain_text_input",
		action_id: "value",
		multiline: true,
		max_length: MAX_FIELD,
		initial_value: task,
	},
})

/** The form for a ready-made job; everything has a sensible answer already. */
function readyView(kind: string, item: ReadyMade): types.ModalView {
	const first = {
		text: plain("Do the first one right away"),
		value: "now",
	}
	return {
		type: "modal",
		callback_id: "home_ready_save",
		private_metadata: kind,
		title: plain(item.title),
		submit: plain("Turn on"),
		close: plain("Cancel"),
		blocks: [
			row(item.what),
			...(item.project
				? [
						{
							type: "input",
							block_id: "project",
							label: plain("Project"),
							element: {
								type: "plain_text_input",
								action_id: "value",
								max_length: 100,
								placeholder: plain("Billing revamp, #billing"),
							},
						} as Block,
					]
				: []),
			...timeFields(item.time, item.days),
			taskField(item.task),
			{
				type: "input",
				block_id: "first",
				optional: true,
				label: plain("Now"),
				element: {
					type: "checkboxes",
					action_id: "value",
					options: [first],
					initial_options: [first],
				},
			},
			hint("Only you see the answers: they come to your DMs."),
		],
	}
}

/** Changing or removing one of their scheduled tasks. Parts the form can't show stay as they are. */
export function taskView(job: Job): types.ModalView {
	const when = timeAndDays(job.cron)
	const long = job.task.length > MAX_FIELD
	return {
		type: "modal",
		callback_id: "home_task_save",
		// What they were shown, so saving over a newer version is refused.
		private_metadata: `${job.id}|${jobRevision(job)}`,
		title: plain(clip(job.name, 24)),
		submit: plain("Save"),
		close: plain("Cancel"),
		blocks: [
			{
				type: "input",
				block_id: "name",
				label: plain("Name"),
				element: {
					type: "plain_text_input",
					action_id: "value",
					max_length: 200,
					initial_value: job.name.slice(0, 200),
				},
			},
			...(when
				? timeFields(when.time, when.days)
				: [
						hint(
							`${[jobWhen(job), onlyIf(job)].filter(Boolean).join("  ·  ")}. To change that, ask ${systemName()}.`,
						),
					]),
			long
				? hint(
						`What it does is too long to change here; ask ${systemName()}.`,
					)
				: taskField(job.task),
			removeButton(job, "Remove"),
		],
	}
}

type Rule = {
	id: string
	userId: string
	shared?: boolean
	maintainers?: string[]
	backups?: string[]
	runner?: string
	name: string
	event: string
	channel: string
	user?: string
	topLevelOnly?: boolean
	contains?: string
	reaction?: string
	domain?: string
	action: "message" | "task" | "reaction"
	enabled: boolean
	snoozedUntil?: string
}

const EVENTS: Record<string, string> = {
	member_joined_channel: "someone joins",
	member_left_channel: "someone leaves",
	team_join: "someone joins the workspace",
	message: "a message is posted",
	reaction_added: "someone reacts",
	reaction_removed: "someone removes a reaction",
	file_shared: "a file is shared",
	channel_created: "a channel is created",
	channel_rename: "a channel is renamed",
	channel_archive: "a channel is archived",
	link_shared: "a link is shared",
}
const ACTIONS: Record<Rule["action"], () => string> = {
	message: () => `${systemName()} posts a message`,
	reaction: () => `${systemName()} reacts`,
	task: () => `${systemName()} works on it`,
}

export function describeRule(rule: Omit<Rule, "enabled" | "userId">): string {
	const eventLabel =
		rule.event === "message" && rule.topLevelOnly
			? "a top-level message is posted"
			: (EVENTS[rule.event] ?? rule.event)
	const where = ["team_join", "channel_created"].includes(rule.event)
		? ""
		: ` in <#${rule.channel}>`
	const filters = [
		rule.user ? `by <@${rule.user}>` : "",
		rule.contains ? `containing “${escape(rule.contains)}”` : "",
		rule.reaction ? `with :${rule.reaction}:` : "",
		rule.domain ? `from ${escape(rule.domain)}` : "",
	].filter(Boolean)
	const filter = filters.length ? ` ${filters.join(" ")}` : ""
	return `When ${eventLabel}${where}${filter}, ${ACTIONS[rule.action]()}`
}

/** Their own rules and the shared ones they can see. */
const readRules = async (
	automations: SlackAutomations | undefined,
	person: Person,
) =>
	automations
		? ((await automations.manage(person, {
				operation: "list",
			})) as unknown as Rule[])
		: []

async function automationsSection(
	automations: SlackAutomations | undefined,
	person: Person,
	reading: Promise<Rule[]>,
): Promise<Block[]> {
	if (!automations) return []
	const rules = (await reading).filter(
		rule => !rule.shared && rule.userId === person.userId,
	)
	return [
		header(":repeat:  Automations"),
		...(rules.length
			? rules.map(rule => {
					const state = { ...rule, paused: !rule.enabled }
					return row(
						`*${escape(rule.name)}*\n${stateOf(state)}${describeRule(rule)}`,
						menu(
							"home_rule",
							rule.id,
							isOff(state)
								? ["resume", "remove"]
								: ["hour", "tomorrow", "pause", "remove"],
						),
					)
				})
			: [
					hint(
						`No automations. Ask ${systemName()}, e.g. _“when someone joins #general, welcome them”_.`,
					),
				]),
	]
}

/** Most shared items drawn on the page (two blocks each; Slack caps a Home tab at 100). */
const MAX_SHARED = 12

/**
 * Automations and scheduled tasks shared to channels they're in (#106): anyone there can see
 * them and their history, pause or resume them, back up or take over as runner; the owner and
 * co-maintainers can remove them.
 */
export async function sharedSection(
	client: WebClient,
	automations: SlackAutomations | undefined,
	person: Person,
	reading = readRules(automations, person),
): Promise<Block[]> {
	const [listed, jobs] = await Promise.all([
		reading,
		visibleSharedJobs(client, person),
	])
	const rules = listed.filter(rule => rule.shared)
	const items = [
		...rules.map(rule => ({
			kind: "rule" as const,
			item: rule,
			channel: rule.channel,
			paused: !rule.enabled,
			what: describeRule(rule),
		})),
		...jobs.map(job => ({
			kind: "job" as const,
			item: job,
			channel: job.channel,
			paused: !!job.paused,
			what: `${jobWhen(job)}  ·  posts in <#${job.channel}>`,
		})),
	]
	if (!items.length) return []
	const people = (ids: string[] | undefined) =>
		(ids ?? []).map(id => `<@${id}>`).join(" ")
	return [
		header(":busts_in_silhouette:  Shared in your channels"),
		hint(
			"Everyone in the channel sees these. Anyone there can pause them, back up the runner or take over; the owner and co-maintainers can change them.",
		),
		...items
			.slice(0, MAX_SHARED)
			.flatMap(({ kind, item, channel, paused, what }) => {
				const runner = runnerOf(item)
				// Taking over or backing up approves what it runs now: bound to the version shown here.
				const revision =
					kind === "rule"
						? ruleRevision(item as unknown as AutomationRule)
						: jobRevision(item as Job)
				const value = (operation: string) =>
					`${operation}|${kind}|${item.id}${["takeover", "backup-on"].includes(operation) ? `|${revision}` : ""}`
				// Slack wants each action_id unique within its block; the value says what to do.
				const action = (operation: string) => `home_shared_${operation}`
				const backup = item.backups?.includes(person.userId)
				const state = { snoozedUntil: item.snoozedUntil, paused }
				const more: Choice[] = [
					...(kind === "job" && mayRun(item as Job, person.userId)
						? (["run"] as const)
						: []),
					...(isOff(state) ? [] : (["hour", "tomorrow"] as const)),
				]
				const elements = [
					...(runner === person.userId
						? []
						: [
								button(
									"Take over as runner",
									action("takeover"),
									value("takeover"),
									{ style: "primary" },
								),
							]),
					button(
						isOff(state) ? "Turn back on" : "Pause",
						action(isOff(state) ? "resume" : "pause"),
						value(isOff(state) ? "resume" : "pause"),
					),
					...(item.userId === person.userId
						? []
						: [
								button(
									backup
										? "Stop backing up"
										: "Be a backup runner",
									action(backup ? "backup-off" : "backup-on"),
									value(backup ? "backup-off" : "backup-on"),
								),
							]),
					button(
						"History",
						"home_shared_history",
						`${kind}|${item.id}`,
					),
					...(canMaintain(item, person.userId)
						? [
								button(
									"Remove",
									action("remove"),
									value("remove"),
									{
										style: "danger",
										confirm: {
											title: "Remove for everyone?",
											text: `*${escape(item.name)}* stops for everyone in <#${channel}>.`,
											yes: "Remove",
										},
									},
								),
							]
						: []),
				]
				return [
					row(
						[
							`*${escape(item.name)}*  ·  <#${channel}>`,
							`${stateOf(state)}${what}`,
							`Runs as <@${runner}>${item.backups?.length ? `  ·  backups ${people(item.backups)}` : ""}  ·  owner <@${item.userId}>${item.maintainers?.length ? `, co-maintainers ${people(item.maintainers)}` : ""}`,
						].join("\n"),
						more.length
							? menu(
									"home_shared_more",
									`${kind}|${item.id}`,
									more,
								)
							: undefined,
					),
					{ type: "actions", elements } as Block,
				]
			}),
		...(items.length > MAX_SHARED
			? [
					hint(
						`And ${items.length - MAX_SHARED} more; ask ${systemName()} to list them.`,
					),
				]
			: []),
	]
}

async function readMemory(
	config: BotConfig,
	person: Person,
): Promise<memory.Overview> {
	await adoptLegacy(config, person)
	return memory.overview(person)
}

const placeName = (id: string, name: string) =>
	id === memory.DM ? `Your DM with ${systemName()}` : name

/** An entry as a button's value: they change while the page is open, so not by number. */
const entryId = (entry: string) => Bun.hash(entry).toString(36)

/** Most channel memories drawn, next to Global's (Slack allows 100 blocks). */
const MAX_MEMORIES = 50

export async function memorySection(
	config: BotConfig,
	person: Person,
): Promise<Block[]> {
	const { global, channels } = await readMemory(config, person)
	const entries = (scope: string, shown: string[]) =>
		shown.map(entry =>
			row(escape(entry), {
				type: "overflow",
				action_id: "home_memory_entry",
				options: [
					{
						text: plain("Edit"),
						value: `edit|${scope}|${entryId(entry)}`,
					},
					{
						text: plain("Forget"),
						value: `forget|${scope}|${entryId(entry)}`,
					},
				],
			}),
		)
	let left = MAX_MEMORIES
	let hidden = 0
	const places = channels.flatMap((channel): Block[] => {
		if (!channel.entries.length) return []
		// Each place also takes a title.
		const shown = channel.entries.slice(0, Math.max(0, left - 1))
		left -= shown.length + 1
		hidden += channel.entries.length - shown.length
		return shown.length
			? [
					row(`*${escape(placeName(channel.id, channel.name))}*`),
					...entries(channel.id, shown),
				]
			: []
	})
	return [
		header(":globe_with_meridians:  Global"),
		hint(
			"Used in every conversation: who you are and how you like answers.",
		),
		...(global.length
			? entries(memory.GLOBAL, global)
			: [
					hint(
						`Nothing yet. ${systemName()} saves things as you work together.`,
					),
				]),
		{
			type: "actions",
			elements: [
				button(
					":heavy_plus_sign:  Add",
					"home_memory_add",
					memory.GLOBAL,
				),
			],
		},
		divider,
		header(":speech_balloon:  Channels"),
		hint(
			"Each stays in its own channel or DM. No other conversation sees it.",
		),
		...(places.length ? places : [hint("Nothing yet.")]),
		...(hidden
			? [hint(`…and ${hidden} more on the Memory page of the web app.`)]
			: []),
		...(global.length || places.length
			? [
					divider,
					row(
						`*Start over*\n${systemName()} forgets everything above and learns about you again.`,
						button(
							"Forget everything",
							"home_memory_clear",
							"clear",
							{
								style: "danger",
								confirm: {
									title: "Forget everything?",
									text: `${systemName()} starts over and learns about you again from scratch.`,
									yes: "Forget everything",
								},
							},
						),
					),
				]
			: []),
	]
}

type Skill = { name: string; description: string; linked: boolean }

const readSkills = async (config: BotConfig, person: Person) =>
	JSON.parse(await runTool(config, person, ["skills", "json"])) as Skill[]

/** Most rows a Home page can hold next to everything else (Slack allows 100 blocks). */
const MAX_SKILLS = 70

async function skillsSection(reading: Promise<Skill[]>): Promise<Block[]> {
	const skills = await reading
	return [
		header(":hammer_and_wrench:  Skills"),
		hint(
			`How-to guides ${systemName()} writes as it learns your work, and follows when a task matches. Changes apply from your next message.`,
		),
		{
			type: "actions",
			elements: [
				button(
					":heavy_plus_sign:  New skill",
					"home_skill_new",
					"new",
					{
						style: "primary",
					},
				),
			],
		},
		...(skills.length
			? skills.slice(0, MAX_SKILLS).map(skill =>
					row(
						`*${escape(skill.name)}*${skill.linked ? "  ·  _installed_" : ""}\n${escape(clip(skill.description || "No description.", 180))}`,
						{
							type: "overflow",
							action_id: "home_skill",
							options: [
								{
									text: plain("View"),
									value: `view|${skill.name}`,
								},
								...(skill.linked
									? []
									: [
											{
												text: plain("Edit"),
												value: `edit|${skill.name}`,
											},
										]),
								{
									text: plain("Share…"),
									value: `share|${skill.name}`,
								},
								{
									text: plain("Remove"),
									value: `remove|${skill.name}`,
								},
							],
						},
					),
				)
			: [
					hint(
						`No skills yet. ${systemName()} writes one when it works out something likely to come up again, or ask it, e.g. _“remember how to pull the weekly sales report”_.`,
					),
				]),
		...(skills.length > MAX_SKILLS
			? [
					hint(
						`…and ${skills.length - MAX_SKILLS} more. Ask ${systemName()} to list or tidy them.`,
					),
				]
			: []),
	]
}

// ---- the page -------------------------------------------------------------------------------

/** Each tab's sections as last built for a person, so switching to it shows them at once. */
const built = new Map<string, Block[][]>()
/** Counts each person's redraws, so a slow one doesn't cover a newer one. */
const redraws = new Map<string, number>()
const drawn = new Map<string, { blocks: string; hash?: string }>()
/** Pages on their way to Slack, by person: one at a time, so an older one can't land last. */
const sending = new Map<string, Promise<unknown>>()
/** The newest page waiting to go, by person: older ones waiting are dropped. */
const newest = new Map<string, symbol>()

/**
 * The page waits this long for all its sections. After that it shows the ones that are ready, and
 * the slow ones (a sign-in check in a container that's still starting, say) as they were.
 */
const PATIENCE_MS = 300

/**
 * The sections of one tab, each as soon as it's ready. One that fails shows a short note instead of
 * breaking the page.
 */
function buildTab(
	client: WebClient,
	person: Person,
	tab: Tab,
): Promise<Block[]>[] {
	const { config, agentSessions, automations } = deps!
	const safe = async (name: string, build: () => Promise<Block[]>) =>
		build().catch(error => {
			console.warn(`[home] ${name} failed`, error)
			return [
				header(name),
				hint(":warning:  Couldn't load this right now."),
			]
		})
	/** What two sections show is read once; both hear about a failure when they use it. */
	const shared = <T>(reading: Promise<T>) => {
		reading.catch(() => {})
		return reading
	}
	switch (tab) {
		case "overview": {
			const rules = shared(readRules(automations, person))
			return [
				safe("Working now", () =>
					workingSection(client, agentSessions, person),
				),
				safe("Background work", () =>
					backgroundSection(config, client, person),
				),
				safe("Watches and inbox", () =>
					proactiveSection(config, person),
				),
				safe("Scheduled", () => scheduledSection(person)),
				safe("Automations", () =>
					automationsSection(automations, person, rules),
				),
				safe("Shared", () =>
					sharedSection(client, automations, person, rules),
				),
			]
		}
		case "skills": {
			const skills = shared(readSkills(config, person))
			return [
				safe("Skills", () => skillsSection(skills)),
				safe("Shared skills", async () =>
					sharedSkillsSection(
						client,
						person,
						(await skills).map(skill => skill.name),
					),
				),
			]
		}
		case "memory":
			return [safe("Memory", () => memorySection(config, person))]
		case "settings": {
			const connections = shared(readConnections(config, person))
			return [
				safe("Agent", () => agentSection(config, person)),
				safe("Name & picture", () => appearanceSection(person)),
				safe("Connections", () => connectionsSection(config, person)),
				safe("Keys & tools", () =>
					toolsSection(config, person, connections),
				),
				safe("Shared keys", async () =>
					sharedKeysSection(
						client,
						person,
						(await connections).keys.map(key => key.name),
					),
				),
			]
		}
	}
}

/**
 * Sends their page to Slack, unless it's exactly what they have open: `seen` is Slack's fingerprint
 * of that, when known. Returns the fingerprint of what they have now.
 */
async function publish(
	client: WebClient,
	person: Person,
	tab: Tab,
	sections: Block[][],
	{ notice, seen }: { notice?: string; seen?: string } = {},
): Promise<string | undefined> {
	const { config } = deps!
	const computer = computerUrl(config, person)
	const firstName = await userFirstName(client, person.userId).catch(() => "")
	// Slack fetches images itself, so only with a public address (assets/home-banner.png; bump ?v
	// when it changes, Slack caches it). It reads "laddu", so only when that's the bot's name.
	const banner =
		config.desktopViewer.publicUrl.startsWith("https:") &&
		systemName() === "laddu"
			? `${config.desktopViewer.publicUrl}/_laddu/home-banner.png?v=4`
			: null
	const blocks: Block[] = [
		banner
			? { type: "image", image_url: banner, alt_text: systemName() }
			: header(systemName()),
		row(
			`*Hi ${escape(firstName || "there")}* :wave:\nOnly you can see this page.`,
		),
		{
			type: "actions",
			elements: [
				button(
					":arrows_counterclockwise:  Refresh",
					"home_refresh",
					"refresh",
				),
				...(config.desktop
					? [
							button(
								":desktop_computer:  Open computer",
								"open_computer",
								"open",
								{
									style: "primary",
									...(computer ? { url: computer } : {}),
								},
							),
						]
					: []),
			],
		},
		divider,
		{
			type: "actions",
			elements: Object.entries(TABS).map(([id, label]) =>
				button(
					label,
					`home_tab_${id}`,
					id,
					id === tab ? { style: "primary" } : {},
				),
			),
		},
		...(notice ? [row(notice)] : []),
	]
	sections
		.filter(section => section.length)
		.forEach((section, index) =>
			blocks.push(...(index || notice ? [divider] : []), ...section),
		)
	const view = { type: "home" as const, blocks: blocks.slice(0, 100) }
	const page = JSON.stringify(view.blocks)

	const key = personKey(person)
	const mine = Symbol()
	newest.set(key, mine)
	const sent = (sending.get(key) ?? Promise.resolve())
		.catch(() => {})
		.then(async () => {
			const now = drawn.get(key)
			// A newer page is right behind this one. One with a notice still goes: it's shown once.
			if (newest.get(key) !== mine && !notice) return now?.hash
			if (seen !== undefined && now?.hash === seen && now.blocks === page)
				return seen
			// If this fails, what Slack shows is anyone's guess.
			drawn.delete(key)
			const answer = await client.views.publish({
				user_id: person.userId,
				view,
			})
			// The SDK's type leaves it out.
			const { hash } = { ...answer?.view } as { hash?: string }
			drawn.set(key, { blocks: page, hash })
			return hash
		})
	sending.set(key, sent)
	try {
		return await sent
	} finally {
		if (sending.get(key) === sent) sending.delete(key)
		if (newest.get(key) === mine) newest.delete(key)
	}
}

/**
 * After a tab switch, shows that tab at once as it was last built; refreshHome() then brings it up to
 * date. Nothing to show yet: refreshHome() does it all. Returns what publish() does.
 */
async function showTab(
	client: WebClient,
	person: Person,
): Promise<string | undefined> {
	const key = personKey(person)
	// Whatever redraw is still building is for the tab they just left.
	const redraw = (redraws.get(key) ?? 0) + 1
	redraws.set(key, redraw)
	const tab = tabs.get(key) ?? "overview"
	const sections = built.get(`${key}|${tab}`)
	if (!sections) return undefined
	return publish(client, person, tab, sections)
}
/**
 * Redraws their Home tab, and builds tabs they haven't seen yet in the background so switching is
 * instant. `seen` is Slack's fingerprint of the page they have open, when it came with the event:
 * if nothing changed, that page stays.
 */
export async function refreshHome(
	client: WebClient,
	person: Person,
	seen?: string,
): Promise<void> {
	if (!deps) return
	const key = personKey(person)
	const redraw = (redraws.get(key) ?? 0) + 1
	redraws.set(key, redraw)
	const current = () => redraws.get(key) === redraw
	const tab = tabs.get(key) ?? "overview"
	const slot = `${key}|${tab}`
	// For the greeting; asked now so it's there when the page is.
	void userFirstName(client, person.userId).catch(() => {})

	const ready: (Block[] | undefined)[] = []
	const building = Promise.all(
		buildTab(client, person, tab).map(
			async (section, index) => (ready[index] = await section),
		),
	)
	const { promise: patience, resolve } = Promise.withResolvers<false>()
	const timer = setTimeout(resolve, PATIENCE_MS, false)
	const inTime = await Promise.race([building.then(() => true), patience])
	clearTimeout(timer)
	if (!inTime && current()) {
		const before = built.get(slot)
		const soFar = Array.from(
			{ length: Math.max(ready.length, before?.length ?? 0) },
			(_, index) => ready[index] ?? before?.[index] ?? [],
		)
		seen = await publish(
			client,
			person,
			tab,
			before
				? soFar
				: [...soFar, [hint(":hourglass_flowing_sand:  Loading…")]],
			{ notice: notices.get(key), seen },
		)
	}
	const sections = await building
	if (current() || !built.has(slot)) built.set(slot, sections)
	if (!current()) return
	const notice = notices.get(key)
	await publish(client, person, tab, sections, { notice, seen })
	if (notices.get(key) === notice) notices.delete(key)
	for (const other of Object.keys(TABS) as Tab[])
		if (!built.has(`${key}|${other}`))
			void Promise.all(buildTab(client, person, other)).then(sections =>
				built.set(`${key}|${other}`, sections),
			)
}

// ---- memory and skill popups ---------------------------------------------------------------

const waitView = (title: string): types.ModalView => ({
	type: "modal",
	title: plain(title),
	close: plain("Close"),
	blocks: [row(":hourglass_flowing_sand:  Loading…")],
})

const problemView = (title: string, problem: string): types.ModalView => ({
	type: "modal",
	title: plain(title),
	close: plain("Close"),
	blocks: [row(`:warning:  ${escape(problem)}`)],
})

/** What a laddu command printed to say why it refused, else a generic line. */
function toolProblem(error: unknown): string {
	if (error instanceof memory.MemoryProblem) return error.message
	if (error instanceof SlackToolError) return clip(error.message, 300)
	const stderr = String((error as { stderr?: unknown }).stderr ?? "")
	const said = stderr.trim().replace(/^error:\s*/, "")
	return said
		? clip(said.split("\n")[0]!, 300)
		: "That didn't work. Please try again."
}

function memoryEntryView(scope: string, entry: string): types.ModalView {
	const everywhere = scope === memory.GLOBAL
	return {
		type: "modal",
		callback_id: "home_memory_save",
		private_metadata: JSON.stringify({ scope, was: entry }),
		title: plain(entry ? "Edit memory" : "Add to memory"),
		submit: plain("Save"),
		close: plain("Cancel"),
		blocks: [
			{
				type: "input",
				block_id: "entry",
				label: plain(everywhere ? "Global" : "Only this conversation"),
				hint: plain(
					everywhere
						? "One fact for every conversation, e.g. your role or how you like answers."
						: "One fact, e.g. a convention or where something lives.",
				),
				element: {
					type: "plain_text_input",
					action_id: "value",
					multiline: true,
					max_length: 500,
					...(entry ? { initial_value: entry.slice(0, 500) } : {}),
				},
			},
		],
	}
}

/** SKILL.md split into its --- block (lines) and the steps under it. */
export function splitSkill(text: string): { front: string[]; body: string } {
	const match = text.match(/^---[ \t]*\n([\s\S]*?)\n---[ \t]*\n?/)
	return match
		? { front: match[1]!.split("\n"), body: text.slice(match[0].length) }
		: { front: [], body: text }
}

/** SKILL.md with a new description and steps, keeping any other settings in its --- block. */
export function skillText(
	name: string,
	description: string,
	body: string,
	front: string[] = [],
): string {
	const kept: string[] = []
	let skipping = false
	for (const line of front) {
		if (/^description:/.test(line)) skipping = true
		else if (!skipping || !/^\s/.test(line)) {
			skipping = false
			kept.push(line)
		}
	}
	if (!kept.some(line => /^name:/.test(line))) kept.unshift(`name: ${name}`)
	kept.push(
		`description: ${JSON.stringify(description.replace(/\s+/g, " ").trim())}`,
	)
	return `---\n${kept.join("\n")}\n---\n\n${body.trim()}\n`
}

/** Slack's longest text input. */
const MAX_STEPS = 3000

// Leave room for edits. Keep line breaks in the text so even a split
// inside a long line can be reassembled without inserting whitespace.
function stepParts(body: string): string[] {
	const parts: string[] = []
	while (body.length > 2500) {
		const newline = body.lastIndexOf("\n", 2499)
		let end = newline >= 1500 ? newline + 1 : 2500
		if (/[\uD800-\uDBFF]/.test(body[end - 1]!)) end--
		parts.push(body.slice(0, end))
		body = body.slice(end)
		if (parts.length === 98) break
	}
	return [...parts, body]
}

export function submittedSteps(
	blocks: { block_id?: string }[],
	values: Record<string, { value?: { value?: string | null } }>,
): string | null {
	const parts: string[] = []
	for (const { block_id: id } of blocks) {
		if (!id || !/^body(?:_\d+)?$/.test(id)) continue
		const part = values[id]?.value?.value
		if (part === undefined) return null
		parts.push(part ?? "")
	}
	return parts.join("")
}

export function skillEditView(
	skill: { name: string; description: string; body: string } | null,
): types.ModalView {
	const parts = stepParts(skill?.body.trim() ?? "")
	// Slack allows 100 blocks, including the name and description.
	if (parts.length > 98)
		return problemView(
			"Edit skill",
			"This skill needs more than 98 fields. Shorten it in SKILL.md before editing it here.",
		)
	return {
		type: "modal",
		callback_id: "home_skill_save",
		private_metadata: skill?.name ?? "",
		title: plain(skill ? "Edit skill" : "New skill"),
		submit: plain("Save"),
		close: plain("Cancel"),
		blocks: [
			skill
				? header(skill.name)
				: {
						type: "input",
						block_id: "name",
						label: plain("Name"),
						hint: plain("Lowercase words with hyphens."),
						element: {
							type: "plain_text_input",
							action_id: "value",
							max_length: 64,
							placeholder: plain("weekly-sales-report"),
						},
					},
			{
				type: "input",
				block_id: "description",
				label: plain("When to use it"),
				hint: plain(
					`${systemName()} sees only this until a task matches, so say what it does and when.`,
				),
				element: {
					type: "plain_text_input",
					action_id: "value",
					multiline: true,
					max_length: 1000,
					placeholder: plain(
						"Pulls last week's numbers from the sales sheet and posts a summary. Use when asked for the weekly sales report.",
					),
					...(skill?.description
						? { initial_value: skill.description }
						: {}),
				},
			},
			...parts.map((part, index): types.InputBlock => ({
				type: "input",
				block_id: index ? `body_${index}` : "body",
				optional: parts.length > 1,
				label: plain(
					parts.length > 1
						? `Steps · ${index + 1} of ${parts.length}`
						: "Steps",
				),
				hint: plain(
					parts.length > 1
						? "Parts are joined in order. Keep any line breaks you need between them."
						: "Short and concrete: the commands, links and gotchas.",
				),
				element: {
					type: "plain_text_input",
					action_id: "value",
					multiline: true,
					max_length: MAX_STEPS,
					...(part ? { initial_value: part } : {}),
				},
			})),
		],
	}
}

function skillReadView(name: string, text: string): types.ModalView {
	const chunks = text.match(/[\s\S]{1,2900}/g) ?? [""]
	return {
		type: "modal",
		title: plain("Skill"),
		close: plain("Close"),
		blocks: [
			header(clip(name, 150)),
			...chunks
				.slice(0, 95)
				.map(chunk => row(`\`\`\`${escape(chunk)}\`\`\``)),
		],
	}
}

// ---- name & picture popup -------------------------------------------------------------------

const KEEP = "keep"
const OWN = "own"

function appearanceView(current: Appearance): types.ModalView {
	const choices = [
		{ text: "The one you uploaded", value: KEEP },
		{ text: `${systemName()}'s own`, value: OWN },
	]
	return {
		type: "modal",
		callback_id: "home_look",
		title: plain("Name & picture"),
		submit: plain("Save"),
		close: plain("Cancel"),
		blocks: [
			{
				type: "input",
				block_id: "name",
				optional: true,
				label: plain("Name"),
				hint: plain(
					`What ${systemName()} is called on its messages for you. Empty for ${systemName()}.`,
				),
				element: {
					type: "plain_text_input",
					action_id: "value",
					max_length: MAX_NAME,
					placeholder: plain(systemName()),
					...(current.name ? { initial_value: current.name } : {}),
				},
			},
			...(picturesWork()
				? ([
						...(current.picture
							? [
									{
										type: "input",
										block_id: "picture",
										label: plain("Picture"),
										element: select("value", choices, KEEP),
									},
								]
							: []),
						{
							type: "input",
							block_id: "upload",
							optional: true,
							label: plain(
								current.picture
									? "Or upload another"
									: "Your own picture",
							),
							hint: plain(
								"PNG, JPEG or GIF up to 5 MB; square looks best.",
							),
							element: {
								type: "file_input",
								action_id: "value",
								filetypes: ["png", "jpg", "jpeg", "gif"],
								max_files: 1,
							},
						},
					] as Block[])
				: [
						context(
							`Pictures need a public HTTPS address for ${systemName()} (DESKTOP_PUBLIC_URL); this one has none.`,
						),
					]),
		],
	}
}

/** The picture they uploaded in the popup, saved; its name, or why it can't be used. */
async function uploadedPicture(file: {
	url_private_download?: string
	url_private?: string
	size?: number
}): Promise<{ picture: string } | { problem: string }> {
	if ((file.size ?? 0) > MAX_PICTURE_BYTES)
		return { problem: "That picture is over 5 MB." }
	const response = await fetch(
		file.url_private_download ?? file.url_private!,
		{
			headers: { authorization: `Bearer ${deps!.config.slackBotToken}` },
		},
	)
	if (!response.ok)
		return { problem: "Couldn't fetch that picture from Slack." }
	return savePicture(await response.bytes())
}

// ---- actions --------------------------------------------------------------------------------

export function registerHome(app: App, given: Deps) {
	deps = given
	const { config, agentSessions, automations, isAllowed } = given

	// A sign-in turned out to have changed since their page was drawn.
	onAccountChange(person => {
		if (tabs.get(personKey(person)) !== "settings") return
		refreshHome(app.client, person).catch(error =>
			console.warn("[home] couldn't publish", error),
		)
	})

	app.event("app_home_opened", async ({ event, client, context: ctx }) => {
		if (!isAllowed(event.user)) return
		// They opened the app: next comes a look at this page or a message, and both use their container.
		void warmUp(config, ctx.teamId!, event.user).catch(() => {})
		if (event.tab !== "home") return
		await refreshHome(
			client,
			{ teamId: ctx.teamId!, userId: event.user },
			(event.view as { hash?: string } | undefined)?.hash,
		).catch(error => console.warn("[home] couldn't publish", error))
	})

	/** Runs a Home tab control for the clicker, then redraws their page. */
	const control = (
		actionId: string | RegExp,
		run: (args: {
			person: Person
			client: WebClient
			value: string
			where: Where
			body: { trigger_id: string; view?: { id: string; type: string } }
			/** It put another page up itself: Slack's fingerprint of that one. */
			drew: (hash: string | undefined) => void
		}) => Promise<string | void>,
	) =>
		app.action(actionId, async ({ ack, body, action, client }) => {
			await ack()
			if (body.type !== "block_actions" || !isAllowed(body.user.id))
				return
			const person = {
				teamId: body.team?.id ?? body.user.team_id!,
				userId: body.user.id,
			}
			const value: string =
				("selected_option" in action && action.selected_option
					? action.selected_option.value
					: "value" in action
						? action.value
						: undefined) ?? ""
			const actionBody = body as {
				trigger_id: string
				view?: { id: string; type: string }
				channel?: { id: string }
				container?: { thread_ts?: string; message_ts?: string }
				message?: { thread_ts?: string; ts?: string }
			}
			const where: Where =
				actionBody.view?.type === "home" || !actionBody.channel?.id
					? null
					: {
							channel: actionBody.channel.id,
							threadTs:
								actionBody.container?.thread_ts ??
								actionBody.message?.thread_ts ??
								actionBody.message?.ts,
						}
			// The page they clicked on.
			let seen = body.view?.hash
			try {
				const notice = await run({
					drew: hash => (seen = hash),
					person,
					client,
					value,
					where,
					body: actionBody,
				})
				if (notice) notices.set(personKey(person), notice)
			} catch (error) {
				console.warn(`[home] ${String(actionId)} failed`, error)
				const problem = ":warning:  That didn't work. Please try again."
				// Pressed on a message: Home isn't open to say so.
				if (where)
					await client.chat
						.postEphemeral({
							channel: where.channel,
							user: person.userId,
							...(where.threadTs
								? { thread_ts: where.threadTs }
								: {}),
							text: problem,
						})
						.catch(failed =>
							console.warn("[home] couldn't say so", failed),
						)
				else notices.set(personKey(person), problem)
			}
			if (body.view?.type === "home")
				await refreshHome(client, person, seen).catch(error =>
					console.warn("[home] couldn't publish", error),
				)
		})

	// Mostly a link, though Slack still sends the click. Where there's no sign-in to send people to,
	// it has no address, and the click gets them a one-time link instead.
	app.action("open_computer", async ({ ack, body, client }) => {
		await ack()
		if (!config.desktop || !isAllowed(body.user.id)) return
		const person = {
			teamId: body.team?.id ?? body.user.team_id!,
			userId: body.user.id,
		}
		if (computerUrl(config, person)) return
		notices.set(
			personKey(person),
			await sendDesktopLink(client, config, { ...person, channel: "" })
				.then(() => ":envelope:  Sent you a sign-in link by DM.")
				.catch(error => {
					console.warn("[home] couldn't send a sign-in link", error)
					return ":warning:  Couldn't send you a link. Please try again."
				}),
		)
		await refreshHome(client, person).catch(error =>
			console.warn("[home] couldn't publish", error),
		)
	})
	// Link buttons on system messages (sign-ins); the click lets the message be replaced later.
	app.action("system_link", async ({ ack, body, action }) => {
		await ack()
		noticeClicked(
			"value" in action ? action.value : undefined,
			"response_url" in body ? body.response_url : undefined,
		)
	})
	control("home_refresh", async () => {})

	control("home_agent", async ({ person, value }) => {
		if (!isAgent(value)) return
		await ensureAgentReady(value)
		await switchAgent(config, person, value)
	})
	control("home_model", async ({ person, value }) =>
		setPreferences(person, { model: value }),
	)
	control("home_effort", async ({ person, value }) =>
		setPreferences(person, { effort: value }),
	)
	control("home_speed", async ({ person, value }) =>
		setPreferences(person, { fast: value === "fast" }),
	)
	control("home_attribution", async ({ person, value }) =>
		setPreferences(person, { attribution: value === "on" }),
	)
	control("home_defaults", async ({ person }) => resetPreferences(person))
	control("home_models_refresh", async ({ person }) => {
		const agent = agentFor(config, await preferences(person))
		AGENTS[agent].forgetModels(person)
		notices.set(personKey(person), "Refreshed the model list.")
	})

	control("home_look", async ({ person, client, body }) => {
		await client.views.open({
			trigger_id: body.trigger_id,
			view: appearanceView(await appearance(person)),
		})
	})
	control("home_look_reset", async ({ person }) =>
		setAppearance(person, { name: undefined, picture: undefined }),
	)
	app.view("home_look", async ({ ack, body, view, client }) => {
		const person = {
			teamId: body.team?.id ?? body.user.team_id!,
			userId: body.user.id,
		}
		if (!isAllowed(person.userId)) return ack()
		const values = view.state.values
		const name = cleanName(values.name?.value?.value ?? "")
		const problem = name && (await nameProblem(client, name))
		if (problem)
			return ack({ response_action: "errors", errors: { name: problem } })
		await ack()
		const choice = values.picture?.value?.selected_option?.value
		const file = values.upload?.value?.files?.[0]
		const change: Appearance = { name: name || undefined }
		let notice: string | undefined
		if (file) {
			const saved = await uploadedPicture(file).catch(error => {
				console.warn("[home] couldn't save the picture", error)
				return { problem: "Couldn't save that picture." }
			})
			if ("picture" in saved) change.picture = saved.picture
			else notice = `:warning:  ${saved.problem} The name is saved.`
		} else if (choice === OWN) change.picture = undefined
		await setAppearance(person, change)
		if (notice) notices.set(personKey(person), notice)
		await refreshHome(client, person).catch(error =>
			console.warn("[home] couldn't publish", error),
		)
	})

	control("home_connect", async ({ person, client, value }) => {
		if (value === "slack" && config.slackSignIn)
			await slackSignIn.connect(config.slackSignIn, client, person, null)
		else {
			const account = accountsFor(person).find(({ id }) => id === value)
			if (!account?.connect) return
			await account.connect({
				person,
				settings: account.settings,
				client,
				where: null,
			})
		}
		return `:envelope_with_arrow:  Sign-in link sent to your DM with ${systemName()}. Press Refresh here once you're done.`
	})
	control(
		/^home_chatgpt(_key)?$/,
		async ({ person, client, value, where, body }) => {
			if (value === "signout") return signOut(config, person)
			if (value === "key")
				return void (await client.views.open({
					trigger_id: body.trigger_id,
					view: keyView("home_chatgpt_key", "", OPENAI_KEY_FORM),
				}))
			await signIn(config, client, person, where, () =>
				refreshHome(client, person).catch(error =>
					console.warn("[home] couldn't publish", error),
				),
			)
			if (!where)
				return `:envelope_with_arrow:  Sign-in code sent to your DM with ${systemName()}. This page updates once you're connected.`
		},
	)
	/** Closing a form while its link loads is no failure: there's just nothing left to update. */
	const updateOpen = (
		client: WebClient,
		viewId: string,
		view: types.ModalView,
	) =>
		client.views
			.update({ view_id: viewId, view })
			.catch(error => console.warn("[home] couldn't update", error))
	// One action id per button: Slack wants them unique within a view or message.
	control(
		/^home_claude(_key|_connect)?$/,
		async ({ person, client, value, body }) => {
			if (value === "signout") return signOutClaude(config, person)
			if (value === "key")
				return void (await client.views.open({
					trigger_id: body.trigger_id,
					view: keyView("home_claude_key", "", claudeKeyForm()),
				}))
			// Sign in (Home) or Connect Claude (a turn asked): the form opens at once, the link follows.
			const opened = await client.views.open({
				trigger_id: body.trigger_id,
				view: claudeConnectView(null),
			})
			const viewId = opened.view?.id
			if (!viewId) return
			const signIn = await claudeSignIn(config, person).catch(error => {
				console.warn("[home] couldn't start the Claude sign-in", error)
				return null
			})
			await updateOpen(
				client,
				viewId,
				signIn
					? claudeConnectView(signIn.link)
					: claudeDoneView(
							":warning:  Couldn't start the sign-in. Close this and try again.",
						),
			)
		},
	)
	app.view("home_chatgpt_key", async ({ ack, body, view, client }) => {
		const person = viewPerson(body)
		if (!isAllowed(person.userId)) return ack()
		const form = readKeyForm(view, OPENAI_KEY_FORM)
		if ("problem" in form)
			return ack({
				response_action: "errors",
				errors: { [form.field]: form.problem },
			})
		await ack()
		await saved(client, person, async () => {
			await useCodexKey(config, person, form.value)
			const resumed = resumeAfterSignIn(person, "codex")
			return `:white_check_mark:  ChatGPT connected with your OpenAI API key. ${resumed ? "Picking up your request now." : "Send your message again."}`
		})
	})
	app.view("home_claude_code", async ({ ack, body, view, client }) => {
		const person = viewPerson(body)
		if (!isAllowed(person.userId)) return ack()
		const code = (view.state.values.code?.value?.value ?? "").trim()
		if (!code || /\s/.test(code))
			return ack({
				response_action: "errors",
				errors: { code: "Paste the code Claude showed you." },
			})
		if (!wholeClaudeCode(code))
			return ack({
				response_action: "errors",
				errors: {
					code: "That's only part of the code. Copy all of it, including the # and what follows.",
				},
			})
		await ack({
			response_action: "update",
			view: claudeDoneView(
				":hourglass_flowing_sand:  Connecting…",
				false,
			),
		})
		const update = (next: types.ModalView) =>
			client.views
				.update({ view_id: view.id, view: next })
				.catch(error => console.warn("[home] couldn't update", error))
		// The sign-in this form showed; a new one if it expired in the meantime.
		const signIn = await claudeSignIn(config, person).catch(() => null)
		const connected = await signIn?.paste(code).catch(() => false)
		// Signed in, even if who as can't be read just now.
		const account = connected
			? await claudeAccount(config, person).catch(() => ({ email: null }))
			: null
		if (account) {
			const resumed = resumeAfterSignIn(person, "claude")
			await update(
				claudeDoneView(
					`:white_check_mark:  *Claude connected*${account.email ? ` as ${escape(account.email)}` : ""}. ${resumed ? `${systemName()} is picking up your request now.` : `${systemName()} runs on it from your next message.`}`,
				),
			)
			await refreshHome(client, person).catch(() => {})
			return
		}
		// That code is spent either way: a fresh link to try again.
		const again = await claudeSignIn(config, person).catch(() => null)
		await update(
			again
				? claudeConnectView(
						again.link,
						"That code didn't work. Sign in again and paste the new code.",
					)
				: claudeDoneView(
						":warning:  That code didn't work, and a new sign-in couldn't start. Close this and try again.",
					),
		)
	})
	app.view("home_claude_key", async ({ ack, body, view, client }) => {
		const person = viewPerson(body)
		if (!isAllowed(person.userId)) return ack()
		const form = readKeyForm(view, claudeKeyForm())
		if ("problem" in form)
			return ack({
				response_action: "errors",
				errors: { [form.field]: form.problem },
			})
		await ack()
		await saved(client, person, async () => {
			await saveKey(config, person, form.name, form.note, form.value)
			await connectedClaude(person)
			const resumed = resumeAfterSignIn(person, "claude")
			return `:white_check_mark:  Claude connected with your API key. ${resumed ? "Picking up your request now." : "Send your message again."}`
		})
	})
	control(
		/^home_agy(_key|_connect)?$/,
		async ({ person, client, value, body }) => {
			if (value === "signout") return signOutAgy(config, person)
			if (value === "key")
				return void (await client.views.open({
					trigger_id: body.trigger_id,
					view: keyView("home_agy_key", "", agyKeyForm()),
				}))
			// Sign in (Home) or Connect Antigravity (a turn asked): the form opens at once, the link follows.
			const opened = await client.views.open({
				trigger_id: body.trigger_id,
				view: agyConnectView(null),
			})
			const viewId = opened.view?.id
			if (!viewId) return
			const signIn = await agySignIn(config, person).catch(error => {
				console.warn(
					"[home] couldn't start the Antigravity sign-in",
					error,
				)
				return null
			})
			await updateOpen(
				client,
				viewId,
				signIn
					? agyConnectView(signIn.link)
					: agyDoneView(
							":warning:  Couldn't start the sign-in. Close this and try again.",
						),
			)
		},
	)
	app.view("home_agy_code", async ({ ack, body, view, client }) => {
		const person = viewPerson(body)
		if (!isAllowed(person.userId)) return ack()
		const code = (view.state.values.code?.value?.value ?? "").trim()
		if (!code || /\s/.test(code))
			return ack({
				response_action: "errors",
				errors: {
					code: "Paste the code or callback URL Antigravity showed you.",
				},
			})
		await ack({
			response_action: "update",
			view: agyDoneView(":hourglass_flowing_sand:  Connecting…", false),
		})
		const update = (next: types.ModalView) =>
			client.views
				.update({ view_id: view.id, view: next })
				.catch(error => console.warn("[home] couldn't update", error))
		// The sign-in this form showed; a new one if it expired in the meantime.
		const signIn = await agySignIn(config, person).catch(() => null)
		const connected = await signIn?.paste(code).catch(() => false)
		// Signed in, even if who as can't be read just now.
		const account = connected
			? await agyAccount(config, person).catch(() => ({ email: null }))
			: null
		if (account) {
			const resumed = resumeAfterSignIn(person, "agy")
			await update(
				agyDoneView(
					`:white_check_mark:  *Antigravity connected*${account.email ? ` as ${escape(account.email)}` : ""}. ${resumed ? `${systemName()} is picking up your request now.` : `${systemName()} runs on it from your next message.`}`,
				),
			)
			await refreshHome(client, person).catch(() => {})
			return
		}
		// That code is spent either way: a fresh link to try again.
		const again = await agySignIn(config, person).catch(() => null)
		await update(
			again
				? agyConnectView(
						again.link,
						"That code didn't work. Sign in again and paste the new code.",
					)
				: agyDoneView(
						":warning:  That code didn't work, and a new sign-in couldn't start. Close this and try again.",
					),
		)
	})
	app.view("home_agy_key", async ({ ack, body, view, client }) => {
		const person = viewPerson(body)
		if (!isAllowed(person.userId)) return ack()
		const form = readKeyForm(view, agyKeyForm())
		if ("problem" in form)
			return ack({
				response_action: "errors",
				errors: { [form.field]: form.problem },
			})
		// The outcome goes in the form: it may have been opened from a message, away from Home.
		await ack({
			response_action: "update",
			view: agyDoneView(
				":hourglass_flowing_sand:  Checking the key…",
				false,
			),
		})
		const problem = await geminiKeyProblem(form.value)
		if (problem) {
			const again = keyView("home_agy_key", "", agyKeyForm())
			await updateOpen(client, view.id, {
				...again,
				blocks: [row(`:warning:  ${problem}`), ...again.blocks],
			})
			return
		}
		let outcome: string
		try {
			await saveKey(config, person, form.name, form.note, form.value)
			await connectedAgy(config, person)
			outcome = `:white_check_mark:  *Antigravity connected* with your Gemini API key. ${resumeAfterSignIn(person, "agy") ? "Picking up your request now." : "Send your message again."}`
		} catch (error) {
			console.warn("[home] save failed", error)
			outcome = `:warning:  ${toolProblem(error)}`
		}
		await updateOpen(client, view.id, agyDoneView(outcome))
		await refreshHome(client, person).catch(error =>
			console.warn("[home] couldn't publish", error),
		)
	})
	control("home_disconnect", async ({ person, client, value }) => {
		if (value === "slack")
			return void (await slackSignIn.disconnect(client, person))
		const account = accountsFor(person).find(({ id }) => id === value)
		await account?.disconnect?.({
			person,
			settings: account.settings,
			client,
		})
	})

	control("home_stop", async ({ person, value }) => {
		const [channel, threadTs] = value.split("|") as [string, string]
		agentSessions.stop(channel, threadTs, person.userId)
		cancelSignInContinuations(sessionKey(channel, threadTs, person.userId))
	})
	// In the edit form: it says so there, and the page behind it is redrawn.
	control("home_job_remove", async ({ person, client, value, body }) => {
		await removeJob(person.teamId, person.userId, value)
		if (body.view?.type !== "modal") return
		await client.views.update({
			view_id: body.view.id,
			view: {
				type: "modal",
				title: plain("Removed"),
				close: plain("Close"),
				blocks: [hint("It won't run again.")],
			},
		})
		await refreshHome(client, person)
	})
	const timezoneOf = (client: WebClient, person: Person) =>
		userTimezone(client, person.userId)
	control(
		/^home_background_(pause|resume|hour|tomorrow)$/,
		async ({ person, client, value }) => {
			const off =
				value === "pause"
					? "paused"
					: value === "resume"
						? null
						: snoozeEnd(
								value === "hour" ? "1h" : "tomorrow",
								await timezoneOf(client, person),
							)
			// Never "on" by mistake because a time couldn't be worked out.
			if (off === null && value !== "resume")
				return ":warning:  That didn't work. Please try again."
			await switchBackground(person, off)
		},
	)
	control(/^home_ready_/, async ({ person, client, value, body }) => {
		const item = Object.hasOwn(READY_MADE, value) && READY_MADE[value]
		if (!item || !item.available(config)) return
		const job = await existingReady(person, value)
		await client.views.open({
			trigger_id: body.trigger_id,
			view: job ? taskView(job) : readyView(value, item),
		})
	})
	app.view("home_ready_save", async ({ ack, body, view, client }) => {
		const person = viewPerson(body)
		if (!isAllowed(person.userId)) return ack()
		const { project, time, days, task, first } = view.state.values
		const said = {
			project: project?.value?.value?.trim(),
			task: task?.value?.value?.trim(),
		}
		if ((project && !said.project) || !said.task)
			return ack({
				response_action: "errors",
				errors: said.task
					? { project: "Say which project." }
					: { task: "Say what to do." },
			})
		await ack()
		await saved(client, person, async () => {
			const { text } = await setUpReady(
				client,
				config,
				person,
				view.private_metadata,
				{
					...said,
					time: time?.value?.selected_time,
					days: days?.value?.selected_option?.value,
					runNow: !!first?.value?.selected_options?.length,
				},
			)
			return `:white_check_mark:  ${escape(text)}`
		})
	})
	app.view("home_task_save", async ({ ack, body, view, client }) => {
		const person = viewPerson(body)
		if (!isAllowed(person.userId)) return ack()
		const { name, time, days, task } = view.state.values
		const said = {
			name: name?.value?.value?.trim(),
			task: task?.value?.value?.trim(),
		}
		if (!said.name || (task && !said.task))
			return ack({
				response_action: "errors",
				errors: said.name
					? { task: "Say what to do." }
					: { name: "Give it a name." },
			})
		await ack()
		await saved(client, person, async () => {
			const [id, revision] = view.private_metadata.split("|")
			const job = (await listJobs(person.teamId, person.userId)).find(
				job => job.id === id,
			)
			if (!job) return "That one is gone, so nothing was saved."
			if (jobRevision(job) !== revision)
				return ":warning:  It changed while you were editing, so nothing was saved. Open it again."
			const cron = time
				? cronAt(
						time.value?.selected_time,
						days?.value?.selected_option?.value,
					)
				: job.cron
			await manageJob(client, person, id!, {
				operation: "update",
				...said,
				...(cron !== job.cron
					? { cron, timezone: await timezoneOf(client, person) }
					: {}),
			})
		})
	})
	control("home_quiet", async ({ person, value }) =>
		setQuiet(person, quietOf(value)),
	)
	control("home_inbox_on", async ({ person, client }) => {
		if (await inboxJob(person)) return
		// Its DM is where anything it asks them about goes, so it starts with a message there.
		const sent = await client.chat.postMessage({
			channel: person.userId,
			text: `Your inbox check is on. ${systemName()} looks through messages that mention you, in channels it's in, and DMs you only the ones that need you. Change what matters, or turn it off, on the Home tab.`,
		})
		await turnOnInbox(
			client,
			config,
			person,
			{ channel: sent.channel!, threadTs: sent.ts! },
			await userTimezone(client, person.userId),
		)
	})
	control("home_job", async ({ person, client, value, body }) => {
		const [choice, id] = value.split("|") as [string, string]
		const job = (await listJobs(person.teamId, person.userId)).find(
			job => job.id === id,
		)
		if (!job) return "That one has already ended."
		if (choice === "edit")
			return void (await client.views.open({
				trigger_id: body.trigger_id,
				view:
					job.proactive?.kind === "inbox"
						? checklistView(job)
						: taskView(job),
			}))
		const said = await manageJob(
			client,
			person,
			id,
			asOperation(choice, await timezoneOf(client, person)),
		)
		if (choice === "run") return `:arrow_forward:  ${readable(said)}`
	})
	control("home_background_log", async ({ person, client, body }) =>
		popup(client, body.trigger_id, "Activity", async () => {
			const log = (await controls(person)).log ?? []
			return {
				type: "modal",
				title: plain("Activity"),
				close: plain("Close"),
				blocks: log.length
					? log
							.slice(-30)
							.reverse()
							.map(({ at, name, what }) =>
								row(
									`*${escape(clip(name, 100))}*  ·  ${slackTime(new Date(at))}\n${escape(what)}`,
								),
							)
					: [hint("Nothing yet.")],
			}
		}),
	)
	app.view("home_checklist_save", async ({ ack, body, view, client }) => {
		const person = viewPerson(body)
		if (!isAllowed(person.userId)) return ack()
		const task = view.state.values.checklist?.value?.value?.trim()
		if (!task)
			return ack({
				response_action: "errors",
				errors: { checklist: "Say what matters." },
			})
		await ack()
		await saved(client, person, async () => {
			const job = await inboxJob(person)
			if (!job)
				return "Your inbox check is off now, so nothing was saved."
			await editJob(job.id, stored => {
				if (stored) stored.task = task
			})
		})
	})
	control("home_rule", async ({ person, client, value }) => {
		const [choice, id] = value.split("|") as [string, string]
		await automations?.manage(person, {
			...asRule(asOperation(choice, await timezoneOf(client, person))),
			id,
		})
	})

	control(/^home_tab_/, async ({ person, client, value, drew }) => {
		if (!isTab(value)) return
		tabs.set(personKey(person), value)
		drew(await showTab(client, person))
	})

	/** Opens a popup at once (the trigger expires in 3 s), then fills it in. */
	const popup = async (
		client: WebClient,
		triggerId: string,
		title: string,
		fill: () => Promise<types.ModalView>,
	) => {
		const opened = await client.views.open({
			trigger_id: triggerId,
			view: waitView(title),
		})
		const view = await fill().catch(error => {
			console.warn(`[home] ${title} failed`, error)
			return problemView(title, toolProblem(error))
		})
		await client.views.update({ view_id: opened.view!.id!, view })
	}
	const viewPerson = (body: {
		team: { id: string } | null
		user: { id: string; team_id?: string }
	}): Person => ({
		teamId: body.team?.id ?? body.user.team_id!,
		userId: body.user.id,
	})
	/** A popup's Save: runs the change after closing it, then redraws their page. */
	const saved = async (
		client: WebClient,
		person: Person,
		run: () => Promise<string | void>,
	) => {
		try {
			const notice = await run()
			if (notice) notices.set(personKey(person), notice)
		} catch (error) {
			console.warn("[home] save failed", error)
			notices.set(personKey(person), `:warning:  ${toolProblem(error)}`)
		}
		await refreshHome(client, person).catch(error =>
			console.warn("[home] couldn't publish", error),
		)
	}

	// Shared channel automations and scheduled tasks (#106); each button has its own action_id.
	const shared =
		/^home_shared_(takeover|pause|resume|backup-on|backup-off|remove)$/
	control(shared, async ({ person, client, value }) => {
		const [operation, kind, id, revision] = value.split("|") as [
			string,
			string,
			string,
			string?,
		]
		// A page older than the instructions it showed is refused in the write, then redrawn.
		const shown = revision ? { revision } : {}
		try {
			if (kind === "rule") {
				const ruleOperation =
					{
						pause: "disable",
						resume: "enable",
						"backup-on": "backup",
						"backup-off": "backup",
					}[operation] ?? operation
				await automations?.manage(person, {
					operation: ruleOperation,
					id,
					...shown,
					...(operation.startsWith("backup")
						? { on: operation === "backup-on" }
						: {}),
				})
			} else
				await manageJob(
					client,
					person,
					id,
					{
						operation: operation.startsWith("backup")
							? "backup"
							: operation,
						...shown,
						...(operation.startsWith("backup")
							? { on: operation === "backup-on" }
							: {}),
					},
					runnerCheck(client, config, isAllowed),
				)
		} catch (error) {
			return `:warning:  ${error instanceof Error ? error.message : "That didn't work."}`
		}
		return operation === "takeover"
			? ":white_check_mark:  It runs as you now, on your own plan."
			: undefined
	})
	control("home_shared_more", async ({ person, client, value }) => {
		const [choice, kind, id] = value.split("|") as [string, string, string]
		const input = asOperation(choice, await timezoneOf(client, person))
		try {
			if (kind === "rule")
				await automations?.manage(person, { ...asRule(input), id })
			else {
				const said = await manageJob(client, person, id, input)
				if (choice === "run")
					return `:arrow_forward:  ${readable(said)}`
			}
		} catch (error) {
			return `:warning:  ${toolProblem(error)}`
		}
	})
	control("home_shared_history", async ({ person, client, value, body }) => {
		const [kind, id] = value.split("|") as [string, string]
		await popup(client, body.trigger_id, "History", async () => {
			let lines: string[]
			if (kind === "rule") {
				const deliveries = ((await automations?.manage(person, {
					operation: "history",
					id,
				})) ?? []) as {
					state: string
					createdAt: number
					error?: string
					runner?: string
				}[]
				lines = deliveries
					.slice(-15)
					.reverse()
					.map(
						delivery =>
							`${slackTime(new Date(delivery.createdAt))}  ·  ${delivery.state}${delivery.runner ? `  ·  as <@${delivery.runner}>` : ""}${delivery.error ? `\n_${escape(clip(delivery.error, 200))}_` : ""}`,
					)
			} else {
				const text = await manageJob(client, person, id, {
					operation: "history",
				})
				lines =
					text === "No runs recorded yet."
						? []
						: text.split("\n").reverse()
			}
			return {
				type: "modal",
				title: plain("History"),
				close: plain("Close"),
				blocks: lines.length
					? lines.map(line => row(line))
					: [hint("Nothing has run yet.")],
			}
		})
	})

	control("home_connection_remove", async ({ person, value }) => {
		const [kind, name] = value.split("|") as [string, string]
		if (kind !== "key" && kind !== "mcp") return
		if (kind === "key") await removeKey(config, person, name)
		else
			await runTool(config, person, ["connections", kind, "remove", name])
	})
	control("home_key_share", async ({ person, client, body }) => {
		await popup(client, body.trigger_id, "Share a key", async () =>
			shareKeyView(
				(await readConnections(config, person)).keys.map(
					key => key.name,
				),
				isAdmin(config, person.userId),
			),
		)
	})
	control("home_key_add", async ({ client, body }) => {
		await client.views.open({
			trigger_id: body.trigger_id,
			view: keyView("home_key_save", ""),
		})
	})
	app.view("home_key_save", async ({ ack, body, view, client }) => {
		const person = viewPerson(body)
		if (!isAllowed(person.userId)) return ack()
		const form = readKeyForm(view)
		if ("problem" in form)
			return ack({
				response_action: "errors",
				errors: { [form.field]: form.problem },
			})
		await ack()
		await saved(client, person, async () => {
			await saveKey(config, person, form.name, form.note, form.value)
			return `:lock:  Saved \`${form.name}\`. ${systemName()} can use it from your next message.`
		})
	})

	control("home_memory_add", async ({ client, value, body }) => {
		if (value !== memory.GLOBAL) return
		await client.views.open({
			trigger_id: body.trigger_id,
			view: memoryEntryView(value, ""),
		})
	})
	control("home_memory_entry", async ({ person, client, value, body }) => {
		const [operation, scope = "", id] = value.split("|")
		const find = async () => {
			const entry = (await memory.list(person, scope)).find(
				one => entryId(one) === id,
			)
			if (entry === undefined) throw new Error("That entry is gone.")
			return entry
		}
		if (operation === "forget")
			return void (await memory.remove(person, scope, await find()))
		await popup(client, body.trigger_id, "Edit memory", async () =>
			memoryEntryView(scope, await find()),
		)
	})
	control("home_memory_clear", async ({ person }) => {
		await memory.clear(person)
	})
	app.view("home_memory_save", async ({ ack, body, view, client }) => {
		const person = viewPerson(body)
		if (!isAllowed(person.userId)) return ack()
		await ack()
		const { scope, was } = JSON.parse(view.private_metadata) as {
			scope: string
			was: string
		}
		const entry = view.state.values.entry?.value?.value ?? ""
		await saved(client, person, async () => {
			if (was) await memory.replace(person, scope, was, entry)
			else await memory.add(person, scope, entry)
		})
	})

	control("home_skill_new", async ({ client, body }) => {
		await client.views.open({
			trigger_id: body.trigger_id,
			view: skillEditView(null),
		})
	})
	control("home_skill", async ({ person, client, value, body }) => {
		const [operation, name] = value.split("|") as [string, string]
		if (operation === "share") {
			await client.views.open({
				trigger_id: body.trigger_id,
				view: shareView(name, isAdmin(config, person.userId)),
			})
			return
		}
		if (operation === "remove") {
			await runTool(config, person, ["skills", "remove", name])
			return `:wastebasket:  Removed the *${escape(name)}* skill.`
		}
		const read = () => runTool(config, person, ["skills", "show", name])
		if (operation === "view")
			return popup(client, body.trigger_id, "Skill", async () =>
				skillReadView(name, await read()),
			)
		await popup(client, body.trigger_id, "Edit skill", async () => {
			const [text, skills] = await Promise.all([
				read(),
				readSkills(config, person),
			])
			const { body: steps } = splitSkill(text)
			return skillEditView({
				name,
				description:
					skills.find(skill => skill.name === name)?.description ??
					"",
				body: steps,
			})
		})
	})
	app.view("home_skill_save", async ({ ack, body, view, client }) => {
		const person = viewPerson(body)
		if (!isAllowed(person.userId)) return ack()
		const values = view.state.values
		const editing = view.private_metadata
		const name =
			editing ||
			(values.name?.value?.value ?? "")
				.trim()
				.toLowerCase()
				.replace(/[\s_]+/g, "-")
		if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(name))
			return ack({
				response_action: "errors",
				errors: { name: "Lowercase letters, digits and hyphens only." },
			})
		const steps = submittedSteps(view.blocks, values)
		if (!steps?.trim())
			return ack({
				response_action: "errors",
				errors: {
					body:
						steps === null
							? "Some parts are missing. Reopen the skill and try again."
							: "Enter at least one step.",
				},
			})
		await ack()
		await saved(client, person, async () => {
			const exists = (await readSkills(config, person)).some(
				skill => skill.name === name,
			)
			if (!editing && exists)
				return `:warning:  You already have a skill called *${escape(name)}*. Edit that one instead.`
			const front = editing
				? splitSkill(
						await runTool(config, person, ["skills", "show", name]),
					).front
				: []
			await runTool(
				config,
				person,
				["skills", "save", name],
				skillText(
					name,
					values.description?.value?.value ?? "",
					steps,
					front,
				),
			)
			return `:white_check_mark:  Saved the *${escape(name)}* skill. ${systemName()} uses it from your next message.`
		})
	})
}
