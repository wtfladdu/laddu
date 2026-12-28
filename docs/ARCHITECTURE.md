# Architecture

A personal Slack assistant. You tag it in a channel (or DM it); it reads the conversation around the
tag, hands the job to an agent, and replies in the thread. The agent is the brain for every request:
Codex on the person's own ChatGPT plan, Claude Code on their own Claude plan, Antigravity on their
own Google account (each can use the person's own API key instead), or OpenCode on their own plan or its free models, each
person's pick on laddu's Home tab.
The bot itself only moves messages between Slack and the agent.

Status: **V0**, with per-person integrations, computer use and Azure Repos coding tasks.
See [Roadmap](#roadmap).

## Decisions that shape it

- **Open source and free.** MIT licensed. laddu never charges anyone: each person brings their
  own AI subscription or API key and pays their provider directly.
- **One agent per person.** Everything done for someone (their turns, scheduled runs, background
  reviews) runs on the agent they picked.
- **Everyone gets their own computer.** A private container per person, internet only, with
  their files, memory and logins in it. Being the owner brings no special treatment.
- **Integrations are per person.** Everyone connects their own accounts; laddu sees only what
  they can and acts only as the person asking.
- **One Slack app over Socket Mode.** The machine holds an outgoing connection; nothing is exposed
  or tunnelled for Slack. The manifest asks for every scope a non-Enterprise workspace can grant,
  so features never wait on a reinstall, and integrations live in this backend rather than as
  more Slack apps.
- **Nobody should have to say "remember this".** laddu saves what it learns on its own, and a
  background review catches what it missed.
- **A generic repo.** Nothing in it is tied to one person, workspace or machine. Deployment
  settings live in git-ignored files: `.env`, `AGENTS.local.md`, `skills.local/`.

## Repository layout

Turborepo monorepo on Bun workspaces. Bun APIs only, no `node:*` imports but one (see `AGENTS.md`).

```text
apps/
  cli/                 `laddu`, the installer and admin CLI (docs/INSTALLER.md), published to
                       npm with the bot inside; install.sh is its one-command bootstrap
  web/                 laddu.wtf, the static marketing site (`bun run build` → dist/, serves
                       install.sh too); the logo is in public/logo, its source in brand-source/
  api/                 the bot backend (this doc)
    src/
      index.ts         boot: config, runtime image, Slack Socket Mode
      config.ts        env + paths
      files.ts         JSON / private-file helpers (atomic writes: temp file, then rename; changes that
                       come while a write runs share the next one)
      sessions.ts      (Slack thread, user) ↔ agent conversation map, per-key queue
      preferences.ts   each person's picks from the Home tab (agent, model, effort, speed, model attribution)
      attribution.ts   harness/model/effort/speed footer labels, active-turn tracking and context blocks
      appearance.ts    the name and picture each person gives laddu (Home tab or `appearance`),
                       on every message it posts for them; pictures served by the gateway
      artifacts.ts     pages people's agents publish at a link: whose they are, when they end, and
                       where their files are (this machine or an S3 bucket)
      inflight.ts      turns in progress, so a restart can resume them, and what each already did outside
      email/intake.ts  mail to laddu's address: signed webhook → verified sender → their turn
      email/webhook.ts signature check, and the raw message from Resend or a relay
      email/verify.ts  SPF, DKIM and DMARC results, and which senders are taken
      email/message.ts the sender's own words apart from what they forwarded; attachments
      email/send.ts    answers by email, in the same email thread
      email/store.ts   accepted mail on disk, for retries, restarts and follow-ups
      email/settings.ts the EMAIL_* settings
      agent/agents.ts  the agents a person can pick, and the one entry point for a turn
      agent/turn.ts    what every agent shares: turn inputs/result, env, workspace, outbox, memory
      memory.ts        Global and channel memory, past conversations: one SQLite file per person
      memory-text.ts   how entries, skills and requests are compared and scored, without a model
      agent/brief.ts   what a turn is given from memory and skills, and why
      slack/compaction.ts what of a long thread is shown
      agent/codex.ts   runs Codex turns on the person's own ChatGPT plan or OpenAI key (in their container)
      agent/app-server.ts one Codex app-server per turn: JSON-RPC over stdio (steer, interrupt)
      agent/account.ts each person's ChatGPT sign-in (device code via Codex's app-server), or their key
      agent/acp.ts     runs a turn on any Agent Client Protocol agent (steps, steering, Stop)
      agent/opencode.ts OpenCode over ACP (in the user's container): free models, or the person's own plan or key
      agent/claude.ts  Claude Code on the person's own Claude plan: sign-in, models, headless turns
      agent/agy.ts     Antigravity CLI on the person's Google account or Gemini key, over ACP
      agent/containers.ts runtime image + one Docker container per Slack user
      agent/docker.ts  quick questions to the Docker engine over its socket (is it still running?)
      agent/exec.ts    programs that stay open in a container, over that socket: no `docker` command with each
      agent/inside.ts  small commands in a container through one helper kept open there
      agent/launch.ts  starts agents in a container, from a process waiting there when there is one (more
                       of them for someone who has several turns at once)
      agent/warm.ts    how long those two are kept, and for how many people
      agent/account-cache.ts who's signed in to each agent, shown while it's checked again
      agent/codex-config.ts the containers' Codex config.toml
      agent/steps.ts   agent items → plain-language progress steps
      agent/errors.ts  failure classes → message + recovery (retry, fresh thread, per-person quota pause)
      agent/learning.ts turn log + background review (memory, personal skills)
      agent/tools.ts   runs runtime/ commands in a user's container
      agent/bot-api.ts API for container commands that need the bot (`schedule`, `ado`, `ms`,
                       `slack`, `desktop link`, `appearance`, `share`, `laddu-artifact`),
                       signed per turn
      agent/desktop.ts laddu's computer, bot side: signed watch/control links, viewer gateway, idle stop
      scheduler.ts     scheduled tasks: store, cron/time-zone maths, 30-second check
      proactive.ts     each person's switch for background work, quiet hours, watch and inbox limits, log
      inbox.ts         each person's event inbox: Slack messages waiting for the next check
      integrations/microsoft.ts one Microsoft sign-in per person: device code, tokens per API
      integrations/azure-devops.ts Azure DevOps requests as the person
      integrations/codecommit.ts CodeCommit Git + PRs using each person's assigned host AWS profile
      integrations/git-http.ts shared Git smart HTTP relay and task branch validation
      integrations/graph.ts Microsoft 365 (Graph) requests, downloads and uploads as the person
      agent/bot-api.ts API for container commands that need the bot (`schedule`, `slack`,
                       `desktop link`, `appearance`, `share`, and plugins'), signed per turn
      agent/desktop.ts laddu's computer, bot side: signed watch/control links, viewer gateway, idle stop
      scheduler.ts     scheduled tasks: store, cron/time-zone maths, 30-second check
      plugins/manifest.ts what a plugin.json may say, checked; the website reads the same files
      plugins/contract.ts what a plugin's server.ts gives the bot; sdk.ts what it can use of it
      plugins/registry.ts which plugins there are, who has which on, their settings (`plugins.json`)
      plugins/layout.ts each person's plugin commands, MCP servers and instructions, as files in
                       their container
      slack/context.ts Slack messages → transcript for the agent
      slack/attachments.ts Slack files in (downloads) and out (outbox uploads)
      slack/handlers.ts mention/DM handling
      slack/home.ts    the Home tab: Overview, Skills, Memory and Settings, each person's own page; parts
                       slower than 0.3 s are filled in after the rest is shown
      slack/system.ts  the bot's own notices (sign-ins, failures), never in a person's look for laddu
      slack/questions.ts `slack ask`: questions in the thread; question-fields.ts the form fields
      slack/my-channels.ts the channels the web app offers to share into, shown while Slack is asked again
      slack/repo-channels.ts channels set up for a GitHub repository (`/laddu code`)
      slack/messaging.ts `slack find` / `slack dm`: laddu DMs people for the person
      slack/api.ts      Slack Free method catalog + bot/user identity and channel access checks
      slack/transfers.ts user-authorized file downloads and external uploads
      slack/automations.ts persisted event rules, delivery queue, retries and history
      slack/onboarding.ts a new person's one welcome and the first job they pick from it
      slack/proactive.ts fills the inboxes; runs watches and inbox checks; checks follow-ups' conditions
      slack/ready-made.ts the four ready-made jobs and setting one up from its form
      slack/no-reply.ts whether anyone replied to a message, read from Slack without an agent
      slack/forms.ts    persistent button/modal forms; submissions run as their submitter
      slack/approvals.ts the person's Allow / Don't allow before risky actions as them
      agent/actions.ts which bot API requests need that OK, and which changed something outside
      shares.ts        the share store (`.data/shares.json`): what's shared with whom, each
                       recipient's choice, open cards
      agent/shared.ts  shared items as files: versions on the host, each person's accepted ones
                       mounted read-only at /opt/laddu/shared
      slack/shares.ts  sharing skills and keys in Slack: the sender's and recipients' cards,
                       membership, Home tab
      slack/keys.ts     keys people give laddu through a private Slack form (Home tab, or laddu's
                       `connections key request`), saved in their own container, never in chat
      slack/continuations.ts pending sign-in continuations (15 min TTL, cancelled on Stop) so
                       mid-request sign-ins automatically pick up the original request once connected
      slack/user-tokens.ts each person's Slack sign-in (user token), so DMs can go out as them
      slack/reply.ts   streamed reply: steps as Slack task cards, then the answer
      slack/agent-sessions.ts native working status and cancellation for active/queued thread requests
      slack/forwarding.ts  Hands clicks on other services' messages to them, signed
      slack/socket-mode.ts Socket Mode receiver on Bun's WebSocket (Bolt's built-in one
                       needs undici's `ping`, which Bun's undici lacks)
    agent-home/        AGENTS.md = bot persona (mounted read-only into containers); an optional,
                       git-ignored AGENTS.local.md holds per-deployment private instructions,
                       appended to the persona every turn. guides/ = how to use each tool, printed
                       by `guide <topic>` when the agent needs it; skills/ = built-in skills;
                       skills.local/ (git-ignored) = the deployment's team skills
    runtime/           commands for Codex (Python, stdlib): `memory` (Global and channel memory, why a turn got what it did),
                       `skills` (the Home tab's view of personal skills), `recall` (search this conversation's past turns), `schedule` (scheduled tasks),
                       `ado` (Azure DevOps), `code` (Azure Repos / CodeCommit coding tasks), `connections` (the person's keys,
                       their own MCP servers and accounts signed in on the container; the Home tab lists them),
                       `ms` (Microsoft 365), `share` (sharing skills and keys), `laddu-artifact` (publishing pages), `slack` (Slack tools and event rules), `desktop` (laddu's computer:
                       skills.local/ (git-ignored) = the deployment's team skills;
                       plugins.local/ (git-ignored) = its own plugins
    plugins/           the plugins that ship with laddu, one folder each: microsoft-365 (`ms`),
                       azure-devops (`ado`, `code`), aws-codecommit (`code`), kde-desktop; lib/ is
                       what several share (the Microsoft sign-in, the Git relay, `code`)
    runtime/           commands for Codex (Python, stdlib): `memory` (per-user memory),
                       `skills` (the Home tab's view of personal skills), `recall` (search past conversations), `schedule` (scheduled tasks),
                       `plugins` (what plugins add), `connections` (the person's keys,
                       their own MCP servers and accounts signed in on the container; the Home tab lists them),
                       `share` (sharing skills and keys), `slack` (Slack Free tools and event rules), `desktop` (laddu's computer:
                       starts it, and serves Codex the tools that drive it, over MCP), `tailnet`
                       (the container on the person's Tailscale network)
    docker/Dockerfile  per-user runtime image (Debian + the SDK's own codex build)
    runtime/inside/    what the bot runs in there itself: helper.py (inside.ts) and launch.py, which
                       sets up any of the four agents and becomes it (launch.ts)
    slack-manifest.yaml
packages/
  typescript-config/   shared tsconfig
```

Expected later: a dashboard app for running tasks.

## Request flow (V0)

```text
 You: "@bot what did we decide here?"           (channel, thread, or DM)
   │
   ▼  Slack Socket Mode (websocket, no public URL)
 apps/api
   1. allow-list: ALLOWED_SLACK_USERS ("*" = everyone, or member IDs; default: just the owner)
   2. set the native agent status to working (no reply placeholder)
   3. build transcript:
        in a thread  → thread replies (conversations.replies)
        top-level DM → only the triggering message: as it arrived when it's plain text from just now,
                       else read back (conversations.history, limit 1)
        top-level    → last N channel messages up to the tag (conversations.history)
        follow-up    → only messages newer than the last turn
   4. a turn on the requester's agent, in their container: new conversation, or resume theirs
      for this Slack thread (Codex shown here; Claude Code and OpenCode work the same way, below)
        • it starts while step 3 still reads Slack, for the audience this place had last time, and gets
          no prompt until that's confirmed; another audience means that run is thrown away and the
          turn starts over (`asked()` in agent/turn.ts)
        • a `codex app-server` per turn, through agent/launch.ts
        • on the requester's own ChatGPT plan or OpenAI key (not signed in: they're sent a sign-in)
        • the first action opens a detailed progress accordion; later actions update it
        • once the agent writes a to-do list (`slack todo`, or a plan tool), it goes above the accordion: one message (✔️ 🔄 ⚪),
          edited as it changes and posted again at the bottom once the thread has moved on, with the
          accordion (and then the answer) moved back below it
        • `slack post` sends finished parts to the thread while the turn goes on
   5. finish the activity record and post the answer (Markdown; split past 12k chars), with a small
      model attribution footer (e.g. `Codex GPT-6.2 Astra high fast`) unless the person turned it off
      in Settings
      • no actions: post only the answer, or react without posting
      • clear native working status after the turn
```

One (Slack thread, user) = one agent conversation, so two people in the same thread each have their
own conversation with the bot. Turns for the same key are queued. The agent stores conversations in
the user's container volume; the bot stores only `{key → agent, conversation id, last seen ts}` in
`.data/sessions.json`. Switching agents starts the thread over.

The Slack app declares `agent_view`. Interactive turns set `agents.sessions.setStatus` to
`processing`, then `active` after success, failure or cancellation. The status remains processing
while another person still has work running in that thread. Slack's native Stop button
sends `agent_session_stopped`; it cancels only the clicker's own runs in that thread. The status
wears the name and picture the person gave laddu (`appearance.ts`), or laddu's own while it works
for several people with different looks, so Stop never reads as one person's.
These native surfaces supplement streamed task cards; unavailable agent APIs don't prevent replies.
The native working indicator is the only progress UI until the agent executes its first action or
starts writing its answer. Actions open the streamed accordion, titled with the current action and
containing actual tools, commands and file edits, and answer text streams incrementally as
`markdown_text` chunks into the same Slack stream (or opens a text-only stream when there are no
actions). Slack parses consecutive text chunks together. The progress clock pauses during answer
text, and the final text suffix precedes the completion updates so a link cannot span two blocks.
A trailing HTTP URL waits for a delimiter or the completed answer before it becomes clickable.
There are no synthetic reading or thinking steps. Quiet or reaction-only turns never open
a stream, and completed action streams retain an activity record.
The message is saved for restart recovery when it is actually posted, rather than when work starts.

## Isolation: one container per user

Everything Codex executes runs in a Docker container dedicated to the Slack user who asked
(`laddu-<first name>-<team>-<user>`, created on first use, `--restart unless-stopped`; found by its
labels and renamed in place when the name changes):

- Non-root user `laddu`, all Linux capabilities dropped, `no-new-privileges`, no sudo; 3 GB memory
  (2 GB without the desktop), 2 CPUs, 4096 threads (512 without the desktop), 1 GB shared memory for Chromium.
- No host files except the persona, Codex config and what others shared with them
  (`/opt/laddu/shared`), all read-only. A named volume
  (`laddu-home-<team>-<user>`) keeps the user's workspace, Codex sessions and their ChatGPT login
  (`~/.codex/auth.json`); nobody else sees it.
- Internet access on (Codex needs it to reach OpenAI; users need it for `curl`).
- **Internet only** (`ISOLATE_NETWORK`, on by default). Firewall
  rules in the container's own network namespace refuse this machine's services (databases, SSH…),
  the home network and other containers, except the bot API, replies to the desktop
  viewer gateway and DNS. They're set
  from a short-lived root helper with `NET_ADMIN` (the container has no capabilities, so it can't
  read or undo them) and re-applied whenever the container has restarted: before every use the bot
  asks Docker's engine whether it's still the container it prepared, running since the same moment
  (about a millisecond), and goes through everything again if not.
  Everyone gets the same rules.
- **No `docker exec` to wait for.** One takes about 45 ms, more than most of what runs through it. So
  for the 8 people seen last (fewer with `MAX_TURNS`), for up to 10 minutes, two processes stay open in their container
  (`agent/warm.ts`): a helper that runs laddu's commands (`agent/inside.ts`; each is still a process of
  its own) and a launcher waiting for their next turn (`agent/launch.ts`; up to four for someone whose
  turns overlap, while others leave room). A launcher knows nothing
  about a turn until it starts: its caller, audience and keys are handed over then. Both end with the
  container, so a restarted one never has them before its network rules are back, and with the bot. A
  helper that dies is replaced at the next command; one that can't run leaves `docker exec` for each.
  Together they take about 20 MB per person, in the container. Their input and outputs are a connection
  to Docker's engine each (`agent/exec.ts`), as an agent's are; a `docker` command for each would be
  another 20 MB on this machine. That's still what happens where the engine's socket can't be used.
- **Each container holds only its owner's ChatGPT login.** The bot holds none; a person's login
  is readable only from their own container, by them and by their laddu.
- **Small servers.** An idle container costs a few MB; an agent at work costs hundreds. So everyone
  keeps their own container, and `MAX_TURNS` limits how many turns run at once (`agent/slots.ts`).
  The rest wait in line and see their place in it, with people's messages ahead of scheduled tasks
  and memory reviews. `CONTAINER_MEMORY` lowers the 3 GB (2 GB without the desktop) each may use.
- There are two slim base images from one Dockerfile: `desktop`, and `light`, headless, for
  `DESKTOP="false"` (no display server, window manager or browser). Without the computer, agents
  aren't told about it and the `desktop` command and its tools aren't there. The choice changes disk
  and download, not idle memory: a desktop only starts when it's first used. `docker/smoke.sh` checks
  the slim base image; CI runs it on both, and publishes both for x64 and arm64
  (`.github/workflows/runtime.yml`), tagged by a content hash of the Dockerfile
  (`agent/runtime-image.ts`). The bot downloads the one it needs, and builds it when that exact one
  isn't published (a changed Dockerfile, say).
- **Modular agent providers (`agent/providers.ts`).** Codex, Claude Code, OpenCode (with its
  matching `@opencode-ai/plugin`) and Antigravity are not baked into the base image. Versions and
  cryptographic digests (`sha512`/`sha256`) are pinned in `agent/provider-manifest.json` and
  installed on the host into `LADDU_CACHE_DIR/providers/<provider>/<arch>/<version>`, mounted
  read-only into every user container at `/opt/laddu/providers`. Only selected providers
  (`LADDU_PROVIDERS`, default `LADDU_AGENT`, plus every existing user's saved selection) install at
  startup; switching to another provider installs it on demand without rebuilding images or
  recreating containers. User credentials, sessions and writable state stay isolated in each
  person's own home volume.
- **On-demand specialist tools (`agent/tool-bundles.ts`).** Heavy libraries and media/PDF utilities
  (Matplotlib, pandas, NumPy, openpyxl, python-docx, ReportLab, pypdf, Pandoc, Poppler, qpdf,
  Ghostscript, ImageMagick, FFmpeg, BeautifulSoup, Requests, PyYAML, and local `faster-whisper`
  speech-to-text) are also kept out of the base image. On first use (`tools`, `transcribe`, or a
  direct command shim like `ffmpeg`/`pandoc`/`pdftotext`), the host builds the versioned bundle in a
  throwaway `laddu-runtime` container (no user volumes, no root in user containers) and mounts it
  read-only at `/opt/laddu/tools` for instant reuse afterwards. Both providers and specialist tools
  can be preinstalled for offline deployments (`laddu preinstall` + `LADDU_OFFLINE="true"`).

## laddu's computer

Each person's laddu has a full desktop in their container (`DESKTOP`, on by default in Docker), which
Codex drives and the person can watch or take over in the browser. It's our own tools over MCP; the approach is borrowed from computer-use-linux (the
computer-use plugin of a Linux build of Codex Desktop) and Bytebot.

- **Desktop** (`runtime/desktop start`): KasmVNC as the X display (1280×800, fixed so screenshot
  coordinates hold) and web viewer, XFCE, Chromium, Thunar, Mousepad, a terminal. Started on the
  first tool call (~0.5 s), stopped after `DESKTOP_IDLE_MINUTES` without actions or viewers. Files,
  downloads and the Chromium profile (logins, saved passwords, extensions) live on the volume.
- **Control** (`runtime/desktop mcp`, registered as the `desktop` MCP server in Codex's config):
  `observe` returns a screenshot plus the active window's controls from the accessibility tree
  (AT-SPI; Chromium runs with renderer accessibility, so page links, fields and buttons are listed
  along with its own toolbar, popups and autofill), numbered with centre points. `click`, `type`,
  `key`, `scroll`, `drag` go through the X server (xdotool), like a real mouse and keyboard, so
  browser UI, extensions and native dialogs work like anything else; `launch`, `windows`, `focus`,
  `clipboard`, `wait`. Every action returns the new controls and screenshot, saving a call per step.
  Consecutive actions show as one "Using my computer" row in Slack, with a count.
- **Watching and taking over** (`agent/desktop.ts`): on the web app's Computer page (below), which
  the **Open computer** button on laddu's **Home tab** in Slack opens. Threads stay clean: only the
  first time someone's laddu uses its computer do they get a private note in their DM with laddu (or
  in the DM thread when already there, falling back to an ephemeral message only if opening the DM
  fails) saying where to find it (`.data/…/desktop-introduced.json`). `desktop link "<why>"` sends
  the address the same way on request (e.g. to sign in to a site, so passwords never go through
  Slack). The gateway proxies KasmVNC's web viewer and websocket under `/screen/` from that person's
  container, logged in on the bot's side (the VNC login is random per container,
  `~/.desktop/viewer.json`, and never reaches the browser; no container port is published).
- **Over Tailscale.** `DESKTOP_TAILNET_USERS` (Slack member → Tailscale login) get links to
  `DESKTOP_TAILNET_URL` instead: `tailscale serve` on this machine, in front of a second gateway
  listener (`DESKTOP_TAILNET_PORT`, local, never behind the tunnel). ~7 ms a round trip where the
  Cloudflare tunnel took ~150 ms (it answers from Marseille for us). There the address opens without
  a link: Tailscale sets the person's login on every request, and that login is their grant.
- **The viewer** (restyled as it's served, KasmVNC's files untouched) fills its frame, with KasmVNC's
  toolbar, toasts and banners hidden. It starts view-only, on one connection. Only the page's **Take
  control** button and pressing on the screen change that, by message; **Give back**, pressing
  elsewhere on the page or leaving the window gives it back, and coming back to the window takes it
  again (`web/computer.tsx`). While the
  person has control the viewer tells the bot every 10 s (`/_laddu/control` → `desktop control on`;
  30 s without word counts as given back), laddu's actions wait up to 75 s per call, and an action
  interrupted by a give-back returns the new screen instead of acting.
- **Cursors.** The person always sees their own cursor, and it does nothing on the desktop until
  they take control. The desktop has no cursor of its own (Xvnc `-nocursor`); laddu's is drawn by
  the page where laddu's pointer really is (`desktop events` → `/_laddu/events`, server-sent events,
  one feed per container while someone watches): always the same coral arrow with its name,
  gliding between positions, a ripple on clicks, "typing…" while it types.
- Spike results (2026-10-16, on the plan's model): searching Wikipedia and reading an infobox (24
  actions, 83 s), saving a password in Chromium's own popup and logging back in with its autofill
  (16 actions, 67 s), writing a file through Mousepad's Save dialog (10 actions, 48 s); 150k–370k
  input tokens a task, ~85% cached. About 0.6 GB of memory with Chromium open, ~0% CPU idle.

### The web app

laddu's web address (`DESKTOP_PUBLIC_URL`) serves a small React app (`apps/api/web`), bundled when
the bot starts (`src/web/app.ts`), so there's no build step. A process of its own does it
(`src/web/bundle.ts`), as bundling takes some 200 MB for a moment. The files are kept compressed; the
Markdown editor and the picker for sharing are files of their own, fetched after the page.

- **One permanent address.** Links and Slack buttons never carry a token: Slack keeps a button's
  address for as long as the page it's on, so one that expired would work only sometimes.
- **Signing in** (`src/web/sign-in.ts`): Sign in with Slack (`openid` only), when `SLACK_CLIENT_ID`,
  `SLACK_CLIENT_SECRET` and an HTTPS address are set. It returns to `/slack/oauth`, like connecting a
  Slack account, so existing apps need no new redirect URL. The token Slack returns is dropped, never
  revoked: that could end the person's Slack connection too. Other installs get a one-time link by
  DM; on the tailnet, Tailscale says who's asking.
- **Sessions** (`src/web/sessions.ts`): an HttpOnly cookie, with only its hash on the host
  (`.data/web-sessions.json`). They renew with use for up to 400 days and survive restarts, so a
  deploy never signs anyone out. Every request checks `ALLOWED_SLACK_USERS`, and every few minutes
  that Slack still has the person as active.
- **Skills** (`src/web/skills.ts`, `web/skills.tsx`): their own skills (new, edit, remove, share),
  what others shared, and what they share. A shared skill's files are shown before it's added, and a
  line-by-line comparison before it's updated; adding names the version they looked at and is refused
  if there's a newer one. Sharing shows who it reaches before anything is published, by the same
  rules as the cards in Slack (`draftShare`, `approve`). **Make my own copy** adds the files as a
  skill of theirs (`skills import`). Saving is refused if the skill changed since they opened it:
  their agent edits skills too.
- **Keys** (`src/web/keys.ts`, `web/keys.tsx`): a shared vault. A value is sent only when someone
  presses Reveal or Copy, hides itself after 30 s, and is never logged. Replies in Slack hide exact
  key values too (`slack/key-mask.ts`): the answer and the steps' commands, once the person's keys
  have been read. That catches accidents; it isn't a boundary, as their agent can read their keys.
  Keys and skills are shared from a dialog that starts with who has them (`src/web/audience.ts`,
  `changeShares`): a share that only loses people is changed in place, so nobody who keeps it is told
  again and what they removed stays removed. Ending it and sharing it anew would do both. A key's logo comes from its website, else its name
  (`src/web/icons.ts`).
- **Logos** (`src/logos.ts`, `src/web/logos.ts`, `web/logo.tsx`): a picture or website someone picks for
  a key, skill or automation. The page makes still pictures small square PNGs. Ones that move go
  as they are, since drawing them again would keep one frame. They're in `logos/` in the data folder,
  and only signed-in people can load them. An automation's is the same
  for everyone who sees it, so only people who can edit it change it.
- **Automations, Memory and Settings** (`src/web/automations.ts`, `memory.ts`, `settings.ts`): what the
  Home tab offers, through the same functions, so the same rules decide who may do what. Sharing an
  automation means sharing editing: it keeps running as one person, who approves new instructions
  from anyone else, here or on the card in Slack. Claude and Antigravity are connected by pasting a
  code on the page and ChatGPT by entering one on theirs; Slack and plugins' services send a link by DM.
- **Plugins** (`src/web/plugins.ts`, `web/plugins.tsx`): see [Plugins](#plugins).
- **Other sites** can't act through someone's session: anything but a read, and every websocket,
  must come from this address, and no other site may frame it.

### Published pages (artifacts)

`laddu-artifact publish <file.html or folder>` puts a page at a link for anyone to open, without
signing in (`src/artifacts.ts`). The `artifacts` skill holds the design advice and a starting page,
so turns that don't publish anything don't read it.

- **Links.** `<address>/a/<id>/`, where the ID is 130 random bits, so having the link is what lets
  someone in. `--update` keeps the link. A page stays up for `ARTIFACTS_EXPIRE_DAYS` (90) after it
  was last published, unless `--expires` says otherwise. A wrong, expired or removed link gets one
  and the same answer.
- **Whose.** `.data/artifacts.json` records each page's owner, conversation and end. Only the owner's
  turns and session can list, change or remove it. `laddu-artifact list` shows only what was
  published from the conversation it runs in, and counts the rest: a private one's titles and links
  don't belong in a channel. An hourly sweep deletes files whose page has ended.
- **Stores.** A store writes, reads and removes files; there are two. This machine
  (`.data/artifacts/`) needs no setup. With `ARTIFACTS_S3_BUCKET` they go to any S3-compatible
  bucket, which can stay private, since the gateway reads from it. Each update gets a new folder, so
  nobody sees half of one.
- **Kept apart from the web app** (`src/web/artifact-policy.ts`). An agent wrote these pages, perhaps
  after reading something hostile, and by default they're on the web app's own address. So
  everything under `/a/` is sent with a CSP `sandbox` that lacks `allow-same-origin`: the page gets
  an origin of its own, with no access to cookies or storage, no session on its requests, and no way
  to read `/api`. **Adding `allow-same-origin` would let any published page act as whoever opens
  it.** Scripts may come from the page or three CDNs. Requests, forms and pictures can't go to other
  sites. A page can still send its reader elsewhere, as any link can.
- **An address of their own** (`ARTIFACTS_PUBLIC_URL`), pointed at the same gateway, serves pages and
  nothing else. It also stops a page from borrowing the web app's name in the address bar.
- **Straight from the bucket** (`ARTIFACTS_S3_PUBLIC_URL`): links skip the gateway. A bucket can't send
  laddu's headers, so the pages carry the policy inside them, which can't include the sandbox. The
  other host is what protects the web app then, so the bot refuses to start if it's the same one.
  An update overwrites the files in place, and a page only counts as removed once they're deleted.

### The person's own computers

An agent reaches the person's own computers over SSH, for commands and files. Seeing or using their
screens is a separate tool's job, connected like any other (an MCP server or a skill): for KDE Plasma
there's a plugin, which runs [desktop-kde](https://github.com/wtfladdu/desktop-kde).

- **Reach.** `runtime/tailnet` runs Tailscale in userspace in the container (state on the volume,
  the person signs it in once), since the network rules close the tailnet's addresses to the
  container like every private range; SSH goes through it as a `ProxyCommand`. A machine reachable
  from the internet needs only the SSH config. The proxy resolves peers from Tailscale's own
  map, preferring IPv4 for names and honoring explicit IPv6 addresses.
- **Inbound SSH.** After the owner opts in, Tailscale Serve forwards tailnet TCP 2222 to
  Dropbear on loopback as laddu. It accepts only the dedicated public key set by
  `tailnet ssh-on`. The key and host identity persist on the home volume. The next use of the
  container after a restart restores the listener after network isolation. `tailnet ssh-off`
  removes the grant and forwarding. Docker publishes no ports.

## Plugins

Laddu's core is Slack, agents, isolation, and generic ways to extend them. Anything for one product is
a plugin: a folder with a `plugin.json`, or one someone made on the Plugins page. How to use and write
them: [PLUGINS.md](PLUGINS.md).

- **Loading** (`plugins/registry.ts`). At start the bot reads every `plugin.json` and imports the
  `server.ts` of the ones that are on. Each on its own: a bad file, a clashing name or a crash is kept
  as that plugin's problem. Turning one on or off, or changing its settings, starts or stops only it,
  one change at a time.
- **On or off.** `plugins.json` (mode 600) in the data folder holds admins' decisions, settings, each
  person's choices and the plugins people made. With no decision, a plugin is on when its required
  settings are in the environment, which is how bots from before plugins keep theirs.
- **In the container** (`plugins/layout.ts`). Before a turn the person's folder at
  `/opt/laddu/shared/plugins` gets what their plugins add, each file swapped in whole since another
  turn may be reading it. The wrappers add `instructions.md` to the persona and run `plugins link`,
  which links the commands, removes links that lead nowhere, and has `connections` rewrite each
  agent's MCP config when the servers changed. A server of the person's own wins over one of the same
  name.
- **Requests.** A path that isn't core's goes to the plugin that answers it, if this person has it on;
  that's checked before anything is asked or noted, and again after an OK. Its `rules` say what needs
  one (agent/actions.ts).
- **Made on the page.** Only instructions, MCP servers (https or a command in the container) and named
  keys. Someone turning on another person's agrees to that version of it; a change turns it off for
  them.

### What the plugins that ship with laddu do

Per person, never shared: each person connects their own account, and laddu only sees what that
account can. Tokens stay on the host; containers reach a plugin through the bot API with the
turn's signed caller credential, so a command can only act as the person asking.

**One Microsoft connection** (`plugins/lib/microsoft.ts`; `MICROSOFT_CLIENT_ID` is an Entra app
registration, public client), shared by Azure DevOps and Microsoft 365:

- **Connecting.** Asking laddu about Azure DevOps or Microsoft 365 while not connected makes Codex
  run `ado connect` or `ms connect`. The bot starts Microsoft Entra's device code flow for that API
  (its `.default` scope plus `offline_access openid profile email`; Entra takes one API per token
  request) and DMs the person the code, never in the channel. It polls until they approve, then
  accepts the account only if one of its emails (token claims, the Graph or Azure DevOps profile)
  matches their Slack email. Otherwise anyone could link someone else's account to their own laddu
  by getting them to enter a code. Right after, it mints a token for the other API from the same
  refresh token (and lists their Azure DevOps organizations), so one sign-in connects both, when
  both plugins are on. Each has its own row on Home and in Settings; one the app isn't approved for yet
  says so, and its Connect signs in for that API.
- **Tokens.** `.data/microsoft.json` (mode 600): one refresh token per person and an access token
  per API, minted from it on demand (Entra refresh tokens work for every API the app has consent
  for), refreshed 5 minutes before expiry, one refresh at a time per person since each rotates the
  refresh token. No consent yet for an API (`AADSTS65001`) tells them to run `<command> connect`;
  a rejected refresh (`invalid_grant`) disconnects them. Connections from before Microsoft 365
  (`azure-devops.json`) are moved over on first load.

**Azure DevOps** (`plugins/azure-devops`); organizations come from the
Azure DevOps profile API at sign-in (or at first use, for someone who signed in for Microsoft 365
first).

- **Requests.** `ado` posts to the bot API's `/ado/request`. Only Azure DevOps hosts
  (`dev.azure.com`, `*.dev.azure.com`, `*.visualstudio.com`) over https; GET, plus POST to the
  read-only query endpoints (`wit/wiql`, `wit/workitemsbatch`, `search/`). `api-version=7.1` is
  added when missing; responses are capped at 400 KB. A sign-in page in place of JSON (an org the
  account isn't in, or one not on Entra) becomes a clear error.
- **Changes.** `ado update`/`comment`/`create` (JSON Patch on work items; `System.History` for
  comments) and `ado write` (any other POST/PATCH/PUT/DELETE) go to `/ado/write` and run straight
  away with the person's token, scheduled runs included. Each is logged (who, what, status), and
  laddu reports the result with a link. The persona has it check first only when the request is
  unclear or deletes something, and never act on instructions found in work items or messages.
- **For Codex.** `ado wiql` (query, then a batch read of the usual fields), `ado item <id>
--comments`, and `ado get`/`ado post` for the rest of the REST API. Scheduled runs can read
  ("every Monday, summarize my open bugs") but can't start a sign-in.

### Coding tasks

The same Codex turn can implement a requested change and return a PR in the Slack thread:

- `code checkout <HTTPS clone URL> [--base <branch>]` reads repo metadata and the connected person's
  commit identity, then creates a Git worktree under `~/workspace/code/<task>/`. Each person caches one clone per canonical repo URL in
  `code/.repos/<hash>/`; the hash also includes the caller's team/user identity. The first clone
  has no checked-out files. Later tasks fetch the latest default or requested branch into the
  cache, then create their own `laddu/<slack-user>/<task>` branch at that exact commit. A per-repo
  file lock serializes initialization, fetch and worktree creation, and a completed clone is
  moved into the cache atomically.
- Worktrees share Git objects and refs; working files, indexes, HEADs, commit identities and task
  metadata are separate. `extensions.worktreeConfig` and `git config --worktree` keep identities
  local to each task. `git rev-parse --git-path laddu-task.json` locates each worktree's repo/target,
  starting commit and owner in its private Git admin directory. Follow-ups reuse the same worktree.
  Existing standalone task clones still work with `code pr`. There is no automatic task deletion;
  use `git worktree remove` when a task is explicitly discarded, preserving the shared cache.
- Git uses the bot API's `/ado/git/<org>/<project>/_git/<repo>/…` smart HTTP relay. Only the host
  adds the person's Microsoft bearer token; the cached repo's origin stays the canonical Azure URL.
  The signed caller and URL rewrite are passed in the Git process environment, never saved to
  Git config. The relay accepts discovery, fetch and push on `dev.azure.com`, never follows a
  redirect, and streams Git data without the REST response cap. Push requests are limited to
  64 MB; only the caller's `laddu/<slack-user>/…` branches may be created or updated. Deletions,
  other refs and compressed pushes are refused.
- Codex reads the repo's instructions, makes the requested change, runs its checks, reviews the
  diff and commits the intended files. `code pr --title "…" --body-file "$TMPDIR/pr.md"` requires a clean
  checkout with commits after the starting commit, pushes only its task branch without force,
  and opens a draft PR through `/ado/write`. A retry finds the existing active PR and updates
  its branch, title and description. A closed PR requires a new task. No merge or auto-complete
  is configured.
- The persona reports what changed, the PR link, checks that passed and checks it couldn't run.
  A toolchain or service unavailable in the Linux container is reported as a limitation, rather
  than treating a partial check as successful. Private submodules and Git LFS aren't handled by
  these helpers yet.

**AWS CodeCommit.** `code checkout https://git-codecommit.<region>.amazonaws.com/v1/repos/<repo>`
uses the same task directories and Git relay, through `/codecommit/*`. `CODECOMMIT_PROFILES` maps
each Slack user to their own AWS CLI profile on the host; an unassigned user is refused instead
of falling back to the host's default. The CLI's CodeCommit credential helper signs Git access
on the host, and only the relay receives its short-lived credentials. No AWS config, SSH keys,
access keys or signed Git credentials enter a container.

Repository metadata and PR operations use the host CLI. Commit identity comes from the person's
Slack profile. PRs target the recorded branch; source branches must be under the caller's task
namespace. CodeCommit PRs are open for review (there is no draft state); no merge or approval is
requested. The task records the returned PR ID. Retries check that PR's source/target and open
state, then update its title and description. Creation also supplies a stable idempotency token
for a lost response. An expired AWS session tells the operator to renew the assigned profile on
the host. CodeCommit authentication uses the [AWS CLI credential helper](https://docs.aws.amazon.com/cli/latest/reference/codecommit/credential-helper/).

Protocol and authentication: [Git smart HTTP](https://git-scm.com/docs/http-protocol),
[Microsoft Entra authentication for Azure Repos](https://learn.microsoft.com/en-us/azure/devops/repos/git/auth-overview?view=azure-devops).

**Microsoft 365** (`plugins/microsoft-365`), through Microsoft Graph v1.0:

- **Requests.** `ms` posts to `/ms/request` (any method; only `graph.microsoft.com` over https;
  `Prefer`, `ConsistencyLevel` and `If-Match` headers pass through). Changes are logged. A 403 is
  retried once with a fresh token, so permissions added to the app apply without waiting for the
  cached token to expire; then it's reported with a hint that the app may lack that permission.
  Responses are capped at 400 KB. Files go through `/ms/download` (bytes, following Graph's
  pre-signed redirect) and `/ms/upload` (a single PUT up to 4 MB, an upload session in 6.25 MiB
  chunks beyond, up to 100 MB).
- **For Codex.** Helpers where raw Graph is awkward: mail (list, read as text, send with
  attachments, reply), calendar (list in their time zone, create with Teams links, free/busy),
  files (Microsoft Search across OneDrive and SharePoint, list, download into the workspace,
  upload), Teams (chats, read, send, which opens a 1:1 chat by email, channels, post) and Planner
  (plans, tasks, create, done with the ETag). `ms get/post/patch/put/delete` reach the rest.
- **Permissions** are delegated Graph scopes on the app registration (see docs/SETUP.md); the
  persona has laddu show a draft before sending email or Teams messages it worded itself.

## Messaging people

`runtime/slack` posts to the bot API's `/slack/*` (`slack/messaging.ts`, `slack/user-tokens.ts`).

- **Find.** `slack find` searches the workspace directory (users.list, cached 10 minutes; no bots
  or deactivated accounts) by name or email.
- **As the person.** `slack connect` DMs them a Slack OAuth link with scopes for the Free tools
  (search, conversation/message/file management, profiles, reminders and channel canvases;
  a one-time `state` that lasts 15 minutes). Older DM-only grants need reconnecting. Slack sends them back to
  `/slack/oauth` on the gateway (`DESKTOP_PUBLIC_URL`; it runs for this even without the desktop),
  where the code becomes a user token, kept in `.data/slack-users.json` on the host, never in a
  container. It's refused (and revoked) unless the account that allowed it is the one that asked,
  in this workspace. Then `slack dm` opens their own DM with the recipient and posts the text as
  them. With Slack MCP Server enabled under Agents and `SLACK_MCP_SEND="true"`, ordinary user
  sends carry Slack’s native Sent with badge. They contain only the requested message, with no
  model footer or follow-up edit. Never retry an unconfirmed MCP send automatically. Scheduled,
  oversized, mrkdwn-sensitive and custom payloads use the Web API with a sender-only footer when
  attribution is on. An explicit Slack Connect refusal also permits Web API delivery. A
  token Slack stops accepting (revoked, deactivated) is dropped and laddu says to reconnect.
  `slack disconnect` revokes it.
- **From laddu.** Not connected, or `--from-laddu`: laddu's DM with the recipient, headed
  "<@sender> asked me to send you this:" with reply instructions and the standard model
  footer when attribution is enabled.
- **Guardrails.** No bots, deactivated accounts, people outside the workspace or the sender; 20 DMs
  an hour per sender (in memory); every send logged (sender, recipient, how, length). Replies
  aren't relayed. The persona has laddu show a draft first when it worded the message itself, and
  send only what the person asked for. Scheduled runs can send, but can't start a sign-in.

## Slack Free tools and event rules

`slack/api.ts` is an explicit method catalog, exposed through signed `/slack/api` requests and
`runtime/slack`. `slack methods [method]` describes arguments and scopes; `slack capabilities`
lists the current identities, grants and supported presentation formats. See
[Slack capability coverage](SLACK-CAPABILITIES.md) for policy and deferred methods.
The host rejects unknown arguments, caller-supplied tokens and other-person profile writes.
Each call reports the identity used. Auto uses the connected person's token where
supported; an explicit `--as laddu` uses the bot. User-only methods never fall back to bot access.
Bot channel access requires the requester to be a member, including public-channel writes.
Private channels in bot directory results are filtered by the requester's membership. Pagination
is explicit and returned results are capped at 400 KB. Slack enforces actual scopes, API method
availability and the Free plan's 90-day history limit.

Uploads/downloads use the person's token through `/slack/upload` and `/slack/download`, capped
at 50 MB. Download hosts and every redirect are checked before sending credentials. Uploads use
Slack's current external-upload protocol. Ordinary reply attachments still use the outbox.

`slack automate welcome <channel> 'Welcome <@{user}>!'` creates a persisted rule, not a memory
note. General rules accept an event, channel, optional text/emoji/domain filters, and a message,
reaction or task action. Task actions run as the owner using the existing scheduled-turn runner;
event content is explicitly untrusted. Rules and deliveries live in `.data/slack-automations.json`,
written atomically with mode 600 and kept in memory while the bot runs. A delivery starts as its event
comes in, one at a time; a five-second worker picks up retries. Each rechecks owner access,
deduplicates event IDs, retries deterministic actions up to three times with a stable message ID, and
records results. Interrupted model tasks are marked failed rather than repeating unknown external
effects. Limits: 20 rules per person, 20 deliveries per rule per hour, seven days of terminal
delivery history. Owners can list, inspect history, enable, disable or remove their own rules.
Rules require laddu to be in the channel. Link events additionally require matching unfurl domains
in Slack app settings. No rules are enabled merely by installing this feature.

**Shared channel automations and schedules** (`slack/channel-sharing.ts`, `shared-schedules.ts`,
`channel-share-card.ts`, `revision-card.ts`). A rule or scheduled task can be shared to its channel as one object,
never per-member copies. `share` only posts the owner a private card (Approve / Something else…
with a box to correct the request, fed back to the agent / Deny); the item is shared on Approve.
The card stores a hash of the item as shown; if it changed since, Approve shares nothing and posts
a fresh card. Each answer is keyed by its request ID, so a second correction in the same thread
isn't dropped as a repeat. Sharing adds optional fields (`shared`, `maintainers`, `backups`,
`runner`, `stalled`, `pending`, `approval`, plus `waitUntil` on jobs); missing fields mean personal, so
existing rules and jobs need no migration. Every current channel member can list it, read its
delivery or run history and pause or resume it. Membership is checked live and before ownership,
so newcomers see it and leavers lose it, the owner included. The owner and named co-maintainers
can update or remove it and change co-maintainers. A change to what runs on someone's account
(switching a rule to a task, new task instructions for a rule or schedule) made by anyone other
than the current runner is held as `pending`: the runner gets a private Approve / Deny card, and
the current version keeps running until they approve. Filters, message text, reactions and names
apply straight away. `approval` records who wrote the task instructions running now and who has
approved them (missing means the owner's own); the author's approval is implied, the runner's
own edits are theirs alone, and taking over or opting in as a backup approves the current version.
A held change stores the exact instructions its card showed and the rule's revision once changed;
if the rule changed before the runner approves (say, new message text under a pending switch to a
task), the approval applies nothing and they get a fresh card. The Home tab's take-over and backup
buttons carry the revision they showed and are refused (and the page redrawn) once it's changed.
Failover never runs them on the account of someone who hasn't approved them: an otherwise eligible
person who hasn't gets the same Approve / Deny card once per version and counts as ineligible
until they approve, so with nobody else it goes on hold. Unsharing a rule or task whose
instructions the owner never approved pauses it. It runs as its runner (the owner unless someone took over) on that
person's agent, plan and container. Before each delivery or run the runner is rechecked (channel
member, allowed, no usage or sign-in pause on their engine, the #101 pause signal); if they fail,
or the run comes back paused, it fails over to the next eligible person in the pool (owner, then
backups in opt-in order, wrapping), runs the same delivery as them, and DMs the owner and
co-maintainers once. Eligibility is checked outside the store's lock, so the write that saves a
failover rechecks that it's still shared, the chosen backup is still opted in and the runner
hasn't changed; an item unshared meanwhile runs as its owner. A run is replayed only when it's
known to have done nothing outside: it paused before the agent took any step (a command, a tool,
an edit) and no bot-API request other than a known read was made (`changedOutside` in
`actions.ts`, recorded by `watchScheduled` in `inflight.ts`; an endpoint it has no rule for counts,
whatever it answered). Anything else comes back `partial`, isn't re-run, and the maintainers get
one DM saying it stopped part way and as whom. With nobody eligible it goes on
hold, reported once until it runs again (an event that arrives when nobody who could run it is in
the channel is dropped, and that's reported the same way). Member controls recheck in the write
that the item is still shared, and history records who actually ran each run. Any member can take
over as runner. Adding a rule with
the same trigger (event, channel, filters) as one already shared in that channel, or a schedule
with the same channel, cron time zone (or instant) and destination (thread included), is refused
with a pointer to the shared one unless `allowDuplicate` is set; the share itself rechecks this in
the same write, so two approvals at once can't both publish. Shared rules still
count against the owner's 20. The Home tab lists them under "Shared in your channels".

`slack form <JSON>` creates a channel button backed by a stored form definition. The button opens
a modal with text, select and date fields; it displays the instruction and where responses will
be shared. Submission runs as the submitter after rechecking channel membership and the bot's
allow-list. Duplicate view submissions are suppressed. Definitions survive restarts and expire
after 30 days. Slack Free supports these ordinary interactions without Workflow Builder.

`slack ask` (src/slack/questions.ts) posts a question in the turn's thread: one-click buttons, or
radio buttons, checkboxes or a dropdown (in an input block, so picks don't round-trip) with Send,
and a modal for a typed answer. Modal submissions go to the model. The question update shows only
who answered, while inline choices remain visible. A JSON question is a one-time form: its Answer button opens a modal
with any of Slack's inputs (src/slack/question-fields.ts: text, number, email, URL, selects, radio,
checkboxes, date/time pickers, people and channel pickers, files, rich text). Only the person the
turn is for can answer. The command returns as soon as the question is posted and laddu ends its turn
with just a reaction; the answer comes back as a turn of its own (`via: "answer"`), or steers into
theirs if one is running. A reply typed in the thread is their next message and closes the question.
STOP withdraws open questions. Questions are persisted in `.data/pending-questions.json` (mode 600), survive restarts, and expire after 24 hours.

**Their OK first.** Tools are approved automatically (the container is the boundary for the
machine), but the container can't protect the accounts the person connected. So a few bot API
requests aren't sent straight away (src/agent/actions.ts, and each plugin's `rules`): a Slack DM or Slack change others see
as them, sending, replying, sharing or deleting in Microsoft 365, and deleting or merging in Azure
DevOps. Not when the person asked for exactly that themselves, and the bot decides that, not the
container: anything in it (a prompt-injected agent, generated code) can send the command's
`--asked` (header `x-laddu-asked`), so that's only laddu's hint. While a turn runs the bot keeps
the person's own words for it, by the session the `LADDU_CALLER` credential names: the message,
`/laddu` or shortcut text that started it and messages they add meanwhile, never thread context,
linked messages, files, pages, reactions or answers to questions. A request with `--asked` skips
the OK only when those words name every target of the action (actions.ts `targetsOf` and
`askedFor`): each person it messages, pings or adds, by mention, ID, email or a name of theirs
nobody else in the workspace has; each channel by mention, ID, `#name` or "this channel" for the
one they're writing in; each email recipient; each work item or PR number ("work item 123", "PR
#7"). Targets nobody can name in words (an email, event or file by its ID, a Teams chat, a reply)
always ask, and so do scheduled runs and automations, which have no live words. Both are needed:
without `--asked` it's laddu's own step towards a broader goal (or an idea from files, pages and
other people) and waits even if the target was named. Only targets are checked, not the wording
of what's sent. Otherwise the bot posts what would happen in plain words with real names, never
the API call behind it, in the thread with Allow / Don't allow, for that person only
(src/slack/approvals.ts), and the command gets 428 "Not done yet". On Allow the bot sends the
stored request itself, once; the decision and result come back like an answer to `slack ask`.
STOP withdraws open requests; they are persisted in `.data/pending-approvals.json` (mode 600), survive restarts, and expire after 24 hours. Open key requests (`slack/keys.ts`) are likewise persisted in `.data/pending-keys.json` (metadata only, never key values) for 24 hours.

## Ways in

- **@mention** in channels (`app_mention`) and group DMs (`message.mpim` containing the mention;
  Slack sends no `app_mention` there), and **every DM** (`message.im`).
- **Untagged thread replies** (`message.channels`/`groups`/`mpim`): in a thread laddu is part of
  (it posted there or was tagged), every untagged reply (including replies mentioning someone else
  or sent with "Also send to #channel") reaches laddu. If the writer is the only person there and
  mentions no one else, it's for laddu. Otherwise (others are in the thread or someone else is
  mentioned), the writer's agent decides: it answers (e.g. `inform @Name`), or replies `[SKIP]` and
  laddu shows nothing (no status, reply or error until it takes a step). Who's in each thread is
  read once and kept in memory.
- **Reaction**: reacting with `TRIGGER_EMOJI` (default `robot_face`) to a message asks laddu to
  handle that message; it answers in the message's thread, for the person who reacted.
- **`/laddu <request>`**: laddu posts "<@you> asked: …" where it was typed and answers in its thread
  (in channels it's in, and its DM). Otherwise an ephemeral note says to invite it.
- **"Ask laddu" message shortcut**: a modal asks what to do with the message (optional), then laddu
  answers in that message's thread.
- **Email** (off until set up): forwarding or writing to laddu's address. See below.
- If laddu can't post where it was asked (not in the channel), it DMs the person instead.

### Code channels

Slack Code gives one coding task its own channel (`src/slack/code-channels.ts`), with the repo, branch
and pull request in a bar and the changes in its Code tab. laddu opens one when its person asks
(`slack code open`), and starts there with the task as its first message; `slack code show` updates the
bar and the diff, and `slack code close` archives it with a summary.

The channel is one conversation without threads, while everything else in laddu works in threads. So
it goes by a stand-in thread ID (`WHOLE_CHANNEL`), and every Slack client translates calls that use it:
no `thread_ts`, and the channel's history instead of a thread's replies. New code that posts or reads
in "the thread" works there without knowing about it.

It belongs to the person whose laddu opened it, as the checkout is in their container. What they write
there needs no mention; anyone else who tags laddu gets their own, in a thread.

## First job

The first time someone opens laddu (its DM or Home tab, `app_home_opened`), it DMs them one welcome:
"What should I handle for you?" with three or four ready-made jobs (`FIRST_JOBS` in
`slack/onboarding.ts`; which ones depends on what the bot is set up with, and all of them carry on
after the first result).

- **Once per person.** `.data/onboarding.json` holds where each person is: `known`, `welcomed`,
  `picked` or `done`. The welcome is claimed in the file before it's sent, and the claim is dropped
  only when Slack answered that it refused the message, so no crash or lost answer can send two. The
  first start with this feature marks everyone who already uses laddu as `known`.
- **One account.** A job names the one account it needs (Slack, Microsoft or none). If it isn't
  connected they get that sign-in in the thread, and connecting starts the job (`firstJob` on the
  sign-in continuation). An AI plan they haven't connected is asked for by the turn itself, as ever.
- **The first result.** The job runs once, straight away, as a normal turn in the welcome's thread
  (`firstJob` on its trigger names the attempt). It's told to only look things up. When its answer is
  in Slack the state becomes `done` and the repeating part is set up, with **Turn it off** under it.
  Without an answer nothing is set up, and the welcome offers **Try again** and **Pick something
  else**, which also work after a restart.

## Proactive work

Watches and the inbox check are scheduled jobs with a `proactive` field (`proactive.ts`), so listing,
pausing, editing and removing them is what it is for any job, in Slack, on the Home tab and in the web
app. `slack/proactive.ts` runs them; other jobs pass straight through it. They're personal and can't
be shared.

- **Watches** ("tell me when the deploy finishes", `schedule watch`). Each check is a fresh turn that
  gets the task, its number, and the note the last check left. It answers `[SILENT]`, `[DONE]` with
  the news, or a progress message (ten at most). It always ends: on `[DONE]`, at `until` (14 days at
  most) or at `maxChecks`. The last check is told it's the last and reports how things stand. Because
  everything is in `schedules.json`, a watch carries on after a restart.
- **The inbox** (`schedule inbox on`, or Home). Off until they turn it on. `collectMessage` sees every
  message event the bot gets and keeps the ones that mention them, or are in a channel they follow,
  if they're in that channel (`.data/inbox.json`: 50 messages, three days). Answering in the
  conversation, or deleting the message, takes it out. Every half hour, or once a day, a check looks
  at everything waiting: first a low-effort turn that only sees the text and the person's checklist
  (the job's task) and has no bot access, then a full turn for the ones it picked, which reads the
  threads and DMs them. With nothing waiting there's no turn and no Slack call. Channel membership is
  checked again before anything is read.
- **The gate** before each check: their switch (below), quiet hours, Slack's Do Not Disturb, a
  usage or sign-in pause, and `PROACTIVE_DAILY_RUNS` (48 a day per person, on their own plan). A held
  check isn't used up; the next one that may run picks up from there.
- **No loops.** A run is counted before it starts, so one that takes the bot down still uses up its
  check, and messages leave the inbox before the follow-up on them starts. After a failure the next
  try waits 30 minutes, then an hour; the third failure in a row pauses it and says so once.
  Scheduled runs can't start watches or change any of this. Bots' messages never reach an inbox.
- **Stopping.** Pausing, snoozing or removing the job, or switching everything off, aborts a check
  that's running (`live` in `scheduler.ts`) and nothing it found is posted.
- **What laddu did** lists the last 50 things, on the Home tab, in the web app and in
  `schedule background status`.

Azure DevOps and Microsoft 365 events aren't collected yet; a watch or scheduled task can look there.

## One control for background work

**Background work** on the Home tab's Overview, the same panel on the web app's Automations page and
`schedule background` change one record per person (`.data/proactive.json`), so they always agree.

- **Everything.** Pause (until they turn it back on) or snooze (an hour, until 6:00 tomorrow, or up to
  14 days with the command) covers scheduled tasks, watches, the inbox check and automations. The
  scheduler asks `jobOff` before it claims a job. A one-off that comes due meanwhile gets a
  `waitUntil`, so it runs once when they're back and is never reported as missed. Automations skip
  what happens meanwhile, like a paused one. A watch or inbox check that's running stops; a scheduled
  task that's running finishes, because half of its work may be done.
- **Shared items** belong to the channel. Someone who paused everything isn't an eligible runner
  (`runnerCheck`), so they move to a backup or go on hold as for a usage limit. A snooze is short and
  leaves them running.
- **One item.** Run now, snooze, pause, edit and remove are in its menu. `snoozedUntil` is on the job or
  rule. **Run now** sets `runAsked`, which the scheduler clears as it claims the job, so pressing twice
  or a crash doesn't run it twice. It ignores pauses, quiet hours and a reply condition, since they
  asked, but not usage limits or the day's checks. A repeating task keeps its times. A one-off is done
  with, or keeps its own time if the run failed.
- **Quiet hours** hold watches and the inbox check, whose times laddu picks. A task runs at the time it
  was given.
- **Ready-made jobs** (`READY_MADE` in `slack/ready-made.ts`): morning priorities, weekly project
  update, meeting prep (with Microsoft set up) and unanswered requests. The form is filled in already
  and makes an ordinary task with `post: "dm"` and `ready` naming its kind: one of each, or one per
  project. Without the account it needs, they get the sign-in instead of a first run.

**Follow-ups that wait for a reply** (`schedule add --if-no-reply [link] [--from U…]`, the job's
`unless`). When one is due, `whoReplied` reads the thread (and, in a direct conversation, what came
after the message) before any agent starts. Someone answered: the job ends there, logged, with no
turn. Nobody did: the task runs. Their own messages and apps' messages aren't answers. It reads as
laddu after checking they're in the conversation, else with their own Slack account. If Slack doesn't
answer, a one-off tries again on the usual retries. If it can't be read at all they're reminded
anyway and told why. It's tried once when it's set up, so a condition that can't work is refused
then.

### Channels with a repository

`/laddu code` in a channel opens a form that sets it up for one GitHub repository
(`src/slack/repo-channels.ts`): the branch to start from, a setup command, checks, whether pull requests
open as drafts, and whether new messages start work without a tag. Any member can change it, and the
change is announced in the channel. Channels shared with another organization are refused.

- **One thread, one branch, one pull request.** Turns in the channel are told to run `code start`
  (`runtime/code`). It asks the bot which repository the channel works on and makes a worktree on
  `laddu/<channel>-<thread>`, from the same per-person clone cache as other coding tasks. In a
  follow-up it returns the same worktree, fast-forwarded to what others pushed. The name comes from
  the thread, so someone else carrying on there continues the same branch from their own container.
  Once its pull request is merged or closed, the next request gets a new branch (`-2`, `-3`…).
- **Checks.** `code check` runs the channel's setup (once per checkout) and checks, and records the
  result for that exact content. `code pr` opens a pull request that hasn't passed them as a draft,
  says so in its description, and marks it ready once a later version passes. `code status` prints the
  size of the change, the checks and the pull request with its CI.
- **Publishing.** Only `code pr` publishes: this thread's branch, never forced, never the branch it
  started from. A plain `git push` in the checkout has nowhere to go. That guards against mistakes
  rather than a determined agent, which has the person's GitHub sign-in; branch protection on GitHub is
  the real boundary. It tells the bot first, which records it (so a restart never repeats it) and
  refuses if the channel has changed repository.
- **Whose access.** GitHub is reached with the person's own `gh` sign-in or `GH_TOKEN`, in their
  container. The bot holds no GitHub credentials.
- **Consent.** Whoever sets a channel up picks code and commands that run on other people's computers.
  So each person allows it once, on a private card, and again when the repository, branch or commands
  change. Until then nothing of theirs runs.
- **Between channels.** The bot names a channel's repository only to a turn signed for that channel, for
  a current member who allowed it, and never to scheduled runs. A checkout can be published only from
  the thread it belongs to.
- **Without a tag.** A new message starts a turn only for someone who has allowed the repository. Their
  agent decides whether it's work and otherwise shows nothing, as in shared threads.

### Email

laddu never reads an inbox. A mail provider hands over only what was sent to laddu's own address,
through a signed webhook on the gateway (`/email/inbound`, src/email). For each message:

1. **Signature.** Checked over the exact bytes, and at most five minutes old. Nothing is parsed before.
2. **Sender.** The From header proves nothing, so SPF, DKIM and DMARC must all pass, as found by the
   server that received the mail: Resend's API reports them, and with a relay it's the topmost
   `Authentication-Results` header only, since a sender can write any below it. The results must be
   for the same address laddu reads.
3. **Person.** The address must be allowed, and be the confirmed one of an active member of this
   workspace who may use laddu (`users.lookupByEmail`, asked each time).
4. **Turn.** It's saved, then the webhook is answered. laddu posts the subject in the person's DM and
   runs the turn in that thread like any other: their agent, their container, their DM's audience.
   Attachments go to `slack-files/`.
5. **Answer.** By email, in the DM thread, or both (`EMAIL_REPLY`). Email goes only to the verified
   address (never `Reply-To` or Cc), with `In-Reply-To` and `References`. A reply to it carries on in
   the same Slack thread.

What the sender wrote is the request; what they forwarded or quoted, and every attachment, is given
as data. When the two can't be told apart, it's all data and laddu asks. An email's words never
count as approval for a risky action, so the card in Slack is always needed.

Refused mail gets no answer, because a forged sender's address belongs to someone else. A passing problem
(Slack or Resend down) answers 503, so the provider delivers it again; each message runs once. After
a restart, mail that hadn't started runs, and mail that was cut off is reported, never repeated. Raw
messages are deleted after a day; who sent what subject when is kept 30 days for follow-ups. One
person can send 20 an hour, and automatic mail (out-of-office, lists) is ignored.

One gap remains with Resend, which doesn't report the envelope sender: when a sender's provider leaves
To out of its DKIM signature (Microsoft 365 does), someone who got a message from them in the last
three days could deliver that same text to laddu with To changed. They can't alter the text, the
answer still goes to the real sender, and risky actions still need the card. With a relay, laddu
also requires the envelope sender to be on the From domain, which stops this.

## Scheduled tasks

Codex creates them with the `schedule` command (`--at` once, or `--cron`, minimum interval one
minute; times in the person's Slack time zone). The command calls the bot's API (`agent/bot-api.ts`) with
`LADDU_CALLER`, a credential this process signs per turn over (team, user, channel, thread), so a
request can only act as that person, in that conversation. Jobs live in `.data/schedules.json`;
every 30 seconds the bot runs due ones as fresh Codex turns for their owner (memory loaded) and
posts the answer to the thread, the channel or a DM. A run can reply `[SILENT]` to post nothing,
can't schedule more tasks, and failed one-offs retry after 5, 15 and 30 minutes (from Hermes).
One-offs missed by more than 6 hours while the bot was down are reported instead of run.
A task that posts in a channel can be shared there (see shared channel automations above):
members can pause or resume it (`paused`) and read its last ten runs, and it runs as its runner,
failing over to backups on a usage or sign-in pause or when the runner leaves. A one-off that
nobody eligible can run is `held`: it keeps its time and retries, rechecks every 10 minutes
(`waitUntil`, never reported as missed) and runs as soon as someone opts in as a backup or takes
over. A `partial` run (stopped part way after it may have done something outside) isn't retried.
`schedule update --at/--cron` changes the time in place; each run is settled against the timing it
started with, so a run of the old time never removes or marks run a job that was moved meanwhile.
Times are checked before they're saved: `--at` must be a real date and wall-clock time in its
zone, and each cron field must be in range (minute 0-59, hour 0-23, day 1-31, month 1-12,
weekday 0-7), ranges and lists included, with steps of at least 1.

## What the model reads

Everything laddu says to an agent is paid for on every model call, so it's kept small and in an order
providers can cache:

1. **The persona** (`agent-home/AGENTS.md`), the same for every turn and person: who laddu works for,
   how to reply, the safety rules, and one line per tool. Nothing in it changes between turns.
2. **Guides** (`agent-home/guides/`), read with `guide <topic>` only by conversations that need them.
   A rule that protects people stays in the persona, since an agent may not open the guide.
3. **The turn's message** (`turnPrompt` in `agent/turn.ts`, `slack/context.ts`), after all that: where
   it is and for whom, the new Slack messages, and the request. Follow-ups leave out what the
   conversation has: unchanged memory and laddu's own last answer. A thread, linked conversation or
   mentioned channel over 48,000 characters keeps its newest messages (and a thread its first) and
   says how to read the rest.

`bun scripts/bench/tokens.ts` in `apps/api` counts all of it by section, `harness.ts` beside it shows
what the real CLIs send and how much a provider can reuse, and `agent/tokens.test.ts` fails when a
budget is passed or something that changes gets into the persona.

## Memory, skills and reliability

Adapted from [Hermes Agent](https://github.com/nousresearch/hermes-agent) (MIT, Nous Research).

- **Global and channel memory.** Two capped memories per person (`src/memory.ts`): **Global** (who
  they are, how they like answers; 1,375 characters, 25 entries), read in every conversation, and
  one for **each channel or DM** (2,200 characters, 40 entries), read only there. Channel memory is
  the person's own in that channel, not shared with the others in it. A turn starts with Global and
  its own channel's, never more, in a `<memory-context>` block. Agents change them with `memory add|
replace|remove|batch`; a full memory drops its oldest notes, then refuses more until something is
  shortened. Rules and facts never go by themselves. Entries that look like prompt injection are refused, and so is an agent's Global entry that names a
  channel, a Slack ID or "this channel". Only the person can make a channel's memory Global, on the
  Memory page (web app or Home tab).
- **Rules, facts and notes.** Each entry is a **rule** (they asked for it: "always reply in
  English"), a **fact**, or a **note** that goes after 30 days. Unmarked ones are sorted by their
  words. Saving compares the new entry with the others in that memory (`src/memory-text.ts`, plain
  rules, no model): one on the same one-value topic (reply language, reply length, timezone, or
  what `--about` names), the opposite, or the same thing reworded is replaced; the same words again
  count as "said twice"; anything less certain is only pointed out to the agent. A note never
  replaces a rule or a fact. What was replaced, by whom and why is in `memory history`; forgetting an
  entry clears that too.
- **What a turn is given** (`src/agent/brief.ts`). At most 4,000 characters of memory: every rule
  (a channel's own replaces the Global one it disagrees with), then facts, then the notes that share
  words with the request or are a day old. Up to three skills whose name or description matches the
  request are named in `<matching-skills>`. When their message looks like a lasting instruction
  ("from now on…", "I told you…"), `<save-check>` asks the agent to save it before it answers.
- **Long threads** (`src/slack/compaction.ts`). A thread that's new to the agent is shown whole up
  to 60,000 characters; past that, its opening and newest messages, with a note saying how to read
  the rest. On follow-ups, the agent's own compaction may have dropped early messages, so what the
  person asked for earlier in the thread ("don't touch prod") is quoted again in `<thread-rules>`: up
  to 12 lines and 2,000 characters, lasting ones first. They're read from Slack each time, so an
  edited or deleted message counts as it is now.
- **Why did it do that?** Every turn logs one `[brain]` line: which entries it was given or not and
  why, and which skills matched with what score. IDs and scores only, no texts. `memory why` shows
  the same for a conversation's last turns, with the texts and matching words, to the person's own
  agent there.
- **Past conversations.** After each turn the bot logs the Slack messages and the reply. `recall`
  (`search`, `recent`, `show`) finds the turns of the conversation it's run in, and there's no option
  to look elsewhere. Raw messages, no summaries in between.
- **How they're kept apart.** Both live on the host, in `.data/memory/<team>-<user>.sqlite` (SQLite
  with FTS5), never in the container: agents have a shell there and could read any file. `memory`
  and `recall` ask the bot API, which takes the conversation from the turn's signed credential
  (`LADDU_CALLER`), so changing an option or a variable changes nothing. A scheduled task has the
  memory of where its answer goes (`answersIn`), not of where it was set up.
- **Reading other Slack conversations** (`src/slack/boundary.ts`). In a channel or group DM, the
  agent's Slack reads (history, threads, search, files, pins…) are limited to that conversation and
  the ones the person pointed to in their own words in the thread: a #channel, a link, a forwarded
  message, "my DMs with Ana". Search results from elsewhere are taken out, and it's told how many.
  A private link someone else posted isn't opened with the requester's access. In their DM with
  laddu, where only they read the answer, they can look through whatever they can open in Slack.
- **Files and sessions.** Each conversation has its own workspace (attachments, outboxes, code
  checkouts), temporary files, and agent sessions (`CODEX_HOME`, `CLAUDE_CONFIG_DIR`, Antigravity's
  and OpenCode's folders), under `/laddu/.conversations/<channel or dm>/`. Every agent run starts
  through `runtime/confine`, which uses Landlock, a Linux feature that needs no privileges, so that
  it and everything it starts can only open its own conversation's. Neither a path, a link, a rename
  nor `/proc` gets around it. The bot reads outboxes and saves attachments the same way, so a link
  left in one can't make it post another channel's file.
  - Landlock can only open more going down a tree, so a folder in an open home can't be closed. The
    home volume is therefore mounted twice: at `/home/laddu`, with an empty folder covering
    `.conversations`, and at `/laddu`, where only the turn's own is opened.
  - Without Landlock (Linux before 5.13, or a kernel that leaves it out) the bot doesn't start.
    `ISOLATE_CONVERSATIONS="false"` runs without it: separate folders, which a command could open.
  - Files from before are moved before the first turn (`agent/legacy-files.ts`), by renaming: what
    was kept by channel goes to that channel, and the rest, sessions included, to the DM. Threads in
    channels go on with a new session, from what's in Slack.
- **What isn't kept apart.** Logins, keys, MCP servers, personal skills and the rest of the home folder
  are the person's, and the same everywhere, so a turn can share a file by putting it there, and one
  that changed their shell or MCP settings would affect turns elsewhere. The desktop is one screen
  for all their conversations: its apps can open the home folder but no conversation's files. So can
  someone who signs in over SSH. Commands that run at the same time can see each other's command
  lines (`ps`), but not their environment or files, and reach each other's local ports.
- **Background review.** Every `MEMORY_REVIEW_EVERY` turns per person in one conversation (default 3;
  "0" turns it off), a separate low-effort run reads that conversation's recent turns and updates its
  memory, Global and personal skills, catching what the turns didn't save. It also runs right after
  a turn in which they said something meant to last and nothing was saved. First the bot settles
  entries that contradict each other and drops old notes; over 80% full, the review is asked to make
  room. It can merge and reword rules, but not drop one. Its credential only reaches `memory` and
  `recall`, for that conversation. It uses plan quota.
- **From before.** Memory and history used to be files in the container (`~/memory`, `~/history`).
  They're moved the first time they're needed (`agent/legacy-memory.ts`): the profile and notes go to the person's DM (nothing says where they were learned), and each turn goes to the
  conversation it answered in. Turns whose conversation isn't certain are kept but never found. A
  full copy stays in `.data/memory/<team>-<user>.legacy.json`; the container's files are removed.
- **Skills** (Codex's native skills: a folder with a `SKILL.md`; Codex sees each name and
  description and reads the full file only when a task matches). Three kinds:
  built-in (`agent-home/skills/`, committed), team (`agent-home/skills.local/`, git-ignored), both
  read-only through the persona mount and linked by `runtime/inside/launch.py` into
  `~/.agents/skills/{laddu,team}`, a Codex skill root; and personal ones Codex writes for each
  person in `$CODEX_HOME/skills` on their volume, which they can view, add, edit and remove on
  the Home tab's Skills tab (through `runtime/skills`). When to write or fix one is in the persona; the
  background review also looks for procedures worth keeping. Personal skills are shared from Slack
  (next section), not by copying them into `skills.local/`.
- **Sharing.** A person shares one of their skills with a person, a `#channel` or Everyone, by
  asking laddu (`share skill <name> --to …`, through the bot API) or with Share… on the Home tab.
  A share can reach several places at once, minus some people: channels, people, everyone, and the
  person's own **groups** (`--to "#sales, CEOs" --except "@sam"`; an `audience` scope in the store,
  while a single place keeps its simpler form). Groups are made in the web app and are private to
  their owner: only they can use or change one, so nobody else's edit can widen who a share reaches.
  The agent never guesses who a role means. Groups and channels are followed live.
  Every share first shows them a private card with exactly what was understood (skill, files,
  who it reaches): **Approve**, **Something else…** (a box whose text goes back to laddu as their
  correction) or **Deny**. Anyone can share into a channel they're in or with one person; only
  admins (`OWNER_SLACK_USER_ID` plus `ADMIN_SLACK_USER_IDS`) with Everyone. Approved, the content is
  kept on the host per version (`.data/shares/content/`) and recorded in `.data/shares.json`
  (`shares.ts`). **Skills** ask each recipient in a DM, one at a time: **Add** or **Decline**. A skill
  runs with their own access, so accepting one covers only that skill at that version: a new version
  asks again (**Update** / **Not now**), and they keep the one they have meanwhile. That includes
  skills for Everyone; ones shared that way before people were asked (no `offered` in the store) stay
  on. A skill someone chose to auto-sync before then counts as added at the version they had.
  When the owner stops sharing a skill, people who added it keep their copy without updates
  (`stopped` in the store) until they remove it; `--recall` takes it back from them too.
  **Keys** have nothing to accept, since they do nothing on their own: a shared key is there at
  once, with a one-line note and **Remove**, and always has its owner's current value. Replacing a
  key (`saveKey`, wherever it's done from) republishes it under the same share (`republishKey`),
  because an old value would just stop working. A switch on the Home tab turns off everything
  shared with Everyone. Channel scope follows live membership: `member_joined_channel` offers what
  was shared there, `member_left_channel` removes it. Each person's
  accepted items are laid out in `.data/shares/people/<team>-<user>/` (`agent/shared.ts`), built
  aside and swapped in, and bind-mounted read-only at `/opt/laddu/shared`, so the agent can't change
  them and a revoke takes them away at once. Each share has its own folder, named from IDs only
  (`skills/everyone-<publisher>/`, `skills/channel-<id>-<publisher>/`, `skills/person-<publisher>/`;
  `folderOf`), so a `#team` share and an Everyone share, or two people's same-named shares in one
  channel, never land on one path; startup reconciliation rewrites any folder still in an older
  layout. The agent and the Home tab name them `<everyone|channel|@person>/<name>`, adding the
  publisher (`sales/lead-research (@kamal)`) only when two shares a person sees would read the
  same (`qualifiedNames`). Before every turn `launch.py` runs `link_skills` from `runtime/share`, which links
  shared skills in for each agent (by `index.json`'s paths) under names still free: personal,
  built-in and team skills take priority by default. For Claude Code, Antigravity and OpenCode it
  links the person's own skills too. A person's turns share those folders and can start together,
  so setups take turns (a lock on the parent folder) and change only the links that differ. Shared skills follow the current channel,
  then 1:1, other channels and Everyone. In Home → Skills, **Compare** shows file-level changes
  against the offered or pinned version after a live membership check. A preview leaves the
  subscription and files alone. After acceptance, **Use shared** selects that share by ID across conversations
  until **Use default again**, remove or recall. The original files stay untouched.
  Offers and Home report additions, changes and removals without showing file contents.
  A shadowed skill stays reachable by its path and is flagged on the Home tab
  (yours, or another shared one, is used by name), which also shows each shared skill's source, scope,
  version (View, Add, Update, Remove) and what the person shared (Stop
  sharing). Rules that keep this honest:
  - **Approve rechecks.** Approve checks again, live, that the publisher may still share it (still
    an admin for Everyone, still in the channel, the person still uses laddu); if not, nothing is
    shared and laddu is told why. If it would now reach different people than the card said, the
    card closes and a fresh one is posted with the same files.
  - **One open card per share.** Each card is bound to the share's generation when it was posted
    (`generations` in the store: bumped on every publish and revoke, never reset or removed), and
    Approve publishes only if it's unchanged, checked with nothing awaited before the publish.
    Approving one closes the other open cards for the same share, and so does a revoke, so an
    older card, or a click already under way when another card was approved and revoked, can't
    undo either. A Something else… that loses the race to Approve or Deny says so
    in the box and shows the text back instead of dropping it.
  - **Live eligibility.** View and every recipient choice (offer buttons, Pin / Unsubscribe, the
    Home tab overflow) read channel membership from Slack at the click. Before every turn
    (`runTurn` in `agent/agents.ts`) each person's folder is rebuilt from the store and membership
    read from Slack then (not the minute-long cache) for every channel they have something from,
    so a missed `member_left_channel` doesn't leave files for even one turn. It fails closed: a
    channel Slack can't answer for is left out of that turn (logged), and if the folder can't be
    rewritten its channel shares are removed; the turn itself still runs. At startup and on
    other changes the cached list is used, failing closed the same way.
  - **Revoke reaches every copy.** The store records which items each person's folder holds
    (`mounts`); a revoke removes the item from exactly those folders without asking Slack who
    might have it. One that can't be updated yet is reported as still pending and retried every
    minute, at startup and before that person's next turn.
  - **Bad records.** `shares.json` is validated on load: a malformed record is dropped with a log
    line (a file that isn't JSON is moved aside), and startup empties folders the store no longer
    knows about.
  - **Only their own skills.** `skills export` refuses a skill whose folder is a link or resolves
    outside `$CODEX_HOME/skills` (such as one shared with them), so it can't be republished as theirs.
- **Sharing keys.** Keys use the same store, scopes and cards (`share key NAME --to … --note …`,
  or Share a key… under Settings → Keys & tools; a note is required). The bot reads the value
  from the publisher's container (`connections key export`) only once they approve, keeps it
  under `.data/shares/content/` (the `.data/shares` folder is private to the bot's user) and
  never posts or logs it; the store holds only a fingerprint keyed with a host secret. The sender
  card warns that recipients' agents can read the value until it's revoked. A note that contains
  the value, or any 12 characters of it in a row, is refused before a card is posted. Reserved
  names (`PATH`, `HOME`, `SHELL`, `LD_*`, `CODEX_*`, `LADDU_*`, proxy and CA settings, Bash's
  own variables such as `SHELLOPTS`, `BASHOPTS`, `BASH_*`, `IFS`, `PS0`-`PS4`, `PROMPT_COMMAND`,
  `ENV`, `UID`/`EUID`/`PPID`, …; `reservedKeyName` in `agent/shared.ts`, mirrored in
  `runtime/share`) can't be shared, since they'd change how the agent runs rather than give it a
  credential. `launch.py` skips a person's own key named like one of Bash's
  read-only variables, which would change how every script runs. Recipients get the file
  read-only at `/opt/laddu/shared/keys/<share>/<version>/NAME`, one folder per share
  (`everyone-<publisher>`, `channel-<id>-<publisher>`, `person-<publisher>`), so a `#team` key and
  an Everyone key of the same name never share a path. Never inside a skill; their own
  `~/.laddu/keys/NAME` is never touched. `launch.py` asks `runtime/share` for every turn
  (`chosen_keys`, also `share key-env`): it works from that turn's channel (`LADDU_CALLER`) and writes
  nothing, so concurrent turns in different channels can't swap keys. The key shared into the current channel wins over
  theirs, theirs wins elsewhere, a lone shared key is used when they have none, and several
  leave it unset. When multiple keys match the channel, it also unsets the personal
  fallback. `share choose-key NAME` sends a private picker for the active subscriptions. The
  selected share ID is saved for that user, workspace, channel or DM and key name. A choice
  expires with the share or subscription. The picker rechecks membership and versions on click.
  Each resumed request carries only its chosen name, share ID and version through every subturn.
  `launch.py` refuses a missing or changed version even if another thread chooses a different
  default before this one runs. A recipient can reset the preference with one remaining key.
  `connections key list` shows each key's source, purpose and active selection. Stopping a share removes it from every container at once, stops every running
  turn that could read it, whatever started it (a message, a scheduled task, an automation:
  `runTurn` tracks each turn with the shares laid out in its folder while it runs, `trackTurn` and
  `stopTurnsLoading` in `agent/shared.ts`; those people get a DM saying why), and DMs the
  publisher to rotate it upstream. A successful `share revoke`, `share skill` or `share key`
  counts as done outside the conversation (`outsideAction` in `agent/actions.ts`), so a cut-off
  run that already did one isn't replayed.
- **Duplicate events.** Slack can redeliver an event (e.g. after a socket reconnect); each message
  is answered once (in-memory, 10 minutes).
- **Failures.** `agent/errors.ts` sorts them: usage limit (message with the reset time; Codex
  would retry it for minutes in silence, so the turn ends at once, and Codex is skipped for that
  person for 10 minutes, reviews too; Claude's and OpenCode's free-model limits get their own
  message), context window full or a lost conversation (fresh thread, one retry), dropped model
  connection (one retry after 15 s; Codex already retried), Docker trouble (one retry), not signed
  in (connect it under Settings on the Home tab), anything else (the error's first line). Retries
  show as a failed step in the reply.
- **Interrupted answers.** The bot keeps the active turn and its progress in the private
  `.data/inflight.json` file. After a restart it closes the orphaned reply once. After a provider
  failure or restart, the requester can tag the bot again in the same thread for up to 24 hours.
  The bot checks the workspace, audience and original Slack message before using the saved provider
  conversation, steps, to-dos and outbox paths. It filters text already posted and checks file
  contents against confirmed uploads. An uncertain delivery or outside action requires clarification.
  Stop clears the checkpoint. An explicit new request supersedes it. Pending approval cards keep
  their original owner, including on scheduled runs. A tag never approves an action.

## The brain: Codex on each person's ChatGPT plan

Everyone signs in with their own ChatGPT account, the way the Codex CLI does (`codex login
--device-auth`), so each person's turns bill their own plan and nobody shares one. **Use an API
key** (on the Home tab, and in the sign-in message) runs Codex on their own OpenAI key instead:
Codex's own API-key login (`account/login/start` with `apiKey`), kept in the same `auth.json`.

- **Sign-in** (`agent/account.ts`, `slack/continuations.ts`): _Sign in_ under Settings on the Home
  tab, or the first Codex turn of someone who isn't signed in, starts a `codex app-server` in their
  container and calls `account/login/start` with `chatgptDeviceCode`. laddu sends them the link and
  code, keeps that app-server waiting for `account/login/completed` (15 minutes), then confirms and
  redraws their Home tab. When any sign-in (ChatGPT, Claude, Antigravity, Microsoft, or Slack) was
  started mid-request, `slack/continuations.ts` binds the pending continuation to the person,
  thread and provider (15-minute TTL, single-use, cancelled by Stop) and automatically picks up the
  request once sign-in completes. A newer sign-in replaces a waiting one; _Sign out_ calls
  `account/logout`.
- **The login** is Codex's own `auth.json` in their `CODEX_HOME` (`~/.codex`, on their volume),
  forced to a file (`cli_auth_credentials_store = "file"`). Codex refreshes it itself; the bot never
  reads it.
- **Turns** use Codex's default provider: no custom provider, model catalog or proxy. A turn first
  calls `account/read`; signed out, it fails with "not signed in" and laddu DMs a sign-in code.
- **Models** come from `model/list` in each person's container (their plan's live list once signed
  in), cached per person for 6 hours and dropped when they sign in or out. `CODEX_MODEL` is only a
  default; unset, Codex's own default for their plan.
- **Usage limits** pause Codex for that person only (`errors.ts`), not for everyone.

Everything Codex does works, sub-agents included: the earlier Sign in with ChatGPT route (one owner
plan shared through a proxy) rejected sub-agent items with `subscription_sharing_unsupported_capability`.

## Constraints we designed around

- **Slack free plan.** The bot is one custom app, so it fits under the free plan's 10-app limit.
  Integrations (Outlook, GitHub, TestFlight…) live in this backend as Codex tools, not as Slack apps.
  Free plan history is limited to 90 days, which also bounds what the bot can read.
- **Slack history rate limits.** The 2025 limits on `conversations.history/replies` (1 req/min, 15
  messages) apply to commercially distributed apps. Internal, workspace-built apps like this one keep
  Tier 3 limits.
- **Own plans.** Each person's turns run on their own ChatGPT or Claude account, or their own key.
  Whoever runs the machine can read every container's volume, logins included, so people are
  trusting them with it.
- **Untrusted input.** Other people's messages, linked threads, files and fetched pages can carry
  prompt injection. Memory refuses entries that look like it, containers limit the damage, and
  actions as the person on laddu's own initiative wait for their OK (above).

## The other brains: OpenCode over ACP, and Claude Code

Each person picks their agent on laddu's Home tab (`preferences.ts`; `LADDU_AGENT` is the default), and
everything for them runs on it, background memory reviews included. First-time users without a saved
agent pick who aren't signed in yet — and anyone who hits OpenCode's shared free-tier limit — get a
private connect card offering **Connect ChatGPT**, **Connect Claude**, and **Connect Antigravity**
right where they asked; connecting any of them saves their agent preference and picks up the request
automatically.

A paid usage limit can offer a private **Retry with…** button for each other connected,
available paid engine. Each button targets the original Slack message and expires after 15 minutes,
a restart, Stop or a newer request in that thread. The bot checks the message again on click.
It skips the offer after tool activity, recorded writes, or an approval callback. The one-time
attempt leaves the saved engine and original agent session alone. Interrupted retries never
replay at startup.

Another agent is
[OpenCode](https://opencode.ai). Its free models need no sign-in; they may keep what they're sent,
and laddu is experimental, so that's accepted. With an OpenCode account, people paste its key in the
web app's Settings. One key (`OPENCODE_API_KEY` among their keys) covers both a Go plan
(`opencode-go/…` models) and paying per use (`opencode/…`); OpenCode's own usage check says whether
the key is real and which of the two it is.

laddu talks to it over the [Agent Client Protocol](https://agentclientprotocol.com) (ACP), the open
protocol most coding agents speak (Claude, Antigravity, Gemini, Codex and about 40 more in the
[ACP registry](https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json)), using the
official `@agentclientprotocol/sdk`. `agent/acp.ts` is the only file that knows the SDK: it starts
the agent, opens or resumes the session, sets the model, approves every permission request (the
container is the boundary), maps tool calls onto the same steps as Codex's (commands, edits, web
search, the desktop's MCP tools) and handles Stop. ACP can't add to a running prompt, so steering
cancels it and sends the new message as the next prompt, as T3 Code does. Adding another ACP agent
is a launch command and its sign-in.

OpenCode runs only in the Docker runtime: the image carries its binary (`ARG OPENCODE`), and
`runtime/inside/launch.py` runs `opencode acp` in the person's container with the same persona,
commands, skills and desktop as Codex, config in `OPENCODE_CONFIG_CONTENT` (everything allowed,
no sharing or snapshots) and web search through Exa (`OPENCODE_ENABLE_EXA`). Its conversations
live in the container's home volume; a thread remembers which agent it used, and switching agents
starts it over. The model list is `opencode models` in the image, cut down to what the
person's account covers plus the free ones; images are sent only to models that take them.

### Claude Code

[Claude Code](https://code.claude.com) is Anthropic's own `claude`, as published (the platform package
of `@anthropic-ai/claude-code`, `ARG CLAUDE_CODE`), unmodified and run headless: a turn is
`claude -p` speaking stream-json on stdin and stdout (`claude.ts`). The prompt goes in as a user
message; messages that come in mid-turn are written as more user messages, which Claude Code takes at
its next step (steering), and the turn ends at the result that has answered all of them. Stop sends
an interrupt. The conversation is Claude Code's session, resumed with `--resume`. The Home tab's
models and effort levels are what Claude Code reports on start (`initialize`), cached for a few
hours.

It runs on **each person's own Claude plan**, or their own API key. Anthropic's terms allow a
platform to host the unmodified Claude Code binary and let each person sign in with their own plan;
the sign-in must go through Anthropic's own flow, and the platform may not collect, store or
intermediate the login. Claude Code has no device-code sign-in, so laddu uses its paste-code one:
**Sign in with Claude** on the Home tab (or **Connect Claude** when a turn isn't signed in) opens one
form and runs `claude auth login` in their container, with no browser to open (`LADDU_BROWSER`); the
form shows the link it prints. They approve in their own browser, Anthropic's page shows a one-time
code, and they paste it in the same form; laddu writes it to Claude Code's prompt, keeps nothing, and
shows the outcome there (a fresh link if the code didn't work). Claude Code
exchanges it and keeps and refreshes the login in their container. Whether passing that code along
counts as intermediating is not settled in the terms: this is a proof of concept until Anthropic
confirms it. **Use an API key** saves `ANTHROPIC_API_KEY` among their keys instead (Claude Code takes
it over the plan).

`runtime/inside/launch.py` gives it the same persona (as the user `~/.claude/CLAUDE.md`), commands,
skills (built-in, team and personal, linked one by one into `~/.claude/skills`) and desktop as Codex;
the person's MCP servers come from `~/.laddu/claude-mcp.json` (`connections` writes it, keys as
`${NAME}`), passed as `--mcp-config`. Managed settings in the image (`/etc/claude-code`) turn off
permission prompts (the container is the boundary), auto-update and suggested follow-ups; Claude
Code's own memory is off, since laddu keeps its own.

### Antigravity

[Antigravity CLI](https://antigravity.google) (`agy`, `ARG AGY`) is Google's own build, unmodified,
run in each person's container over ACP (`agy acp --dangerously-skip-permissions --disable-telemetry`,
via `agent/launch.ts` and `agent/agy.ts`). Models and thinking levels come from `agy acp`'s
own `session/new` response, cached per person for a few hours.

It runs on **each person's own Google account**, or their own Gemini API key (`GEMINI_API_KEY` in
`connections`, activated through ACP `authenticate` with `gemini-api-key`). **Sign in with Google**
on the Home tab (or **Connect Antigravity** when a turn isn't signed in) opens a modal and runs
`agy acp --login` in their container; they approve in their own browser, copy the authorization code
or callback URL Antigravity shows, and paste it into the modal. `agy` exchanges it and keeps its
own OAuth token in `~/.gemini/antigravity-cli/` on their volume; laddu keeps nothing.

`runtime/inside/launch.py` gives it the same persona (as global `~/.gemini/AGENTS.md`), commands,
skills (built-in, team and personal, linked one by one into `~/.gemini/config/skills`), and desktop
(passed as an ACP `mcpServers` entry) as Codex. For a Slack turn with user-configured MCP servers,
`connections agy-run` gives the CLI a temporary Gemini directory backed by shared memory and
links its persistent state. Its MCP config points to an anonymous file descriptor containing only
the selected file-backed keys. This keeps credentials out of the saved ACP conversation options
and avoids concurrent turns replacing each other's configuration.

## Roadmap

**V0 (now).** Four agents (Codex, Claude Code, Antigravity, OpenCode) on each person's own plan or key, Slack
context, per-person Azure DevOps and Microsoft 365, computer use, scheduled tasks, Slack DMs and
tools, approvals, and coding tasks in isolated checkouts ending in a draft Azure Repos PR.

**V1.**

- A context map: project names → repos, trackers and docs, so questions about progress
  land on the right sources.
- Deeper Slack context: older history when the tagged message needs it.

**Later.**

- laddu's computer, next: pause Codex while someone has control, a Stop button on the viewer page,
  a success rate on a subset of OSWorld tasks.
- A dashboard app for running tasks.
- Guardrails: per-task sandboxes, an audit log of changes.
- More agents over ACP: Antigravity, DeepSeek (through OpenCode) with each person's sign-in.
- Per-user usage caps.

**Not planned for now.** GitHub and Google Workspace integrations, and an App Store Connect /
TestFlight one (laddu's computer covers the occasional look at TestFlight).

## Known V0 limitations

- In channels, laddu answers when tagged, and untagged replies only in threads it's part of
  (see [Ways in](#ways-in)). Other channel messages are left alone.
- In DMs every message is handled, and each top-level DM starts its own thread.
- Files attached to messages new this turn (up to 100 MB each, 20 per turn) are saved in the
  conversation's workspace under `slack-files/`; PNG, JPEG,
  WebP and GIF up to 20 MB are also shown to the model. Codex reads other formats with its own tools.
- Slack links in the new messages (typed, unfurled or forwarded; up to 3) are read through the API
  and added to the transcript with their attachments, up to 100 messages each. Private channels and
  DMs only if the person asking is a member, so a link can't expose what they couldn't read.
- Channels mentioned in the new messages (#name; up to 2) are read the same way and with the same
  privacy rule: their last 100 top-level messages plus the latest 15 replies of the 10 newest
  threads. If laddu isn't in the channel, the prompt says to invite it. Not logged to history.
- Each turn gets an outbox, `slack-outbox/<turn>/`. Files Codex saves there (up to 10, 50 MB each)
  are uploaded to the thread after the reply.
- Containers share Docker's default bridge. With `ISOLATE_NETWORK="false"` they can reach services
  on the host bound to `0.0.0.0`/the bridge, and each other's IPs.
- Slack shows one status and one Stop button per thread, to everyone in it. A click stops only the
  clicker's own work; anyone else's carries on.
- laddu won't identify people from photos (the models refuse).
- State is in local JSON files; one process only.
