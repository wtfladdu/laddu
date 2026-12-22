import { afterEach, beforeEach, expect, spyOn, test } from "bun:test"
import type { App } from "@slack/bolt"
import * as tools from "../agent/tools"
import { type BotConfig, paths } from "../config"
import { resetShares, shares } from "../shares"
import { keyMask } from "../slack/key-mask"
import { registerShares, resetMembers } from "../slack/shares"
import { keysApi } from "./keys"
import { skillsApi } from "./skills"

const teamId = "TKEYS1111"
const owner = { teamId, userId: "UOWNER222" }
const friend = { teamId, userId: "UFRIEND22" }
const stranger = { teamId, userId: "USTRANGE2" }
const config = {
	allowedUsers: "*",
	adminUserIds: new Set(),
} as unknown as BotConfig
const told: { channel: string; text: string; blocks: unknown }[] = []
const client = {
	chat: {
		postMessage: async (message: (typeof told)[number]) => {
			told.push(message)
			return { ts: "1", channel: "D1" }
		},
		update: async () => {},
	},
	users: {
		list: async () => ({
			members: [owner, friend, stranger].map(({ userId }) => ({
				id: userId,
				team_id: teamId,
				real_name: userId,
			})),
		}),
		info: async ({ user }: { user: string }) => ({
			user: { id: user, team_id: teamId, name: user.toLowerCase() },
		}),
	},
} as unknown as App["client"]
const first = "first-value-1234567890"
const second = "second-value-0987654321"
const NAME = "SERVICE_TOKEN"

let own: Record<string, Record<string, string>>
let dir: string
let logged: string[]
const originalDir = paths.dataDir
const spies: { mockRestore: () => void }[] = []
beforeEach(async () => {
	dir = (await Bun.$`mktemp -d`.text()).trim()
	paths.dataDir = dir
	await resetShares(true)
	resetMembers()
	told.length = 0
	logged = []
	own = { [owner.userId]: { [NAME]: first } }
	for (const level of ["log", "warn", "error"] as const)
		spies.push(
			spyOn(console, level).mockImplementation(
				(...args) => void logged.push(args.map(String).join(" ")),
			),
		)
	spies.push(
		spyOn(tools, "runTool").mockImplementation(
			async (_config, person, [, operation, action, name], stdin) => {
				const mine = (own[person.userId] ??= {})
				const names = Object.keys(mine)
				if (operation === "json")
					return JSON.stringify({
						keys: names.map(name => ({ name, note: "" })),
					})
				if (action === "values")
					return JSON.stringify(
						names.map(name => ({ name, value: mine[name] })),
					)
				if (action === "save") mine[name!] = stdin!
				else if (action === "remove") delete mine[name!]
				else if (!mine[name!]) throw new Error("no key")
				return mine[name!] ?? ""
			},
		),
	)
	registerShares(
		{
			client,
			action: () => {},
			view: () => {},
			event: () => {},
		} as unknown as App,
		{ config, isAllowed: () => true },
		() => {},
	)
})
afterEach(async () => {
	for (const spy of spies.splice(0)) spy.mockRestore()
	await resetShares()
	paths.dataDir = originalDir
	await Bun.$`rm -rf ${dir}`.quiet()
})

async function call(
	person: typeof owner,
	path: string,
	body?: object,
): Promise<{ status: number; body: any }> {
	const request = new Request(
		`http://laddu${path}`,
		body && { method: "POST", body: JSON.stringify(body) },
	)
	const answer =
		(await keysApi(request, path, person, {
			config,
			client,
			isAllowed: () => true,
		})) ??
		(await skillsApi(request, path, person, {
			config,
			client,
			isAllowed: () => true,
		}))
	return { status: answer!.status, body: await answer!.json() }
}
async function share() {
	const draft = await call(owner, "/api/skills/share", {
		kind: "key",
		name: NAME,
		to: `<@${friend.userId}>`,
		note: "For the service",
	})
	expect(draft.status).toBe(200)
	await call(owner, "/api/skills/confirm", { id: draft.body.id })
	return (await shares()).items[0]!.id
}
const reveal = (person: typeof owner, which: object) =>
	call(person, "/api/keys/reveal", which)

test("a shared key is in the other person's vault at once, and nobody else's", async () => {
	const id = await share()
	expect((await call(friend, "/api/keys")).body.shared).toMatchObject([
		{ id, name: NAME, note: "For the service", removed: false },
	])
	expect((await reveal(friend, { id })).body).toEqual({ value: first })
	expect((await call(stranger, "/api/keys")).body.shared).toEqual([])
	expect((await reveal(stranger, { id })).status).toBe(404)
	// By name is only ever their own.
	expect((await reveal(friend, { name: NAME })).status).toBe(404)
	// Told once, without the value.
	expect(told.map(message => message.channel)).toEqual([friend.userId])
	expect(JSON.stringify(told)).not.toContain(first)
})

test("replacing the key replaces it for everyone it's shared with", async () => {
	const id = await share()
	// Adding one of the same name isn't a way to lose the old one.
	const save = { name: NAME, value: second, note: "" }
	expect((await call(owner, "/api/keys/save", save)).status).toBe(400)
	expect((await reveal(friend, { id })).body.value).toBe(first)
	await call(owner, "/api/keys/save", { ...save, replace: true })
	expect((await reveal(friend, { id })).body.value).toBe(second)
	expect((await shares()).items).toMatchObject([{ id, version: 2 }])
	// Saving the same value again tells nobody anything.
	const before = told.length
	await call(owner, "/api/keys/save", { ...save, replace: true })
	expect(told).toHaveLength(before)
})

test("a removed key can't be read or used until it's added back; stopping takes it from everyone", async () => {
	const id = await share()
	await call(friend, "/api/keys/choose", { id, add: false })
	expect((await reveal(friend, { id })).status).toBe(404)
	expect((await keyMask(config, friend))(first)).toBe(first)
	await call(friend, "/api/keys/choose", { id, add: true })
	expect((await reveal(friend, { id })).body.value).toBe(first)
	// What it's shared as is hidden in their replies too.
	expect((await keyMask(config, friend))(`is ${first}`)).toBe(
		`is [${NAME} hidden]`,
	)
	await call(friend, "/api/skills/stop", { id })
	expect((await reveal(friend, { id })).status).toBe(200)
	await call(owner, "/api/skills/stop", { id })
	expect((await reveal(friend, { id })).status).toBe(404)
})

test("values never reach the store or the logs, even when saving fails", async () => {
	await share()
	spies.push(
		spyOn(tools, "runTool").mockRejectedValue(new Error("command failed")),
	)
	const failed = await call(owner, "/api/keys/save", {
		name: "OTHER",
		value: second,
	})
	expect(failed.status).toBe(502)
	expect(JSON.stringify(failed.body)).not.toContain(second)
	const store = await Bun.file(`${dir}/shares.json`).text()
	for (const value of [first, second]) {
		expect(store).not.toContain(value)
		expect(logged.join("\n")).not.toContain(value)
	}
})

test("names the computer itself uses are refused", async () => {
	for (const name of ["PATH", "LD_PRELOAD", "lower", "A-B"])
		expect(
			(await call(owner, "/api/keys/save", { name, value: "x" })).status,
		).toBe(400)
})

test("who a key reaches shows before saying what it's for, but sharing it needs that", async () => {
	const to = `<@${friend.userId}>`
	const draft = (more: object) =>
		call(owner, "/api/skills/share", {
			kind: "key",
			name: NAME,
			to,
			...more,
		})
	const look = await draft({ look: true, note: "" })
	expect(look.status).toBe(200)
	expect(look.body.people).toHaveLength(1)
	// Looking leaves nothing that could be shared.
	const confirmed = await call(owner, "/api/skills/confirm", {
		id: look.body.id,
	})
	expect(confirmed.status).toBe(409)
	expect((await shares()).items).toEqual([])

	const without = await draft({ note: " " })
	expect(without.status).toBeGreaterThanOrEqual(400)
	expect(without.body.error).not.toContain("--")
})
