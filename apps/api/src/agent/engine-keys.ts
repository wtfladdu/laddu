import { AGY_KEY, agyKeyChanged } from "./agy"
import { CLAUDE_KEY, forgetClaude } from "./claude"
import { forgetOpenCode, OPENCODE_KEY } from "./opencode"
import type { TurnUser } from "./turn"

/**
 * A key was added, replaced or removed. Agents sign in with some of them, and how someone is
 * connected is cached, so without this Home and turns go by the old key for minutes.
 */
export function engineKeyChanged(user: TurnUser, name: string): void {
	if (name === AGY_KEY) agyKeyChanged(user)
	else if (name === CLAUDE_KEY) forgetClaude(user)
	else if (name === OPENCODE_KEY) forgetOpenCode(user)
}
