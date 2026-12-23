/** Logos people pick for their keys, skills and automations: the pictures, and changing one. */
import { type LogoOf, logoPicture, saveLogoPicture, setLogo } from "../logos"
import { validSkillName } from "../agent/shared"
import { answering, type Deps, Problem } from "./api"
import { mayEditAutomation } from "./automations"
import { siteHost } from "./icons"
import type { Person } from "./sessions"

type Input = Record<string, unknown>

/** The website they typed, as its host. Undefined when they didn't say, so what's there stays. */
export function siteOf(input: Input): string | undefined {
	if (typeof input.site !== "string") return undefined
	const typed = input.site.trim()
	const site = typed && siteHost(typed)
	if (site === null)
		throw new Problem("Give the website as something like linear.app.")
	return site
}

/** The picture they uploaded, kept. Undefined: not said; null: they took it away. */
export async function pictureOf(
	input: Input,
): Promise<string | null | undefined> {
	if (input.picture === null) return null
	if (typeof input.picture !== "string") return undefined
	const picture = await saveLogoPicture(input.picture)
	if (!picture)
		throw new Problem("Couldn’t use that picture. Try another one.")
	return picture
}

async function logoOf(
	deps: Deps,
	person: Person,
	input: Input,
): Promise<LogoOf> {
	const id = String(input.id ?? "")
	if (input.kind === "skill" && validSkillName(id))
		return { kind: "skill", person, name: id }
	if (input.kind === "automation") {
		if (!(await mayEditAutomation(deps, person, id)))
			throw new Problem("Only people who can edit it can do that.", 403)
		return { kind: "automation", teamId: person.teamId, id }
	}
	throw new Problem("Something was missing.")
}

/** Answers the app's /api/logos requests; null for anything else. A key's is saved with the key. */
export const logosApi = answering("logos", {
	get: {
		picture: (_, __, query) => logoPicture(query.get("name") ?? ""),
	},
	post: {
		async save(deps, person, input) {
			const of = await logoOf(deps, person, input)
			const site = siteOf(input)
			await setLogo(of, { site, picture: await pictureOf(input) })
		},
	},
})
