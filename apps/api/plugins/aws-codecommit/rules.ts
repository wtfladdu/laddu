/** What CodeCommit requests change. Pushes ask on their own, with the branches they'd move. */
import type { ActionRules } from "../../src/plugins/sdk"
import { fetches, pushes } from "../lib/git-http"

export const rules: ActionRules = {
	outsideAction(request) {
		if (request.action === "pr") return "opened a CodeCommit pull request"
		return pushes(request) ? "pushed to CodeCommit" : null
	},
	onlyReads: request =>
		request.action === "repository" ||
		request.action === "check" ||
		fetches(request),
}
