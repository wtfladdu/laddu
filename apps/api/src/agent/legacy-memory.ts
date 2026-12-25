/**
 * Memory and past conversations used to be files in each person's container, where a turn in any
 * channel could read all of them. This moves them to the host (../memory.ts), once per person, and
 * takes them out of the container.
 */
import type { BotConfig } from "../config"
import { paths } from "../config"
import { writeJsonPrivate } from "../files"
import {
	importLegacy,
	type Legacy,
	legacyDone,
	legacyState,
	type Person,
} from "../memory"
import { ensureContainer } from "./containers"

/** Read inside the container, so a database a person's agent could have changed isn't opened here. */
const READ = `
import json, sqlite3
from pathlib import Path

def text(name):
    path = Path.home() / "memory" / name
    return path.read_text(encoding="utf-8", errors="replace") if path.is_file() else ""

turns = []
path = Path.home() / "history" / "history.db"
if path.is_file():
    db = sqlite3.connect(path)
    db.row_factory = sqlite3.Row
    if db.execute("SELECT 1 FROM sqlite_master WHERE name = 'turns'").fetchone():
        turns = [dict(row) for row in db.execute("SELECT * FROM turns ORDER BY id")]
print(json.dumps({"user": text("USER.md"), "notes": text("MEMORY.md"), "turns": turns}))
`
/** Only the files laddu made; the folders go when nothing else is in them. */
const REMOVE =
	'cd "$HOME" && rm -f memory/USER.md memory/MEMORY.md memory/USER.tmp memory/MEMORY.tmp history/history.db history/history.db-journal && { rmdir memory history 2>/dev/null || true; }'

const moving = new Map<string, Promise<void>>()

/** Call before using a person's memory. Never fails: it's tried again the next time. */
export function adoptLegacy(config: BotConfig, person: Person): Promise<void> {
	const key = `${person.teamId}-${person.userId}`
	const running = moving.get(key)
	if (running) return running
	const move = (async () => {
		const state = await legacyState(person)
		if (state === "done") return
		const container = await ensureContainer(
			config,
			person.teamId,
			person.userId,
		)
		if (state !== "imported") {
			const legacy =
				(await Bun.$`docker exec ${container} python3 -I -c ${READ}`
					.quiet()
					.json()) as Legacy
			if (legacy.user || legacy.notes || legacy.turns.length)
				// Everything as it was, in case any of it has to be put back.
				await writeJsonPrivate(
					`${paths.dataDir}/memory/${key}.legacy.json`,
					legacy,
				)
			await importLegacy(person, legacy)
		}
		await Bun.$`docker exec ${container} sh -c ${REMOVE}`.quiet()
		await legacyDone(person)
	})()
		.catch(error =>
			console.warn(
				`[memory] ${key}: couldn't move the old files:`,
				error,
			),
		)
		.finally(() => moving.delete(key))
	moving.set(key, move)
	return move
}
