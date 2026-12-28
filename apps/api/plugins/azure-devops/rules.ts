/** Which Azure DevOps requests wait for the person's OK, in plain words, and which only read. */
import { escape, record, text, type ActionRules } from "../../src/plugins/sdk"
import { fetches, pushes } from "../lib/git-http"

// Azure Repos also accepts pushes and branch updates through its JSON API.
function changesRefs(body: Record<string, unknown> | null) {
	const path = text(body?.path).split(/[?#]/)[0]!
	try {
		return /\/(pushes|refs)(?:\/|$)/i.test(decodeURIComponent(path))
	} catch {
		return true
	}
}

export const rules: ActionRules = {
	readsBody: ["write"],
	needsOk({ action, body }) {
		if (action !== "write") return null
		const method = (text(body?.method) || "PATCH").toUpperCase()
		const summary = text(body?.summary) || `${method} ${text(body?.path)}`
		const change = body?.body as Record<string, unknown> | undefined
		if (changesRefs(body)) {
			const target = text(body?.path).split(/[?#]/)[0]!
			const refs = Array.isArray(change) ? change : change?.refUpdates
			const names = Array.isArray(refs)
				? refs.map(ref => text(record(ref).name)).filter(Boolean)
				: []
			return {
				label: "change branches in Azure Repos",
				detail:
					"Change branches or tags in Azure Repos as you?\n" +
					escape(target) +
					(names.length ? "\n" + escape(names.join(", ")) : ""),
			}
		}
		if (method === "DELETE")
			return {
				label: `delete in Azure DevOps (${summary})`,
				detail: `Delete in Azure DevOps as you: ${escape(summary)}`,
			}
		if (
			text(change?.status).toLowerCase() === "completed" ||
			change?.autoCompleteSetBy
		)
			return {
				label: `complete (merge) a pull request (${summary})`,
				detail: `Complete (merge) a pull request in Azure DevOps as you: ${escape(summary)}`,
			}
		return null
	},
	targetsOf({ action, body }) {
		if (action !== "write" || changesRefs(body)) return null
		const number = /\/(?:workitems|pullrequests)\/(\d+)(?:$|[/?])/i.exec(
			text(body?.path),
		)?.[1]
		return number ? [{ kind: "item", number }] : null
	},
	outsideAction(request) {
		const { action, body } = request
		if (action === "write")
			return `changed Azure DevOps: ${text(body?.summary) || `${text(body?.method) || "PATCH"} ${text(body?.path)}`}`
		return pushes(request) ? "pushed to Azure Repos" : null
	},
	// `ado request` refuses anything but reads; writes go through `ado write`.
	onlyReads: request => request.action === "request" || fetches(request),
}
