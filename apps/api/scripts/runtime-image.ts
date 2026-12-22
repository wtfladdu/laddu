/**
 * For CI, to publish what the bot looks for: `runtime-image.ts tag <desktop|light>` prints the tag,
 * and `runtime-image.ts context <dir>` fills a folder to build it from.
 */
import {
	type Flavor,
	runtimeTag,
	writeBuildContext,
} from "../src/agent/runtime-image"

const [command, argument] = Bun.argv.slice(2)
if (command === "tag" && (argument === "desktop" || argument === "light"))
	console.log(await runtimeTag(argument satisfies Flavor))
else if (command === "context" && argument) await writeBuildContext(argument)
else
	throw new Error(
		"Use: runtime-image.ts tag <desktop|light>, or runtime-image.ts context <dir>",
	)
