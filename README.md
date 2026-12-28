<p align="center"><img src="apps/web/public/logo/laddu.webp" width="180" alt="laddu's logo: a round cream character with two dark eyes on orange"></p>

# laddu

laddu is an AI teammate that lives in Slack. You tag it in a channel or send it a DM, and it does
the work: answers questions, looks things up, writes files, runs tasks on a schedule and works in
your connected accounts. It lives at [laddu.wtf](https://laddu.wtf).

## What laddu stands for

- **Open source.** The code is MIT licensed. Read it, change it, run it.
- **Free forever.** laddu never charges anyone. There are no plans, credits or paid tiers.
- **Your own AI subscription.** Each person uses their own ChatGPT, Claude or OpenCode plan, or
  their own API key, and pays that provider directly. OpenCode's free models need no sign-in.
- **Your own computer.** Everyone gets a private computer (a container) on the server laddu runs
  on. Their files, memory and sign-ins live there. Nobody else in the team can see it.
- **Your accounts stay yours.** Each person connects their own accounts. laddu only sees what that
  person can see, and acts only as the person who asked.

You run laddu on your own server. Whoever runs that server can reach everything on it, so pick a
host your team trusts.

## What it can do

- Read the thread or channel it's tagged in, and the Slack links and files people share.
- Search the web, run code, and send back real files: CSVs, charts, Word, Excel, PDF and slides.
- Publish reports, dashboards and charts as web pages, with a link anyone can open until you take it
  down.
- Remember each person, and search its past conversations with them.
- Use its own desktop with a browser. You can watch it work and take over.
- Run reminders and recurring tasks ("every Monday at 9, summarize #sales"), or remind you only if
  nobody replied. Pause or snooze everything it does by itself in one press.
- DM people for you, as you or from laddu.
- Use other services through [plugins](docs/PLUGINS.md): Microsoft 365, Azure DevOps, AWS CodeCommit,
  or ones you make.

It asks first before it does something as you that you didn't ask for, like sending a message or
deleting something.

## Install

You need a Linux server with systemd and a Slack workspace (the free plan works). Run:

```sh
curl -fsSL https://laddu.wtf/install.sh | sh
```

This installs Docker and Bun if they're missing, creates the Slack app, asks a few questions and
starts laddu as a service. laddu DMs you when it's ready. Setup asks who can use it. Run
`laddu configure` to change that later.

- Commands after install: [apps/cli/README.md](apps/cli/README.md)
- Manual setup and optional settings: [docs/SETUP.md](docs/SETUP.md)

## Using it in Slack

**Pick your AI.** Open laddu's **Home** tab in Slack and go to **Settings**. Pick Codex (sign in
with ChatGPT or use an OpenAI key), Claude Code (sign in with Claude or use an Anthropic key) or
OpenCode (connect your OpenCode plan or key in the web app, or use its free models). You can also pick the model, give laddu your own name and picture, and
connect your accounts there. If you ask before signing in, laddu sends you a private link.

**Ask it.** Any of these work:

- Tag `@laddu` in a channel or thread.
- Send it a DM.
- Type `/laddu` and your request.
- Use the **Ask laddu** shortcut on a message.
- React to a message with 🤖.
- Reply in a thread laddu is already part of. No tag needed.

laddu answers in the thread and shows its steps while it works. Each person has their own
conversation with it, even in a shared thread. Press Slack's **Stop** button to stop it. It only
stops your own request.

**Give a channel a repository.** Type `/laddu code` in it and name a GitHub repository. Each thread
there becomes a task with its own branch and pull request, and replies carry on with it.

**Home tab.** Overview shows what laddu is working on and your scheduled tasks. Skills and Memory
show what it has learned about how you work: what it uses everywhere, and what stays in one channel
or DM. You can edit or remove any of it. **Open computer**
lets you watch laddu's desktop.

## More

- How it works: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
- Contributing: [CONTRIBUTING.md](CONTRIBUTING.md)
- License: [MIT](LICENSE)
