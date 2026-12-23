/** Who a key or skill is shared with, as the web app's dialogs show and change it. */
import { placesOf, type SharedItem, type ShareKind } from "../shares"
import { changeShares, targetOf } from "../slack/shares"
import { type Deps, namesOf, strings } from "./api"
import type { Person } from "./sessions"

/** Everyone it's shared with, over all its shares, for the dialog to start from. */
export const audienceOf = (
	items: SharedItem[],
	nameOf: (id: string) => string,
) => ({
	to: [
		...new Map(
			items
				.flatMap(item => placesOf(item.scope))
				.map(place => [
					targetOf(place),
					{
						id: targetOf(place),
						is: place.type,
						name:
							place.type === "everyone"
								? "Everyone"
								: place.type === "person"
									? nameOf(place.userId)
									: place.name,
					},
				]),
		).values(),
	],
	except: [
		...new Set(
			items.flatMap(({ scope }) =>
				scope.type === "audience" ? scope.except : [],
			),
		),
	].map(id => ({ id, name: nameOf(id) })),
})

/** Who has it from now on. Without `agreed`, only who that would be. */
export async function changeAudience(
	deps: Deps,
	person: Person,
	kind: ShareKind,
	name: string,
	input: Record<string, unknown>,
) {
	const [{ people, lost, ...found }, nameOf] = await Promise.all([
		changeShares(
			deps.client,
			deps.config,
			person,
			{
				kind,
				name,
				to: strings(input.to),
				except: strings(input.except),
				note: String(input.note ?? ""),
			},
			Array.isArray(input.agreed) ? strings(input.agreed) : undefined,
		),
		namesOf(deps, person),
	])
	return {
		...found,
		ids: people,
		people: people.map(nameOf).sort(),
		lost: lost.map(nameOf).sort(),
	}
}
