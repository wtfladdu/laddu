# AGENTS.md

- Bun-only: use Bun APIs (`Bun.file`, `Bun.write`, `Bun.serve`, `Bun.spawn`, `Bun.env`, `Bun.$`, ...) and web standards; never import `node:*` modules or use Node globals (`process`, `Buffer`) when Bun or the web platform covers it.
- Env files: always quote values, `ABC="xyz"`.
- Forward `LADDU_AUDIENCE` through every provider's Docker wrapper. Missing Slack metadata must stay `unknown`. Treating it as public exposes private history across conversations, and matching unknown audiences together exposes unrelated threads.
- Treat interrupted-turn checkpoints as context only. Restoring the original request into approval words would let a bare tag authorize a write. Record outside actions before dispatch so a crash cannot replay them.
- Change an agent's skills folder only through `share link-skills`. One person's turns share the folder and can start together, so clearing and relinking it makes another start fail or run without its skills.
- Code for one product goes in `apps/api/plugins/<id>`, never in `src`. Core must start with no plugins, and one that fails to load or throws must not stop the bot.
- A plugin is on without anyone deciding when its required settings are in the environment. Dropping that, or renaming a variable without an `aliases` entry, takes Microsoft and AWS away from bots that had them.
- Settings that reach into the host (a program's path, whose AWS profile is whose) stay `hostOnly`. Letting the Plugins page set them would turn a Slack admin into someone who runs commands on the machine.
- People agree to a version of a plugin someone else made (`version` in `plugins/registry.ts`). Anything that changes where their keys go or what their agent is told must change that fingerprint.
- Keep consecutive Slack answer chunks together, including the final suffix. A plan or task update between them makes Slack start a new rich-text block and can turn half a URL into a clickable link.
- Never put text in front of an answer when finishing it (use the footer). It may already be on screen, and `finish` sends only what follows the streamed part, so an answer that starts differently is posted a second time.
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
