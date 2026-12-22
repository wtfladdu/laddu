/** Which service a key is for, worked out from its name, so people see "GitHub" and not GITHUB_TOKEN. */
import anthropic from "./logos/anthropic.svg"
import apollo from "./logos/apollo.svg"
import clay from "./logos/clay.png"
import cloudflare from "./logos/cloudflare.svg"
import figma from "./logos/figma.svg"
import firecrawl from "./logos/firecrawl.svg"
import github from "./logos/github.svg"
import linear from "./logos/linear.svg"
import lusha from "./logos/lusha.png"
import notion from "./logos/notion.svg"
import openai from "./logos/openai.svg"
import posthog from "./logos/posthog.svg"
import resend from "./logos/resend.svg"
import sentry from "./logos/sentry.svg"
import slack from "./logos/slack.svg"
import solidtime from "./logos/solidtime.png"
import stripe from "./logos/stripe.svg"
import supabase from "./logos/supabase.svg"
import treg from "./logos/treg.svg"
import vercel from "./logos/vercel.svg"

const KNOWN: Record<string, { name: string; logo: string; light?: boolean }> = {
	ANTHROPIC: { name: "Anthropic", logo: anthropic },
	APOLLO: { name: "Apollo", logo: apollo, light: true },
	CLAY: { name: "Clay", logo: clay },
	CLOUDFLARE: { name: "Cloudflare", logo: cloudflare },
	FIGMA: { name: "Figma", logo: figma },
	FIRECRAWL: { name: "Firecrawl", logo: firecrawl },
	GITHUB: { name: "GitHub", logo: github },
	GH: { name: "GitHub", logo: github },
	LINEAR: { name: "Linear", logo: linear },
	LUSHA: { name: "Lusha", logo: lusha },
	NOTION: { name: "Notion", logo: notion },
	OPENAI: { name: "OpenAI", logo: openai },
	POSTHOG: { name: "PostHog", logo: posthog },
	RESEND: { name: "Resend", logo: resend },
	SENTRY: { name: "Sentry", logo: sentry, light: true },
	SLACK: { name: "Slack", logo: slack },
	SOLIDTIME: { name: "Solidtime", logo: solidtime },
	STRIPE: { name: "Stripe", logo: stripe },
	SUPABASE: { name: "Supabase", logo: supabase },
	TREG: { name: "Treg", logo: treg },
	VERCEL: { name: "Vercel", logo: vercel },
}

const ENDING =
	/_(API|ACCESS|SECRET|PRIVATE|AUTH|BOT|USER|PERSONAL|KEY|TOKEN|PAT|ID)$/

export function service(key: string): {
	name: string
	logo?: string
	light?: boolean
} {
	let rest = key
	while (ENDING.test(rest)) rest = rest.replace(ENDING, "")
	const known = KNOWN[rest] ?? KNOWN[rest.split("_")[0]!]
	// Two keys for one service stay apart: GITHUB_WORK_TOKEN is "GitHub Work".
	const words = rest.split("_").filter(Boolean)
	const titled = (list: string[]) =>
		list.map(word => word.charAt(0) + word.slice(1).toLowerCase()).join(" ")
	if (!known) return { name: titled(words) || key }
	const more = KNOWN[rest] ? "" : titled(words.slice(1))
	return { ...known, name: more ? `${known.name} ${more}` : known.name }
}

export function ServiceTile({ name }: { name: string }) {
	const { name: label, logo, light } = service(name)
	return (
		<span
			aria-hidden
			className={`grid size-10 shrink-0 place-items-center overflow-hidden rounded-lg border ${light ? "bg-white" : "bg-secondary"}`}
		>
			{logo ? (
				<img
					src={logo}
					alt=""
					className="size-6 rounded-[5px] object-contain"
				/>
			) : (
				<span className="text-muted-foreground text-[15px] font-semibold">
					{label.charAt(0)}
				</span>
			)}
		</span>
	)
}
