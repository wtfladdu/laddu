# Slack capability coverage

The December 2026 review used the [Web API reference](https://docs.slack.dev/reference/methods/)
and [Block Kit reference](https://docs.slack.dev/reference/block-kit/blocks/).
Run `slack capabilities` in a turn to see the current catalog, or `slack methods chat.postMessage`
for a single method. The registry in `apps/api/src/slack/api.ts` is authoritative for arguments
and identities. A family listed below can have individual methods outside the registry.

## Access

Discovery checks workspace billing, bot scopes and the person's grant. Missing billing data
leaves plan-dependent features conditional. Only a known Free workspace gets a 90-day
history hint. The host never tests a feature with a write. User sign-ins and approval
replays retain their identity. Use `--as laddu` explicitly if only the bot can perform an
operation. Slack checks the actual token, plan, workspace policy and resource at dispatch.

| Families | Coverage and limits |
| --- | --- |
| conversations, chat, bookmarks, pins, reactions | Registered channel, thread, message and scheduling operations. The host checks membership for bot channel access. Slack Connect invitations and cross-organization approvals need external-party authorization and remain deferred. |
| users, team, emoji, dnd, reminders | Directory, profile, presence, team info and reminders. Billing is used for discovery. Profile photo upload needs separate media validation. |
| search, files | User search, file metadata and controlled transfers through the audience boundary. Remote file indexing and sharing need host validation of external IDs, URLs and destinations. |
| canvases | Channel canvases and user-owned standalone creation where supported. Changing sharing permissions needs a separate recipient approval path. |
| slackLists | Opt in with `slack connect --lists`. Create a List or read its items as the connected user. Reads use the file audience check. Bulk changes, download and access operations need target and transfer checks. |
| usergroups | List groups and membership. Creation requires `slack connect --groups` and a workspace administrator or owner. Slack may impose additional limits. Changing existing membership needs explicit impact review. |
| assistant, views, blocks, chat streaming | The host owns reply streams, Home, forms and callbacks. Contextual search needs result-level audience filtering before exposure. |
| auth, oauth, openid, apps, bots, api | Authentication and platform plumbing stay on the host. No generic token or installation management. |
| admin, migration, tooling | Deferred. Enterprise installation, organization identity, admin scopes and organization-wide targets need a dedicated authorization path. An Enterprise subscription alone grants none of these. |
| calls, entity, functions, workflows, agents, slackbot | Deferred pending provider handlers, verified workflow triggers and explicit control of external effects. The Calls API registers third-party calls. It does not start a Slack huddle. |
| dialog, rtm, stars, todos | Legacy or separate client surfaces. Use forms, Socket Mode and existing task tools where appropriate. |

## Replies

`guide blocks` loads the schemas and examples on demand. A live agent uses `slack present`
to stage a display on its current signed attempt. The host builds passive blocks, masks
keys, and adds the display once to the last answer segment before attribution. Explicit
block rejection can fall back to text. An ambiguous network failure must not trigger
another post. Scheduled runs, private approvals and email-only replies do not use this path.

| Surface | Use |
| --- | --- |
| Data visualization, data table, card, carousel, container | Native charts, numeric sorting and pagination, shortlists and expandable details. |
| Markdown, rich text, section, context, divider, header, image, plan and task updates | Existing host formatting, progress and attribution. Use a data table for sortable rows and text for a simple static comparison. |
| Actions, inputs, contextual actions, feedback, authentication | Only use controls with a registered host handler. Collect answers through the existing forms flow. |
| Alerts and layouts | Alerts belong in modals or Home. Multi-column layouts stack on mobile and are deferred until narrow-screen behavior is verified. |
| File, video, citations | Use existing uploads and source links. Remote files, video embedding and citation elements need validated references and the applicable Slack permissions. |
