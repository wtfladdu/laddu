/** Which service a key is for, worked out from its name, so people see "GitHub" and not GITHUB_TOKEN. */
import { KeyRoundIcon, Loader2Icon } from "lucide-react"
import { useEffect, useState } from "react"
import { Mark, toneOf } from "./parts"

/** Names that aren't just their first letter made big. */
const SPELLED: Record<string, string> = {
	AWS: "AWS",
	CLICKUP: "ClickUp",
	DEEPSEEK: "DeepSeek",
	ELEVENLABS: "ElevenLabs",
	GCP: "GCP",
	GH: "GitHub",
	GITHUB: "GitHub",
	GITLAB: "GitLab",
	HUBSPOT: "HubSpot",
	LINKEDIN: "LinkedIn",
	NPM: "npm",
	OPENAI: "OpenAI",
	OPENCODE: "OpenCode",
	OPENROUTER: "OpenRouter",
	PAYPAL: "PayPal",
	POSTHOG: "PostHog",
	SENDGRID: "SendGrid",
	YOUTUBE: "YouTube",
}

const ENDING =
	/_(API|ACCESS|SECRET|PRIVATE|AUTH|BOT|USER|PERSONAL|KEY|TOKEN|PAT|ID)$/

/** GITHUB_WORK_TOKEN is "GitHub Work", so two keys for one service stay apart. */
export function service(key: string): string {
	let rest = key
	while (ENDING.test(rest)) rest = rest.replace(ENDING, "")
	return (
		rest
			.split("_")
			.filter(Boolean)
			.map(
				word =>
					SPELLED[word] ??
					word.charAt(0) + word.slice(1).toLowerCase(),
			)
			.join(" ") || key
	)
}

/** The service's own logo, which the bot finds (src/web/icons.ts), or its first letter. */
export function ServiceLogo({
	name,
	site = "",
}: {
	name: string
	site?: string
}) {
	const src = `/api/keys/icon?${new URLSearchParams({ name, site })}`
	/** Which address has loaded: until then, and if there's no logo, the letter stands in. */
	const [loaded, setLoaded] = useState<string | null>(null)
	const [missing, setMissing] = useState<string | null>(null)
	const label = service(name)
	const shown = loaded === src
	return (
		<span className="relative size-9 shrink-0">
			{!shown && <Mark tone={toneOf(label)}>{label.charAt(0)}</Mark>}
			{missing !== src && (
				<img
					key={src}
					src={src}
					alt=""
					onLoad={() => setLoaded(src)}
					onError={() => setMissing(src)}
					className={`absolute inset-0 size-9 rounded-lg object-contain ${shown ? "" : "opacity-0"}`}
				/>
			)}
		</span>
	)
}

/** Long enough to finish a word, short enough to feel live. */
const TYPING_MS = 400

/**
 * The logo a key will have, as they type its name and website: a key until there is one, and a
 * spinner while it's looked for. Its place never moves.
 */
export function LogoPreview({ name, site }: { name: string; site: string }) {
	const typed = site.trim()
	const src =
		name || typed
			? `/api/keys/icon?${new URLSearchParams({ name, site: typed })}`
			: ""
	const [settled, setSettled] = useState(src)
	const [found, setFound] = useState<{ src: string; ok: boolean } | null>(
		null,
	)
	useEffect(() => {
		// Nothing to wait for once it's empty.
		const timer = setTimeout(() => setSettled(src), src ? TYPING_MS : 0)
		return () => clearTimeout(timer)
	}, [src])
	const done = !src || found?.src === src
	const shown = !!src && done && !!found?.ok
	return (
		<span
			role="status"
			aria-label={done ? undefined : "Finding its logo"}
			className="bg-input/30 text-muted-foreground relative grid size-10 shrink-0 place-items-center overflow-hidden rounded-lg border"
		>
			{done ? (
				!shown && <KeyRoundIcon aria-hidden className="size-[18px]" />
			) : (
				<Loader2Icon aria-hidden className="size-4 animate-spin" />
			)}
			{settled && settled === src && (
				<img
					key={src}
					src={src}
					alt=""
					onLoad={() => setFound({ src, ok: true })}
					onError={() => setFound({ src, ok: false })}
					className={`absolute inset-0 size-full object-contain p-1 ${shown ? "" : "opacity-0"}`}
				/>
			)}
		</span>
	)
}
