import { answerMark, fitMessages } from "./context"
import { afterEach, expect, mock, spyOn, test } from "bun:test"
import type { App } from "@slack/bolt"
import {
	buildTurnInput,
	expectedAudience,
	justArrived,
	readThread,
	slackDestination,
	steerInput,
} from "./context"
import * as userTokens from "./user-tokens"

const restores: (() => void)[] = []
afterEach(() => {
	while (restores.length) restores.pop()!()
})

const users: Record<string, string> = {
	U0ALICE01: "Alice Chen",
	U0BOB0002: "Bob Patel",
	U0BOT0003: "dot",
}

function slackError(code: string) {
	return Object.assign(new Error(code), { data: { error: code } })
}

function baseClient(overrides: {
	info?: (args: Record<string, unknown>) => Promise<unknown>
	members?: (args: Record<string, unknown>) => Promise<unknown>
	history?: (args: Record<string, unknown>) => Promise<unknown>
	replies?: (args: Record<string, unknown>) => Promise<unknown>
}) {
	return {
		users: {
			info: mock(async ({ user }: { user: string }) => ({
				user: {
					real_name: users[user] ?? user,
					profile: { display_name: users[user] ?? user },
					tz: "UTC",
				},
			})),
		},
		conversations: {
			info: mock(
				overrides.info ??
					(async ({ channel }: { channel: string }) => ({
						channel: { id: channel, name: "sales-navigator" },
					})),
			),
			members: mock(overrides.members ?? (async () => ({ members: [] }))),
			history: mock(
				overrides.history ?? (async () => ({ messages: [] })),
			),
			replies: mock(
				overrides.replies ?? (async () => ({ messages: [] })),
			),
		},
	}
}

test("forwarded 1:1 DM includes inline forwarded text and resolves the DM via the requester's Slack token", async () => {
	const tokenSpy = spyOn(userTokens, "userToken").mockResolvedValue(
		"xoxp-alice",
	)
	restores.push(() => tokenSpy.mockRestore())

	const forwardedFile = {
		id: "F0DM00001",
		name: "sheet.csv",
		title: "USA Fintech",
		mimetype: "text/csv",
		size: 120,
		url_private_download:
			"https://files.slack.com/files-pri/T1-F0DM00001/download/sheet.csv",
	}

	const client = baseClient({
		info: async ({ channel, token }) => {
			if (channel === "C0SALES01")
				return {
					channel: {
						id: "C0SALES01",
						name: "sales-navigator",
						is_private: true,
					},
				}
			if (channel === "D0DM00001") {
				if (token === "xoxp-alice")
					return {
						channel: {
							id: "D0DM00001",
							is_im: true,
							user: "U0BOB0002",
						},
					}
				throw slackError("channel_not_found")
			}
			throw slackError("channel_not_found")
		},
		history: async ({ channel }) => {
			if (channel === "C0SALES01")
				return {
					messages: [
						{
							ts: "1796738700.000100",
							user: "U0ALICE01",
							text: "<@U0BOT0003>",
							attachments: [
								{
									is_share: true,
									author_id: "U0BOB0002",
									author_name: "Bob Patel",
									channel_name: "Direct message",
									text: "Hello <@U0ALICE01> please add data in USA Fintech",
									from_url:
										"https://example.slack.com/archives/D0DM00001/p1796738580000100",
									files: [forwardedFile],
								},
							],
						},
					],
				}
			return { messages: [] }
		},
		replies: async ({ channel, ts, token }) => {
			if (channel === "D0DM00001" && ts === "1796738580.000100") {
				expect(token).toBe("xoxp-alice")
				return {
					messages: [
						{
							ts: "1796738580.000100",
							user: "U0BOB0002",
							text: "Hello <@U0ALICE01> please add data in USA Fintech",
							files: [forwardedFile],
						},
					],
				}
			}
			return { messages: [] }
		},
	})

	const turn = await buildTurnInput({
		client: client as unknown as App["client"],
		trigger: {
			channel: "C0SALES01",
			ts: "1796738700.000100",
			isDm: false,
			teamId: "T0TEST001",
			userId: "U0ALICE01",
		},
		session: undefined,
		botUserId: "U0BOT0003",
		contextMessages: 20,
	})

	expect(turn.text).toContain(
		"[forwarded from Bob Patel (Direct message): Hello @Alice Chen please add data in USA Fintech [attached file: USA Fintech]]",
	)
	expect(turn.text).toContain(
		"Linked message in a direct message with Bob Patel, oldest first:",
	)
	expect(turn.text).toContain(
		"Bob Patel: Hello @Alice Chen please add data in USA Fintech",
	)
	expect(turn.text).toContain("- Bob Patel: <@U0BOB0002>")
	expect(turn.linked).toEqual(["D0DM00001:1796738580.000100"])
	expect(turn.attachments.map(file => file.id)).toEqual(["F0DM00001"])
})

test("forwarded 1:1 DM without a connected user token still surfaces forwarded text and link id", async () => {
	const tokenSpy = spyOn(userTokens, "userToken").mockResolvedValue(null)
	restores.push(() => tokenSpy.mockRestore())

	const client = baseClient({
		info: async ({ channel }) => {
			if (channel === "C0SALES02")
				return {
					channel: {
						id: "C0SALES02",
						name: "sales-navigator",
					},
				}
			throw slackError("channel_not_found")
		},
		history: async () => ({
			messages: [
				{
					ts: "1796738800.000100",
					user: "U0ALICE01",
					text: "<@U0BOT0003>",
					attachments: [
						{
							is_share: true,
							author_name: "Bob Patel",
							channel_name: "Direct message",
							text: "Please add data in USA Fintech",
							from_url:
								"https://example.slack.com/archives/D0DM00002/p1796738580000100",
						},
						{
							// Non-Slack link unfurl should not be formatted as a forwarded Slack message.
							from_url: "https://example.com/article",
							text: "Unrelated website preview",
						},
					],
				},
			],
		}),
	})

	const turn = await buildTurnInput({
		client: client as unknown as App["client"],
		trigger: {
			channel: "C0SALES02",
			ts: "1796738800.000100",
			isDm: false,
			teamId: "T0TEST001",
			userId: "U0ALICE01",
		},
		session: undefined,
		botUserId: "U0BOT0003",
		contextMessages: 20,
	})

	expect(turn.text).toContain(
		"[forwarded from Bob Patel (Direct message): Please add data in USA Fintech]",
	)
	expect(turn.text).not.toContain("Unrelated website preview")
	expect(turn.text).toContain(
		"Linked conversation (D0DM00002:1796738580.000100, not included): I can't see that conversation; I'm probably not in it.",
	)
	expect(turn.linked).toEqual([])
})

test("private channel the bot is in still blocks non-members without using a user token", async () => {
	const tokenSpy = spyOn(userTokens, "userToken").mockResolvedValue(
		"xoxp-alice",
	)
	restores.push(() => tokenSpy.mockRestore())

	const client = baseClient({
		info: async ({ channel }) => {
			if (channel === "C0PUB0001")
				return { channel: { id: "C0PUB0001", name: "general" } }
			if (channel === "C0SECRET1")
				return {
					channel: {
						id: "C0SECRET1",
						name: "exec-only",
						is_private: true,
					},
				}
			throw slackError("channel_not_found")
		},
		members: async ({ channel }) =>
			channel === "C0SECRET1"
				? { members: ["U0BOB0002"] }
				: { members: [] },
		history: async () => ({
			messages: [
				{
					ts: "1796738900.000100",
					user: "U0ALICE01",
					text: "<@U0BOT0003> check https://example.slack.com/archives/C0SECRET1/p1796738580000100",
				},
			],
		}),
	})

	const turn = await buildTurnInput({
		client: client as unknown as App["client"],
		trigger: {
			channel: "C0PUB0001",
			ts: "1796738900.000100",
			isDm: false,
			teamId: "T0TEST001",
			userId: "U0ALICE01",
		},
		session: undefined,
		botUserId: "U0BOT0003",
		contextMessages: 20,
	})

	expect(tokenSpy).not.toHaveBeenCalled()
	expect(turn.text).toContain(
		"It's in #exec-only, which the person asking isn't a member of, so I left it out.",
	)
})

test("mentioned channel the bot is not in falls back to the requester's Slack token", async () => {
	const tokenSpy = spyOn(userTokens, "userToken").mockResolvedValue(
		"xoxp-alice",
	)
	restores.push(() => tokenSpy.mockRestore())

	const client = baseClient({
		info: async ({ channel }) => {
			if (channel === "C0ASK0001")
				return { channel: { id: "C0ASK0001", name: "general" } }
			if (channel === "C0OTHER01")
				return { channel: { id: "C0OTHER01", name: "deals" } }
			throw slackError("channel_not_found")
		},
		history: async ({ channel, token }) => {
			if (channel === "C0ASK0001")
				return {
					messages: [
						{
							ts: "1796739000.000100",
							user: "U0ALICE01",
							text: "<@U0BOT0003> summarize <#C0OTHER01|deals>",
						},
					],
				}
			if (channel === "C0OTHER01") {
				if (!token) throw slackError("not_in_channel")
				expect(token).toBe("xoxp-alice")
				return {
					messages: [
						{
							ts: "1796738950.000100",
							user: "U0BOB0002",
							text: "Closed USA Fintech pilot",
						},
					],
				}
			}
			return { messages: [] }
		},
	})

	const turn = await buildTurnInput({
		client: client as unknown as App["client"],
		trigger: {
			channel: "C0ASK0001",
			ts: "1796739000.000100",
			isDm: false,
			teamId: "T0TEST001",
			userId: "U0ALICE01",
		},
		session: undefined,
		botUserId: "U0BOT0003",
		contextMessages: 20,
	})

	expect(turn.text).toContain("Recent messages in #deals")
	expect(turn.text).toContain("Bob Patel: Closed USA Fintech pilot")
})

test("revoked user token during link fallback is forgotten", async () => {
	const tokenSpy = spyOn(userTokens, "userToken").mockResolvedValue(
		"xoxp-revoked",
	)
	const forgetSpy = spyOn(userTokens, "forget").mockResolvedValue(undefined)
	restores.push(() => {
		tokenSpy.mockRestore()
		forgetSpy.mockRestore()
	})

	const client = baseClient({
		info: async ({ channel, token }) => {
			if (channel === "C0REVOKE1")
				return { channel: { id: "C0REVOKE1", name: "general" } }
			if (token === "xoxp-revoked") throw slackError("token_revoked")
			throw slackError("channel_not_found")
		},
		history: async () => ({
			messages: [
				{
					ts: "1796739100.000100",
					user: "U0ALICE01",
					text: "<@U0BOT0003> https://example.slack.com/archives/D0REVOKED/p1796738580000100",
				},
			],
		}),
	})

	await buildTurnInput({
		client: client as unknown as App["client"],
		trigger: {
			channel: "C0REVOKE1",
			ts: "1796739100.000100",
			isDm: false,
			teamId: "T0TEST001",
			userId: "U0ALICE01",
		},
		session: undefined,
		botUserId: "U0BOT0003",
		contextMessages: 20,
	})

	expect(forgetSpy).toHaveBeenCalledWith({
		teamId: "T0TEST001",
		userId: "U0ALICE01",
	})
})

test("untagged group prompt guides the model to act on requests referencing someone else and only skip direct human-to-human talk", async () => {
	const client = baseClient({
		info: async () => ({
			channel: { id: "C0SALES01", name: "sales-navigator" },
		}),
		replies: async () => ({
			messages: [
				{
					ts: "1796738647.934709",
					user: "U0ALICE01",
					text: "<@U0BOT0003> could you continue?",
				},
				{
					ts: "1796738700.000100",
					user: "U0BOT0003",
					text: "Done — moved 4 leads.",
				},
				{
					ts: "1796739200.000100",
					user: "U0ALICE01",
					text: "inform <@U0BOB0002>",
				},
			],
		}),
	})

	const turn = await buildTurnInput({
		client: client as unknown as App["client"],
		trigger: {
			channel: "C0SALES01",
			ts: "1796739200.000100",
			threadTs: "1796738647.934709",
			isDm: false,
			teamId: "T0TEST001",
			userId: "U0ALICE01",
			text: "inform <@U0BOB0002>",
			untagged: "group",
		},
		session: {
			agent: "agy",
			threadId: "t-1",
			lastSeenTs: "1796738700.000100",
		},
		botUserId: "U0BOT0003",
		contextMessages: 20,
	})

	expect(turn.text).toContain("Alice Chen: inform @Bob Patel")
	expect(turn.text).toContain("- Bob Patel: <@U0BOB0002>")
	expect(turn.text).toContain("asking you to act on or notify someone else")
	expect(turn.text).toContain("[SKIP]")
})

test("a new message in a channel with a repository is judged as work there, not as a thread reply", async () => {
	const ts = "1796739200.000100"
	const messages = [{ ts, user: "U0ALICE01", text: "The title is wrong" }]
	const client = baseClient({
		info: async () => ({ channel: { id: "C0CODE001", name: "code-web" } }),
		history: async () => ({ messages }),
		replies: async () => ({ messages }),
	})
	const turn = await buildTurnInput({
		client: client as unknown as App["client"],
		trigger: {
			channel: "C0CODE001",
			ts,
			isDm: false,
			teamId: "T0TEST001",
			userId: "U0ALICE01",
			text: "The title is wrong",
			untagged: "group",
		},
		session: undefined,
		botUserId: "U0BOT0003",
		contextMessages: 20,
	})
	expect(turn.text).toContain("Alice Chen: The title is wrong")
	expect(turn.text).toContain("works on a code repository")
	expect(turn.text).toContain("[SKIP]")
	expect(turn.text).not.toContain("a Slack thread you're part of")
})

test("steerInput makes untagged group steers conditional so unrelated side-talk leaves the running task unchanged", async () => {
	const client = baseClient({
		replies: async () => ({
			messages: [
				{
					ts: "1796739300.000100",
					user: "U0ALICE01",
					text: "<@U0BOB0002> what do you think?",
				},
			],
		}),
	})

	const groupSteer = await steerInput({
		client: client as unknown as App["client"],
		trigger: {
			channel: "C0SALES01",
			ts: "1796739300.000100",
			threadTs: "1796738647.934709",
			isDm: false,
			teamId: "T0TEST001",
			userId: "U0ALICE01",
			text: "<@U0BOB0002> what do you think?",
			untagged: "group",
		},
		botUserId: "U0BOT0003",
	})
	expect(groupSteer?.text).toContain("ignore it and keep working")
	expect(groupSteer?.text).not.toContain("where it conflicts")

	const directSteer = await steerInput({
		client: client as unknown as App["client"],
		trigger: {
			channel: "C0SALES01",
			ts: "1796739300.000100",
			threadTs: "1796738647.934709",
			isDm: false,
			teamId: "T0TEST001",
			userId: "U0ALICE01",
			text: "<@U0BOT0003> actually skip that",
		},
		botUserId: "U0BOT0003",
	})
	expect(directSteer?.text).toContain("It updates their request")
})

test("new top-level DM includes only the triggering message and excludes older DM messages", async () => {
	const historyCalls: Record<string, unknown>[] = []
	const client = baseClient({
		history: async args => {
			historyCalls.push(args)
			return {
				messages: [
					{
						ts: "1796800000.000200",
						user: "U0ALICE01",
						text: "Fresh unrelated question",
					},
					{
						ts: "1796700000.000100",
						user: "U0ALICE01",
						text: "Old task from last week",
					},
					{
						ts: "1796600000.000100",
						user: "U0BOT0003",
						text: "Enter device code ABCD-1234",
					},
				],
			}
		},
	})

	const turn = await buildTurnInput({
		client: client as unknown as App["client"],
		trigger: {
			channel: "D0ALICE01",
			ts: "1796800000.000200",
			isDm: true,
			teamId: "T0TEST001",
			userId: "U0ALICE01",
			text: "Fresh unrelated question",
		},
		session: undefined,
		botUserId: "U0BOT0003",
		contextMessages: 20,
	})

	expect(historyCalls).toEqual([
		{
			channel: "D0ALICE01",
			latest: "1796800000.000200",
			oldest: "1796800000.000200",
			inclusive: true,
			limit: 1,
		},
	])
	expect(turn.text).toContain("Alice Chen: Fresh unrelated question")
	expect(turn.audience).toBe("dm:D0ALICE01")
	expect(turn.text).not.toContain("Old task from last week")
	expect(turn.text).not.toContain("Enter device code ABCD-1234")
	expect(turn.transcript).not.toContain("Old task from last week")
})

test.each([
	[undefined, "unknown"],
	[{ id: "C123" }, "unknown"],
	[{ id: "C123", is_channel: true }, "unknown"],
	[{ id: "C123", is_private: true }, "private-channel:C123"],
	[{ id: "C123", is_mpim: true, is_private: true }, "group-dm:C123"],
] as const)(
	"channel metadata %j scopes the turn to %s",
	async (channel, expected) => {
		const client = baseClient({
			info: async () => {
				if (!channel) throw slackError("channel_not_found")
				return { channel }
			},
		})
		const turn = await buildTurnInput({
			client: client as unknown as App["client"],
			trigger: {
				channel: "C123",
				ts: "1.001",
				isDm: false,
				teamId: "T123",
				userId: "U0ALICE01",
			},
			session: undefined,
			botUserId: "U0BOT0003",
			contextMessages: 20,
		})
		expect(turn.audience).toBe(expected)
		expect(client.conversations.info).toHaveBeenCalledTimes(1)
	},
)

test("top-level channel mention still includes surrounding channel messages", async () => {
	const historyCalls: Record<string, unknown>[] = []
	const client = baseClient({
		info: async () => ({
			channel: {
				id: "C0GEN0001",
				name: "general",
				is_channel: true,
				is_private: false,
			},
		}),
		history: async args => {
			historyCalls.push(args)
			return {
				messages: [
					{
						ts: "1796800100.000200",
						user: "U0ALICE01",
						text: "<@U0BOT0003> summarize what was just decided",
					},
					{
						ts: "1796800050.000100",
						user: "U0BOB0002",
						text: "Let's ship v2 on Friday",
					},
				],
			}
		},
	})

	const turn = await buildTurnInput({
		client: client as unknown as App["client"],
		trigger: {
			channel: "C0GEN0001",
			ts: "1796800100.000200",
			isDm: false,
			teamId: "T0TEST001",
			userId: "U0ALICE01",
			text: "<@U0BOT0003> summarize what was just decided",
		},
		session: undefined,
		botUserId: "U0BOT0003",
		contextMessages: 20,
	})

	expect(historyCalls).toEqual([
		{
			channel: "C0GEN0001",
			latest: "1796800100.000200",
			inclusive: true,
			limit: 20,
		},
	])
	expect(turn.text).toContain("Bob Patel: Let's ship v2 on Friday")
	expect(turn.audience).toBe("public")
	expect(turn.text).toContain(
		"Alice Chen: @you summarize what was just decided",
	)
	expect(turn.text).toContain("Workspace: T0TEST001")
	expect(turn.text).toContain("Channel: C0GEN0001 (#general)")
	expect(turn.text).toContain("Thread: 1796800100.000200")
	expect(turn.text).toContain("<current-slack-request>")
	expect(turn.text).toContain(
		"saved memory and saved templates are context only",
	)
})

test("reply inside a DM thread still includes that thread's messages", async () => {
	const client = baseClient({
		replies: async () => ({
			messages: [
				{
					ts: "1796800200.000100",
					user: "U0ALICE01",
					text: "Draft an outline for Q3",
				},
				{
					ts: "1796800210.000100",
					user: "U0BOT0003",
					text: "Here is the Q3 outline.",
				},
				{
					ts: "1796800220.000100",
					user: "U0ALICE01",
					text: "Add a risks section",
				},
			],
		}),
	})

	const turn = await buildTurnInput({
		client: client as unknown as App["client"],
		trigger: {
			channel: "D0ALICE01",
			ts: "1796800220.000100",
			threadTs: "1796800200.000100",
			isDm: true,
			teamId: "T0TEST001",
			userId: "U0ALICE01",
			text: "Add a risks section",
		},
		session: undefined,
		botUserId: "U0BOT0003",
		contextMessages: 20,
	})

	expect(client.conversations.history).not.toHaveBeenCalled()
	expect(turn.text).toContain("Alice Chen: Draft an outline for Q3")
	expect(turn.text).toContain("you (the bot): Here is the Q3 outline.")
	expect(turn.text).toContain("Alice Chen: Add a risks section")
})

test("thread input does not lose an earlier reply when Slack pagination is filtered by latest", async () => {
	const client = baseClient({
		replies: async args => {
			// Slack may return an incomplete cursor page when latest is sent. The complete
			// thread response contains the reply that must be included in the transcript.
			if ("latest" in args)
				return {
					messages: [
						{
							ts: "1796800300.000100",
							user: "U0ALICE01",
							text: "Start",
						},
						{
							ts: "1796800320.000100",
							user: "U0ALICE01",
							text: "Latest",
						},
					],
					response_metadata: { next_cursor: "missing-page" },
				}
			return {
				messages: [
					{
						ts: "1796800300.000100",
						user: "U0ALICE01",
						text: "Start",
					},
					{
						ts: "1796800310.000100",
						user: "U0BOB0002",
						text: "Reply that was already posted",
					},
					{
						ts: "1796800320.000100",
						user: "U0ALICE01",
						text: "Latest",
					},
					{
						ts: "1796800330.000100",
						user: "U0BOB0002",
						text: "Future reply",
					},
				],
			}
		},
	})

	const turn = await buildTurnInput({
		client: client as unknown as App["client"],
		trigger: {
			channel: "C0RACE001",
			ts: "1796800320.000100",
			threadTs: "1796800300.000100",
			isDm: false,
			teamId: "T0TEST001",
			userId: "U0ALICE01",
			text: "Latest",
		},
		session: undefined,
		botUserId: "U0BOT0003",
		contextMessages: 20,
	})

	expect(turn.text).toContain("Bob Patel: Reply that was already posted")
	expect(turn.text).not.toContain("Future reply")
})

test("plain message trigger already covered by session.lastSeenTs returns an empty turn", async () => {
	const client = baseClient({
		info: async () => ({
			channel: { id: "C0RACE001", name: "general" },
		}),
		replies: async () => ({
			messages: [
				{
					ts: "1796800300.000100",
					user: "U0ALICE01",
					text: "Earlier message",
				},
			],
		}),
	})

	const turn = await buildTurnInput({
		client: client as unknown as App["client"],
		trigger: {
			channel: "C0RACE001",
			ts: "1796800300.000100",
			threadTs: "1796800300.000050",
			isDm: false,
			teamId: "T0TEST001",
			userId: "U0ALICE01",
			text: "Earlier message",
		},
		session: {
			agent: "codex",
			threadId: "t-race",
			lastSeenTs: "1796800300.000200",
		},
		botUserId: "U0BOT0003",
		contextMessages: 20,
	})

	expect(turn.empty).toBe(true)
	expect(turn.transcript).toBe("")
	expect(turn.attachments).toEqual([])
})

test("via answer trigger with ts <= session.lastSeenTs is not empty and includes the answer cleanly", async () => {
	const client = baseClient({
		info: async () => ({
			channel: { id: "C0RACE002", name: "general" },
		}),
		replies: async () => ({
			messages: [
				{
					ts: "1796800400.000100",
					user: "U0BOT0003",
					text: "Should I ship this?",
				},
			],
		}),
	})

	const turn = await buildTurnInput({
		client: client as unknown as App["client"],
		trigger: {
			channel: "C0RACE002",
			ts: "1796800400.000100",
			threadTs: "1796800400.000050",
			isDm: false,
			teamId: "T0TEST001",
			userId: "U0ALICE01",
			via: "answer",
			request: 'They answered "Ship it".',
		},
		session: {
			agent: "codex",
			threadId: "t-ans",
			lastSeenTs: "1796800400.000300",
		},
		botUserId: "U0BOT0003",
		contextMessages: 20,
	})

	expect(turn.empty).toBe(false)
	expect(turn.text).toContain('They answered "Ship it".')
	expect(turn.text).not.toContain("New Slack messages in the same thread")
})

test.each([
	["reaction", "robot_face", "reacted with :robot_face:"],
	["shortcut", "Summarize this", 'used "Ask'],
] as const)(
	"via %s trigger with ts <= session.lastSeenTs still includes the targeted message",
	async (via, request, expectedPrompt) => {
		const client = baseClient({
			info: async () => ({
				channel: { id: "C0RACE003", name: "general" },
			}),
			replies: async () => ({
				messages: [
					{
						ts: "1796800500.000100",
						user: "U0ALICE01",
						text: "Draft the Q4 report",
					},
				],
			}),
		})

		const turn = await buildTurnInput({
			client: client as unknown as App["client"],
			trigger: {
				channel: "C0RACE003",
				ts: "1796800500.000100",
				threadTs: "1796800500.000050",
				isDm: false,
				teamId: "T0TEST001",
				userId: "U0ALICE01",
				via,
				request,
			},
			session: {
				agent: "codex",
				threadId: "t-via",
				lastSeenTs: "1796800500.000300",
			},
			botUserId: "U0BOT0003",
			contextMessages: 20,
		})

		expect(turn.empty).toBe(false)
		expect(turn.text).toContain("Alice Chen: Draft the Q4 report")
		expect(turn.text).toContain(expectedPrompt)
	},
)

test("thread replies fall back to the requester's Slack token when the bot lacks reply access", async () => {
	const tokenSpy = spyOn(userTokens, "userToken").mockResolvedValue(
		"xoxp-alice",
	)
	restores.push(() => tokenSpy.mockRestore())
	const client = baseClient({
		replies: async ({ token }) => {
			if (!token) throw slackError("missing_scope")
			expect(token).toBe("xoxp-alice")
			return {
				messages: [
					{
						ts: "1796800400.000100",
						user: "U0ALICE01",
						text: "Start",
					},
					{
						ts: "1796800410.000100",
						user: "U0ALICE01",
						text: "Do the work",
					},
				],
			}
		},
	})

	const turn = await buildTurnInput({
		client: client as unknown as App["client"],
		trigger: {
			channel: "C0RACE002",
			ts: "1796800410.000100",
			threadTs: "1796800400.000100",
			isDm: false,
			teamId: "T0TEST001",
			userId: "U0ALICE01",
			text: "Do the work",
		},
		session: undefined,
		botUserId: "U0BOT0003",
		contextMessages: 20,
	})

	expect(turn.text).toContain("Alice Chen: Do the work")
	expect(tokenSpy).toHaveBeenCalledWith({
		teamId: "T0TEST001",
		userId: "U0ALICE01",
	})
})

test("someone else's link or #channel can't bring in private messages with the requester's access", async () => {
	const tokenSpy = spyOn(userTokens, "userToken").mockResolvedValue(
		"xoxp-alice",
	)
	restores.push(() => tokenSpy.mockRestore())
	const link = (channel: string) =>
		`https://acme.slack.com/archives/${channel}/p1796700000000100`
	const kinds: Record<string, object | null> = {
		C0PRIVATE: { name: "deals", is_private: true },
		C0PUBLIC1: { name: "launch", is_channel: true },
		// Alice's DM with someone: only her own token can open it.
		D0ALICE99: null,
		C0GENERAL: { name: "general", is_channel: true },
	}
	const read: string[] = []
	const turnFor = (thread: { user: string; text: string }[]) => {
		const messages = thread.map((message, index) => ({
			ts: `1796800000.00010${index}`,
			...message,
		}))
		const client = baseClient({
			info: async args => {
				const id = String(args.channel)
				if (!kinds[id] && !args.token)
					throw slackError("channel_not_found")
				return { channel: { id, is_im: !kinds[id], ...kinds[id] } }
			},
			// Alice is in all of them, so only who pointed to it differs.
			members: async () => ({ members: ["U0ALICE01"] }),
			history: async args => {
				read.push(String(args.channel))
				return {
					messages: [
						{
							ts: "1.1",
							user: "U0BOB0002",
							text: `secret of ${args.channel}`,
						},
					],
				}
			},
			replies: async args => {
				if (args.channel === "C0GENERAL") return { messages }
				read.push(String(args.channel))
				return {
					messages: [
						{
							ts: "1796700000.000100",
							user: "U0BOB0002",
							text: `secret of ${args.channel}`,
						},
					],
				}
			},
		})
		return buildTurnInput({
			client: client as unknown as App["client"],
			trigger: {
				channel: "C0GENERAL",
				ts: messages.at(-1)!.ts,
				threadTs: messages[0]!.ts,
				isDm: false,
				teamId: "T0TEST001",
				userId: "U0ALICE01",
				text: messages.at(-1)!.text,
			},
			session: undefined,
			botUserId: "U0BOT0003",
			contextMessages: 20,
		})
	}

	const theirs = await turnFor([
		{
			user: "U0BOB0002",
			text: `${link("C0PRIVATE")} ${link("D0ALICE99")} ${link("C0PUBLIC1")} <#C0PRIVATE|deals>`,
		},
		{ user: "U0ALICE01", text: "<@U0BOT0003> summarize this thread" },
	])
	expect(theirs.text).toContain("secret of C0PUBLIC1")
	expect(theirs.text).not.toMatch(/secret of (C0PRIVATE|D0ALICE99)/)
	expect(theirs.text).toContain("someone else pointed to it")
	expect(read).toEqual(["C0PUBLIC1"])
	// Nor does it open them for what the agent reads later in the turn.
	expect(theirs.said).toEqual(["<@U0BOT0003> summarize this thread"])

	const own = await turnFor([
		{ user: "U0BOB0002", text: "How did the deal go?" },
		{
			user: "U0ALICE01",
			text: `<@U0BOT0003> use ${link("C0PRIVATE")} and <#C0PRIVATE|deals>`,
		},
	])
	expect(own.text).toContain("Linked message in #deals")
	expect(own.text).toContain("Recent messages in #deals")
	expect(own.text).toContain("secret of C0PRIVATE")
	expect(own.said!.join()).toContain("C0PRIVATE")
})

test("a top-level mention only counts what they wrote in it as pointing somewhere", async () => {
	const client = baseClient({
		info: async ({ channel }) => ({
			channel: { id: channel, name: "general", is_channel: true },
		}),
		history: async () => ({
			messages: [
				{
					ts: "1796800100.000200",
					user: "U0ALICE01",
					text: "<@U0BOT0003> what's new?",
				},
				{
					ts: "1796800050.000100",
					user: "U0ALICE01",
					text: "moving this to #deals",
				},
			],
		}),
	})
	const turn = await buildTurnInput({
		client: client as unknown as App["client"],
		trigger: {
			channel: "C0GEN0001",
			ts: "1796800100.000200",
			isDm: false,
			teamId: "T0TEST001",
			userId: "U0ALICE01",
			text: "<@U0BOT0003> what's new?",
		},
		session: undefined,
		botUserId: "U0BOT0003",
		contextMessages: 20,
	})
	expect(turn.said).toEqual(["<@U0BOT0003> what's new?"])
	expect(turn.text).toContain("in your workspace: slack-files/")
})

const followUp = async (options: {
	replied?: string
	botText: string
	botTs?: string
}) => {
	const thread = "1796740000.000100"
	const client = baseClient({
		replies: async () => ({
			messages: [
				{ ts: thread, user: "U0ALICE01", text: "<@U0BOT0003> plan?" },
				{
					ts: options.botTs ?? "1796740060.000100",
					user: "U0BOT0003",
					text: options.botText,
				},
				{ ts: "1796740120.000100", user: "U0ALICE01", text: "Shorter" },
			],
		}),
	})
	return buildTurnInput({
		client: client as unknown as App["client"],
		trigger: {
			channel: "C0PLAN001",
			ts: "1796740120.000100",
			threadTs: thread,
			isDm: false,
			teamId: "T0TEST001",
			userId: "U0ALICE01",
			text: "Shorter",
		},
		session: {
			agent: "codex",
			threadId: "t",
			lastSeenTs: thread,
			replied: options.replied,
		},
		botUserId: "U0BOT0003",
		contextMessages: 20,
	})
}

test("a follow-up doesn't repeat the agent's own last answer, in Slack's markup or with a footer", async () => {
	const answer =
		"**Plan:** ship *4.18.3* at 16:00 & post in the release channel once it's done."
	const inSlack =
		"Done in 1m 04s *Plan:* ship _4.18.3_ at 16:00 &amp; post in the release channel once it's done."
	for (const botText of [inSlack, `${inSlack}\nCodex · GPT · high`]) {
		const turn = await followUp({ replied: answerMark(answer), botText })
		expect(turn.text).toContain("Alice Chen: Shorter")
		expect(turn.text).not.toContain("release channel")
		expect(turn.empty).toBe(false)
	}
})

test("answers to other people, and anything that only looks similar, stay in", async () => {
	for (const [answer, botText] of [
		["Done", "Done sending the invites to everyone"],
		["Done.", "Done."],
		["The export is fixed on staging now.", "The export is still failing."],
		[
			"The export is fixed on staging and goes to production today.",
			"The export is fixed on staging and goes to production tomorrow.",
		],
	] as const) {
		const turn = await followUp({ replied: answerMark(answer), botText })
		expect(turn.text).toContain(botText)
	}
	// Sessions from before answers were marked.
	const old = await followUp({ botText: "The plan is ready." })
	expect(old.text).toContain("The plan is ready.")
})

test("messages carry the date only where it changes", async () => {
	const turn = await followUp({ botText: "The plan is ready." })
	const times = [...turn.text.matchAll(/^\[[^\]]+\] /gm)].map(([at]) => at)
	expect(times).toHaveLength(2)
	expect(times[0]).toMatch(/^\[\d{4}-\d\d-\d\d \d\d:\d\d UTC\] $/)
	expect(times[1]).toMatch(/^\[\d\d:\d\d\] $/)
	// The history kept for `recall` is read a line at a time, so it has every date.
	expect(turn.transcript.match(/\d{4}-\d\d-\d\d/g)).toHaveLength(2)
})

test("a very long conversation keeps its start, its newest messages and the whole request", () => {
	const lines = Array.from({ length: 50 }, (_, index) =>
		`message ${index} `.padEnd(100, "."),
	)
	const request = "request ".padEnd(6_000, "!")
	const more = "`slack thread C1 1.2`"
	expect(fitMessages(lines, { more, max: 10_000 })).toEqual(lines)
	const fitted = fitMessages([...lines, request], {
		more,
		opener: true,
		max: 8_000,
	})
	expect(fitted[0]).toBe(lines[0]!)
	expect(fitted.at(-1)).toBe(request)
	expect(fitted.at(-2)).toBe(lines.at(-1)!)
	const kept = fitted.length - 3
	expect(fitted[1]).toBe(
		`[${lines.length - 1 - kept} messages after it left out for length. If the request needs them: ${more}]`,
	)
	expect(fitted.join("\n").length).toBeLessThan(8_300)
	// One huge pasted log doesn't push everything else out.
	const [log, next] = fitMessages(
		["log ".padEnd(90_000, "x"), "after", "ask"],
		{
			more,
		},
	)
	expect(log).toEndWith("… [86000 more characters]")
	expect(next).toBe("after")
})
