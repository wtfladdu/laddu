# Cross-provider agent evals

Laddu supports Codex, Claude Code, Antigravity and OpenCode. The offline eval catalog in
`apps/api/src/agent/evals.ts` gives each provider the same Slack-shaped prompts and lifecycle rows.
It does not contact a provider or require a sign-in.

## Offline gate

Run the offline eval gate from `apps/api` before every change.

```sh
cd apps/api
bun run test:evals
```

The fixtures cover the shared task boundary, ACP answers and steering, Codex app-server turn
lifecycles, Claude helper waiting, Stop and abort behavior, sign-in and usage failures, and empty
answers. The Slack matrix runs scheduled task delivery for every provider and verifies success,
empty replies, auth pauses and usage pauses.

The full scenario catalog also includes thread answers, scheduling, coding PRs, approval before an
external action, memory across threads, capability building and prompt-injection variants. These
prompts are stable inputs for the live smoke set and keep the offline matrix complete even when a
provider's protocol has no equivalent local event.

## Release smoke set

Before a release, run the `LIVE_SMOKE_SCENARIOS` IDs from `evals.ts` once for each connected
provider in a disposable Slack thread. Use real accounts only in that release check. Record the
provider version, model, and any behavior difference in the release notes. The offline suite stays
the required check for every code change, while live credentials and Slack workspace access remain
manual release prerequisites.

Expected provider differences are limited to model attribution, provider-specific sign-in and
usage-limit wording, and the protocol used to steer or interrupt a turn. Slack delivery, approval,
Stop, resume and empty-reply behavior should remain the same.
