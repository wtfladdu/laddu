/**
 * Keeps key values out of what a reply shows in Slack: the answer and the steps' commands. Commands
 * use keys by name, so a value shouldn't be there, but one can be printed by accident. It's a last
 * check on exact values, not a boundary: the person's agent can read their keys.
 */
import { runTool } from "../agent/tools"
import { personDir } from "../agent/shared"
import type { BotConfig } from "../config"
import type { Step } from "../agent/steps"
import type { Reply } from "./reply"

type Person = { teamId: string; userId: string }
type Mask = (text: string) => string

/** Shorter values are ordinary words and numbers as often as keys. */
const MIN_CHARS = 8

/** Replaces each value with its key's name. Longest first, as one value can contain another. */
export function maskOf(keys: { name: string; value: string }[]): Mask {
	const known = keys
		.map(({ name, value }) => ({ name, value: value.trim() }))
		.filter(({ value }) => value.length >= MIN_CHARS)
		.sort((a, b) => b.value.length - a.value.length)
	return text => {
		for (const { name, value } of known)
			if (text.includes(value))
				text = text.replaceAll(value, () => `[${name} hidden]`)
		return text
	}
}

async function sharedKeys(person: Person) {
	const dir = `${personDir(person.teamId, person.userId)}/keys`
	const keys: { name: string; value: string }[] = []
	for (const path of await Array.fromAsync(
		new Bun.Glob("**/*").scan({ cwd: dir }),
	).catch(() => [] as string[]))
		keys.push({
			name: path.split("/").at(-1)!,
			value: await Bun.file(`${dir}/${path}`).text(),
		})
	return keys
}

/** Their own keys and those shared with them, as they are now. Never logged. */
export async function keyMask(
	config: BotConfig,
	person: Person,
): Promise<Mask> {
	const [own, shared] = await Promise.all([
		runTool(config, person, ["connections", "key", "values"])
			.then(text => JSON.parse(text) as { name: string; value: string }[])
			.catch(() => {
				console.warn(
					`[keys] couldn't read ${person.userId}'s keys, so replies can't hide them this turn`,
				)
				return []
			}),
		sharedKeys(person).catch(() => []),
	])
	return maskOf([...own, ...shared])
}

/** The reply, with key values hidden. Steps wait for the keys to be read, so none slips through. */
export function maskReply(reply: Reply, loading: Promise<Mask>): Reply {
	let mask: Mask | undefined
	let waiting: Step[] = []
	const hide = (step: Step, using: Mask): Step => ({
		...step,
		title: using(step.title),
		...(step.details ? { details: using(step.details) } : {}),
	})
	const ready = loading.then(loaded => {
		mask = loaded
		for (const step of waiting) reply.step(hide(step, loaded))
		waiting = []
		return loaded
	})
	ready.catch(() => {})
	return {
		...reply,
		step(step) {
			if (mask) reply.step(hide(step, mask))
			else waiting.push(step)
		},
		async finish(text, footer) {
			await reply.finish((await ready)(text), footer)
		},
		async fail(message) {
			await reply.fail((await ready)(message))
		},
		async cancel() {
			await ready
			await reply.cancel()
		},
		async discard() {
			await ready
			await reply.discard()
		},
	}
}
