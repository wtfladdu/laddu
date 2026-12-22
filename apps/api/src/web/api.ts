/** What the web app's /api handlers share. */
import type { App } from "@slack/bolt"
import type { BotConfig } from "../config"
import { object } from "../slack/api"
import type { SlackAutomations } from "../slack/automations"
import { people } from "../slack/messaging"
import { ShareError } from "../slack/shares"
import type { Person } from "./sessions"

export type Deps = {
	config: BotConfig
	client: App["client"]
	/** Off when the bot has none. */
	automations?: SlackAutomations
	isAllowed: (userId: string) => boolean
}

export const strings = (value: unknown): string[] =>
	Array.isArray(value)
		? value.filter(entry => typeof entry === "string")
		: typeof value === "string"
			? [value]
			: []

/** Something the person can fix or should know; anything else is logged and kept vague. */
export class Problem extends Error {
	constructor(
		message: string,
		readonly status = 400,
	) {
		super(message)
	}
}

export const json = (value: unknown, status = 200) =>
	Response.json(value, { status, headers: { "cache-control": "no-store" } })

/** A failure as the page shows it. */
export function failed(request: Request, path: string, error: unknown) {
	if (error instanceof Problem)
		return json({ error: error.message }, error.status)
	if (error instanceof ShareError) return json({ error: error.message }, 400)
	// Not the error itself: a failed command's can carry its input.
	console.warn(
		`[web] ${request.method} ${path} failed:`,
		error instanceof Error ? error.message.slice(0, 200) : "unknown error",
	)
	return json({ error: "That didn’t work. Try again." }, 502)
}

/** People's names by ID. */
export async function namesOf({ client }: Deps, person: Person) {
	const known = new Map(
		(await people(client, person.teamId)).map(({ id, name, realName }) => [
			id,
			realName || name,
		]),
	)
	return (id: string) => known.get(id) ?? "Someone who left"
}

/** One page's requests: `/api/<page>` and `/api/<page>/<what>`. What a handler returns is sent back. */
export const answering =
	(
		page: string,
		handlers: {
			get: Record<
				string,
				(
					deps: Deps,
					person: Person,
					query: URLSearchParams,
				) => Promise<unknown>
			>
			post: Record<
				string,
				(
					deps: Deps,
					person: Person,
					input: Record<string, unknown>,
				) => Promise<unknown>
			>
		},
	) =>
	async (
		request: Request,
		path: string,
		person: Person,
		deps: Deps,
	): Promise<Response | null> => {
		if (path !== `/api/${page}` && !path.startsWith(`/api/${page}/`))
			return null
		const what = path.slice(`/api/${page}/`.length)
		try {
			if (request.method === "GET" && Object.hasOwn(handlers.get, what)) {
				const found = await handlers.get[what]!(
					deps,
					person,
					new URL(request.url).searchParams,
				)
				return found instanceof Response ? found : json(found)
			}
			if (
				request.method !== "POST" ||
				!Object.hasOwn(handlers.post, what)
			)
				return null
			const input = await request.json().catch(() => null)
			if (!object(input)) throw new Problem("Something was missing.")
			return json(
				(await handlers.post[what]!(deps, person, input)) ?? {
					done: true,
				},
			)
		} catch (error) {
			return failed(request, path, error)
		}
	}
