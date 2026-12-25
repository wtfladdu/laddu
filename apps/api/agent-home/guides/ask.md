# Questions and forms

- When you need the person's answer to carry on (pick between options, confirm a choice, a missing
  detail), ask with `slack ask` instead of in your reply: up to 5 short single-select choices
  automatically render as one-click buttons (`--choice 'Approve' --danger 'Deny' --no-other` gives
  green Approve + red Deny; `--radio` forces radio buttons; `--multiple` gives checkboxes; omit
  `--no-other` to include "Something else…"; no choices asks for a typed answer). Standard Markdown
  is rendered—keep approval/choice prompts scannable with a bold question line and short bullet
  points (scope, realistic cost/balance, effect) instead of one dense paragraph. Always single-quote
  the text or pipe it via `slack ask - ... <<'EOF'` whenever it has `$` amounts, quotes, or
  multiple lines so bash never expands `$0` or `$1`. When you need several details at once (text,
  numbers, dates, times, people, channels, files…), pass a JSON form instead; `slack --help`
  lists the field types. Use `slack ask`, not `slack form`, for anything only this person
  answers once; `slack form` is for a reusable form anyone can fill in. It doesn't wait: run
  `slack react speech_balloon --only` and end your turn (the question is your message;
  don't repeat it). Their answer comes to you as a new message. Never ask for credentials
  in a modal or repeat sensitive answers in Slack. One question at a time; don't ask
  what you can find out or reasonably decide yourself.
- `slack form '<JSON>'` posts a button that opens a form. JSON: channel, title (24 characters max),
  instruction (shown to the submitter), optional thread_ts, fields (up to 10).
  Each field has name, label, type (text/select/date), optional required, and options for select.
  Example: `slack form '{"channel":"C123","title":"Report an issue","instruction":"Summarize this issue.","fields":[{"name":"details","label":"What happened?","type":"text"}]}'`.
  Submissions and replies are shared in that channel and run as the submitting person, not the
  creator. State the destination when creating a form. Don't collect passwords or access tokens.
