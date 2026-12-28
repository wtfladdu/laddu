# Native Slack replies

For a live Slack answer run `slack present @view.json` once with one of the objects below.
It queues a visual for this attempt only. A later successful call replaces it. Finish with
one short, accessible sentence stating the main result, including units and any caveat.
The host keeps the original audience, thread and footer. Do not also post a message.
Check `slack capabilities` for formats. Scheduled runs and email replies should use text.

- Trend or comparison — `{"kind":"bar","title":"Tickets closed","columns":["Closed"],"rows":[["Mon",8],["Tue",12]]}`
  Use bar, line or area. Each row starts with a unique category followed by one number
  per series, in column order. Up to 20 categories and 12 unique series, names ≤20 characters.
- Shares — `{"kind":"pie","title":"Tickets","rows":[["Support",30],["Sales",12]]}`
  Use 1–12 distinct labels and positive weights. For two charts pass an array of both objects.
- Sortable report — `{"kind":"table","title":"Overdue work","columns":["Client","Days"],"rows":[["Atlas",9],["Maple",4]]}`
  Use 1–20 columns and 1–200 equal-width rows. Keep numeric columns numeric for sorting.
- Shortlist — `{"kind":"cards","title":"Venues","rows":[["Garden","Outdoor lunch"],["Hall","Indoor seating"]]}`
  Up to 10 title and description pairs (150 and 200 characters). Name the comparison in the summary.
- Optional background — `{"kind":"details","title":"Incident timeline","text":"10:02 Queue grew.\n10:14 Queue cleared."}`
  Up to 3,000 characters. Put essential information in the visible answer.

Use plain text and short titles (≤50 characters). Keep the data under 8,000 characters.
For no results say what was checked. For larger data summarize and attach the full file.
If validation fails, fix the input or give a text summary. If the person asks for a
download or custom plot, make the requested file in the outbox. Use `guide ask` for
interactive forms. Never simulate working buttons in display-only cards.
