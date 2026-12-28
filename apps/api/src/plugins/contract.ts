/**
 * What a plugin's server.ts gives laddu. Its default export is a function returning a PluginServer;
 * it's imported only while the plugin is on, and runs in the bot, outside people's containers. That's
 * where sign-ins belong: the container asks through the bot API and never holds a token.
 */
import type { App } from "@slack/bolt"
import type { ApiRequest, Risky, Target } from "../agent/actions"
import type { Where } from "../slack/system"

export type Person = { teamId: string; userId: string }

/** Whose turn a command runs in, checked by the bot API. */
export type Caller = Person & {
	answersIn?: string
	review?: boolean
	channel: string
	threadTs: string
	/** Set for scheduled runs, which can't start sign-ins. */
	scheduled: boolean
}

export type ApiCall<Settings> = {
	request: Request
	/** /<resource>/<action>/… */
	resource: string
	action?: string
	caller: Caller
	person: Person
	settings: Settings
	client: App["client"]
	/** Waits up to 2 minutes for their OK of a Git push. */
	confirmPush: (repository: string, updates: string[]) => Promise<boolean>
}

/**
 * What requests to one of its API resources do, so laddu asks before the risky ones and never
 * repeats a change after a restart. Without rules nothing is asked first, and everything but GET
 * counts as a change.
 */
export type ActionRules = {
	/** Actions whose rules read the JSON body. */
	readsBody?: string[]
	/** Acts as them where others see it, or can't be undone. */
	needsOk?: (request: ApiRequest) => Risky | null
	/** Who and what a risky one reaches; null when nobody could name it. */
	targetsOf?: (request: ApiRequest) => Target[] | null
	/** What it changed, in words. */
	outsideAction?: (request: ApiRequest) => string | null
	/** Known to only read, whatever its method. */
	onlyReads?: (request: ApiRequest) => boolean
}

type AccountCall<Settings> = {
	person: Person
	settings: Settings
	client: App["client"]
}

/** A sign-in people see on Settings, Slack Home and the plugin's page. */
export type Account<Settings> = {
	name: string
	about: string
	/** `connected`: as whom, in a few words. `note`: why it isn't, when there's something to say. */
	status: (
		call: Omit<AccountCall<Settings>, "client">,
	) => Promise<{ connected: string | null; note?: string }>
	/** Sends them a sign-in, privately. Left out when whoever runs the bot sets it up. */
	connect?: (
		call: AccountCall<Settings> & { where: Where },
	) => Promise<unknown>
	disconnect?: (call: AccountCall<Settings>) => Promise<unknown>
	/** What else stops working, before they disconnect. */
	warning?: string
}

export type PluginServer<Settings = unknown> = {
	/** Reads its settings by name. Throws a PluginProblem when they can't work. */
	configure: (values: Record<string, string>) => Settings
	/** Answers its `api` resources. */
	api?: (call: ApiCall<Settings>) => Promise<Response>
	/** By API resource. */
	rules?: Record<string, ActionRules>
	/** By id, unique across plugins. */
	accounts?: Record<string, Account<Settings>>
	/** Undo what it started (timers, sockets), before it's turned off or its settings change. */
	stop?: () => unknown
}
