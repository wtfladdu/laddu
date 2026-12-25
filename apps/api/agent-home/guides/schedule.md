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
