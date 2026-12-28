/** Slack tools. Tokens stay on the host; the caller cannot select another person's identity. */
import { formats } from "./presentation"
import { nativeSend, needsMrkdwn } from "./native-send"
import { systemName } from "./system"
import type { App } from "@slack/bolt"
import { postAs } from "../appearance"
import {
	sentThroughLabel,
	contextFooterBlock,
	escapeMrkdwn,
} from "../attribution"
import { reportText } from "./report-text"
import { chunkMarkdown } from "./reply"
import { connection, forget } from "./user-tokens"

export type SlackClient = App["client"]
export type Person = { teamId: string; userId: string }
type Method = {
	identity: "user" | "either" | "laddu"
	required: string[]
	optional: string[]
	scopes: string[]
	write: boolean
}
export const methods: Record<string, Method> = {}
function add(
	name: string,
	identity: Method["identity"],
	scopes: string,
	required = "",
	optional = "",
	write = false,
) {
	methods[name] = {
		identity,
		scopes: scopes.split(" ").filter(Boolean),
		required: required.split(" ").filter(Boolean),
		optional: optional.split(" ").filter(Boolean),
		write,
	}
}
// Alternative conversation scopes depend on whether the channel is public, private, IM or MPIM.
add(
	"conversations.list",
	"either",
	"channels:read groups:read im:read mpim:read",
	"",
	"cursor limit types exclude_archived",
)
add(
	"conversations.info",
	"either",
	"channels:read groups:read im:read mpim:read",
	"channel",
	"include_num_members",
)
add(
	"conversations.members",
	"either",
	"channels:read groups:read",
	"channel",
	"cursor limit",
)
add(
	"conversations.history",
	"either",
	"channels:history groups:history im:history mpim:history",
	"channel",
	"cursor limit oldest latest inclusive",
)
add(
	"conversations.replies",
	"either",
	"channels:history groups:history im:history mpim:history",
	"channel ts",
	"cursor limit oldest latest inclusive",
)
add(
	"conversations.create",
	"user",
	"channels:write groups:write",
	"name",
	"is_private",
	true,
)
for (const verb of ["archive", "unarchive", "leave", "close", "join"])
	add(
		`conversations.${verb}`,
		"user",
		"channels:write groups:write",
		"channel",
		"",
		true,
	)
add(
	"conversations.open",
	"user",
	"im:write mpim:write",
	"",
	"users channel return_im",
	true,
)
add(
	"conversations.invite",
	"user",
	"channels:write.invites groups:write.invites",
	"channel users",
	"",
	true,
)
add(
	"conversations.kick",
	"user",
	"channels:write groups:write",
	"channel user",
	"",
	true,
)
add(
	"conversations.rename",
	"user",
	"channels:write groups:write",
	"channel name",
	"",
	true,
)
add(
	"conversations.setTopic",
	"user",
	"channels:write.topic groups:write.topic",
	"channel topic",
	"",
	true,
)
add(
	"conversations.setPurpose",
	"user",
	"channels:write groups:write",
	"channel purpose",
	"",
	true,
)
add(
	"conversations.mark",
	"user",
	"channels:history groups:history im:history mpim:history",
	"channel ts",
	"",
	true,
)
add(
	"users.conversations",
	"user",
	"channels:read groups:read im:read mpim:read",
	"",
	"cursor limit types exclude_archived",
)
for (const kind of ["messages", "files", "all"])
	add(
		`search.${kind}`,
		"user",
		"search:read",
		"query",
		"count page cursor sort sort_dir highlight",
	)
add("users.list", "either", "users:read", "", "cursor limit")
add("users.info", "either", "users:read", "user", "include_locale")
add("users.lookupByEmail", "either", "users:read.email", "email")
add("users.getPresence", "either", "users:read", "user")
add(
	"users.profile.get",
	"either",
	"users.profile:read",
	"",
	"user include_labels",
)
add("users.profile.set", "user", "users.profile:write", "profile", "", true)
add("users.setPresence", "user", "users:write", "presence", "", true)
add("dnd.info", "either", "dnd:read", "", "user")
add("dnd.teamInfo", "either", "dnd:read", "", "users")
add("dnd.setSnooze", "user", "dnd:write", "num_minutes", "", true)
for (const verb of ["endSnooze", "endDnd"])
	add(`dnd.${verb}`, "user", "dnd:write", "", "", true)
/** Methods that post a message and can carry a name and picture (chat.scheduleMessage can't). */
const POSTS = new Set(["chat.postMessage", "chat.postEphemeral"])
add(
	"chat.postMessage",
	"either",
	"chat:write",
	"channel text",
	"thread_ts reply_broadcast blocks attachments unfurl_links unfurl_media parse metadata",
	true,
)
add(
	"chat.postEphemeral",
	"either",
	"chat:write",
	"channel text",
	"thread_ts blocks",
	true,
)
add(
	"chat.update",
	"either",
	"chat:write",
	"channel ts",
	"text blocks attachments metadata",
	true,
)
add("chat.delete", "either", "chat:write", "channel ts", "", true)
add("chat.getPermalink", "either", "", "channel message_ts")
add(
	"chat.scheduleMessage",
	"either",
	"chat:write",
	"channel text post_at",
	"thread_ts reply_broadcast blocks unfurl_links unfurl_media",
	true,
)
add(
	"chat.scheduledMessages.list",
	"user",
	"chat:write",
	"",
	"channel cursor limit oldest latest",
)
add(
	"chat.deleteScheduledMessage",
	"user",
	"chat:write",
	"channel scheduled_message_id",
	"",
	true,
)
add("chat.unfurl", "laddu", "links:write", "channel ts unfurls", "", true)
for (const verb of ["add", "remove"])
	add(
		`reactions.${verb}`,
		"either",
		"reactions:write",
		"channel timestamp name",
		"",
		true,
	)
add("reactions.get", "either", "reactions:read", "channel timestamp", "full")
add("reactions.list", "user", "reactions:read", "", "cursor limit full")
for (const verb of ["add", "remove"])
	add(`pins.${verb}`, "either", "pins:write", "channel timestamp", "", true)
add("pins.list", "either", "pins:read", "channel")
add("bookmarks.list", "either", "bookmarks:read", "channel_id")
add(
	"bookmarks.add",
	"either",
	"bookmarks:write",
	"channel_id title type link",
	"emoji",
	true,
)
add(
	"bookmarks.edit",
	"either",
	"bookmarks:write",
	"channel_id bookmark_id",
	"title link emoji",
	true,
)
add(
	"bookmarks.remove",
	"either",
	"bookmarks:write",
	"channel_id bookmark_id",
	"",
	true,
)
add("emoji.list", "either", "emoji:read")
add("team.info", "either", "team:read")
add(
	"files.list",
	"user",
	"files:read",
	"",
	"channel user types ts_from ts_to count page",
)
add("files.info", "user", "files:read", "file", "count page")
add("files.delete", "user", "files:write", "file", "", true)
add("files.revokePublicURL", "user", "files:write", "file", "", true)
for (const verb of ["list", "info", "add", "delete", "complete"])
	add(
		`reminders.${verb}`,
		"user",
		verb === "list" || verb === "info"
			? "reminders:read"
			: "reminders:write",
		verb === "add" ? "text time" : verb === "list" ? "" : "reminder",
		"",
		!["list", "info"].includes(verb),
	)
add("slackLists.create", "user", "lists:write", "name", "schema", true)
add("slackLists.items.list", "user", "lists:read", "list_id", "cursor limit")
add(
	"usergroups.list",
	"either",
	"usergroups:read",
	"",
	"include_count include_disabled",
)
add(
	"usergroups.users.list",
	"either",
	"usergroups:read",
	"usergroup",
	"include_disabled",
)
add(
	"usergroups.create",
	"user",
	"usergroups:write",
	"name",
	"description handle",
	true,
)
add(
	"conversations.canvases.create",
	"user",
	"canvases:write",
	"channel_id",
	"document_content",
	true,
)
add(
	"canvases.create",
	"user",
	"canvases:write",
	"",
	"channel_id title document_content",
	true,
)
add("canvases.edit", "user", "canvases:write", "canvas_id changes", "", true)
add("canvases.sections.lookup", "user", "canvases:read", "canvas_id criteria")
add("canvases.getContent", "user", "canvases:read", "canvas_id")

export class SlackToolError extends Error {
	constructor(
		message: string,
		readonly status = 400,
	) {
		super(message)
	}
}
export function object(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === "object" && !Array.isArray(value)
}

/** Even public channel writes from laddu require the requester to belong to that channel. */
export async function requireMember(
	client: SlackClient,
	person: Person,
	channel: string,
	token?: string,
): Promise<Record<string, unknown>> {
	const info = await client.conversations.info({
		channel,
		...(token ? { token } : {}),
	})
	const details = info.channel as Record<string, unknown> | undefined
	if (!details)
		throw new SlackToolError("Conversation not found or unavailable.", 404)
	let cursor: string | undefined
	do {
		const page = await client.conversations.members({
			channel,
			cursor,
			limit: 200,
			...(token ? { token } : {}),
		})
		if (page.members?.includes(person.userId)) return details
		cursor = page.response_metadata?.next_cursor || undefined
	} while (cursor)
	throw new SlackToolError("You aren't a member of that conversation.", 403)
}

export async function resolveChannel(
	client: SlackClient,
	person: Person,
	input: string,
	token?: string,
): Promise<string> {
	const mention = /^<#([CGD][A-Z0-9]+)(?:\|[^>]+)?>$/.exec(input)
	if (mention) return mention[1]!
	if (/^[CGD][A-Z0-9]+$/.test(input)) return input
	const name = input.replace(/^#/, "")
	let cursor: string | undefined
	do {
		const page = await client.conversations.list({
			types: "public_channel,private_channel",
			exclude_archived: true,
			limit: 200,
			cursor,
			...(token ? { token } : {}),
		})
		const match = page.channels?.find(channel => channel.name === name)
		if (match?.id) {
			await requireMember(client, person, match.id, token)
			return match.id
		}
		cursor = page.response_metadata?.next_cursor || undefined
	} while (cursor)
	throw new SlackToolError(
		`Channel ${input} wasn't found. Use its Slack channel ID.`,
		404,
	)
}

export function slackFailure(error: unknown): SlackToolError {
	if (error instanceof SlackToolError) return error
	const data = (
		error as {
			data?: { error?: string; needed?: string }
			retryAfter?: number
		}
	).data
	const code = data?.error
	if (code === "missing_scope")
		return new SlackToolError(
			`Slack needs ${data?.needed ?? "additional permissions"}. Reconnect with slack connect; the app installer may also need to reinstall laddu.`,
			403,
		)
	if (
		code === "not_allowed" ||
		code === "restricted_action" ||
		code === "not_admin" ||
		code === "permission_denied"
	)
		return new SlackToolError(
			"Slack denied this action. Check the account role and workspace policy.",
			403,
		)
	if (
		code === "token_revoked" ||
		code === "invalid_auth" ||
		code === "account_inactive"
	)
		return new SlackToolError(
			`This Slack connection is no longer valid (${code}). Reconnect the account or reinstall the app.`,
			403,
		)
	if (code === "not_allowed_token_type")
		return new SlackToolError(
			"Slack requires a different token type for this method. Try --as user and reconnect Slack.",
			403,
		)
	if (
		code &&
		[
			"paid_only",
			"not_available_on_free",
			"free_teams_cannot_create_standalone_canvases",
			"free_teams_cannot_edit_standalone_canvases",
		].includes(code)
	)
		return new SlackToolError(`Unavailable on Slack Free (${code}).`, 403)
	if (
		code === "ratelimited" ||
		(error as { code?: string }).code === "slack_webapi_rate_limited_error"
	)
		return new SlackToolError("Slack rate limit reached; retry later.", 429)
	return new SlackToolError(
		`Slack request failed: ${code ?? (error instanceof Error ? error.message : "unknown error")}`,
		502,
	)
}

/** Whom a call goes out as: `as` when given, else the person when they're connected (or must be). */
export function identityFor(
	spec: Pick<Method, "identity">,
	as: string | undefined,
	connected: boolean,
	scheduled = false,
	method = "",
): "user" | "laddu" {
	if (as === "laddu" || as === "user") return as
	if (scheduled && ATTRIBUTED_POSTS.has(method) && spec.identity === "either")
		return "laddu"
	if (spec.identity === "laddu") return "laddu"
	return connected || spec.identity === "user" ? "user" : "laddu"
}

/** Methods that carry attribution when messages are sent through laddu. */
const ATTRIBUTED_POSTS = new Set(["chat.postMessage", "chat.scheduleMessage"])

export async function callSlack(
	client: SlackClient,
	person: Person,
	input: {
		method: string
		args?: unknown
		as?: string
		footer?: string
		scheduled?: boolean
	},
) {
	const spec = methods[input.method]
	if (!Object.hasOwn(methods, input.method) || !spec)
		throw new SlackToolError(
			"Method isn't exposed by laddu's Slack tools. Run slack methods.",
		)
	if (input.as !== undefined && !["auto", "user", "laddu"].includes(input.as))
		throw new SlackToolError("Identity must be auto, user or laddu.")
	const args = input.args ?? {}
	if (!object(args))
		throw new SlackToolError("Arguments must be a JSON object.")
	for (const key of Object.keys(args))
		if (![...spec.required, ...spec.optional].includes(key))
			throw new SlackToolError(
				`Unsupported argument ${key} for ${input.method}. Run slack methods ${input.method}.`,
			)
	for (const key of spec.required)
		if (args[key] === undefined || args[key] === null || args[key] === "")
			throw new SlackToolError(`Missing ${key} for ${input.method}.`)
	const saved = await connection(person)
	const identity = identityFor(
		spec,
		input.as,
		Boolean(saved),
		input.scheduled,
		input.method,
	)
	if (
		(spec.identity === "user" && identity !== "user") ||
		(spec.identity === "laddu" && identity !== "laddu")
	)
		throw new SlackToolError(
			`${input.method} requires --as ${spec.identity}.`,
			403,
		)
	if (identity === "laddu" && paid(input.method)) {
		const scopes = await botScopes(client, person)
		if (scopes === null || (scopes && !granted(spec, scopes)))
			throw new SlackToolError(
				"The Slack app lacks access in this workspace. Check its installation and permissions.",
				403,
			)
	}
	if (identity === "user" && !saved)
		throw new SlackToolError(
			"Connect your Slack account with slack connect first.",
			409,
		)
	if (
		identity === "user" &&
		!granted(
			spec,
			paid(input.method)
				? ((await currentGrant(client, person, saved)) ?? [])
				: saved!.scopes,
		)
	)
		throw new SlackToolError(
			"Reconnect with slack connect" +
				(input.method.startsWith("slackLists.")
					? " --lists"
					: input.method.startsWith("usergroups.")
						? " --groups"
						: "") +
				" to grant " +
				spec.scopes.join(" or ") +
				".",
			403,
		)
	if (
		paid(input.method) &&
		!(
			input.method === "canvases.create" &&
			typeof args.channel_id === "string" &&
			args.channel_id.trim()
		)
	) {
		const plan = await workspacePlan(client)
		if (plan === "free")
			throw new SlackToolError(
				"This action requires a paid Slack workspace.",
				403,
			)
		if (
			input.method === "usergroups.create" &&
			!(await managesGroups(client, person))
		)
			throw new SlackToolError(
				"Creating a user group requires a workspace administrator.",
				403,
			)
	}
	if (
		input.method === "slackLists.items.list" &&
		(typeof args.list_id !== "string" || !/^F[A-Z0-9]+$/.test(args.list_id))
	)
		throw new SlackToolError("Use a Slack List ID.")
	const token = identity === "user" ? saved!.token : undefined
	const options = { ...args }
	if (
		ATTRIBUTED_POSTS.has(input.method) &&
		!options.blocks &&
		typeof options.text === "string"
	)
		options.text = reportText(options.text)
	try {
		for (const key of ["channel", "channel_id"])
			if (options[key] !== undefined) {
				if (typeof options[key] !== "string")
					throw new SlackToolError(
						`${key} must be a channel ID or name.`,
					)
				options[key] = await resolveChannel(
					client,
					person,
					options[key] as string,
					token,
				)
				if (!token)
					await requireMember(client, person, options[key] as string)
			}
		if (input.method === "chat.postEphemeral") options.user = person.userId
		// As laddu, its posts wear the name and picture this person gave it (appearance.ts).
		if (!token && POSTS.has(input.method))
			Object.assign(options, await postAs(person))
		if (
			token &&
			input.method === "chat.postMessage" &&
			!needsMrkdwn(options.text)
		) {
			const result = await nativeSend(token, options)
			if (result) return { identity, result }
		}
		const footer =
			token && input.footer
				? sentThroughLabel(systemName())
				: input.footer
		let synthesizedBlocks = false
		if (footer && ATTRIBUTED_POSTS.has(input.method)) {
			const footerBlock = contextFooterBlock(footer)
			if (Array.isArray(options.blocks)) {
				if (options.blocks.length < 50)
					options.blocks = [...options.blocks, footerBlock]
			} else if (typeof options.blocks === "string") {
				try {
					const parsed: unknown = JSON.parse(options.blocks)
					if (Array.isArray(parsed) && parsed.length < 50)
						options.blocks = [...parsed, footerBlock]
				} catch {
					/* Leave malformed caller blocks untouched for Slack to validate. */
				}
			} else if (typeof options.text === "string" && options.text) {
				const sections = chunkMarkdown(options.text, 3_000)
				if (sections.length <= 49) {
					options.blocks = [
						...sections.map(text => ({
							type: "section" as const,
							text: { type: "mrkdwn" as const, text },
						})),
						footerBlock,
					]
					synthesizedBlocks = true
				} else {
					options.text = `${options.text}\n\n_${escapeMrkdwn(footer)}_`
				}
			}
		}
		if (input.method === "users.profile.get" && !options.user)
			options.user = person.userId
		// Bot tokens cannot read channel threads with conversations.replies; use the person's token.
		if (!token && input.method === "conversations.replies")
			throw new SlackToolError(
				"Reading arbitrary threads requires slack connect and --as user.",
				409,
			)
		let result: Awaited<ReturnType<SlackClient["apiCall"]>> &
			Record<string, unknown>
		try {
			result = (await client.apiCall(input.method, {
				...options,
				...(token ? { token } : {}),
			})) as Awaited<ReturnType<SlackClient["apiCall"]>> &
				Record<string, unknown>
			if (!result.ok) throw { data: result }
		} catch (error) {
			const code = (error as { data?: { error?: string } }).data?.error
			if (
				synthesizedBlocks &&
				footer &&
				typeof options.text === "string" &&
				(code === "invalid_blocks" || code === "msg_too_long")
			) {
				const fallback = { ...options }
				delete fallback.blocks
				fallback.text = `${options.text}\n\n_${escapeMrkdwn(footer)}_`
				result = (await client.apiCall(input.method, {
					...fallback,
					...(token ? { token } : {}),
				})) as Awaited<ReturnType<SlackClient["apiCall"]>> &
					Record<string, unknown>
				if (!result.ok) throw { data: result }
			} else throw error
		}
		if (
			!token &&
			input.method === "conversations.list" &&
			Array.isArray(result.channels)
		) {
			const visible = []
			for (const channel of result.channels as Record<
				string,
				unknown
			>[]) {
				if (!channel.is_private && !channel.is_im && !channel.is_mpim)
					visible.push(channel)
				else if (typeof channel.id === "string") {
					try {
						await requireMember(client, person, channel.id)
						visible.push(channel)
					} catch {
						/* Private bot memberships aren't exposed to other people. */
					}
				}
			}
			result.channels = visible
		}
		// Group preferences can include private channel IDs. Only expose directory fields.
		if (
			input.method === "usergroups.list" &&
			Array.isArray(result.usergroups)
		)
			result.usergroups = result.usergroups
				.filter(object)
				.map(
					({
						id,
						name,
						handle,
						description,
						user_count,
						date_delete,
					}) => ({
						id,
						name,
						handle,
						description,
						user_count,
						date_delete,
					}),
				)
		console.info(
			`[slack api] ${person.userId} ${input.method} as ${identity}`,
		)
		return { identity, result }
	} catch (error) {
		if (
			token &&
			["token_revoked", "invalid_auth", "account_inactive"].includes(
				(error as { data?: { error?: string } }).data?.error ?? "",
			)
		)
			await forget(person)
		throw slackFailure(error)
	}
}

function granted(spec: Method, scopes: string[]) {
	return (
		!spec.scopes.length || spec.scopes.some(scope => scopes.includes(scope))
	)
}
function paid(name: string) {
	return (
		name.startsWith("slackLists.") ||
		name.startsWith("usergroups.") ||
		name === "canvases.create"
	)
}
async function workspacePlan(client: SlackClient) {
	try {
		const result = await client.team.billing.info({})
		const plan = result.plan
		return result.ok &&
			plan &&
			["free", "std", "plus", "enterprise", "compliance"].includes(plan)
			? plan
			: "unknown"
	} catch {
		return "unknown"
	}
}
async function managesGroups(client: SlackClient, person: Person) {
	try {
		const { user } = await client.users.info({ user: person.userId })
		return (
			user?.team_id === person.teamId &&
			!user.deleted &&
			!!(user.is_admin || user.is_owner)
		)
	} catch {
		return false
	}
}
// Check newly revoked or reduced grants without changing the identity of a pending call.
async function currentGrant(
	client: SlackClient,
	person: Person,
	saved: Awaited<ReturnType<typeof connection>>,
) {
	if (!saved) return null
	try {
		const result = await client.auth.test({ token: saved.token })
		if (
			(result.team_id && result.team_id !== person.teamId) ||
			(result.user_id && result.user_id !== person.userId)
		)
			return null
		const scopes = result.response_metadata?.scopes
		return scopes
			? saved.scopes.filter(scope => scopes.includes(scope))
			: saved.scopes
	} catch (error) {
		const code = (error as { data?: { error?: string } }).data?.error
		if (
			code &&
			["token_revoked", "invalid_auth", "account_inactive"].includes(code)
		)
			return null
		return saved.scopes
	}
}
async function botScopes(client: SlackClient, person: Person) {
	try {
		const result = await client.auth.test()
		if (result.team_id && result.team_id !== person.teamId) return null
		return result.response_metadata?.scopes
	} catch (error) {
		const code = (error as { data?: { error?: string } }).data?.error
		if (
			code &&
			["token_revoked", "invalid_auth", "account_inactive"].includes(code)
		)
			return null
		return undefined
	}
}
export async function capabilities(
	client: SlackClient,
	person: Person,
	method?: string,
) {
	if (method && !Object.hasOwn(methods, method))
		throw new SlackToolError("Unknown Slack method.")
	const [userScopes, plan, bot] = await Promise.all([
		connection(person).then(saved => currentGrant(client, person, saved)),
		workspacePlan(client),
		botScopes(client, person),
	])
	const catalog: Record<
		string,
		Method & { availableAs: string[]; conditional: boolean }
	> = {}
	for (const [name, spec] of Object.entries(methods)) {
		if (method && name !== method) continue
		if (plan === "free" && paid(name) && name !== "canvases.create")
			continue
		const availableAs = []
		if (
			spec.identity !== "user" &&
			name !== "conversations.replies" &&
			bot !== null &&
			(!bot || granted(spec, bot))
		)
			availableAs.push("laddu")
		if (
			spec.identity !== "laddu" &&
			userScopes &&
			granted(spec, userScopes)
		)
			availableAs.push("user")
		if (!availableAs.length) continue
		if (
			name === "usergroups.create" &&
			!(await managesGroups(client, person))
		)
			continue
		const channelOnly = name === "canvases.create" && plan === "free"
		catalog[name] = {
			...spec,
			availableAs,
			conditional:
				(paid(name) && plan === "unknown") ||
				(!bot && availableAs.includes("laddu")),
			...(channelOnly
				? {
						required: ["channel_id"],
						optional: spec.optional.filter(k => k !== "channel_id"),
					}
				: {}),
		}
	}
	if (method && !catalog[method])
		throw new SlackToolError(
			"Unavailable for this workspace, role or grant. Check slack status and reconnect if needed.",
			403,
		)
	return {
		presentations: formats,
		connected: !!userScopes,
		userScopes: userScopes ?? [],
		...(plan === "free" ? { historyLimitDays: 90 } : {}),
		methods: catalog,
		note: "Use availableAs to choose an identity explicitly. Conditional features need Slack confirmation. Slack checks resource access and grants on each call. Never use a write to test access.",
	}
}
