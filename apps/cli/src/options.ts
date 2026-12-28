/**
 * Answers given up front, from the setup page (laddu.wtf/setup) or by hand, so setup doesn't ask:
 * `laddu setup --bot-name Laddu --computer no --for everyone --url https://bot.example.com`.
 * And what suits this machine, for the ones it does ask.
 */
export type Given = {
	botName?: string
	computer?: boolean
	access?: "me" | "all"
	url?: string
	providers?: string[]
}

export const KNOWN_PROVIDERS = ["codex", "claude", "agy", "opencode"] as const

/** Flags of `setup` that take a value. */
export const SETUP_FLAGS = [
	"bot-name",
	"computer",
	"for",
	"url",
	"providers",
] as const

export function parseProvidersValue(value: string): string[] {
	const cleaned = value.trim().toLowerCase()
	if (cleaned === "all") return [...KNOWN_PROVIDERS]
	const list = [
		...new Set(
			cleaned
				.split(",")
				.map(item => item.trim())
				.filter(Boolean),
		),
	]
	if (
		!list.length ||
		!list.every(item =>
			(KNOWN_PROVIDERS as readonly string[]).includes(item),
		)
	)
		throw new Error(
			`--providers must be "all" or a comma-separated list of: ${KNOWN_PROVIDERS.join(", ")}.`,
		)
	return list
}

export const nameProblem = (value: string) =>
	value.length <= 35 && /\S/.test(value) ? undefined : "Up to 35 characters."

export const urlProblem = (value: string) =>
	!value || /^https?:\/\/[^\s/]+(\/[^\s]*)?$/.test(value)
		? undefined
		: "An address like https://laddu.example.com"

export function readGiven(flags: Map<string, string | true>): Given {
	const text = (name: (typeof SETUP_FLAGS)[number]) => {
		const value = flags.get(name)
		if (value === undefined) return undefined
		if (value === true || !value.trim())
			throw new Error(`--${name} needs a value.`)
		return value.trim()
	}
	const given: Given = {}
	const botName = text("bot-name")
	if (botName !== undefined) {
		const problem = nameProblem(botName)
		if (problem) throw new Error(`--bot-name: ${problem}`)
		given.botName = botName
	}
	const computer = text("computer")
	if (computer !== undefined) {
		if (computer !== "yes" && computer !== "no")
			throw new Error("--computer is yes or no.")
		given.computer = computer === "yes"
	}
	const access = text("for")
	if (access !== undefined) {
		if (access !== "me" && access !== "everyone")
			throw new Error("--for is me or everyone.")
		given.access = access === "me" ? "me" : "all"
	}
	const url = text("url")
	if (url !== undefined) {
		const problem = urlProblem(url)
		if (problem) throw new Error(`--url: ${problem}`)
		given.url = url.replace(/\/$/, "")
	}
	const providers = text("providers")
	if (providers !== undefined)
		given.providers = parseProvidersValue(providers)
	return given
}

/** This machine's memory in GB. */
export async function memoryGb(): Promise<number> {
	const kb = (await Bun.file("/proc/meminfo").text()).match(
		/^MemTotal:\s+(\d+)/m,
	)?.[1]
	return kb ? Number(kb) / 1024 ** 2 : 0
}

/** Below this, giving everyone a computer (a desktop and a browser each) isn't sensible. */
export const COMPUTER_GB = 7

/**
 * Limits for a machine this size: how many requests run at once, and the most memory one person's
 * container may use. Nothing on a big one. A machine sold as 4 GB shows a bit less, so it's rounded.
 */
export function limitsFor(
	gb: number,
	computer: boolean,
): { turns: string | null; memory: string | null } {
	const size = Math.round(gb)
	if (!size || size >= 16) return { turns: null, memory: null }
	// Room for the system and the bot, then about 1 GB for each at work, or 2 with a browser.
	return {
		turns: String(Math.max(1, Math.floor((size - 1) / (computer ? 2 : 1)))),
		// On 1 GB, the system, Docker and the bot leave about 600 MB. A higher limit lets one big task
		// use up the whole server, not just its own container.
		memory:
			size <= 1
				? "600m"
				: size < COMPUTER_GB && !computer
					? "1200m"
					: null,
	}
}
