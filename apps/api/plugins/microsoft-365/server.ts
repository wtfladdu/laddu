/** Microsoft 365: `ms` in the container asks here, so people's sign-ins never leave the bot. */
import { reply, type ApiCall, type PluginServer } from "../../src/plugins/sdk"
import * as microsoft from "../lib/microsoft"
import * as graph from "./graph"
import { rules } from "./rules"

async function api(call: ApiCall<microsoft.Settings>): Promise<Response> {
	const { request, action, settings, person } = call
	try {
		if (action === "status" && request.method === "GET")
			return reply(200, await microsoft.status(settings, person, "graph"))
		if (action === "connect") {
			const response = await microsoft.connectionApi(call, "graph")
			if (response) return response
		}
		if (action === "request" && request.method === "POST") {
			const input = (await request
				.json()
				.catch(() => null)) as graph.GraphRequest | null
			if (!input?.path) return reply(400, "Give the Graph path or URL.")
			const result = await graph.request(settings, person, input)
			return reply(result.status < 400 ? 200 : result.status, result.text)
		}
		const path = new URL(request.url).searchParams.get("path")
		if (action === "download" && request.method === "GET" && path)
			return await graph.download(settings, person, path)
		if (action === "upload" && request.method === "PUT" && path) {
			const result = await graph.upload(
				settings,
				person,
				path,
				await request.arrayBuffer(),
				request.headers.get("content-type") ??
					"application/octet-stream",
			)
			return reply(result.status < 400 ? 200 : result.status, result.text)
		}
		return reply(404, "Use status, connect, request, download or upload.")
	} catch (error) {
		return microsoft.failed(error, "Microsoft Graph")
	}
}

export default (): PluginServer<microsoft.Settings> => ({
	configure: microsoft.configure,
	api,
	rules: { ms: rules },
	accounts: {
		graph: microsoft.signIn(
			"graph",
			"Mail, calendar, files, Teams and Planner",
		),
	},
})
