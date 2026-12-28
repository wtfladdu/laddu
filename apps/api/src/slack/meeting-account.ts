import { accountsFor, serverOf } from "../plugins/registry"
import type { TurnUser } from "../agent/turn"
export const available = () =>
	!!serverOf("microsoft-365")?.hooks.accounts?.graph
const meeting = (person: TurnUser) =>
	accountsFor(person).find(
		a => a.id === "graph" && a.plugin === "microsoft-365",
	)
export async function account(person: TurnUser) {
	const a = meeting(person)
	return a && (await a.status({ person, settings: a.settings })).connected
}
export async function connect(
	client: import("@slack/bolt").App["client"],
	person: TurnUser,
	where: { channel: string; threadTs: string } | null,
) {
	const a = meeting(person)
	if (!a?.connect) throw new Error("Meeting account unavailable")
	await a.connect({ client, person, where, settings: a.settings })
}
