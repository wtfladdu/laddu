# Plugins

A plugin gives laddu one more thing it can use: commands, MCP servers, instructions for the agent, or
a sign-in the bot keeps. laddu works without any. The ones that ship with it are in
[`apps/api/plugins`](../apps/api/plugins) and on [laddu.wtf/plugins](https://laddu.wtf/plugins).

## Using them

Open **Plugins** in laddu's web app.

- **Microsoft 365, Azure DevOps and AWS CodeCommit** are turned on for everyone by an admin (the owner
  and `ADMIN_SLACK_USER_IDS`), once they're set up. Each person can turn them off for themselves.
- **KDE desktop** and others that need nothing from the bot are each person's own to turn on.
- A change applies from the next message. Turning one off takes its commands, MCP servers and
  instructions away and refuses its requests at once. Sign-ins are kept for when it's on again.

Settings come from the bot's `.env`, or from what an admin saved on the page; `.env` wins. Ones that
reach into the machine (`CODECOMMIT_PROFILES`, `AWS_CLI_PATH`) are only read from `.env`, so being an
admin in Slack never gives access to the host.

### Bots from before plugins

Nothing to do. A plugin nobody has decided about is on when its required variables are set in `.env`,
under the same names as before (`MICROSOFT_CLIENT_ID`, or the older `AZURE_DEVOPS_CLIENT_ID`;
`CODECOMMIT_PROFILES`). People stay signed in, and `ms`, `ado` and `code` work as they did. Turning one
off on the page is remembered over the environment.

Someone who added [desktop-kde](https://github.com/wtfladdu/desktop-kde) with `connections mcp add`
keeps it. If they also turn on the plugin, their own server of that name is the one used.

## Making your own

Press **Create plugin**, and fill in the form or paste JSON:

```json
{
  "name": "Linear",
  "site": "linear.app",
  "summary": "Reads and creates our Linear issues",
  "instructions": "Use the team ENG unless they say otherwise.",
  "keys": [
    { "name": "LINEAR_API_KEY", "about": "Reading and creating issues" }
  ],
  "mcp": [
    {
      "name": "linear",
      "url": "https://mcp.linear.app/mcp",
      "bearer": "LINEAR_API_KEY"
    }
  ]
}
```

It's on for you, and only yours. An admin can offer one to **Everyone**: each person sees what it says,
where it connects and which of their keys it gets, then turns it on themselves. If its instructions,
servers or keys change, it's off for them until they agree again.

These plugins run in people's own containers, so they hold only instructions, MCP servers and keys. A
key is named, never written in the plugin; each person adds their own.

## The format

`plugin.json`, checked by [`src/plugins/manifest.ts`](../apps/api/src/plugins/manifest.ts):

| Field          | What it is                                                                                                        |
| -------------- | ----------------------------------------------------------------------------------------------------------------- |
| `id`           | Its folder's name. Set for you on the page                                                                        |
| `name`         | Up to 60 characters                                                                                               |
| `summary`      | One line for the list. `about` can say more                                                                       |
| `category`     | The heading it's listed under                                                                                     |
| `site`, `docs` | The service's website (for its logo), and a setup guide                                                           |
| `scope`        | `workspace`: an admin turns it on for everyone. `person`: each person does                                        |
| `setup`        | Steps before it works                                                                                             |
| `settings`     | What to fill in: `name`, `label`, `for` (`workspace` or `person`), `required`, `default`, `pattern`, `hostOnly` … |
| `keys`         | Keys of the person's own that it uses: `name`, `about`, `site`                                                    |
| `mcp`          | MCP servers: `url` with `bearer` or `headers`, or `command` with `env`. `{NAME}` is the setting of that name      |
| `instructions` | What the agent should know                                                                                        |
| `guides`       | The same, as files in its folder                                                                                  |
| `commands`     | Files that go on the agent's `PATH`, and what the agent is `doing` when it runs them                              |
| `api`          | Bot API paths its `server.ts` answers                                                                             |

The last three need a folder.

## Plugins with a folder

For commands, or a sign-in that must stay out of people's containers. Put one in `plugins.local/<id>/`
next to `skills.local/` (git-ignored; the folder in `CODEX_LOCAL_DIR`, else `agent-home/`), and restart
laddu. It's code that runs as the bot, so only whoever runs the machine can add one.

```
plugins.local/crm/
  plugin.json       "scope": "workspace", "commands": [{ "name": "crm", … }], "api": ["crm"]
  instructions.md   in "guides"
  crm               the command: any executable script, run in the container
  server.ts         answers the command, in the bot
  icon.svg          optional
```

The command asks the bot, which knows who's asking:

```sh
#!/bin/sh
curl -s -H "x-laddu-caller: $LADDU_CALLER" "$LADDU_API/crm/contacts" | jq -r .text
```

`server.ts` exports a function that returns a `PluginServer`
([`src/plugins/contract.ts`](../apps/api/src/plugins/contract.ts)). It's imported only while the plugin
is on:

```ts
export default () => ({
  configure: (values: Record<string, string>) => ({ url: values.CRM_URL }),
  async api({ action, person, settings }) {
    return Response.json({ ok: true, text: `${action} for ${person.userId}` })
  },
  rules: {
    crm: {
      readsBody: ["send"],
      needsOk: ({ action }) =>
        action === "send"
          ? { label: "send a message", detail: "Send a message *as you*" }
          : null,
      onlyReads: ({ action }) => action === "contacts",
    },
  },
})
```

- `rules` decide what waits for the person's OK, and what a restart must not repeat. Without them
  nothing is asked first, and everything but a GET counts as a change.
- `accounts` adds sign-ins to Settings and Slack Home; `stop` cleans up when it's turned off.
- A plugin that can't load says why on the Plugins page (to admins) and in the log. The bot and the
  other plugins carry on. One can't take over laddu's own commands or API paths, or another plugin's.

To propose one for laddu itself, add the folder to `apps/api/plugins` with an `icon.svg` (from
[svgl](https://svgl.app) when it has one). The website lists it from the same file.
