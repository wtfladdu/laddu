---
name: artifacts
description: Make and publish a good-looking web page (report, dashboard, charts, comparison, small tool) at a shareable link with laddu-artifact. Use when someone asks for a page, dashboard, interactive chart or something to share as a link.
---

If there's no `laddu-artifact` command, publishing is turned off here: send the page as a file instead.

## Make it

1. Settle what the reader should learn or do, and lead with that: the finding first, then the
   evidence. Use the real data. Never fill gaps with made-up numbers; say what's missing.
2. Start from `template.html` next to this file: `cp <this folder>/template.html page.html`. It has
   light and dark colours, figures, a chart, a table and a phone layout. Keep what fits, delete the
   rest, and replace every piece of sample text and data.
3. Give it a real `<title>`: it names the page in the list and in browser tabs.

## Look

- One accent colour; the rest neutral. Use the template's variables so dark mode keeps working.
- Few sizes of type, generous space, text no wider than about 70 characters. No gradients, emoji
  headings or boxes inside boxes.
- Numbers right-aligned with `font-variant-numeric: tabular-nums`, units said once, dates written out.
- Say where the data came from and when, at the bottom.

## Charts

- Pick by question: change over time → line; comparing things → horizontal bars, sorted; parts of a
  whole → stacked bar. A single number needs no chart. Avoid pies past three slices, and two y-axes.
- Title each chart with what it shows ("Sales doubled in March"), not what it is ("Sales chart").
- Start bars at zero. Label lines directly when there are few, instead of a legend.
- Put the data in the page as JSON, and keep a table of the numbers for people who can't see the chart.

## What works in a page

- Scripts, styles and fonts: inline, from the page's own folder, or from cdn.jsdelivr.net,
  cdnjs.cloudflare.com and unpkg.com with an exact version (`chart.js@4.5.1`). Google Fonts too.
- Pictures and data: inline or in the folder. Other sites are blocked, so download what you need
  first. For a folder, use relative paths (`data.json`, not `/data.json`).
- `localStorage`, cookies, sending forms and frames of other sites don't work.

## Publish

1. Check it: the script runs without errors, every number matches the source, no sample text is left.
   With a computer, open the file in the browser and look at it, at phone width too.
2. `laddu-artifact publish page.html` (or the folder). To change it later, add `--update <ID>`.
3. Reply with the link and the main finding, and that anyone with the link can open it.
