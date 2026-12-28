/** Azure DevOps: `ado` and `code` in the container ask here, so sign-ins never leave the bot. */
import { reply, type ApiCall, type PluginServer } from "../../src/plugins/sdk"
import * as microsoft from "../lib/microsoft"
import * as azureDevOps from "./azure-devops"
import { rules } from "./rules"

async function api(call: ApiCall<microsoft.Settings>): Promise<Response> {
	const { request, action, settings, person } = call
	try {
		if (action === "git")
			return await azureDevOps.gitRequest(
				settings,
				person,
				request,
				call.confirmPush,
			)
		if (action === "status" && request.method === "GET")
			return reply(200, await azureDevOps.status(settings, person))
		if (action === "identity" && request.method === "GET") {
			if (!(await microsoft.accessToken(settings, person, "devops")))
				return reply(409, microsoft.notConnected("devops"))
			const account = await microsoft.account(person)
			return reply(
				200,
				JSON.stringify({ name: account!.name, email: account!.email }),
			)
		}
		if (action === "connect") {
			const response = await microsoft.connectionApi(call, "devops")
			if (response) return response
		}
		if (action === "use" && request.method === "POST") {
			const { organization } = (await request
				.json()
				.catch(() => ({}))) as { organization?: string }
			const used = await azureDevOps.useOrganization(
				settings,
				person,
				organization ?? "",
			)
			if (used === null)
				return reply(409, "Not connected. Run `ado connect`.")
			return used
				? reply(200, `Default organization: ${used}.`)
				: reply(
						404,
						`They aren't in an organization called "${organization}".`,
					)
		}
		if (action === "write" && request.method === "POST") {
			const input = (await request.json().catch(() => null)) as
				(azureDevOps.AdoRequest & { summary?: string }) | null
			if (!input?.path) return reply(400, "Give the API path or URL.")
			const result = await azureDevOps.write(settings, person, input)
			return reply(result.status < 400 ? 200 : result.status, result.text)
		}
		if (action === "request" && request.method === "POST") {
			const input = (await request
				.json()
				.catch(() => null)) as azureDevOps.AdoRequest | null
			if (!input?.path) return reply(400, "Give the API path or URL.")
			const result = await azureDevOps.request(settings, person, input)
			return reply(result.status < 400 ? 200 : result.status, result.text)
		}
		return reply(404, "Use status, connect, use, request or write.")
	} catch (error) {
		return microsoft.failed(error, "Azure DevOps")
	}
}

export default (): PluginServer<microsoft.Settings> => ({
	configure: microsoft.configure,
	api,
	rules: { ado: rules },
	accounts: {
		devops: microsoft.signIn(
			"devops",
			"Work items, repos, pull requests and pipelines",
		),
	},
})
