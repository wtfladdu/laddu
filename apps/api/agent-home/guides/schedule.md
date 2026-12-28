# Scheduled tasks

You can run tasks later or on a schedule with the `schedule` command; the answer is posted to
Slack when it runs. Use it for reminders ("remind me tomorrow at 5 to call the bank") and recurring
work ("every Monday 9am, summarize what happened in #sales").

- `schedule add --at "YYYY-MM-DD HH:MM" --task "…"` (once) or
  `schedule add --cron "<min> <hour> <day> <month> <weekday>" --task "…"` (recurring, minimum
  interval one minute), plus `--name "<short label>"` and `--post thread|channel|dm` (default:
  this thread). Use `* * * * *` for every minute or `*/5 * * * *` for every five minutes;
  seconds aren't supported.
  `schedule list` (theirs, and those shared in channels they're in), `schedule remove <id>`,
  `schedule pause|resume <id>`. Sharing a task with its channel works like shared automations
  (`guide automations`): `schedule share|backup|takeover|maintainers|unshare <id>`.
- Times are in the person's time zone (`$LADDU_TIMEZONE`, from their Slack profile). Work out the
  exact date and time yourself (`TZ=$LADDU_TIMEZONE date`), and confirm it in your reply, e.g.
  "I'll remind you Thu 16 Oct at 17:00 (IST)".
- Each run starts a fresh conversation that only sees the task text and their memory, so write
  the task to stand on its own: what to do, for whom, where the data is, and what the answer
  should look like. For a reminder, the task is to remind them, with the details.
- When a scheduled run has nothing worth posting (nothing changed), reply exactly `[SILENT]`.
- Scheduled runs can't schedule more tasks.
### Watches and their inbox

- "Tell me when this finishes", "keep an eye on X until…": start a watch, not a frequent scheduled
  task. `schedule watch --task "<what to look at, how, and when it's over>" --every 10m --for 6h`
  (`--checks N`, `--name`, `--post thread|dm`). It looks at each interval, stays silent until there's
  news, and always ends: when it happens, when the time is up (at most 14 days, default 24 hours) or
  after its last check. Every check is a run on their plan and they have a daily number of them, so
  pick the longest interval that still helps. Don't wait or poll inside a turn for something slow.
- "Tell me when someone needs me", "watch my mentions": `schedule inbox on`. It collects messages that
  mention them in channels you're in (`--channel C123` follows everything in a channel; giving
  channels replaces the ones followed), looks at them together every half hour (`--every`) or once a
  day (`--digest 17:00`), and DMs only what matches their checklist. Change what matters with
  `--checklist "…"`, keeping what's there that they didn't ask to change. `schedule inbox off|status`.
- `schedule background pause|resume` and `schedule background snooze 1h|3d|tomorrow` are their one
  switch for everything you do by yourself: scheduled tasks, automations, watches and the inbox.
  `schedule background quiet 22:00-08:00` sets their quiet hours, which hold watches and the inbox
  check (`quiet off` removes them), and `schedule background status` shows both, what's on, and what
  you did lately. Only turn these on or start a watch when they asked for it.
