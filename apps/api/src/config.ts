import type { ModelReasoningEffort } from "@openai/codex-sdk"
import type { AgentId } from "./agent/agents"
import { emailSettings } from "./email/settings"

/** apps/api/, as a directory URL; relative paths in env vars resolve against it. */
const appRoot = new URL("../", import.meta.url)
const fromAppRoot = (path: string) =>
	Bun.fileURLToPath(
		new URL(path.endsWith("/") ? path : `${path}/`, appRoot),
	).replace(/\/$/, "")

function required(name: string): string {
	const value = Bun.env[name]?.trim()
	if (!value)
		throw new Error(`Missing required env var ${name} (see .env.example)`)
	return value
}

function optional(name: string, fallback: string): string {
	return Bun.env[name]?.trim() || fallback
}

function whole(name: string, fallback: number): number {
	const value = Number(optional(name, String(fallback)))
	if (!Number.isInteger(value) || value < 0)
		throw new Error(`${name} must be a whole number, 0 or more.`)
	return value
}

/** An amount of memory as Docker takes it, or empty. */
function memory(name: string): string {
	const value = optional(name, "").toLowerCase()
	if (value && !/^[1-9]\d*[mg]$/.test(value))
		throw new Error(`${name} must be like "1200m" or "2g".`)
	return value
}

/** "*" for everyone in the workspace, else comma-separated Slack user IDs. */
function users(value: string): "*" | Set<string> {
	return value === "*"
		? "*"
		: new Set(
				value
					.split(",")
					.map(id => id.trim())
					.filter(Boolean),
			)
}

function agentId(value: string): AgentId {
	if (
		value === "codex" ||
		value === "claude" ||
		value === "agy" ||
		value === "opencode"
	)
		return value
	throw new Error(
		`LADDU_AGENT must be "codex", "claude", "agy" or "opencode", not "${value}"`,
	)
}

/** Comma-separated provider IDs, "all", or empty (auto: default agent + existing users' picks). */
export function parseProviders(value: string): AgentId[] | null {
	const trimmed = value.trim()
	if (!trimmed) return null
	if (trimmed.toLowerCase() === "all")
		return ["codex", "claude", "agy", "opencode"]
	const list: AgentId[] = []
	for (const part of trimmed.split(",")) {
		const id = part.trim().toLowerCase()
		if (!id) continue
		if (
			id !== "codex" &&
			id !== "claude" &&
			id !== "agy" &&
			id !== "opencode"
		)
			throw new Error(
				`LADDU_PROVIDERS entries must be "codex", "claude", "agy", "opencode" or "all", not "${part.trim()}"`,
			)
		if (!list.includes(id)) list.push(id)
	}
	return list.length ? list : null
}

/** "prefix=url,…": whose clicks and forms go to another service, and the secret that signs them. */
export function interactionForwarding(value: string, secret: string) {
	if (!value) return null
	const routes = value.split(",").map(pair => {
		const [, prefix, url] =
			pair.trim().match(/^([\w.:-]+)=(https?:\/\/\S+)$/) ?? []
		if (!prefix || !url)
			throw new Error(
				"INTERACTION_FORWARDS must map an action ID prefix to an http(s) URL.",
			)
		return { prefix, url }
	})
	if (!secret)
		throw new Error(
			"INTERACTION_FORWARDS needs INTERACTION_FORWARD_SECRET, so the service can tell the clicks are real.",
		)
	return { routes, secret }
}

export type ArtifactSettings = {
	/** The address the gateway serves published pages at. */
	publicUrl: string
	/** That address's host when it's only for them, so nothing else is served there. */
	ownHost: string | null
	/** How long they stay up unless asked otherwise; 0: until they're removed. */
	days: number
	/** Where their files go instead of this machine. */
	s3: {
		bucket: string
		accessKeyId: string
		secretAccessKey: string
		endpoint?: string
		region?: string
		/** The bucket's own public address: links go straight there, not through the gateway. */
		publicUrl?: string
	} | null
}

/** ARTIFACTS_*: where published pages are kept and what their links look like; null when off. */
export function artifactSettings(
	env: Record<string, string | undefined>,
	dashboardUrl: string,
): ArtifactSettings | null {
	const read = (name: string) => env[name]?.trim() || undefined
	if ((read("ARTIFACTS") ?? "true") !== "true") return null
	const address = (name: string) => {
		const value = read(name)
		if (!value) return undefined
		if (!/^https?:\/\//.test(value) || !URL.canParse(value))
			throw new Error(`${name} must be an http(s) address.`)
		return value.replace(/\/+$/, "")
	}
	const own = address("ARTIFACTS_PUBLIC_URL")
	if (own && new URL(own).pathname !== "/")
		throw new Error("ARTIFACTS_PUBLIC_URL can't have a path.")
	const days = Number(read("ARTIFACTS_EXPIRE_DAYS") ?? "90")
	if (!Number.isInteger(days) || days < 0 || days > 3650)
		throw new Error(
			"ARTIFACTS_EXPIRE_DAYS must be a whole number of days, up to 3650; 0 keeps pages until they're removed.",
		)
	const bucket = read("ARTIFACTS_S3_BUCKET")
	const accessKeyId = read("ARTIFACTS_S3_ACCESS_KEY_ID")
	const secretAccessKey = read("ARTIFACTS_S3_SECRET_ACCESS_KEY")
	const s3Url = address("ARTIFACTS_S3_PUBLIC_URL")
	if (bucket && !(accessKeyId && secretAccessKey))
		throw new Error(
			"ARTIFACTS_S3_BUCKET needs ARTIFACTS_S3_ACCESS_KEY_ID and ARTIFACTS_S3_SECRET_ACCESS_KEY.",
		)
	// A bucket can't send the headers that keep a page away from laddu's cookies; its address has to.
	if (s3Url && new URL(s3Url).hostname === new URL(dashboardUrl).hostname)
		throw new Error(
			"ARTIFACTS_S3_PUBLIC_URL must be on another host than DESKTOP_PUBLIC_URL, or published pages could act as whoever opens them.",
		)
	return {
		publicUrl: own ?? dashboardUrl,
		ownHost:
			own && new URL(own).host !== new URL(dashboardUrl).host
				? new URL(own).host
				: null,
		days,
		s3:
			bucket && accessKeyId && secretAccessKey
				? {
						bucket,
						accessKeyId,
						secretAccessKey,
						endpoint: address("ARTIFACTS_S3_ENDPOINT"),
						region: read("ARTIFACTS_S3_REGION"),
						publicUrl: s3Url,
					}
				: null,
	}
}

const dataDir = fromAppRoot(optional("DATA_DIR", ".data"))

/** Settings needed by every entrypoint. */
export const paths = {
	dataDir,
	sessions: `${dataDir}/sessions.json`,
}

/**
 * Set by `laddu setup` (the instance's name). Labels this bot's containers and volumes, so
 * several bots on one machine, even in one workspace, never touch each other's. Unset: the
 * names from before instances.
 */
export const instance = optional("LADDU_INSTANCE", "")

/** Settings only the bot process needs. Read lazily, so importing this needs no Slack tokens. */
export function loadBotConfig() {
	const workdir = fromAppRoot(optional("CODEX_WORKDIR", "agent-home"))
	const ownerUserId = required("OWNER_SLACK_USER_ID")
	const allowed = optional("ALLOWED_SLACK_USERS", ownerUserId)
	/** Where the desktop viewer gateway listens; keep it local and put a tunnel or proxy in front. */
	const desktopViewer = (() => {
		const host = optional("DESKTOP_VIEWER_HOST", "127.0.0.1")
		const port = Number(optional("DESKTOP_VIEWER_PORT", "6900"))
		/** The address people open (a tunnel or HTTPS domain on a server). */
		const publicUrl = optional(
			"DESKTOP_PUBLIC_URL",
			`http://localhost:${port}`,
		).replace(/\/$/, "")
		/**
		 * A second address for the people in `tailnetUsers`: `tailscale serve` on this machine, in
		 * front of the gateway's `tailnetPort` (local, its own port so the tunnel can't reach it).
		 * Their links point there, straight over their tailnet instead of through the tunnel, and
		 * it opens for them without a link: Tailscale tells the gateway who's asking.
		 */
		const tailnetUrl =
			Bun.env.DESKTOP_TAILNET_URL?.trim().replace(/\/$/, "") || undefined
		const tailnetPort = Number(
			optional("DESKTOP_TAILNET_PORT", String(port + 1)),
		)
		/** Slack member ID → their Tailscale login: "U0123=name@github,U0456=…". */
		const tailnetUsers = new Map(
			optional("DESKTOP_TAILNET_USERS", "")
				.split(",")
				.filter(pair => pair.includes("="))
				.map(pair => {
					const [userId, login] = pair
						.split("=")
						.map(part => part.trim())
					return [userId!, login!] as const
				}),
		)
		return { host, port, publicUrl, tailnetUrl, tailnetPort, tailnetUsers }
	})()
	return {
		slackBotToken: required("SLACK_BOT_TOKEN"),
		slackAppToken: required("SLACK_APP_TOKEN"),
		/** Who runs this bot. Only the default for ALLOWED_SLACK_USERS; it gets no special treatment. */
		ownerUserId,
		/**
		 * Who may share skills and keys with Everyone: the owner plus ADMIN_SLACK_USER_IDS
		 * (comma-separated member IDs). Anyone can share with a person or a channel they're in.
		 */
		adminUserIds: new Set([
			ownerUserId,
			...optional("ADMIN_SLACK_USER_IDS", "")
				.split(",")
				.map(id => id.trim())
				.filter(Boolean),
		]),
		/** Who can use the bot: "*" for everyone in the workspace, else comma-separated user IDs. */
		allowedUsers: users(allowed),
		/** The agent people get until they pick one on the Home tab: "codex", "claude", "agy" or "opencode". */
		agent: agentId(optional("LADDU_AGENT", "codex")),
		/**
		 * Agent providers preinstalled at startup (LADDU_PROVIDERS: comma-separated IDs or "all").
		 * Null means auto: preinstall the default agent plus any providers existing users already chose.
		 */
		providers: parseProviders(optional("LADDU_PROVIDERS", "")),
		/** Shared host cache for downloaded agent providers and on-demand specialist tool bundles. */
		cacheDir: Bun.env.LADDU_CACHE_DIR?.trim()
			? fromAppRoot(Bun.env.LADDU_CACHE_DIR.trim())
			: `${dataDir}/cache`,
		/** Refuse runtime downloads for images, providers and tool bundles (for offline deployments). */
		offline: optional("LADDU_OFFLINE", "false") === "true",
		/**
		 * The model a turn runs on. From CODEX_MODEL here (empty: Codex's default for their plan);
		 * configFor() (preferences.ts) swaps in the person's pick, or CLAUDE_MODEL / AGY_MODEL /
		 * OPENCODE_MODEL on those agents.
		 */
		model: optional("CODEX_MODEL", ""),
		/** Empty: Claude Code's own default. */
		claudeModel: optional("CLAUDE_MODEL", ""),
		/** Empty: Antigravity's own default. */
		agyModel: optional("AGY_MODEL", ""),
		opencodeModel: optional("OPENCODE_MODEL", "opencode/big-pickle"),
		/** How hard it thinks; configFor() swaps in the person's pick, or the agent's own default below. */
		reasoningEffort: optional(
			"CODEX_REASONING_EFFORT",
			"medium",
		) as ModelReasoningEffort,
		/** Empty: the model's own default. */
		claudeEffort: optional("CLAUDE_REASONING_EFFORT", ""),
		agyEffort: optional("AGY_REASONING_EFFORT", ""),
		opencodeEffort: optional("OPENCODE_REASONING_EFFORT", ""),
		/** Fast mode (Codex's service_tier "fast"): quicker answers that use more of their plan's limits. */
		fast: optional("CODEX_FAST", "false") === "true",
		/**
		 * Every container gets internet only, without access to
		 * this machine's services, its local network or other people's containers.
		 */
		isolateNetwork: optional("ISOLATE_NETWORK", "true") === "true",
		/**
		 * A person's turns can only open files of the conversation they're in (runtime/confine). Needs
		 * Landlock in the kernel; the bot doesn't start without it. Off: separate folders only.
		 */
		isolateConversations:
			optional("ISOLATE_CONVERSATIONS", "true") === "true",
		/**
		 * Slack users whose containers run without Docker CPU, memory or PID caps ("*" for everyone,
		 * or comma-separated member IDs). Default: none (every container is capped).
		 */
		unlimitedContainerUsers: users(
			optional("UNLIMITED_CONTAINER_USERS", ""),
		),
		/**
		 * How many turns run at once, for a small machine; the rest wait in line. 0: no limit. Each
		 * needs roughly 0.5–1 GB while it works, more with the desktop.
		 */
		maxTurns: whole("MAX_TURNS", 0),
		/** The most memory one person's container may use, like "1200m". Empty: 3g, or 2g without the desktop. */
		containerMemory: memory("CONTAINER_MEMORY"),
		/**
		 * Each person's laddu gets a desktop in their container (started when first
		 * used, stopped when idle) that Codex can drive, and that they can watch or take over.
		 */
		desktop: optional("DESKTOP", "true") === "true",
		desktopViewer,
		/** Pages people's agents publish at a link (artifacts.ts); null when off. */
		artifacts: artifactSettings(Bun.env, desktopViewer.publicUrl),
		/** Minutes without actions or viewers before a desktop is stopped (files and logins stay). */
		desktopIdleMinutes: Number(optional("DESKTOP_IDLE_MINUTES", "10")),
		workdir,
		/**
		 * Where the deployment's own AGENTS.local.md and skills.local/ live. Defaults to the persona
		 * folder; `laddu setup` points it at the instance folder, outside the installed package.
		 */
		localDir: Bun.env.CODEX_LOCAL_DIR?.trim()
			? fromAppRoot(Bun.env.CODEX_LOCAL_DIR.trim())
			: workdir,
		contextMessages: Number(optional("CONTEXT_MESSAGES", "20")),
		/** Every this many turns per person, a background Codex run updates their memory; 0 turns it off. */
		memoryReviewEvery: Number(optional("MEMORY_REVIEW_EVERY", "3")),
		/** Most watch and inbox checks one person's laddu runs a day (slack/proactive.ts); 0 turns them off. */
		proactiveDailyRuns: whole("PROACTIVE_DAILY_RUNS", 48),
		/**
		 * Sending Slack DMs as people: the Slack app's client ID and secret (Basic Information), for
		 * each person's own sign-in. Slack sends them back to /slack/oauth on DESKTOP_PUBLIC_URL,
		 * which must be listed as a Redirect URL. Unset: DMs only come from laddu.
		 */
		slackSignIn: (() => {
			const clientId = Bun.env.SLACK_CLIENT_ID?.trim()
			const clientSecret = Bun.env.SLACK_CLIENT_SECRET?.trim()
			if (!clientId || !clientSecret) return null
			return {
				clientId,
				clientSecret,
				redirectUrl: `${desktopViewer.publicUrl}/slack/oauth`,
			}
		})(),
		/** Email as a way to talk to laddu; see src/email. Unset: off. */
		email: emailSettings(Bun.env),
		/** Reacting with this emoji (name without colons) to a message asks laddu to handle it. */
		triggerEmoji: optional("TRIGGER_EMOJI", "robot_face"),
		/** Clicks on messages other services post with this bot's token; see slack/forwarding.ts. */
		interactionForwarding: interactionForwarding(
			optional("INTERACTION_FORWARDS", ""),
			optional("INTERACTION_FORWARD_SECRET", ""),
		),
	}
}

export type BotConfig = ReturnType<typeof loadBotConfig>
