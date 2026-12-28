/** The web app's Memory page: Global and each channel's memory, which the person can read and change. */
import { adoptLegacy } from "../agent/legacy-memory"
import * as memory from "../memory"
import { answering, type Deps, Problem } from "./api"
import type { Person } from "./sessions"

const read = async ({ config }: Deps, person: Person) => {
	await adoptLegacy(config, person)
	return memory.overview(person)
}

/** Its reasons for refusing an entry (too long, looks like an injection) are for people to read. */
async function change(run: () => Promise<unknown>) {
	try {
		await run()
	} catch (error) {
		if (error instanceof memory.MemoryProblem)
			throw new Problem(error.message, error.status)
		throw error
	}
}

/** Global, or a conversation they've had with laddu. */
async function scopeIn(
	deps: Deps,
	person: Person,
	input: Record<string, unknown>,
) {
	const { channels } = await read(deps, person)
	const scope = [memory.GLOBAL, ...channels.map(({ id }) => id)].find(
		id => id === input.scope,
	)
	if (!scope) throw new Problem("That channel isn’t there any more.", 404)
	return scope
}

/** Answers the app's /api/memory requests; null for anything else. */
export const memoryApi = answering("memory", {
	get: { "": read },
	post: {
		async save(deps, person, input) {
			const scope = await scopeIn(deps, person, input)
			const entry = String(input.entry ?? "")
			await change(() =>
				typeof input.was === "string"
					? memory.replace(person, scope, input.was, entry)
					: memory.add(person, scope, entry),
			)
		},
		async forget(deps, person, input) {
			const scope = await scopeIn(deps, person, input)
			await change(() =>
				memory.remove(person, scope, String(input.was ?? "")),
			)
		},
		async global(deps, person, input) {
			const scope = await scopeIn(deps, person, input)
			if (scope === memory.GLOBAL)
				throw new Problem("That’s global already.")
			await change(() =>
				memory.makeGlobal(person, scope, String(input.was ?? "")),
			)
		},
		async clear(deps, person) {
			await read(deps, person)
			await memory.clear(person)
		},
	},
})
