/**
 * The web app's Settings page: the agent and its model, the bot's name and picture for this person,
 * and what they've connected. Connecting ChatGPT, Claude and Antigravity happens on the page; Slack
 * and Microsoft send their link by DM, as from the Home tab.
 */
import { codexAccount, signIn, signOut, useCodexKey } from "../agent/account"
import { AGENTS, isAgent } from "../agent/agents"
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
	claudeSignIn,
	connectedClaude,
	signOutClaude,
	wholeClaudeCode,
} from "../agent/claude"
import {
	checkOpenCodeKey,
	forgetOpenCode,
	OPENCODE_KEY,
	OPENCODE_KEYS_PAGE,
	openCodeAccount,
	signOutOpenCode,
} from "../agent/opencode"
import { runTool } from "../agent/tools"
import {
	appearance,
	cleanName,
	nameProblem,
	pictureUrl,
	picturesWork,
	savePicture,
	setAppearance,
} from "../appearance"
import * as microsoft from "../integrations/microsoft"
import {
	agentFor,
	forAgent,
	effective,
	preferences,
	resetPreferences,
	setPreferences,
	switchAgent,
} from "../preferences"
import { resumeAfterSignIn } from "../slack/continuations"
import { CLAUDE_PLANS, EFFORTS, PLANS } from "../slack/home"
import { saveKey } from "../slack/keys"
import { systemName } from "../slack/system"
import * as slackAccount from "../slack/user-tokens"
import { answering, type Deps, Problem } from "./api"
import type { Person } from "./sessions"

/** `?agent=` is how it would be after switching to that one, so the page can switch at once. */
async function agentSettings(
	{ config }: Deps,
	person: Person,
	query: URLSearchParams,
) {
	const other = query.get("agent")
	const now = await preferences(person)
	const picked = isAgent(other) ? forAgent(config, now, other) : now
	const agent = agentFor(config, picked)
	if (query.get("refresh") === "1") AGENTS[agent].forgetModels(person)
	const models = await AGENTS[agent]
		.listModels(config, person)
		.catch(() => [])
	const chosen = effective(config, agent, picked, models)
	return {
		agent,
		agents: Object.entries(AGENTS).map(([id, { name, plan }]) => ({
			id,
			name,
			plan,
		})),
		models: models.map(({ id, name }) => ({ id, name })),
		model: chosen.model,
		about: chosen.option?.description ?? "",
		efforts: (chosen.option?.efforts ?? []).map(({ id }) => ({
			id,
			name: EFFORTS[id] ?? id,
		})),
		effort: chosen.effort,
		canBeFast: !!chosen.option?.fast,
		fast: chosen.fast,
		attribution: chosen.attribution,
		changed: Object.keys(picked).length > 0,
	}
}

async function lookSettings(_: Deps, person: Person) {
	const { name, picture } = await appearance(person)
	return {
		bot: systemName(),
		name: name ?? "",
		picture: (picture && pictureUrl(picture)) || null,
		canUpload: picturesWork(),
	}
}

type Connection = {
	id: string
	name: string
	about: string
	connected: string | null
	/** Why it can't be used, or that this can't be told now. */
	problem?: string
	/** From a teammate's shared key: there's nothing of theirs to disconnect. */
	shared?: boolean
	/** How: a code to enter there, a code or a key to paste here, or a link by DM. */
	how: "code" | "paste" | "key" | "dm"
	key: boolean
}

async function connections(
	{ config }: Deps,
	person: Person,
): Promise<{ connections: Connection[] }> {
	// Undefined when it can't be told: it may well be connected, so don't say it isn't.
	const unknown = (error: unknown) => {
		console.warn("[web] couldn't check an account", error)
		return undefined
	}
	const [codex, claude, agy, opencode, slack, account] = await Promise.all([
		codexAccount(config, person).catch(unknown),
		claudeAccount(config, person).catch(unknown),
		agyAccount(config, person).catch(unknown),
		openCodeAccount(config, person).catch(unknown),
		config.slackSignIn ? slackAccount.connection(person) : null,
		config.microsoft ? microsoft.account(person) : null,
	])
	const line = (...parts: (string | null | undefined)[]) =>
		parts.filter(Boolean).join(" · ") || "Connected"
	const status = <T>(
		account: T | null | undefined,
		how: (found: T) => string,
	) =>
		account === undefined
			? { connected: null, problem: "Couldn’t check this right now" }
			: { connected: account && how(account) }
	const found: Connection[] = [
		{
			id: "codex",
			name: "ChatGPT",
			about: "Runs Codex on your own plan",
			...status(codex, ({ email, plan }) =>
				line(email, plan === "apiKey" ? "API key" : PLANS[plan]),
			),
			how: "code",
			key: true,
		},
		{
			id: "claude",
			name: "Claude",
			about: "Runs Claude Code on your own plan",
			...status(claude, ({ email, method, plan }) =>
				line(
					email,
					method === "key"
						? "API key"
						: (CLAUDE_PLANS[plan ?? ""] ?? "Claude plan"),
				),
			),
			how: "paste",
			key: true,
		},
		{
			id: "agy",
			name: "Antigravity",
			about: "Runs on your Google account",
			...status(agy, ({ email, method, shared }) =>
				line(
					email,
					method === "plan"
						? "Google account"
						: shared
							? "API key shared with you"
							: "API key",
				),
			),
			...(agy?.shared ? { shared: true } : {}),
			...(agy?.rejected
				? { problem: "Google didn’t accept the API key" }
				: {}),
			how: "paste",
			key: true,
		},
	]
	found.push({
		id: "opencode",
		name: "OpenCode",
		about: "Your OpenCode Go plan or credits",
		...status(opencode, ({ method }) =>
			method === "plan" ? "Go plan" : "Pay per use",
		),
		how: "key",
		key: false,
	})
	if (config.slackSignIn)
		found.push({
			id: "slack",
			name: "Slack",
			about: "Searches Slack and sends messages as you",
			connected: slack && "Connected",
			how: "dm",
			key: false,
		})
	if (config.microsoft) {
		const { ready, missing } = account
			? await microsoft.reach(config.microsoft, person)
			: { ready: [], missing: [] }
		found.push({
			id: "graph",
			name: "Microsoft",
			about: "Microsoft 365 and Azure DevOps",
			connected: ready.length
				? line(
						account?.name || account?.email,
						ready.map(one => microsoft.NAMES[one]).join(" and "),
					)
				: null,
			how: "dm",
			key: false,
		})
		if (ready.length)
			for (const { resource } of missing)
				found.push({
					id: resource,
					name: microsoft.NAMES[resource],
					about: "Not approved yet",
					connected: null,
					how: "dm",
					key: false,
				})
	}
	return { connections: found }
}

async function tools({ config }: Deps, person: Person) {
	const { mcp, accounts } = JSON.parse(
		await runTool(config, person, ["connections", "json"]),
	) as {
		mcp: { name: string; target: string; note: string }[]
		accounts: { name: string; detail: string }[]
	}
	return { mcp, accounts }
}

const secret = (input: Record<string, unknown>) => {
	const value = typeof input.value === "string" ? input.value.trim() : ""
	if (!value || /\s/.test(value)) throw new Problem("Paste the key.")
	return value
}

/** Answers the app's /api/settings requests; null for anything else. */
export const settingsApi = answering("settings", {
	// Apart, as each takes its own time: a slow sign-in check mustn't hold up the model picker.
	get: { agent: agentSettings, look: lookSettings, connections, tools },
	post: {
		async agent({ config }, person, input) {
			if (input.reset === true) return resetPreferences(person)
			if (input.agent !== undefined) {
				if (!isAgent(input.agent)) throw new Problem("No such agent.")
				return switchAgent(config, person, input.agent)
			}
			await setPreferences(person, {
				...(typeof input.model === "string"
					? { model: input.model }
					: {}),
				...(typeof input.effort === "string"
					? { effort: input.effort }
					: {}),
				...(typeof input.fast === "boolean"
					? { fast: input.fast }
					: {}),
				...(typeof input.attribution === "boolean"
					? { attribution: input.attribution }
					: {}),
			})
		},
		async look({ client }, person, input) {
			if (input.reset === true)
				return setAppearance(person, {
					name: undefined,
					picture: undefined,
				})
			const name = cleanName(String(input.name ?? ""))
			const problem = name && (await nameProblem(client, name))
			if (problem) throw new Problem(problem)
			let picture: string | undefined
			if (typeof input.picture === "string") {
				const saved = await savePicture(
					Uint8Array.fromBase64(input.picture),
				)
				if ("problem" in saved) throw new Problem(saved.problem)
				picture = saved.picture
			}
			await setAppearance(person, {
				name: name || undefined,
				...(picture ? { picture } : {}),
			})
		},
		async connect({ config, client }, person, input) {
			switch (input.id) {
				case "codex": {
					const { promise, resolve } = Promise.withResolvers<{
						link: string
						code: string
					}>()
					await signIn(
						config,
						client,
						person,
						null,
						() => {},
						resolve,
					)
					return promise
				}
				case "claude":
					return { link: (await claudeSignIn(config, person)).link }
				case "agy":
					return { link: (await agySignIn(config, person)).link }
				case "opencode":
					return { link: OPENCODE_KEYS_PAGE }
				case "slack":
					if (config.slackSignIn)
						await slackAccount.connect(
							config.slackSignIn,
							client,
							person,
							null,
						)
					return
				case "graph":
				case "devops":
					if (config.microsoft)
						await microsoft.connect(
							config.microsoft,
							client,
							person,
							input.id,
							null,
						)
					return
			}
			throw new Problem("No such connection.", 404)
		},
		/** The code Claude's or Google's page showed them. It works once, right or wrong. */
		async paste({ config }, person, input) {
			const code = typeof input.code === "string" ? input.code.trim() : ""
			if (!code || /\s/.test(code)) throw new Problem("Paste the code.")
			const claude = input.id === "claude"
			if (claude && !wholeClaudeCode(code))
				throw new Problem(
					"That’s only part of the code. Copy all of it, including the # and what follows.",
				)
			const signingIn = await (claude ? claudeSignIn : agySignIn)(
				config,
				person,
			)
			const done =
				(await signingIn.paste(code).catch(() => false)) &&
				// Signed in, even if who as can't be read just now.
				(await (claude ? claudeAccount : agyAccount)(
					config,
					person,
				).catch(() => true))
			if (!done)
				throw new Problem(
					"That code didn’t work. Close this and start again for a new one.",
				)
			resumeAfterSignIn(person, claude ? "claude" : "agy")
		},
		async key({ config }, person, input) {
			const value = secret(input)
			if (input.id === "codex") {
				await useCodexKey(config, person, value)
				resumeAfterSignIn(person, "codex")
			} else if (input.id === "claude") {
				await saveKey(
					config,
					person,
					CLAUDE_KEY,
					"Your Anthropic API key, for Claude Code",
					value,
				)
				await connectedClaude(person)
				resumeAfterSignIn(person, "claude")
			} else if (input.id === "agy") {
				const problem = await geminiKeyProblem(value)
				if (problem) throw new Problem(problem)
				await saveKey(
					config,
					person,
					AGY_KEY,
					"Your Gemini API key, for Antigravity",
					value,
				)
				await connectedAgy(config, person)
				resumeAfterSignIn(person, "agy")
			} else if (input.id === "opencode") {
				const account = await checkOpenCodeKey(value).catch(() => {
					throw new Problem(
						"Couldn’t reach OpenCode to check the key. Try again.",
					)
				})
				if (!account)
					throw new Problem(
						"OpenCode didn’t accept that key. Copy it again.",
					)
				await saveKey(
					config,
					person,
					OPENCODE_KEY,
					"Your OpenCode plan or credits",
					value,
					"opencode.ai",
				)
				forgetOpenCode(person)
			} else throw new Problem("No such connection.", 404)
		},
		async disconnect({ config, client }, person, input) {
			switch (input.id) {
				case "codex":
					return signOut(config, person)
				case "claude":
					return signOutClaude(config, person)
				case "agy":
					return signOutAgy(config, person)
				case "opencode":
					return signOutOpenCode(config, person)
				case "slack":
					return void (await slackAccount.disconnect(client, person))
				case "graph":
					return void (await microsoft.disconnect(person))
			}
			throw new Problem("No such connection.", 404)
		},
		async "remove-tool"({ config }, person, input) {
			await runTool(config, person, [
				"connections",
				"mcp",
				"remove",
				String(input.name ?? ""),
			])
		},
	},
})
