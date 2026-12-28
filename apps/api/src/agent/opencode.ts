import { childEnv } from "./turn"
import { CONTAINER_CONVERSATIONS } from "./containers"
import { folderOf } from "./turn"
/**
 * OpenCode (https://opencode.ai) as laddu's agent: its free models with no sign-in, or everything
 * the person's own OpenCode account covers. It runs as an ACP agent inside the person's container
 * (launch.ts, acp.ts), with the same persona, commands, skills and computer as
 * Codex.
 *
 * An account is one key (`OPENCODE_API_KEY` in `connections`, which launch.py puts in OpenCode's
 * environment): it works for their Go plan (`opencode-go/…` models) and for paying per use
 * (`opencode/…`). OpenCode offers no sign-in that works from another computer's browser.
 *
 * Free models may log what they're sent; laddu is experimental, so that's accepted for now.
 */
import type { ContentBlock, McpServer } from "@agentclientprotocol/sdk"
import type { Attribution } from "../attribution"
import type { BotConfig } from "../config"
import { AccountCache } from "./account-cache"
import { runAcpTurn } from "./acp"
import {
	CONTAINER_TOOLS_DIR,
	CONTAINER_WORKDIR,
	ensureContainer,
	inConversation,
	runtimeImage,
	stopRun,
} from "./containers"
import { NotSignedInError, OpenCodeLimitError } from "./errors"
import { execIn } from "./exec"
import { startAgent } from "./launch"
import { ModelCache } from "./model-cache"
import {
	CONTAINER_PROVIDERS_DIR,
	currentProvidersConfig,
	ensureAgentReady,
	providerCacheDir,
} from "./providers"
import { stepTracker } from "./steps"
import { runTool } from "./tools"
import {
	asked,
	collectOutbox,
	memoryGiven,
	newTurnId,
	outboxNote,
	prepareTurn,
	saveAttachments,
	turnEnv,
	turnPrompt,
	type ModelOption,
	type TurnFile,
	type TurnOptions,
	type TurnResult,
	type TurnUser,
} from "./turn"

/** OpenCode's own config for laddu's runs; the container is the boundary, so everything is allowed. */
const CONFIG = JSON.stringify({
	$schema: "https://opencode.ai/config.json",
	permission: { "*": "allow" },
	share: "disabled",
	autoupdate: false,
	// Its undo history: a git snapshot of the workspace after every step, which nobody uses here.
	snapshot: false,
})

/** The key of the person's OpenCode account, as `connections` keeps it. */
export const OPENCODE_KEY = "OPENCODE_API_KEY"
/** Where people make that key. */
export const OPENCODE_KEYS_PAGE = "https://opencode.ai/auth"
/** Says whether a key is real, and whether a Go plan covers it. */
const USAGE = "https://opencode.ai/inference/go/v1/usage"

/** "plan": their Go plan covers it. "key": they pay per use. */
export type OpenCodeAccount = { method: "plan" | "key" }

/** Checks a key with OpenCode; null when it's refused. Throws when that can't be told now. */
export async function checkOpenCodeKey(
	value: string,
): Promise<OpenCodeAccount | null> {
	const response = await fetch(USAGE, {
		headers: { authorization: `Bearer ${value}` },
		redirect: "error",
		signal: AbortSignal.timeout(15_000),
	})
	await response.body?.cancel()
	if (response.ok) return { method: "plan" }
	if (response.status === 401) return null
	if (response.status === 403) return { method: "key" }
	throw new Error(`OpenCode answered ${response.status}`)
}

const accounts = new AccountCache<OpenCodeAccount>()

/** Forgets what's cached about their OpenCode account (after its key changes). */
export const forgetOpenCode = (user: TurnUser) => accounts.forget(user)

/** How their OpenCode account is paid for, or null without one; cached (AccountCache). */
export function openCodeAccount(
	config: BotConfig,
	user: TurnUser,
): Promise<OpenCodeAccount | null> {
	return accounts.get(user, async () => {
		const { keys } = JSON.parse(
			await runTool(config, user, ["connections", "json"]),
		) as { keys: { name: string }[] }
		if (!keys.some(key => key.name === OPENCODE_KEY)) return null
		return checkOpenCodeKey(
			await runTool(config, user, [
				"connections",
				"key",
				"export",
				OPENCODE_KEY,
			]),
		)
	})
}

export async function signOutOpenCode(
	config: BotConfig,
	user: TurnUser,
): Promise<void> {
	await runTool(config, user, ["connections", "key", "remove", OPENCODE_KEY])
	forgetOpenCode(user)
}

type Offer = "free" | "plan" | "paid"
type Listed = ModelOption & { offer: Offer }
const catalog = new ModelCache<Listed[]>()

/** Forgets the cached OpenCode model catalog (e.g. on manual refresh). */
export function forgetOpenCodeModels(_user: TurnUser) {
	catalog.forget()
}

const contextSize = (tokens: number) =>
	tokens >= 1_000_000
		? `${Number((tokens / 1_000_000).toFixed(1))}M`
		: `${Math.round(tokens / 1000)}k`

/** What `opencode models --verbose` prints: each model's "provider/id" line, then its JSON. */
export function parseOpenCodeModels(listing: string): Listed[] {
	return listing
		.split(/^opencode(?:-go)?\/\S+$/m)
		.slice(1)
		.map(block => JSON.parse(block) as OpenCodeModel)
		.filter(model => model.status !== "deprecated")
		.map(model => {
			const offer: Offer =
				model.providerID === "opencode-go"
					? "plan"
					: model.cost?.input === 0 && model.cost?.output === 0
						? "free"
						: "paid"
			const variants = Object.keys(model.variants ?? {})
			return {
				offer,
				id: `${model.providerID}/${model.id}`,
				name: model.name,
				description: [
					{
						free: "Free",
						plan: "On your Go plan",
						paid: "Pay per use",
					}[offer],
					model.limit?.context &&
						`${contextSize(model.limit.context)} context`,
					model.capabilities?.input?.image && "sees images",
				]
					.filter(Boolean)
					.join(" · "),
				// Its reasoning variants (low … max); OpenCode offers them once the model is picked.
				efforts: variants.map(id => ({ id, description: "" })),
				defaultEffort:
					["medium", "high"].find(id => variants.includes(id)) ??
					variants[0] ??
					"",
				fast: false,
				images: model.capabilities?.input?.image === true,
			}
		})
}

/**
 * Every model OpenCode has, from the OpenCode in the runtime image, cached for a few hours. Empty
 * if they can't be read. It lists the ones that need an account once there is a key, whatever the
 * key is, so nobody's own is used.
 */
function allModels(): Promise<Listed[]> {
	return catalog
		.get("all", async () => {
			const [image, installed] = await Promise.all([
				runtimeImage(),
				ensureAgentReady("opencode"),
			])
			const providerCfg = currentProvidersConfig()
			const args = [
				"run",
				"--rm",
				"--env",
				"OPENCODE_DISABLE_AUTOUPDATE=1",
				"--env",
				`${OPENCODE_KEY}=listing`,
				...(providerCfg && installed
					? [
							"--volume",
							`${providerCacheDir(providerCfg.cacheDir)}:${CONTAINER_PROVIDERS_DIR}:ro`,
							"--entrypoint",
							installed.binary,
						]
					: ["--entrypoint", "opencode"]),
				image,
				"models",
				"--verbose",
			]
			return parseOpenCodeModels(
				await Bun.$`docker ${args}`.quiet().text(),
			)
		})
		.catch(error => {
			console.warn("[opencode] couldn't list models:", error)
			return []
		})
}

/** Slack's menus take 100 choices. */
const MAX_MODELS = 100

/** What this account can use: a plan's models, or all the paid ones, and the free ones after them. */
export function modelsFor(
	models: Listed[],
	account: OpenCodeAccount | null,
): ModelOption[] {
	const mine =
		account &&
		models.filter(
			model =>
				model.offer === (account.method === "plan" ? "plan" : "paid"),
		)
	// Some are on both; one entry each.
	const names = new Set(mine?.map(model => model.name))
	const free = models.filter(
		model => model.offer === "free" && !names.has(model.name),
	)
	return [
		...(mine ?? []).slice(0, Math.max(0, MAX_MODELS - free.length)),
		...free,
	]
		.slice(0, MAX_MODELS)
		.map(({ offer: _, ...model }) => model)
}

/** The models this person can pick. */
export async function listOpenCodeModels(
	config: BotConfig,
	user: TurnUser,
): Promise<ModelOption[]> {
	const [models, account] = await Promise.all([
		allModels(),
		openCodeAccount(config, user).catch(() => null),
	])
	return modelsFor(models, account)
}

type OpenCodeModel = {
	id: string
	providerID: string
	name: string
	status?: string
	cost?: { input?: number; output?: number }
	limit?: { context?: number }
	capabilities?: { input?: { image?: boolean } }
	variants?: Record<string, unknown>
}

const IMAGE_TYPES: Record<string, string> = {
	png: "image/png",
	jpg: "image/jpeg",
	jpeg: "image/jpeg",
	gif: "image/gif",
	webp: "image/webp",
}

/**
 * New lines of a conversation's OpenCode log. `docker exec` passes on neither signals nor its own end,
 * so killing it here left `tail` running in the container for good. What does get through is its
 * input closing, however this end goes, a killed bot included: the shell waits for that, then ends
 * `tail`.
 */
function followLog(container: string, scope: string) {
	const log = `${CONTAINER_CONVERSATIONS}/${scope}/data/opencode/log/opencode.log`
	const child = Bun.spawn(
		[
			"docker",
			"exec",
			"-i",
			...inConversation(container, scope),
			"sh",
			"-c",
			'tail -n0 -F "$1" 2>/dev/null & read -r _; kill $!',
			"sh",
			log,
		],
		{
			env: childEnv({}),
			stdin: "pipe",
			stdout: "pipe",
			stderr: "ignore",
		},
	)
	return {
		stdout: child.stdout,
		/** Ends it on both sides; not waited for, as the answer is ready. */
		stop: () => {
			child.stdin.end()
			const late = setTimeout(() => child.kill(), 5000)
			void child.exited.finally(() => clearTimeout(late))
		},
	}
}

export async function runOpenCodeTurn(
	options: TurnOptions,
): Promise<TurnResult> {
	options.signal?.throwIfAborted()
	const { config, user } = options
	const track = stepTracker(
		step => options.onStep?.(step),
		todos => options.onTodos?.(todos),
	)
	const turnId = newTurnId()
	const [container, models] = await Promise.all([
		ensureContainer(config, user.teamId, user.userId),
		allModels(),
		ensureAgentReady("opencode"),
	])
	options.signal?.throwIfAborted()
	const preparing = prepareTurn(container, turnId, options)
	const seesImages =
		models.find(model => model.id === config.model)?.images ?? false

	// Images go in as data when the model takes them; every file is also saved in the workspace.
	const attach = async (files: TurnFile[]) => {
		const { saveFile } = await preparing
		const { note, images } = await saveAttachments(
			files,
			saveFile,
			seesImages,
		)
		return {
			note,
			images: images.flatMap(({ file }): ContentBlock[] => {
				const mimeType =
					IMAGE_TYPES[
						file.fileName.split(".").pop()?.toLowerCase() ?? ""
					]
				return mimeType
					? [
							{
								type: "image",
								mimeType,
								data: file.data.toBase64(),
							},
						]
					: []
			}),
		}
	}
	const text = (value: string): ContentBlock => ({
		type: "text",
		text: value,
	})
	const prompt = async () => {
		const [{ outbox, memory }, { input, files = [] }] = await Promise.all([
			preparing,
			asked(options),
		])

		const { note, images } = await attach(files)
		return [
			text(
				turnPrompt({
					threadId: options.threadId,
					memory,
					input,
					files: note,
					outbox,
				}),
			),
			...images,
		]
	}

	const mcpServers: McpServer[] = config.desktop
		? [
				{
					name: "desktop",
					command: `${CONTAINER_TOOLS_DIR}/desktop`,
					args: ["mcp"],
					env: [],
				},
			]
		: []
	// OpenCode retries a provider's usage limit in silence for as long as it lasts (ACP doesn't say
	// so); its log does, so the turn ends with that instead of hanging.
	const limited = new AbortController()
	let limit: string | null = null
	const watch = followLog(container, folderOf(options))
	void (async () => {
		const lines = watch.stdout.pipeThrough(new TextDecoderStream())
		for await (const chunk of lines)
			for (const line of chunk.split("\n")) {
				const found = line.match(
					/level=ERROR .*error\.error="([^"]*(?:usage limit|insufficient)[^"]*)"/i,
				)
				if (found && !limit) {
					limit = found[1]!.replace(/^AI_APICallError:\s*/, "")
					limited.abort()
				}
			}
	})().catch(() => {})
	const signal = options.signal
		? AbortSignal.any([options.signal, limited.signal])
		: limited.signal
	const buildAttribution = (resolved: {
		model?: string
		modelName?: string
		effort?: string
	}): Attribution => {
		const modelId = resolved.model || config.model || undefined
		const known = modelId
			? models.find(entry => entry.id === modelId)
			: undefined
		return {
			agent: "opencode",
			model: modelId,
			modelName: known?.name || resolved.modelName,
			effort: resolved.effort || config.reasoningEffort || undefined,
		}
	}
	const result = await runAcpTurn(
		{
			start: () =>
				startAgent(container, "opencode", ["acp"], {
					OPENCODE_CONFIG_CONTENT: CONFIG,
					...turnEnv(
						turnId,
						user,
						options.slack,
						options.review,
						options.audience,
					),
				}),
			cwd: (await preparing).cwd,
			mcpServers,
			model: config.model,
			effort: config.reasoningEffort,
			stop: () => stopRun(container, turnId),
		},
		{
			sessionId: options.threadId,
			onThread: options.onThread,
			prompt,
			signal,
			onItem: track,
			onText: options.onText,
			onModel: resolved =>
				options.onAttribution?.(buildAttribution(resolved)),
			onSteerable: steer =>
				options.onSteerable?.(
					steer &&
						(async (more, files = []) => {
							const { note, images } = await attach(files)
							return steer([
								text([more, note].filter(Boolean).join("\n\n")),
								...images,
							])
						}),
				),
		},
	)
		.catch(error => {
			if (limit)
				throw /free usage limit/i.test(limit)
					? new Error(limit)
					: new OpenCodeLimitError(limit)
			if (/invalid credential|missing api key/i.test(String(error)))
				throw new NotSignedInError("opencode")
			throw error
		})
		.finally(() => watch.stop())
	const { listOutbox, memory } = await preparing
	memoryGiven(result.sessionId, memory)
	const { files, skipped } = await collectOutbox(await listOutbox())
	return {
		threadId: result.sessionId,
		text:
			result.text ||
			(files.length ? "" : "_(OpenCode finished without a reply.)_"),
		files,
		skipped,
		attribution: buildAttribution(result),
	}
}
