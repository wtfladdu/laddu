---
name: slack-blocks
description: Inline charts, tables and cards.
---

1. Run `guide blocks` for the current schemas and limits. Check `slack capabilities` for available formats.
2. Choose a chart for trends or proportions, a table for exact values, cards for alternatives,
   or details for optional background. Keep sensitive data within the current audience.
3. Build the JSON from verified data. Run `slack present @view.json` before finishing.
4. Summarize the main finding in the answer so it makes sense without the visual. Laddu
   delivers the visual with that answer. Never repeat it with a separate Slack post.
5. Honor explicit file requests through the outbox. Use `guide ask` for interactive inputs.
