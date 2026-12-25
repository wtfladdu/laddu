import { afterEach, expect, spyOn, test } from "bun:test"
import { loadPlugins, accountStates, turnOn } from "../../src/plugins/registry"
import { paths, writeJsonPrivate } from "../../src/plugins/sdk"

const person = { teamId: "TMSLIB111", userId: "UMSLIB111" }
const before = Bun.env.MICROSOFT_CLIENT_ID
const localDir = `${paths.dataDir}/none`
afterEach(async () => {
	if (before === undefined) delete Bun.env.MICROSOFT_CLIENT_ID
	else Bun.env.MICROSOFT_CLIENT_ID = before
	await loadPlugins({ localDir }, { dir: localDir })
	await Bun.$`rm -f ${paths.dataDir}/microsoft.json ${paths.dataDir}/plugins.json`.quiet()
})

test("a sign-in from before plugins still counts, for each plugin it's approved for", async () => {
	Bun.env.MICROSOFT_CLIENT_ID = "app"
	await writeJsonPrivate(`${paths.dataDir}/microsoft.json`, {
		[`${person.teamId}-${person.userId}`]: {
			refreshToken: "kept",
			tokens: {
				graph: { accessToken: "a", expiresAt: Date.now() + 3_600_000 },
			},
			name: "Ana",
			email: "ana@example.com",
		},
	})
	await loadPlugins({ localDir })
	const entra = spyOn(globalThis, "fetch").mockImplementation((async () =>
		Response.json(
			{ error: "invalid_grant", error_description: "AADSTS65001: no" },
			{ status: 400 },
		)) as unknown as typeof fetch)
	try {
		const rows = async () =>
			(await accountStates(person)).map(
				({ account, connected, note }) => [
					account.name,
					connected,
					note,
				],
			)
		expect(await rows()).toEqual([
			["Azure DevOps", null, "Not approved yet"],
			["Microsoft 365", "Ana", undefined],
		])
		// Each asks only for its own.
		expect(entra).toHaveBeenCalledTimes(1)
		await turnOn(person, "azure-devops", false)
		expect(await rows()).toEqual([["Microsoft 365", "Ana", undefined]])
		expect(entra).toHaveBeenCalledTimes(1)
	} finally {
		entra.mockRestore()
	}
})
