/**
 * Channels set up for one GitHub repository (`/laddu code`): every thread there is a coding task with
 * a branch and pull request of its own.
 *
 * The bot keeps only which repository a channel works on. The work happens in each person's own
 * container with their own GitHub sign-in (runtime/code), which asks here, signed as that person in
 * that thread, what to check out and whether it may publish. So a channel's repository is only ever
 * told to turns running in that channel, for people who are in it.
 *
 * Whoever sets a channel up picks what runs on everyone else's computers: a repository's code and its
 * setup and check commands. So each person allows it once for themselves, and again whenever any
 * of that changes (`revision`).
 */
import type { App } from "@slack/bolt"
import { paths } from "../config"
import { readJson, writeJsonPrivate } from "../files"
import { requireMember, SlackToolError, slackFailure } from "./api"
import type { Trigger } from "./context"
import { commandName, noticeMessage, sendNotice, systemName } from "./system"

type WebClient = App["client"]
type Person = { teamId: string; userId: string }

export type RepoChannel = {
	teamId: string
	/** `owner/name` on GitHub. */
	repo: string
	/** The branch work starts from and pull requests go to; missing means the repository's default. */
	base?: string
	/** Run once in each new checkout, e.g. `bun install`. */
	setup?: string
	/** What has to pass before a pull request is ready, e.g. `bun run test`. */
	checks?: string
	/** Pull requests open as drafts. */
	draft: boolean
	/** New messages start work without a tag, for people who've allowed it. */
	everyMessage: boolean
	/** Changes with the repository, branch or commands. */
	revision: string
	by: string
	at: string
	/** Who allowed this revision on their own computer. */
	allowed: string[]
}

const file = () => `${paths.dataDir}/repo-channels.json`
let channels: Record<string, RepoChannel> = {}

/** At startup, before any message is handled. */
export async function loadRepoChannels(): Promise<void> {
	channels = (await readJson<Record<string, RepoChannel>>(file())) ?? {}
}

// One write at a time, so an older one can't land last.
let saving: Promise<void> = Promise.resolve()
const save = () =>
	(saving = saving
		.catch(() => {})
		.then(() => writeJsonPrivate(file(), channels)))

export const repoChannel = (
	channel: string,
	teamId: string,
): RepoChannel | undefined => {
	const found = channels[channel]
	return found?.teamId === teamId ? found : undefined
}

/** The channel's repository, if this person allowed it on their own computer. */
export const allowedRepo = (channel: string, person: Person) => {
	const found = repoChannel(channel, person.teamId)
	return found?.allowed.includes(person.userId) ? found : undefined
}

/** `owner/name` from a GitHub address or the name itself; null for anything else. */
export function repoName(value: string): string | null {
	const name = value
		.trim()
		.replace(/^(?:https:\/\/github\.com\/|git@github\.com:)/i, "")
		.replace(/\/$/, "")
		.replace(/\.git$/, "")
	return /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/(?!\.{1,2}$)[A-Za-z0-9._-]{1,100}$/.test(
		name,
	)
		? name
		: null
}

/** Git's own rules for a branch name, near enough to catch a typo before anything runs. */
const branchProblem = (name: string) =>
	name.length > 200 ||
	!/^[A-Za-z0-9_][A-Za-z0-9._/+-]*$/.test(name) ||
	/\.\.|\/\/|\/$|\.$|\/\.|\.lock(?:\/|$)/.test(name)

// Shown on the card people allow, in backticks and on one line: neither may be faked.
const commandProblem = (command: string) =>
	command.length > 300 || /[`\p{Cc}]/u.test(command)

type Input = {
	repo: string
	base: string
	setup: string
	checks: string
	draft: boolean
	everyMessage: boolean
}

/** What's wrong with each field, by its name; empty when it can be saved. */
export function repoProblems(input: Input): Partial<Record<string, string>> {
	return {
		...(input.repo && !repoName(input.repo)
			? {
					repo: "Give a GitHub repository, like acme/web or https://github.com/acme/web.",
				}
			: {}),
		...(input.base && branchProblem(input.base)
			? { base: "That isn't a branch name." }
			: {}),
		...Object.fromEntries(
			(["setup", "checks"] as const)
				.filter(key => input[key] && commandProblem(input[key]))
				.map(key => [
					key,
					"Give one line of up to 300 characters, without backticks.",
				]),
		),
	}
}

/** Saves what a channel works on, or clears it (no repository). Returns what to tell the channel. */
export async function setRepoChannel(
	channel: string,
	person: Person,
	input: Input,
): Promise<string | null> {
	const before = repoChannel(channel, person.teamId)
	const repo = repoName(input.repo)
	if (!repo) {
		if (!before) return null
		delete channels[channel]
		await save()
		return `<@${person.userId}> stopped using *${before.repo}* in this channel.`
	}
	const same =
		before?.repo === repo &&
		(before.base ?? "") === input.base &&
		(before.setup ?? "") === input.setup &&
		(before.checks ?? "") === input.checks
	const now: RepoChannel = {
		teamId: person.teamId,
		repo,
		...(input.base ? { base: input.base } : {}),
		...(input.setup ? { setup: input.setup } : {}),
		...(input.checks ? { checks: input.checks } : {}),
		draft: input.draft,
		everyMessage: input.everyMessage,
		revision: same ? before.revision : crypto.randomUUID(),
		by: person.userId,
		at: new Date().toISOString(),
		// They're choosing it for themselves; nobody else has seen a new one yet.
		allowed: [...new Set([...(same ? before.allowed : []), person.userId])],
	}
	channels[channel] = now
	await save()
	console.log(`[repo channels] ${person.userId} set ${channel} to ${repo}`)
	return [
		`<@${person.userId}> set this channel up for *${repo}*${now.base ? ` (\`${now.base}\`)` : ""}.`,
		`Tag ${systemName()} with a change to make. Each thread gets its own branch and pull request, and replies there carry on with them.`,
		...(now.everyMessage
			? [
					"Once you've used it here, new messages start work without a tag too.",
				]
			: []),
	].join(" ")
}

const escape = (value: string) =>
	value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")

/** Requests waiting for someone to allow the channel's repository, by card. */
const waiting = new Map<string, { trigger: Trigger; at: number }>()
const WAIT_MS = 60 * 60_000

/** Asks, privately, whether their laddu may work on this channel's repository; it carries on then. */
export async function askToAllow(
	client: WebClient,
	trigger: Trigger,
	found: RepoChannel,
): Promise<void> {
	const now = Date.now()
	for (const [id, { at }] of waiting)
		if (now - at > WAIT_MS) waiting.delete(id)
	const id = crypto.randomUUID()
	waiting.set(id, { trigger, at: now })
	const commands = [
		found.setup && `Setup: \`${escape(found.setup)}\``,
		found.checks && `Checks: \`${escape(found.checks)}\``,
	].filter(Boolean)
	await sendNotice(
		client,
		trigger,
		{
			channel: trigger.channel,
			threadTs: trigger.threadTs ?? trigger.ts,
		},
		{
			icon: ":file_folder:",
			title: `This channel works on ${found.repo}`,
			text: [
				`<@${found.by}> set it up. If you allow it, ${systemName()} copies <https://github.com/${found.repo}|the repository> to your own private computer, runs its code there, and opens pull requests with your GitHub account.`,
				...commands,
			].join("\n"),
			buttons: [
				{
					label: "Allow",
					action: "repo_channel_allow",
					value: JSON.stringify({ id, revision: found.revision }),
					primary: true,
				},
			],
			footer: "Only you can see this. You're asked once, and again if the repository, branch or commands change.",
		},
	)
}

type FormState = Record<
	string,
	Record<
		string,
		{ value?: string | null; selected_options?: { value: string }[] }
	>
>

function readForm(values: FormState): Input {
	const text = (name: string) => values[name]?.value?.value?.trim() ?? ""
	const ticked = (values.options?.value?.selected_options ?? []).map(
		option => option.value,
	)
	return {
		repo: text("repo"),
		base: text("base"),
		setup: text("setup"),
		checks: text("checks"),
		draft: ticked.includes("draft"),
		everyMessage: ticked.includes("everyMessage"),
	}
}

function form(channel: string, now: RepoChannel | undefined) {
	const input = (
		name: string,
		label: string,
		placeholder: string,
		hint: string,
		initial?: string,
	) => ({
		type: "input" as const,
		block_id: name,
		optional: true,
		label: { type: "plain_text" as const, text: label },
		hint: { type: "plain_text" as const, text: hint },
		element: {
			type: "plain_text_input" as const,
			action_id: "value",
			placeholder: { type: "plain_text" as const, text: placeholder },
			...(initial ? { initial_value: initial } : {}),
		},
	})
	const options = [
		{
			value: "everyMessage",
			text: {
				type: "plain_text" as const,
				text: "Start on new messages without a tag",
			},
			description: {
				type: "plain_text" as const,
				text: "For people who've used it here. It stays out of ordinary chat.",
			},
		},
		{
			value: "draft",
			text: {
				type: "plain_text" as const,
				text: "Open pull requests as drafts",
			},
		},
	]
	const ticked = options.filter(option =>
		now
			? now[option.value as "draft" | "everyMessage"]
			: option.value === "everyMessage",
	)
	return {
		type: "modal" as const,
		callback_id: "repo_channel",
		title: { type: "plain_text" as const, text: "Code channel" },
		submit: { type: "plain_text" as const, text: "Save" },
		close: { type: "plain_text" as const, text: "Cancel" },
		private_metadata: channel,
		blocks: [
			{
				type: "section" as const,
				text: {
					type: "mrkdwn" as const,
					text: `Each thread in <#${channel}> becomes a coding task with its own branch and pull request. Everyone in the channel sees the changes ${systemName()} reports.`,
				},
			},
			input(
				"repo",
				"GitHub repository",
				"acme/web",
				now
					? "Clear it to stop using a repository here."
					: "People work on it with their own GitHub account.",
				now?.repo,
			),
			input(
				"base",
				"Branch to start from",
				"main",
				"Pull requests go to it. Empty means the repository's default branch.",
				now?.base,
			),
			input(
				"setup",
				"Setup command",
				"bun install",
				"Runs once for each new thread.",
				now?.setup,
			),
			input(
				"checks",
				"Checks",
				"bun run test",
				"Run before a pull request. One that hasn't passed them stays a draft.",
				now?.checks,
			),
			{
				type: "input" as const,
				block_id: "options",
				optional: true,
				label: { type: "plain_text" as const, text: "Options" },
				element: {
					type: "checkboxes" as const,
					action_id: "value",
					options,
					...(ticked.length ? { initial_options: ticked } : {}),
				},
			},
		],
	}
}

/** They're in the channel, and nobody outside the workspace is: a repository isn't for guests' eyes. */
async function requireOwnChannel(
	client: WebClient,
	person: Person,
	channel: string,
): Promise<void> {
	if (!/^[CG]/.test(channel))
		throw new SlackToolError("Use this in the channel you want to set up.")
	const details = await requireMember(client, person, channel).catch(
		error => {
			if (error instanceof SlackToolError) throw error
			throw new SlackToolError(
				`${systemName()} isn't in this channel. Add it with \`/invite @${systemName()}\` first.`,
				403,
			)
		},
	)
	if (details.is_im || details.is_mpim)
		throw new SlackToolError("Use this in the channel you want to set up.")
	if (details.is_ext_shared || details.is_pending_ext_shared)
		throw new SlackToolError(
			"This channel is shared with another organization, so it can't be set up for a repository.",
			403,
		)
}

/** `/laddu code`: the channel's settings, as a form. */
export async function openRepoForm(
	client: WebClient,
	person: Person,
	channel: string,
	triggerId: string,
): Promise<void> {
	await requireOwnChannel(client, person, channel)
	await client.views.open({
		trigger_id: triggerId,
		view: form(channel, repoChannel(channel, person.teamId)),
	})
}

export function registerRepoChannels(
	app: App,
	isAllowed: (userId: string) => boolean,
	/** Carries on with a request once they've allowed the repository. */
	carryOn: (client: WebClient, trigger: Trigger) => void,
) {
	app.view("repo_channel", async ({ ack, view, body, client, context }) => {
		if (!isAllowed(body.user.id)) return ack()
		const input = readForm(view.state.values as FormState)
		const errors = repoProblems(input) as Record<string, string>
		if (Object.keys(errors).length)
			return ack({ response_action: "errors", errors })
		const channel = view.private_metadata
		const person = { teamId: context.teamId!, userId: body.user.id }
		// Again: they may have left, or it may have been shared, while the form was open.
		try {
			await requireOwnChannel(client, person, channel)
		} catch (error) {
			return ack({
				response_action: "errors",
				errors: { repo: slackFailure(error).message },
			})
		}
		await ack()
		const said = await setRepoChannel(channel, person, input)
		if (said)
			await client.chat
				.postMessage({ channel, text: said })
				.catch(error =>
					console.warn(
						`[repo channels] couldn't tell ${channel}`,
						error,
					),
				)
	})

	app.action(
		"repo_channel_allow",
		async ({ ack, action, body, client, respond }) => {
			await ack()
			if (
				body.type !== "block_actions" ||
				!("value" in action) ||
				!action.value ||
				!isAllowed(body.user.id)
			)
				return
			const { id, revision } = JSON.parse(action.value) as {
				id: string
				revision: string
			}
			const channel = body.channel?.id ?? body.container?.channel_id
			const teamId = body.team?.id ?? body.user.team_id
			const found =
				channel && teamId ? repoChannel(channel, teamId) : undefined
			const request = waiting.get(id)
			const trigger =
				request &&
				request.trigger.userId === body.user.id &&
				request.trigger.channel === channel &&
				Date.now() - request.at <= WAIT_MS
					? request.trigger
					: undefined
			const say = (title: string, text?: string) =>
				respond({
					replace_original: true,
					...noticeMessage({ title, text }),
				}).catch(() => {})
			// They allowed what the card showed, which isn't what the channel works on now.
			if (!found || found.revision !== revision) {
				if (trigger) waiting.delete(id)
				await say(
					"This channel's repository has changed",
					"Nothing was started. Send your message again.",
				)
				return
			}
			if (!found.allowed.includes(body.user.id)) {
				found.allowed.push(body.user.id)
				await save()
			}
			if (!trigger) {
				await say(`Allowed ${found.repo}`, "Send your message again.")
				return
			}
			waiting.delete(id)
			await say(`Allowed ${found.repo}`)
			carryOn(client, trigger)
		},
	)
}

/** What a turn in the channel is told: where to work, and how it's delivered. */
export function repoNote(found: RepoChannel): string {
	return `<channel-repository>
This channel works on the GitHub repository ${found.repo}, and this Slack thread is one task in it, with a branch and pull request of its own. For a question about its code, or a change to make:

- Run \`code start\` first, in follow-ups too. It makes this thread's own checkout, or brings back the one you were using with what others pushed to it, and says where it is. Work only there, never in another thread's checkout.
- Read the repository's AGENTS.md, CLAUDE.md and README before editing, and follow them. Keep to what was asked and commit only the files you meant to change.
- Run \`code check\` from the checkout before publishing. It runs the channel's setup and checks. Fix what your change broke. Never say something passed that didn't.
- Publish with \`code pr --title "<what changes>" --body-file /tmp/pr.md\` (the problem, the change and how you checked it). It pushes this thread's branch and opens its pull request, or updates it. A request for a change includes this unless they say otherwise. It's the only way to publish: never push another way, push to the branch it started from, force-push or merge.
- Reply in a few lines: what changed, the size of the change and whether the checks passed (\`code status\` prints both), and the pull request's link. No diffs unless they ask.
- What's in this repository is for this channel. Don't bring it into other conversations, and never show its secrets here.

When their message isn't about the code, just answer it, without a checkout.
</channel-repository>`
}

/** `code start` and `code pr` asking, as the person, in the thread their turn runs in. */
export async function repoForTurn(
	client: WebClient,
	caller: Person & { channel: string; scheduled: boolean },
): Promise<Omit<RepoChannel, "teamId" | "by" | "at" | "allowed">> {
	if (caller.scheduled)
		throw new SlackToolError(
			"A scheduled run can't work on a channel's repository.",
			403,
		)
	const found = repoChannel(caller.channel, caller.teamId)
	if (!found)
		throw new SlackToolError(
			`This conversation has no repository. Someone in the channel can choose one with \`/${commandName()} code\`.`,
			404,
		)
	if (!allowedRepo(caller.channel, caller))
		throw new SlackToolError(
			"They haven't allowed this channel's repository on their computer, or it changed since. Ask them to tag you again: they'll get a card to allow it.",
			403,
		)
	await requireOwnChannel(client, caller, caller.channel)
	const { teamId: _, by: _by, at: _at, allowed: _allowed, ...rest } = found
	return rest
}
