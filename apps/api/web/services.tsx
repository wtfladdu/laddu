/** Which service a key is for, worked out from its name, so people see "GitHub" and not GITHUB_TOKEN. */
import { iconAt, Loaded, pictureAt } from "./logo"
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

/** The picture they gave it, else the service's own logo, which the bot finds (src/web/icons.ts), or its first letter. */
export function ServiceLogo({
	name,
	site = "",
	picture,
}: {
	name: string
	site?: string
	picture?: string
}) {
	const label = service(name)
	return (
		<Loaded src={picture ? pictureAt(picture) : iconAt(name, site)}>
			<Mark tone={toneOf(label)}>{label.charAt(0)}</Mark>
		</Loaded>
	)
}
