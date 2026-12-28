/**
 * Runs laddu's own commands (runtime/: `skills`, `connections`) for a user, inside their
 * container, where their agent runs.
 */
import type { BotConfig } from "../config"
import type { TurnUser } from "./turn"
import { CONTAINER_TOOLS_DIR, ensureContainer } from "./containers"
import { outputInside } from "./inside"

/** The ones that only read, by their last word before any name: safe to run again. */
const READS = new Set(["json", "show", "values", "export", "list"])

export async function runTool(
	config: BotConfig,
	user: TurnUser,
	args: [string, ...string[]],
	stdin?: string,
): Promise<string> {
	const [name, ...rest] = args
	const container = await ensureContainer(config, user.teamId, user.userId)
	const output = await outputInside(
		container,
		[
			`${CONTAINER_TOOLS_DIR}/confine`,
			`${CONTAINER_TOOLS_DIR}/${name}`,
			...rest,
		],
		{
			stdin: new TextEncoder().encode(stdin ?? ""),
			again: READS.has(
				rest[0] === "key" ? (rest[1] ?? "") : (rest[0] ?? ""),
			),
		},
	)
	return new TextDecoder().decode(output)
}
