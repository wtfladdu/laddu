import { expect, test } from "bun:test"
import {
	changesFor,
	configurablePlugins,
	isSetUp,
	problemWith,
} from "./plugins"

test("the menu lists the bot's own plugins that have something to set", async () => {
	const plugins = await configurablePlugins()
	expect(plugins.map(plugin => plugin.name)).toEqual([
		"AWS CodeCommit",
		"Azure DevOps",
		"Microsoft 365",
	])
	const microsoft = plugins[2]!
	expect(isSetUp(microsoft, {})).toBe(false)
	// The name from before Microsoft 365 was added still counts.
	expect(isSetUp(microsoft, { AZURE_DEVOPS_CLIENT_ID: "app" })).toBe(true)
	const [clientId] = microsoft.settings!
	expect(problemWith(clientId!, "not an id!")).toContain("Overview page")
	expect(problemWith(clientId!, "1111-2222")).toBeUndefined()
	expect(problemWith(clientId!, "")).toBeUndefined()

	// Defaults aren't written down, and the older names make way.
	expect(
		changesFor(microsoft, {
			MICROSOFT_CLIENT_ID: " app ",
			MICROSOFT_TENANT: "organizations",
		}),
	).toEqual({
		MICROSOFT_CLIENT_ID: "app",
		AZURE_DEVOPS_CLIENT_ID: null,
		MICROSOFT_TENANT: null,
		AZURE_DEVOPS_TENANT: null,
		MICROSOFT_GRAPH_SCOPES: null,
	})
})
