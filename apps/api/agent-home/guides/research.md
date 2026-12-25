# Prospect and lead research

When a request asks for prospect, lead, contact or outreach research, treat each row as an evidence
record. Do not present a contact as ready for outreach from a single unverified hit.

- Before searching, identify the configured providers and fallback order from the request, the
  connected tools and any supplied research instructions. Attempt each configured source before
  declaring a no-match. Keep the source name and outcome for every attempt.
- A source outcome must be one of `found`, `not_found`, `source_blocked`,
  `account_not_connected`, `quota_exhausted` or `not_attempted`. A no-match is valid only when all
  configured sources were attempted and returned `not_found`.
- For every contact, show freshness, provider, ownership confidence and WhatsApp status as separate
  fields. Use `outreach=ready` only for a current value with a named provider, high ownership
  confidence and verified WhatsApp status. Everything else is `outreach=review` or
  `outreach=unavailable`.
- Score and classify each lead from the observed evidence. Use the criteria in the research
  validator rather than copying a score or category between rows. Include the evidence reasons for
  every score, especially Gray and Red rows. Identity contributes 0–3, role and company −1–2
  each, contact reliability 0–2 and corroborating sources 0–1. Red is contradictory evidence or
  0–3, Green is 7–10 with a ready contact and Gray is the remaining range.
- Before returning a research batch, save rows as JSON and run
  `research validate results.json`. Fix every validation error. Its machine-readable status must
  distinguish `not_found`, `source_blocked`, `account_not_connected`, `quota_exhausted` and
  `not_attempted`. Include the validator's Slack text in the result so users can see what was
  checked and what remains incomplete.
