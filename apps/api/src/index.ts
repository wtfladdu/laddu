import { App, LogLevel } from "@slack/bolt"
import { picturesWork, servePicturesAt } from "./appearance"
import { startArtifactSweep } from "./artifacts"
import {
	bridgeGateway,
	nameContainersWith,
	prepareDocker,
	stopOrphanedRuns,
} from "./agent/containers"
import { startDesktopGateway, startDesktopReaper } from "./agent/desktop"
import { loadBotConfig } from "./config"
import { emailWebhook, startEmail } from "./email/intake"
import { loadPlugins } from "./plugins/registry"
import { loadApprovals } from "./slack/approvals"
import { recognizeOwnMessages, userFirstName } from "./slack/context"
import { registerForwarding } from "./slack/forwarding"
import {
	emailRunner,
	registerHandlers,
	resumeInterrupted,
	scheduledRunner,
} from "./slack/handlers"
import { startShareReconciliation } from "./slack/shares"
import { loadCodeChannels, translateCodeChannels } from "./slack/code-channels"
import { loadRepoChannels } from "./slack/repo-channels"
import { loadKeys } from "./slack/keys"
import { loadQuestions } from "./slack/questions"
import { startBotApi } from "./agent/bot-api"
import { startScheduler } from "./scheduler"
import { BunSocketModeReceiver } from "./slack/socket-mode"
import { oauthCallback } from "./slack/user-tokens"
import { prepareApp } from "./web/app"
import { artifactsApi } from "./web/artifacts"
import { automationsApi } from "./web/automations"
import { findBotPicture } from "./web/bot-picture"
import { keysApi } from "./web/keys"
import { logosApi } from "./web/logos"
import { memoryApi } from "./web/memory"
import { pluginsApi } from "./web/plugins"
import { settingsApi } from "./web/settings"
import { skillsApi } from "./web/skills"
import { SlackAutomations } from "./slack/automations"
import { SlackForms } from "./slack/forms"
import { markExistingPeople } from "./slack/onboarding"
import { jobOff, proactiveRunner } from "./slack/proactive"
import { setSystemName } from "./slack/system"
import { runnerCheck, sharedScheduleRunner } from "./slack/shared-schedules"

const config = loadBotConfig()
if (config.reasoningEffort === "low")
	console.warn(
		'[config] CODEX_REASONING_EFFORT is "low"; multi-step Codex turns may stop early. Prefer "medium" or higher.',
	)

// None is needed: a broken one is reported and left out.
await loadPlugins(config)
// Per-user containers from one runtime image.
const runtime = `docker (${await prepareDocker(config)})`
// Socket Mode: Slack connects over a websocket, so no public URL is needed.
translateCodeChannels()
const app = new App({
	token: config.slackBotToken,
	receiver: new BunSocketModeReceiver(config.slackAppToken),
	logLevel: LogLevel.INFO,
})

const auth = await app.client.auth.test()
setSystemName(auth.user ?? "")
const allowed = (user: string) =>
	config.allowedUsers === "*" || config.allowedUsers.has(user)
// Shared channel automations and schedules run as whoever can run them now (#106).
const canRun = runnerCheck(app.client, config, allowed)
const slack = {
	automations: new SlackAutomations(app.client, auth.user_id!, {
		allowed,
		task: scheduledRunner(app.client, config).run,
		runnerCheck: canRun,
	}),
	forms: new SlackForms(app.client),
}
// For laddu's commands that need the bot (`schedule`, a plugin's): on the Docker bridge, where
// containers can reach it.
startBotApi(await bridgeGateway(), { config, client: app.client, slack })
// Container names carry the person's first name, for whoever looks at `docker ps`.
nameContainersWith(userId => userFirstName(app.client, userId))
findBotPicture(async () => {
	const { user } = await app.client.users.info({ user: auth.user_id! })
	return user?.profile?.image_512 ?? user?.profile?.image_192
})
const { slackSignIn } = config
servePicturesAt(config.desktopViewer.publicUrl)
const email = config.email && {
	settings: config.email,
	client: app.client,
	teamId: auth.team_id!,
	isAllowed: allowed,
	run: emailRunner(app.client, config, auth.user_id!),
}
// Mail waits until what the last process left is settled: the provider delivers it again.
let ready = false
if (config.artifacts) startArtifactSweep(config.artifacts)
if (
	config.desktop ||
	config.artifacts ||
	email ||
	slackSignIn ||
	picturesWork()
) {
	// laddu's Home tab in the Slack app, for the gateway's pages to send people back to.
	const appId = await app.client.bots
		.info({ bot: auth.bot_id! })
		.then(info => info.bot?.app_id)
		.catch(() => undefined)
	startDesktopGateway(
		config,
		slackSignIn
			? request => oauthCallback(request, slackSignIn, app.client)
			: undefined,
		appId
			? `slack://app?team=${auth.team_id}&id=${appId}&tab=home`
			: undefined,
		auth.team_id,
		async userId => {
			try {
				const { user } = await app.client.users.info({ user: userId })
				return {
					active: !!user && !user.deleted,
					name: user?.real_name || user?.profile?.first_name || "",
					picture: user?.profile?.image_72,
				}
			} catch (error) {
				// Only Slack saying they're gone ends access; Slack being unreachable doesn't.
				const code = (error as { data?: { error?: string } }).data
					?.error
				return {
					active:
						code !== "user_not_found" &&
						code !== "user_not_visible",
					name: "",
				}
			}
		},
		async (request, path, person) => {
			const deps = {
				config,
				client: app.client,
				automations: slack.automations,
				isAllowed: allowed,
			}
			for (const api of [
				skillsApi,
				keysApi,
				logosApi,
				automationsApi,
				memoryApi,
				pluginsApi,
				settingsApi,
				artifactsApi,
			]) {
				const answer = await api(request, path, person, deps)
				if (answer) return answer
			}
			return null
		},
		email
			? async request =>
					ready
						? emailWebhook(email)(request)
						: new Response("starting", { status: 503 })
			: undefined,
	)
}
if (config.desktop) startDesktopReaper(config)
recognizeOwnMessages(auth.bot_id!, auth.user_id!)
registerHandlers(app, config, auth.user_id!, slack)
if (config.interactionForwarding)
	registerForwarding(app, config.interactionForwarding)
startShareReconciliation(app.client)
// A previous bot process may have left Codex runs going in containers (they hold thread locks).
await stopOrphanedRuns(auth.team_id!)
await Promise.all([
	loadKeys(),
	loadQuestions(),
	loadApprovals(),
	loadCodeChannels(),
	loadRepoChannels(),
])

await markExistingPeople(auth.team_id!)

// Park the previous process’s turns before a reconnect can deliver new messages.
await resumeInterrupted(app.client, config, auth.user_id!)
await app.start()
const scheduled = scheduledRunner(app.client, config)
const shared = sharedScheduleRunner(app.client, scheduled, canRun)
startScheduler({
	...shared,
	off: jobOff,
	run: proactiveRunner(app.client, config, {
		turn: scheduled.run,
		others: shared.run,
		allowed,
	}),
})
await slack.automations.start()
if (email) await startEmail(email)
ready = true
const who =
	config.allowedUsers === "*"
		? "everyone"
		: [...config.allowedUsers].join(", ")
console.log(
	`Listening as @${auth.user} in ${auth.team}; answering ${who}; runtime: ${runtime}.`,
)
// Last, so building it never slows down answering.
if (config.desktop || slackSignIn) void prepareApp()
