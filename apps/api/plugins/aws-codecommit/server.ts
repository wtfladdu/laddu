/** AWS CodeCommit: `code` in the container asks here; AWS profiles stay on the bot's machine. */
import { reply, type ApiCall, type PluginServer } from "../../src/plugins/sdk"
import * as codecommit from "./codecommit"
import { rules } from "./rules"

async function api(call: ApiCall<codecommit.Settings>): Promise<Response> {
	const { request, action, settings, person, client } = call
	try {
		if (action === "git")
			return await codecommit.gitRequest(
				settings,
				person,
				request,
				call.confirmPush,
			)
		if (request.method !== "POST") return reply(405, "Use POST.")
		const input = (await request.json()) as codecommit.PullRequest
		if (action === "repository") {
			const repo = await codecommit.repository(settings, person, input)
			const { user } = await client.users.info({ user: person.userId })
			return reply(
				200,
				JSON.stringify({
					...repo,
					identity: {
						name: user?.real_name || user?.name,
						email: user?.profile?.email,
					},
				}),
			)
		}
		if (action === "check") {
			await codecommit.check(settings, person, input)
			return reply(200, "Ready to push this task branch.")
		}
		if (action === "pr")
			return reply(
				200,
				JSON.stringify(
					await codecommit.pullRequest(settings, person, input),
				),
			)
		return reply(404, "Use repository, check or pr.")
	} catch (error) {
		console.warn("[CodeCommit]", error)
		return reply(
			502,
			`CodeCommit request failed: ${error instanceof Error ? error.message : error}`,
		)
	}
}

export default (): PluginServer<codecommit.Settings> => ({
	configure: codecommit.configure,
	api,
	rules: { codecommit: rules },
	accounts: {
		codecommit: {
			name: "AWS CodeCommit",
			about: "Set up by whoever runs the bot",
			status: async ({ person, settings }) => {
				const profile = settings.profiles[person.userId]
				return profile
					? { connected: `Profile ${profile}` }
					: {
							connected: null,
							note: "No AWS profile assigned to you",
						}
			},
		},
	},
})
