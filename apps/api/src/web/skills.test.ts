import { afterEach, beforeEach, expect, spyOn, test } from "bun:test"
import type { App } from "@slack/bolt"
import type { ExportedFile } from "../agent/shared"
import * as tools from "../agent/tools"
import { paths, type BotConfig } from "../config"
import { resetShares, shares } from "../shares"
import { resetMembers } from "../slack/shares"
import { logosApi } from "./logos"
import { skillsApi } from "./skills"

const teamId = "TWEB11111"
const owner = { teamId, userId: "UOWNER111" }
const friend = { teamId, userId: "UFRIEND11" }
const stranger = { teamId, userId: "USTRANGE1" }
const config = {
	allowedUsers: "*",
	adminUserIds: new Set([owner.userId]),
} as unknown as BotConfig
const members = { CSALES111: [owner.userId, friend.userId] }
const updated: string[] = []
const client = {
	chat: {
		postMessage: async () => ({ ts: "1", channel: "D1" }),
		update: async ({ text }: { text: string }) => void updated.push(text),
	},
	conversations: {
		members: async () => ({ members: members.CSALES111 }),
		info: async () => ({ channel: { id: "CSALES111", name: "sales" } }),
	},
	users: {
		list: async () => ({
			members: [owner, friend, stranger].map(({ userId }) => ({
				id: userId,
				team_id: teamId,
				real_name: `Name of ${userId}`,
			})),
		}),
		info: async ({ user }: { user: string }) => ({
			user: { id: user, team_id: teamId, name: user.toLowerCase() },
		}),
	},
} as unknown as App["client"]

/** Each person's own skills, standing in for their container. */
let own: Record<string, Record<string, ExportedFile[]>>
const skill = (steps: string, extra: ExportedFile[] = []) => [
	{
		path: "SKILL.md",
		data: btoa(
			`---\nname: research\ndescription: "Finds leads"\nmodel: big\n---\n\n${steps}\n`,
		),
	},
	...extra,
]
let dir: string
const originalDir = paths.dataDir
let tool: { mockRestore: () => void }
beforeEach(async () => {
	dir = (await Bun.$`mktemp -d`.text()).trim()
	paths.dataDir = dir
	await resetShares(true)
	resetMembers()
	members.CSALES111 = [owner.userId, friend.userId]
	updated.length = 0
	own = {
		[owner.userId]: { research: skill("Step one.") },
		[friend.userId]: {},
	}
	tool = spyOn(tools, "runTool").mockImplementation(
		async (_config, person, [, operation, name], stdin) => {
			const mine = (own[person.userId] ??= {})
			if (operation === "json")
				return JSON.stringify(
					Object.keys(mine).map(name => ({
						name,
						description: "",
						linked: false,
					})),
				)
			if (operation === "save")
				mine[name!] = [{ path: "SKILL.md", data: btoa(stdin!) }]
			else if (operation === "import")
				mine[name!] = JSON.parse(stdin!).files
			else if (operation === "remove") delete mine[name!]
			else if (!mine[name!]) throw new Error("no skill")
			return operation === "export"
				? JSON.stringify({ files: mine[name!] })
				: atob(mine[name!]?.[0]?.data ?? "")
		},
	)
})
afterEach(async () => {
	tool.mockRestore()
	await resetShares()
	paths.dataDir = originalDir
	await Bun.$`rm -rf ${dir}`.quiet()
})

async function call(
	person: typeof owner,
	path: string,
	body?: object,
): Promise<{ status: number; body: any }> {
	const url = `/api/skills${path}`
	const response = await skillsApi(
		new Request(
			`http://laddu${url}`,
			body && { method: "POST", body: JSON.stringify(body) },
		),
		url.split("?")[0]!,
		person,
		{ config, client, isAllowed: () => true },
	)
	return { status: response!.status, body: await response!.json() }
}
async function saveLogo(person: typeof owner, body: object) {
	const response = await logosApi(
		new Request("http://laddu/api/logos/save", {
			method: "POST",
			body: JSON.stringify(body),
		}),
		"/api/logos/save",
		person,
		{ config, client, isAllowed: () => true },
	)
	return { status: response!.status, body: await response!.json() }
}
/** The owner shares `research`; returns the share's ID. */
async function share(to = "CSALES111") {
	const draft = await call(owner, "/share", { name: "research", to })
	expect(draft.status).toBe(200)
	const done = await call(owner, "/confirm", { id: draft.body.id })
	expect(done.body).toEqual({ done: true })
	return (await shares()).items[0]!.id
}
const readable = (path: string) =>
	Bun.file(
		`${dir}/shares/people/${teamId.toLowerCase()}-${friend.userId.toLowerCase()}/${path}`,
	)
const file = readable
const added = () => file("skills/channel-csales111-uowner111/research/SKILL.md")

test("a skill can use a validated website logo and clear it", async () => {
	expect(
		(
			await saveLogo(owner, {
				kind: "skill",
				id: "research",
				site: "https://linear.app/docs",
			})
		).status,
	).toBe(200)
	expect((await call(owner, "")).body.own[0].logo).toEqual({
		site: "linear.app",
	})
	expect(
		(
			await saveLogo(owner, {
				kind: "skill",
				id: "research",
				site: "not a website",
			})
		).status,
	).toBe(400)
	expect(
		(await saveLogo(owner, { kind: "skill", id: "research", site: "" }))
			.status,
	).toBe(200)
	expect((await call(owner, "")).body.own[0].logo).toEqual({})
})

test("sharing shows exactly who it reaches, and nothing is shared until it's confirmed", async () => {
	const draft = await call(owner, "/share", {
		name: "research",
		to: "CSALES111",
	})
	expect(draft.body).toMatchObject({
		files: ["SKILL.md"],
		people: [`Name of ${friend.userId}`],
		version: 1,
	})
	expect((await shares()).items).toHaveLength(0)
	// Only the person who set it up can confirm it, once.
	expect((await call(friend, "/confirm", { id: draft.body.id })).status).toBe(
		409,
	)
	// Someone joined since: they see who it reaches now, and confirm that.
	members.CSALES111.push(stranger.userId)
	resetMembers()
	const again = await call(owner, "/confirm", { id: draft.body.id })
	expect(again.body.changed.people).toHaveLength(2)
	expect((await shares()).items).toHaveLength(0)
	expect((await call(owner, "/confirm", { id: draft.body.id })).body).toEqual(
		{ done: true },
	)
	expect((await call(owner, "/confirm", { id: draft.body.id })).status).toBe(
		409,
	)
})

test("a skill is added at the version they read, and updated only when they say so", async () => {
	const id = await share()
	expect((await call(friend, "")).body.shared[0]).toMatchObject({
		name: "research",
		description: "Finds leads",
		have: null,
		version: 1,
	})
	expect(await added().exists()).toBe(false)
	expect((await call(friend, "/add", { id, version: 1 })).status).toBe(200)
	expect(await added().text()).toContain("Step one.")
	// The open card in Slack is answered too.
	expect((await shares()).offers).toHaveLength(0)
	expect(updated.at(-1)).toContain("You have *research* v1")

	own[owner.userId]!.research = skill("Step two.", [
		{ path: "run.py", data: btoa("print(1)") },
	])
	await share()
	expect(await added().text()).toContain("Step one.")
	expect((await call(friend, "")).body.shared[0]).toMatchObject({
		have: 1,
		version: 2,
	})
	const changes = (await call(friend, `/shared?id=${id}`)).body
	expect(changes.files).toMatchObject([
		{ path: "SKILL.md", is: "changed" },
		{ path: "run.py", is: "added", script: true },
	])
	expect(changes.files[0].lines).toContainEqual({
		is: "removed",
		text: "Step one.",
	})
	// Agreeing to a version they haven't seen is refused.
	expect((await call(friend, "/add", { id, version: 1 })).status).toBe(409)
	expect(await added().text()).toContain("Step one.")
	await call(friend, "/add", { id, version: 2 })
	expect(await added().text()).toContain("Step two.")
})

test("someone it isn't shared with can't see, add or copy it, even knowing its ID", async () => {
	const id = await share()
	expect((await call(stranger, "")).body.shared).toEqual([])
	for (const [path, body] of [
		[`/shared?id=${id}`, undefined],
		["/add", { id, version: 1 }],
		["/copy", { id }],
	] as const)
		expect((await call(stranger, path, body)).status).toBe(404)
	// Leaving the channel ends it for those who could.
	members.CSALES111 = [owner.userId]
	expect((await call(friend, `/shared?id=${id}`)).status).toBe(404)
	// Only the owner can stop it.
	await call(friend, "/stop", { id })
	expect((await shares()).items).toHaveLength(1)
	await call(owner, "/stop", { id })
	expect((await shares()).items).toHaveLength(0)
})

test("their own copy is theirs: it has every file and never replaces a skill they have", async () => {
	own[owner.userId]!.research = skill("Step one.", [
		{ path: "run.py", data: btoa("print(1)") },
	])
	const id = await share()
	await call(friend, "/add", { id, version: 1 })
	expect((await call(friend, "/copy", { id })).body).toEqual({
		name: "research",
	})
	expect(own[friend.userId]!.research!.map(file => file.path).sort()).toEqual(
		["SKILL.md", "run.py"],
	)
	expect((await call(friend, "/copy", { id })).body).toEqual({
		name: "research-copy",
	})
	expect((await call(friend, "/copy", { id })).status).toBe(400)
})

test("editing keeps the skill's other settings and never overwrites a newer change", async () => {
	const open = (await call(owner, "/own?name=research")).body
	expect(open).toMatchObject({
		description: "Finds leads",
		steps: "Step one.",
	})
	const edit = {
		name: "research",
		description: "Finds better leads",
		steps: "Step A.",
		before: open.text,
	}
	expect((await call(owner, "/save", edit)).status).toBe(200)
	const now = (await call(owner, "/own?name=research")).body
	expect(now).toMatchObject({
		description: "Finds better leads",
		steps: "Step A.",
	})
	expect(now.text).toContain("model: big")
	expect((await call(owner, "/save", edit)).status).toBe(409)
	// Changing only the steps leaves the rest exactly as it was.
	await call(owner, "/save", { ...edit, steps: "Step B.", before: now.text })
	expect((await call(owner, "/own?name=research")).body.text).toBe(
		now.text.replace("Step A.", "Step B."),
	)
	// A new one can't take an existing name.
	const { before, ...fresh } = edit
	expect((await call(owner, "/save", fresh)).status).toBe(400)
})
