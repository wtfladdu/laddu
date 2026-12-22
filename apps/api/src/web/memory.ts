/** The web app's Memory page: what's remembered about the person, which they can read and change. */
import { runTool } from "../agent/tools"
import { answering, type Deps, Problem } from "./api"
import type { Person } from "./sessions"

type Memory = { user: string[]; notes: string[] }

const read = async ({ config }: Deps, person: Person) =>
	JSON.parse(await runTool(config, person, ["memory", "json"])) as Memory

/** Its reasons for refusing an entry (too long, looks like an injection) are for people to read. */
async function write({ config }: Deps, person: Person, args: string[]) {
	try {
		await runTool(config, person, ["memory", ...args])
	} catch (error) {
		const said = String((error as { stderr?: unknown }).stderr ?? "")
			.trim()
			.replace(/^error:\s*/, "")
		if (!said) throw error
		throw new Problem(said.slice(0, 300))
	}
}

/** Entries are numbered, and their agent changes them too: `was` makes sure it's still that one. */
async function numbered(
	deps: Deps,
	person: Person,
	input: Record<string, unknown>,
) {
	const store = input.store === "notes" ? "notes" : "user"
	const at = (await read(deps, person))[store].indexOf(
		String(input.was ?? ""),
	)
	if (at < 0) throw new Problem("That changed meanwhile. Check again.", 409)
	return [store, String(at + 1)] as const
}

/** Answers the app's /api/memory requests; null for anything else. */
export const memoryApi = answering("memory", {
	get: { "": read },
	post: {
		async save(deps, person, input) {
			const entry = String(input.entry ?? "").trim()
			if (!entry) throw new Problem("Write something to remember.")
			await write(
				deps,
				person,
				typeof input.was === "string"
					? ["set", ...(await numbered(deps, person, input)), entry]
					: [
							"add",
							input.store === "notes" ? "notes" : "user",
							entry,
						],
			)
		},
		async forget(deps, person, input) {
			await write(deps, person, [
				"forget",
				...(await numbered(deps, person, input)),
			])
		},
		async clear(deps, person) {
			await write(deps, person, ["clear"])
		},
	},
})
