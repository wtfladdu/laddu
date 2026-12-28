# Setup (apps/api)

## On a server: one command

```sh
curl -fsSL https://laddu.wtf/install.sh | sh
```

This installs Docker and Bun if they're missing, installs the `laddu` CLI (`apps/cli`), and runs
`laddu setup`, which creates and installs the Slack app, signs in to ChatGPT, and starts the
bot as a systemd service. See [apps/cli/README.md](../apps/cli/README.md) for the commands
afterwards, and [INSTALLER.md](INSTALLER.md) for how it works. The rest of this page is the manual
setup, for development from this repo.

## Manual setup

Needs Linux 5.13 or newer with Landlock (Ubuntu 22.04, Debian 12 and later have it), Bun ≥ 1.4 and Docker (your user in the `docker` group); each person who uses Codex signs in with their own ChatGPT account. All
commands run from `apps/api` unless noted. The first start downloads the `laddu-runtime` image, or builds it if it isn't published for your
version.

## 1. Install

```sh
bun install          # from the repo root
cp apps/api/.env.example apps/api/.env
```

## 2. Create the Slack app

### With the Slack CLI (recommended)

The CLI is installed as `slack-cli` (`curl -fsSL https://downloads.slack-edge.com/slack-cli/install.sh | bash -s slack-cli`)
so it doesn't clash with the Slack desktop app's `slack`. `apps/api/.slack/` and
`apps/api/scripts/slack-hooks.ts` connect it to this Bun app.

```sh
slack-cli login        # paste the /slackauthticket command it prints into Slack
cd apps/api
slack-cli run          # creates + installs a "(local)" dev app from slack-manifest.yaml, then starts the bot
```

`slack-cli run` passes `SLACK_BOT_TOKEN` / `SLACK_APP_TOKEN` to the bot itself, so leave them out
of `.env`. It restarts the bot when `src/` changes and reinstalls the app when the manifest
changes. You still need `OWNER_SLACK_USER_ID` (step 4 below) and the ChatGPT sign-in (section 3).

### By hand

1. <https://api.slack.com/apps> → **Create New App** → **From a manifest** → pick your workspace →
   paste `apps/api/slack-manifest.yaml`. Under **Basic Information → Display Information**, upload
   `apps/api/assets/slack-app-icon.png` as the app icon.
2. **Basic Information → App-Level Tokens** → generate one with `connections:write` → `SLACK_APP_TOKEN` (`xapp-…`).
3. **Install App** → install to the workspace → copy the Bot User OAuth Token → `SLACK_BOT_TOKEN` (`xoxb-…`). Also
   save the User OAuth Token (`xoxp-…`) as `SLACK_USER_TOKEN`; V0 doesn't use it yet.

   The manifest requests every scope a non-Enterprise workspace can grant (its header lists the
   few left out and why), so new features shouldn't need a reinstall. If Slack rejects one of the
   newer scopes (`code_channels:manage`, `mcp:connect`, `assistant:write`), delete that line and retry.

4. Your Slack profile → ⋮ → **Copy member ID** → `OWNER_SLACK_USER_ID`. At first only you can use
   the bot; open it up with `ALLOWED_SLACK_USERS` (`"*"` for everyone, or member IDs). Being the
   owner gives no other special treatment.
5. Invite the bot to the channels where you'll tag it (`/invite @laddu`).

### Updating the app later

When `slack-manifest.yaml` changes (new events, commands, shortcuts), push it with the Slack CLI
from `apps/api`:

```sh
slack login                           # once per machine; see below if it can't prompt
slack manifest validate --app <APP_ID>
slack install --app <APP_ID>          # updates the manifest and reinstalls; tokens stay the same
```

`slack app list` shows the app IDs. Where the CLI can't prompt (scripts, agents), log in in two
steps: `slack login` prints a `/slackauthticket …` command; send it in Slack, approve, then run
`slack login --ticket <ticket> --challenge <code>` with the code Slack shows. Or paste the manifest
by hand: api.slack.com/apps → your app → **App Manifest**.

### Slack agent experience

The manifest declares laddu as an agent using `features.agent_view`. For an existing installation,
enable it without overwriting its OAuth URLs, scopes or other deployment settings:

```sh
bun run scripts/slack-sync-events.ts --app <APP_ID> --team <WORKSPACE> --agent-view
systemctl --user restart laddu@<name>.service
```

Laddu reports native working status while answering. The `agent_session_stopped` subscription
gives that indicator Slack's Stop button. Slack shows it to everyone in the thread and can't limit
it, so a click only stops the clicker's own work there (running and queued), like sending `STOP`.
Anyone else who clicks gets a private note naming who can stop it. Slack ends the progress message
on any click, so laddu continues it in a new message below.
The detailed progress accordion appears only after a real tool action, with the current action as
its title. Simple responses use the native indicator until the answer or reaction is ready.
If the workspace rejects agent status calls, ordinary replies and streamed progress still work.
Slack lists top-bar agent display as a paid-plan feature; admins must enable the agent experience,
and members choose visible agents from **More agents → Manage**. The Codex backend is unchanged.

References: [agent development](https://docs.slack.dev/ai/developing-agents/),
[agent sessions](https://docs.slack.dev/ai/agent-sessions/) and
[agent display](https://slack.com/help/articles/33077521383059-Display-AI-agents-and-assistants-in-Slack).

## 3. ChatGPT: everyone signs in themselves

Nothing to do here. Codex runs on each person's own ChatGPT plan: the first time someone asks
laddu (or picks _Sign in_ under Settings on its Home tab), laddu DMs them a link and a code. Their
login stays in their own container. If OpenAI says device codes are off for their account, they
turn on device code sign-in for Codex in ChatGPT's security settings.

`CODEX_MODEL` in `.env` is only a default; people pick their own model on the Home tab, from the
ones their plan offers.

## 4. Run

```sh
bun run dev      # from apps/api, with reload; or `bun run dev` at the root via turbo
bun run start
```

Then tag the bot in a channel or DM it. A "Working on it" panel appears in the thread, lists what
Codex is doing with a running clock, and the answer lands under it. The first start
downloads the `laddu-runtime` image (or builds it, a few minutes) before the bot connects.

### Private instructions

`agent-home/AGENTS.local.md` (git-ignored) is appended to the persona every turn: use it for
deployment-specific context you'd rather keep out of git (your company, its projects). Anything
there is your own choice, on top of the defaults. Edits to it, or to `AGENTS.md`, apply from the
next message; no restart.

### Team skills

Skills are how-to guides laddu follows when a task matches. Put your organization's in
`agent-home/skills.local/<name>/SKILL.md` (git-ignored); the format is in
`agent-home/skills/README.md`. laddu also writes personal skills for each person on its own. New
or edited skills apply from the next message.

### Plugins (optional)

Microsoft 365, Azure DevOps, AWS CodeCommit and KDE desktop come with laddu, all off. An admin turns
them on on the web app's **Plugins** page, where people also make their own:
[docs/PLUGINS.md](PLUGINS.md). Setting one's variables in `.env` turns it on too.

### Microsoft 365 and Azure DevOps

Each person connects their own account by asking laddu something that needs it; laddu DMs them a
Microsoft sign-in code. One app registration in your Microsoft Entra tenant serves both (for Azure
DevOps, the organization must be connected to that tenant: Organization settings → Microsoft
Entra):

1. <https://entra.microsoft.com> → **Applications → App registrations → New registration**. Name it
   `laddu`, pick **Accounts in this organizational directory only**, leave the redirect URI empty.
2. **Authentication** → **Allow public client flows** → **Yes** → Save.
3. **API permissions → Add a permission**, all **Delegated**:
   - **Azure DevOps** (under "APIs my organization uses"): `user_impersonation`.
   - **Microsoft Graph**: `User.Read`, `User.ReadBasic.All`, `Mail.ReadWrite`, `Mail.Send`,
     `Calendars.ReadWrite`, `Files.ReadWrite.All`, `Sites.ReadWrite.All`, `Chat.ReadWrite`,
     `ChannelMessage.Read.All`, `ChannelMessage.Send`, `Team.ReadBasic.All`,
     `Channel.ReadBasic.All`, `Tasks.ReadWrite`. Leave out any area you don't want laddu to touch.

   Then **Grant admin consent** (needed for `ChannelMessage.Read.All`, and for everything if your
   tenant doesn't let people approve apps themselves). Without it, each person approves the
   permissions at their own sign-in.

4. From **Overview**, copy the IDs into either plugin on the **Plugins** page (they share them), and
   turn on the ones you want. Or put them in `.env` and restart, which turns on both:

   ```sh
   MICROSOFT_CLIENT_ID="<Application (client) ID>"
   MICROSOFT_TENANT="<Directory (tenant) ID>"
   ```

If people get **Need admin approval** at sign-in, your tenant's consent policy keeps some of
these for admins (often `Files.ReadWrite.All` and `Sites.ReadWrite.All`). Until an admin grants
consent, list only what people may approve themselves, e.g. with `Files.ReadWrite` (their own
OneDrive) in place of the two `.All` ones; `ms files search` then searches their OneDrive only:

```sh
MICROSOFT_GRAPH_SCOPES="User.Read User.ReadBasic.All Mail.ReadWrite Mail.Send Calendars.ReadWrite Files.ReadWrite Chat.ReadWrite ChannelMessage.Send Team.ReadBasic.All Channel.ReadBasic.All Tasks.ReadWrite"
```

A sign-in is only accepted when the Microsoft account's email matches the person's Slack email.
laddu then reads and changes Azure DevOps and Microsoft 365 as the person asking. Permissions added
later apply within minutes after admin consent; otherwise people run the sign-in again.

### The web app: laddu's computer

On by default, at `http://localhost:6900`, so it opens only on this machine. For people on other
machines, put a tunnel or an HTTPS reverse proxy in front of it.

With an HTTPS address and the Slack app's client ID and secret (steps 1–3 under "Slack tools"
below), people sign in with Slack and stay signed in. Without them, laddu sends one-time sign-in
links by DM.

With a domain on Cloudflare, a named tunnel gives a stable HTTPS address (`laddu.example.com` here):

```sh
cloudflared tunnel login                          # once; pick the domain in the browser
cloudflared tunnel create laddu
cloudflared tunnel route dns laddu laddu.example.com
```

```yaml
# ~/.cloudflared/laddu.yml
tunnel: <tunnel ID printed by `create`>
credentials-file: /home/<you>/.cloudflared/<tunnel ID>.json
ingress:
  - hostname: laddu.example.com
    service: http://127.0.0.1:6900
  - service: http_status:404
```

Run it as a user service next to the bot (`ExecStart=/usr/bin/cloudflared --no-autoupdate tunnel
--config /home/<you>/.cloudflared/laddu.yml run`, otherwise like the unit below), then in `.env`:

```sh
DESKTOP_PUBLIC_URL="https://laddu.example.com"
```

To try it without a domain, `cloudflared tunnel --url http://localhost:6900` prints a
`https://<random>.trycloudflare.com` address; it changes on every restart, so use it only to try things out.

Keep `DESKTOP_VIEWER_HOST` on `127.0.0.1`: every request needs a signed-in person, but the tunnel or
proxy is what should face the network. `DESKTOP="false"` turns the computer off.

### Pages people publish (artifacts)

laddu can publish a report, dashboard or chart as a web page and reply with its link. It works with
nothing to set up: pages are kept in `.data/artifacts/` and served at `DESKTOP_PUBLIC_URL/a/…`. Anyone
with a link can open the page without signing in, so links only work for others once that address is
public (above). `ARTIFACTS="false"` turns it off.

Pages can't reach the web app or anyone's session, even on its address. To keep them off that address
altogether, which is better when others will see it, point a second hostname at the same port
(6900), passing the `Host` header on as Caddy and Cloudflare tunnels do:

```sh
ARTIFACTS_PUBLIC_URL="https://pages.example.net"
```

**In a bucket.** Any S3-compatible storage (AWS S3, Cloudflare R2, MinIO…). The key needs to read,
write and delete objects under `a/`. The bucket can stay private: laddu still serves the pages.

```sh
ARTIFACTS_S3_BUCKET="laddu-pages"
ARTIFACTS_S3_REGION="ap-south-1"
ARTIFACTS_S3_ENDPOINT="https://<account>.r2.cloudflarestorage.com"  # leave out for AWS
ARTIFACTS_S3_ACCESS_KEY_ID="..."
ARTIFACTS_S3_SECRET_ACCESS_KEY="..."
```

**Straight from the bucket or its CDN.** If objects can be read publicly, links can go there, such as
`https://s3.laddu.wtf/a/<id>/index.html`:

```sh
ARTIFACTS_S3_PUBLIC_URL="https://s3.laddu.wtf"
```

- Allow public reads of objects, but not listing: a list of the bucket is a list of every link.
- Use a domain that shares no parent with the web app's (not `pages.example.com` beside
  `laddu.example.com`), or have the CDN add the header
  `Content-Security-Policy: sandbox allow-scripts allow-forms allow-modals allow-downloads allow-popups allow-popups-to-escape-sandbox`.
  Without either, a page can set cookies for the parent domain. laddu refuses to start if the host is
  the web app's own.
- Don't let the CDN cache `a/*` for long: a deleted page stays up until its cached copy expires.

Pages already published stay in the store they were published to, so keep the bucket's settings until
those have expired.

### A small server

For about 4 GB of memory, leave out the computer and let a few people's requests run at a time:

```sh
DESKTOP="false"
MAX_TURNS="3"
CONTAINER_MEMORY="1200m"
```

Everyone still has their own container. When three requests are running, the next ones wait and show
their place in line.

Tested on a simulated server with 4 GB, 2 CPUs and no swap: 20 people, each asking OpenCode for a
spreadsheet, a chart, a document or a web page at the same moment. All 20 finished within 90 seconds
using 1.6 GB, and the longest wait was 76 seconds. Bigger tasks take longer and hold their place in
line for longer.

Smaller still, without the computer (`laddu setup` picks these):

| Memory | People        | Settings                                    | Swap         |
| ------ | ------------- | ------------------------------------------- | ------------ |
| 1 GB   | up to about 5 | `MAX_TURNS="1"`, `CONTAINER_MEMORY="600m"`  | add 2 GB     |
| 2 GB   | about 10      | `MAX_TURNS="1"`, `CONTAINER_MEMORY="1200m"` | worth adding |

The system, Docker and the bot use about 350 MB, an idle person's container about 10 MB, and a request
at work roughly 100 MB (Codex), 200 MB (Claude Code) or 500 MB (OpenCode) plus whatever its commands
need. On 2 GB, `MAX_TURNS="2"` halves the wait and used 1.5 GB at its peak with 10 people asking at
once. On 1 GB, one request nearly fills the server, so add swap, and expect a task with large files to
be stopped at its limit:

```sh
sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile
echo "/swapfile none swap sw 0 0" | sudo tee -a /etc/fstab
```

Give it a 20 GB disk: the image takes about 4.5 GB, and older ones stay after an update.
`docker images laddu-runtime` lists them and `docker rmi laddu-runtime:<tag>` removes one; Docker
refuses if someone's container still uses it.

### Slack tools and sending as people (optional)

Without this, DMs laddu sends for someone come from laddu ("<them> asked me to send you this:"). With
it, each person can connect their own Slack account to search and manage Slack, and their DMs go out as them.

1. The public address from "laddu's computer" above has to be set up: Slack sends people back to
   `DESKTOP_PUBLIC_URL/slack/oauth` (HTTPS). The gateway runs for this even with `DESKTOP="false"`.
2. In the Slack app's settings, **OAuth & Permissions → Redirect URLs**: add
   `https://laddu.example.com/slack/oauth` (your address) and save. Or put it under
   `oauth_config.redirect_urls` in the manifest.
3. **Basic Information → App Credentials**: copy the Client ID and Client Secret into `.env` and
   restart:

   ```sh
   SLACK_CLIENT_ID="1234567890.1234567890"
   SLACK_CLIENT_SECRET="..."
   ```

People connect by asking laddu to DM someone (or "connect my Slack"): laddu DMs them a link, they
allow the base scopes listed in `slack/user-tokens.ts` as themselves, and laddu keeps the token in
`.data/slack-users.json`. It's only accepted from the Slack account that asked. "Disconnect my
Slack" revokes it.

Existing DM-only connections must reconnect to grant search, history, channel/file management,
profiles/status, reminders and channel canvas access. The manifest already declares these scopes;
an installer may need to reinstall laddu if the installed app has an older grant. No Slack Pro
subscription is needed for these core tools. Free history is limited to 90 days and laddu counts
as one of the workspace's ten apps. Use `slack capabilities` to check available operations.
For Lists or user groups, use `slack connect --lists` or `slack connect --groups` to request
additional user scopes. Existing sign-ins still work for their granted scopes. A missing
billing response leaves paid features conditional. Slack checks actual access on each call.

Enable the saved event-rule subscriptions on an existing app without overwriting its OAuth URLs:

```sh
cd apps/api
bun run scripts/slack-sync-events.ts --app <APP_ID> --team <WORKSPACE>
systemctl --user restart laddu@<name>.service
```

The operator must already be signed in through `slack-cli auth`. Invite laddu to channels where
rules or forms should run. Nothing posts automatically until someone creates a rule or form.
Ask laddu "welcome everyone joining #general" to save a welcome rule; `slack automate list` and
`slack automate history` show configuration and results. Link-preview rules additionally require
registering the relevant unfurl domains in the Slack app's settings. Forms use ordinary Slack
buttons and modals, and event rules run in our service rather than paid Workflow Builder.

### GitHub repositories in channels

Nothing to configure. Someone in a channel types `/laddu code` (or your bot's own command name) and
fills in the repository. Each person connects their own GitHub account when laddu first needs it: a
token added on a private form, or `gh auth login`. The token needs read and write access to the
repository's contents and pull requests. Protect the default branch on GitHub if it must only change
through reviewed pull requests.

### Azure Repos coding tasks

Part of the Azure DevOps plugin. Uses the per-person Microsoft connection above; no PAT or new env settings. The person
needs permission to read the repository, create a branch, contribute code and create PRs.

Ask laddu: "In `https://dev.azure.com/<org>/<project>/_git/<repo>`, fix <specific bug> and open a PR."
It creates a separate Git worktree, follows the repo's instructions, runs its checks, and returns a
draft PR with the change and validation. The default target is the repo's default branch; name
another branch in the request when needed. Follow-ups in the same thread can update that PR.
It doesn't merge the PR.

The underlying commands are `code checkout <url> [--base <branch>]` and, from its directory,
`code pr --title "…" --body-file "$TMPDIR/pr-description.md"`. PR publication needs committed changes
and a clean checkout. Task files persist inside the person's container, under `~/workspace/code/`.
One clone per repo is cached privately under `~/workspace/code/.repos/`; new tasks fetch the latest
target branch and share the cached history through separate worktrees. Their files and indexes
remain independent. Follow-ups reuse the task directory. Existing task clones remain supported.
The helper uses the connected Microsoft account's name and email for commits; its tokens stay
on the host.

Build tools must be available inside the Linux container or installable by its non-root user.
Tasks needing macOS/Xcode, a physical device or unavailable private services report which checks
couldn't run. Private submodules and Git LFS need additional support. Restart the bot after
updating its backend and runtime commands, once no turns are in progress.

### AWS CodeCommit

Install AWS CLI v2 on the bot host and sign each person into their own named profile (`aws login
--profile <name>` or `aws sso login --profile <name>` for an IAM Identity Center profile). Keep its
AWS configuration and credentials on the host. The profile needs repository read, Git push,
repository metadata, PR list/read/create and PR title/description update permissions.

Assign profiles explicitly in `.env` (comma-separated `SlackID=profile` pairs) and restart; that turns
the plugin on:

```sh
CODECOMMIT_PROFILES="U0123456789=default,U0987654321=teammate"
AWS_CLI_PATH="/absolute/path/to/aws"
```

`AWS_CLI_PATH` defaults to `aws`; set an absolute path if the service's PATH doesn't include it.
An unassigned Slack user cannot use the host's default profile. Sessions must be renewed on the
host when they expire; no AWS keys or login codes go through Slack.

Ask laddu to make a specific change in
`https://git-codecommit.<region>.amazonaws.com/v1/repos/<repo>`, naming the target branch when
needed. `code checkout <url> [--base <branch>]` and `code pr --title "…" --body-file "$TMPDIR/pr.md"`
use the same cached-repo and per-task worktree workflow. CodeCommit creates an open review PR,
since it has no draft state.
Repeated publication updates that PR; closed PRs need a fresh task. Azure's `ado checkout` and
`ado pr` remain aliases for the unified commands.

### Email (optional)

People can forward or write emails to an address you pick, and laddu answers them. It sees only the
mail sent to that address, never anyone's inbox. Each email runs as its sender's own request, in a
thread of their DM with laddu, where they follow progress and approve anything risky.

1. Pick an address on a **subdomain** that has no mail yet, like `laddu@mail.example.com`, so your
   domain's own mail stays where it is.
2. laddu's web address (`DESKTOP_PUBLIC_URL`, see "laddu's computer") has to be reachable over HTTPS.
   Mail arrives at `/email/inbound` there. The gateway runs for this even with `DESKTOP="false"`.
3. Receive the mail, either way:
   - **Resend**: add the subdomain with sending and receiving on, and its DNS records. Under
     **Webhooks**, add `https://laddu.example.com/email/inbound` for the `email.received` event and
     copy its signing secret. Create an API key with full access (reading received mail needs it).
   - **Cloudflare Email Routing**: create an Email Worker from
     [`apps/api/scripts/email-worker.js`](../apps/api/scripts/email-worker.js) with the variable
     `LADDU_URL` and the secret `EMAIL_WEBHOOK_SECRET` (make one with
     `echo "whsec_$(openssl rand -base64 32)"`), and route the address to it. Set
     `EMAIL_INBOUND="webhook"`. Answers still go out through Resend, so verify the subdomain there
     for sending, or set `EMAIL_REPLY="slack"`.
4. Fill in `.env` and restart:

   ```sh
   EMAIL_ADDRESS="laddu@mail.example.com"
   EMAIL_ALLOWED_SENDERS="example.com"
   EMAIL_WEBHOOK_SECRET="whsec_..."
   EMAIL_RESEND_API_KEY="re_..."
   ```

An email is taken only if SPF, DKIM and DMARC all pass, its sender is in `EMAIL_ALLOWED_SENDERS`, and
that address is the confirmed one of an active Slack member who may use laddu. Your senders' domain
therefore needs a DMARC record, and laddu's address has to be in To or Cc. Anything else is dropped
without an answer; the bot's log says why (`[email] not taken: …`).

Another relay works with `EMAIL_INBOUND="webhook"` too: post each raw message, signed as
[Standard Webhooks](https://www.standardwebhooks.com) describes, and set `EMAIL_AUTHSERV_ID` to the
name your mail server writes in `Authentication-Results`. That server must always put its own header
on top, or senders could write their own.

### Run as a service (Linux, systemd)

So the bot starts at boot and comes back if it crashes. A user service needs no root:

```ini
# ~/.config/systemd/user/laddu.service
[Unit]
Description=laddu Slack bot
After=network-online.target
Wants=network-online.target

[Service]
WorkingDirectory=/path/to/repo/apps/api
Environment=PATH=/home/<you>/.bun/bin:/usr/local/bin:/usr/bin:/bin
ExecStart=/home/<you>/.bun/bin/bun run start
Restart=always
RestartSec=5

[Install]
WantedBy=default.target
```

```sh
systemctl --user daemon-reload
systemctl --user enable --now laddu          # start now and at every login
sudo loginctl enable-linger $USER          # keep it running when you're logged out / at boot
```

Day to day:

```sh
systemctl --user restart laddu               # after code changes (src/, runtime/, docker/)
systemctl --user status laddu                # running? since when?
journalctl --user -u laddu -f                # live logs (Ctrl-C to stop following)
systemctl --user stop laddu                  # stop until the next start or reboot
```

A restart mid-answer is safe: the bot closes the half-finished reply and answers again. Prompt
edits (`AGENTS.md`, `AGENTS.local.md`) need no restart; Slack app changes need `slack install`, not
a restart. Changing `docker/Dockerfile` rebuilds the image on the next start (a few minutes
offline).

### Buttons from your other services (optional)

A service can post messages with this bot's token, but Slack sends the clicks to laddu. To pass them
on, give the service's action and callback IDs a prefix of their own and set
`INTERACTION_FORWARDS="crm_=http://127.0.0.1:9000/slack"` with a random `INTERACTION_FORWARD_SECRET`.
The service gets the same request Slack would send, with that secret as the signing secret, and has
2.5 seconds to answer. A form may be answered with a `response_action`. If the service fails, Slack
shows its own error. Don't use a prefix laddu's own buttons start with, such as `laddu_` or `home_`.
The service decides who may click: `ALLOWED_SLACK_USERS` doesn't apply.

## Configuration

| Var                                                            | Default                 | Notes                                                                                                                                                                 |
| -------------------------------------------------------------- | ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SLACK_BOT_TOKEN`                                              | required                | `xoxb-…`, from installing the app                                                                                                                                     |
| `SLACK_APP_TOKEN`                                              | required                | `xapp-…`, app-level token with `connections:write` (Socket Mode)                                                                                                      |
| `LADDU_AGENT`                                                  | `codex`                 | Default agent provider until someone picks their own on the Home tab (`codex`, `claude`, `agy`, `opencode`)                                                           |
| `LADDU_PROVIDERS`                                              | `LADDU_AGENT`           | Comma-separated providers preinstalled at startup (or `all`); other providers still install on demand                                                                 |
| `LADDU_CACHE_DIR`                                              | `DATA_DIR/cache`        | Host cache for verified agent providers and on-demand specialist tool bundles (mounted read-only in containers)                                                       |
| `LADDU_OFFLINE`                                                | `false`                 | `true`: forbid runtime downloads of images, providers, or tool bundles (preinstall first with `laddu preinstall`)                                                     |
| `CODEX_MODEL`                                                  | Codex's default         | Default model slug; people pick their own on the Home tab                                                                                                             |
| `OWNER_SLACK_USER_ID`                                          | required                | You; see step 2.4. Only the default for `ALLOWED_SLACK_USERS`, no special treatment                                                                                   |
| `ALLOWED_SLACK_USERS`                                          | the owner               | `"*"` for everyone, or comma-separated member IDs                                                                                                                     |
| `ADMIN_SLACK_USER_IDS`                                         | none                    | Comma-separated member IDs who, with the owner, may share skills and keys with everyone                                                                               |
| `CODEX_REASONING_EFFORT`                                       | `medium`                | `minimal` … `xhigh`                                                                                                                                                   |
| `CODEX_FAST`                                                   | `false`                 | `true`: fast mode, quicker answers that use more of each plan's limits                                                                                                |
| `ISOLATE_NETWORK`                                              | `true`                  | Docker: every container (yours too) gets internet only, not this machine's services, the LAN or other containers                                                      |
| `ISOLATE_CONVERSATIONS`                                        | `true`                  | Docker: a command in one channel or DM can't open the same person's files from another; needs Landlock in the kernel                                                  |
| `UNLIMITED_CONTAINER_USERS`                                    | nobody                  | Docker: `"*"` for everyone, or comma-separated member IDs whose containers run without CPU, memory or PID caps                                                        |
| `CODEX_WORKDIR`                                                | `agent-home`            | Codex's working directory; its `AGENTS.md` is the persona, `guides/` what `guide` prints                                                                              |
| `CONTEXT_MESSAGES`                                             | `20`                    | Channel messages read before a top-level tag                                                                                                                          |
| `MEMORY_REVIEW_EVERY`                                          | `3`                     | Turns per person in a conversation between memory reviews; `"0"` = off                                                                                                |
| `PROACTIVE_DAILY_RUNS`                                         | `48`                    | Most watch and inbox checks a day per person, on their own plan; `"0"` turns them off                                                                                 |
| `TRIGGER_EMOJI`                                                | `robot_face`            | Reacting with this emoji to a message asks laddu to handle it                                                                                                         |
| `INTERACTION_FORWARDS`                                         | none                    | `prefix=url,…`: clicks and forms whose action or callback ID starts with the prefix go to that service; see above                                                     |
| `INTERACTION_FORWARD_SECRET`                                   | none                    | Signs those requests; required with `INTERACTION_FORWARDS`                                                                                                            |
| `MICROSOFT_CLIENT_ID`                                          | unset (off)             | Entra app for Azure DevOps and Microsoft 365 sign-in; see "Microsoft" above                                                                                           |
| `MICROSOFT_TENANT`                                             | `organizations`         | Directory (tenant) ID of that app                                                                                                                                     |
| `MICROSOFT_GRAPH_SCOPES`                                       | all of them             | Graph permissions asked for at sign-in; trim when the tenant needs admin approval for some                                                                            |
| `SLACK_CLIENT_ID`                                              | unset (off)             | With `SLACK_CLIENT_SECRET`: per-person Slack tools and sending messages as them; see above                                                                            |
| `SLACK_CLIENT_SECRET`                                          | unset                   | The Slack app's Client Secret                                                                                                                                         |
| `DESKTOP`                                                      | `true`                  | Docker: a desktop per person that Codex drives and they can watch (see ARCHITECTURE.md, "laddu's computer")                                                           |
| `DESKTOP_VIEWER_HOST`                                          | `127.0.0.1`             | Where the viewer gateway listens                                                                                                                                      |
| `DESKTOP_VIEWER_PORT`                                          | `6900`                  |                                                                                                                                                                       |
| `DESKTOP_PUBLIC_URL`                                           | `http://localhost:6900` | The web app's address: a tunnel or an HTTPS domain when people open it from elsewhere                                                                                 |
| `DESKTOP_TAILNET_URL`                                          | none                    | This machine on Tailscale: `tailscale serve --bg --https=443 http://127.0.0.1:6901`                                                                                   |
| `DESKTOP_TAILNET_PORT`                                         | viewer port + 1         | The gateway's local port for `tailscale serve`; only it should reach this one                                                                                         |
| `DESKTOP_TAILNET_USERS`                                        | nobody                  | `U0123=name@github,…`: Slack member → Tailscale login. Their links point to the tailnet address (much faster than a tunnel), which also opens for them without a link |
| `DESKTOP_IDLE_MINUTES`                                         | `10`                    | A desktop with no actions and no viewers this long is stopped (files and logins stay)                                                                                 |
| `EMAIL_ADDRESS`                                                | none                    | The address people email laddu at; unset: off (see "Email")                                                                                                           |
| `EMAIL_ALLOWED_SENDERS`                                        | required with email     | Domains (subdomains not included) or addresses, comma-separated                                                                                                       |
| `EMAIL_INBOUND`                                                | `resend`                | `resend`, or `webhook` for a Cloudflare Email Worker or another relay                                                                                                 |
| `EMAIL_WEBHOOK_SECRET`                                         | required with email     | Signing secret of the inbound webhook (`whsec_…`)                                                                                                                     |
| `EMAIL_RESEND_API_KEY`                                         | none                    | Reads mail Resend received and sends answers                                                                                                                          |
| `EMAIL_REPLY`                                                  | `both`                  | Where answers go: `both`, `email` or `slack`. Progress and approvals are always in Slack                                                                              |
| `EMAIL_AUTHSERV_ID`                                            | `mx.cloudflare.net`     | With `webhook`: whose `Authentication-Results` count                                                                                                                  |
| `ARTIFACTS`                                                    | `true`                  | `false`: people can't publish pages; see "Pages people publish" above                                                                                                 |
| `ARTIFACTS_PUBLIC_URL`                                         | `DESKTOP_PUBLIC_URL`    | Another address of this gateway, only for published pages                                                                                                             |
| `ARTIFACTS_EXPIRE_DAYS`                                        | `90`                    | How long a page stays up after it was last published; `0`: until it's removed                                                                                         |
| `ARTIFACTS_S3_BUCKET`                                          | none (this machine)     | Keeps pages in an S3-compatible bucket; needs the two keys below                                                                                                      |
| `ARTIFACTS_S3_ACCESS_KEY_ID`, `ARTIFACTS_S3_SECRET_ACCESS_KEY` | none                    | Read, write and delete under `a/` in the bucket                                                                                                                       |
| `ARTIFACTS_S3_ENDPOINT`, `ARTIFACTS_S3_REGION`                 | AWS                     | For other providers, or a bucket's region                                                                                                                             |
| `ARTIFACTS_S3_PUBLIC_URL`                                      | none                    | The bucket's own public address: links go straight there. Must be on another host than the web app                                                                    |
| `DATA_DIR`                                                     | `.data`                 | Credentials, sessions, the bot's `CODEX_HOME`                                                                                                                         |
| `APP_NAME`                                                     | `slack-codex-bot`       | Name shown on the ChatGPT consent screen at first registration                                                                                                        |

Relative paths resolve against `apps/api`.
