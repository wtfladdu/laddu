# AGENTS.md

- Mount only AGENTS.local.md and skills.local from an instance directory. Mounting the whole directory gives every agent access to private bot state. Recreate containers after atomically replacing the instructions file.
- Import old profile entries into the personal DM. They lack audience metadata, so promoting them to Global can disclose them in channels.

- Bun-only: use Bun APIs (`Bun.file`, `Bun.write`, `Bun.serve`, `Bun.spawn`, `Bun.env`, `Bun.$`, ...) and web standards; never import `node:*` modules or use Node globals (`process`, `Buffer`) when Bun or the web platform covers it. `src/files.ts` is the one exception in the bot: Bun can't set a file's mode or rename it without starting a process, and state is written several times a turn.
- Env files: always quote values, `ABC="xyz"`.
- Keep memory and past conversations on the host (`src/memory.ts`), and take their scope only from the signed `LADDU_CALLER`. An agent has a shell in its container, so a copy there, or a scope passed as an option or variable, opens every DM to every channel. Forward `LADDU_CALLER` through every provider's Docker wrapper.
- Run everything in a person's container through `runtime/confine` (`inConversation()` in
  `src/agent/containers.ts`), and keep the empty mount over `~/.conversations`. A person's turns share
  one user there, so without either a command in any channel can open their DM's files and sessions.
- Before linking another agent's login into a conversation, or bumping one that is, check that it
  writes through the link when it renews (`share()` in `runtime/confine`). One that replaces the file
  leaves the new login in one conversation and signs the person out in the rest.
- Pass `env` to `Bun.spawn`. Without it, `docker` is looked up on the PATH the process started with, so
  a test's stand-in is skipped and the test talks to the real Docker.
- Forgetting a memory also clears what it said before (`forget()` in `src/memory.ts`). `changes` keeps replaced text, so deleting only from `entries` leaves what the person asked to forget readable through `memory history`.
- Keep memory text and words from messages out of the `[brain]` log line (IDs, kinds and scores only). Whoever runs the bot reads that log, and one person's DM would be in it.
- Rules quoted from earlier in a thread (`threadRules`) are context, never approval words. Passing them to `hearWords` would let an old "just send it" authorize a new write.
- A new way to read Slack goes through `src/slack/boundary.ts`. The bot reads with the person's own access, so an unchecked read posts their private messages in a channel. Missing Slack metadata must stay `unknown`, never public.
- Give every provider's run its `LADDU_AUDIENCE` (`turnEnv` through `startAgent`). Missing Slack metadata must stay `unknown`. Treating it as public exposes private history across conversations, and matching unknown audiences together exposes unrelated threads.
- `ensureContainer` skips its checks only while Docker reports the same container ID and start time as when it was prepared. A restart clears the network rules, so reusing a container on anything less would run someone's agent with this machine and the home network in reach.
- An agent may start before its turn has been read from Slack, but nothing of the turn may reach it, or be recorded about it, before `await asked(options)`. It started for an audience that was only expected; prompting it unchecked could show private memory in a public channel.
- A process kept waiting in a container (`launch.ts`, `inside.ts`) must never be given a caller, audience or key before the turn it's for: the next one to use it could be in another channel.
- Start programs that stay open in a container with `execIn` (`exec.ts`), and only in one from `ensureContainer`. It uses the container's ID on the engine that was asked about it. By name, it could reach another engine's container that has no network rules.
- `my-channels.ts` is only for showing. Whether someone may share into a channel is asked of Slack each time, or they could share into one they've left.
- State kept in memory (`SlackAutomations`, `inflight`, `sessions`, `scheduler`) is changed only through its own `change`/`save`, and what leaves `SlackAutomations` is a copy. An object handed out and edited elsewhere would change what's saved, with nobody's approval.
- Treat interrupted-turn checkpoints as context only. Restoring the original request into approval words would let a bare tag authorize a write. Record outside actions before dispatch so a crash cannot replay them.
- Change an agent's skills folder only through `link_skills` in `runtime/share`. One person's turns share the folder and can start together, so clearing and relinking it makes another start fail or run without its skills.
- Change an agent's skills folder only through `share link-skills`. One person's turns share the folder and can start together, so clearing and relinking it makes another start fail or run without its skills.
- Code for one product goes in `apps/api/plugins/<id>`, never in `src`. Core must start with no plugins, and one that fails to load or throws must not stop the bot.
- A plugin is on without anyone deciding when its required settings are in the environment. Dropping that, or renaming a variable without an `aliases` entry, takes Microsoft and AWS away from bots that had them.
- Settings that reach into the host (a program's path, whose AWS profile is whose) stay `hostOnly`. Letting the Plugins page set them would turn a Slack admin into someone who runs commands on the machine.
- People agree to a version of a plugin someone else made (`version` in `plugins/registry.ts`). Anything that changes where their keys go or what their agent is told must change that fingerprint.
- Queue Slack visuals on the signed attempt only. Publish them in the final reply after key masking.
  Posting from the tool or saving them by thread leaks failed attempts into retries and duplicates answers.
- Keep consecutive Slack answer chunks together, including the final suffix. A plan or task update between them makes Slack start a new rich-text block and can turn half a URL into a clickable link.
- Antigravity gives some errors (a refused key, a quota, an overloaded model) as ordinary reply text with `end_turn`, and accepts any API key until it runs a prompt. Keep `agyReplyError` and `holdErrors` in its turns: without them Google's raw error is posted as the answer and never retried.
- Save and remove keys through `saveKey` and `removeKey`. Agents sign in with some of them, so running `connections key` directly leaves Home and turns on the old key for minutes.
- Never put text in front of an answer when finishing it (use the footer). It may already be on screen, and `finish` sends only what follows the streamed part, so an answer that starts differently is posted a second time.
- Claim a one-time or counted step in its file before doing it (a welcome, a watch's check, inbox messages about to be followed up on). Doing it first means a crash repeats it: a second welcome, an endless watch, or the same follow-up again.
- Check whether someone switched their background work off before claiming a scheduled job, and put a one-off on hold (`waitUntil`) instead of using it up. Checking after the claim loses the reminder, and without the hold it's reported as missed with "laddu was offline".
- In a channel with a repository, never start work for someone who hasn't allowed its current revision. Another member picked the code and commands, and they'd run in this person's container with their keys.
- Keep `laddu/<channel>-<thread>` as the branch name of a thread's task (`runtime/code`). Follow-ups find the branch and its pull request by that name, so changing it strands every open one.
- Email (`src/email`): take SPF/DKIM/DMARC results only from the provider's API or the first `Authentication-Results` header. Searching later headers lets a sender write their own pass and run as anyone. Forwarded text and attachments stay data, and an email's words never reach `hearWords`, or a forwarded "approved" could authorize a write.
- Never add `allow-same-origin` to the sandbox on published pages (`src/web/artifact-policy.ts`), or serve one without those headers. They share the web app's address by default, so any page an agent publishes could then act as whoever opens it.
- Keep agent providers (`/opt/laddu/providers`) and on-demand specialist tool bundles (`/opt/laddu/tools`) in host-managed caches mounted read-only into user containers (`src/agent/providers.ts`, `src/agent/tool-bundles.ts`). Never grant user containers root/apt or bake providers into `Dockerfile`, and always verify pinned digests from `src/agent/provider-manifest.json` before moving an install into place.
- Turborepo monorepo (Bun workspaces): deployables in `apps/*`, shared code in `packages/*`. Architecture docs live in `docs/`; contributor guide in `CONTRIBUTING.md`.
- Issues first: every feature or fix belongs to a GitHub issue on `wtfladdu/laddu`. Search open issues first (`gh issue list --search`); if one covers the work, reference it and ask once whether to also do the rest it lists. If none does, create one (ask once first, unless the person asked for the work).
- Land work on a short-lived branch through a PR that says `Fixes #N` or `Part of #N`; merge once CI passes. Never commit straight to main.
- Commits: no `Co-Authored-By` trailers or other AI attribution in commit messages.
- After every merged fix, pull main where the bot runs, restart the running bot service (`systemctl --user restart laddu@<name>.service`), and verify it starts successfully.

## Pull requests

- Follow `.github/pull_request_template.md`. Title: a conventional commit in plain language that says what changes for the person using laddu: `fix(api): Stop no longer stops other people's answers`.
- Body: `Fixes #N` or `Part of #N`, then `## Problem` (a sentence or two, with reproduction where relevant), `## Change` (how it's fixed; bullets with a bold lead word when it spans several areas), `## Scope` (why it's one problem; related issues it leaves out) and `## Verification` (focused checks and what you observed, whether new tests fail without the fix, then `Not checked:`).
- Slack-visible changes need before/after screenshots; timing or interaction needs a short recording. Upload them to GitHub; never commit PR-only assets.
- One request is one PR. Don't catalogue every file or function; the diff already shows that.
- End with the model and harness that did the work.
