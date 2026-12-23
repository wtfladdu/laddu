/** What's theirs, what others shared with them, and what they share: the same on every page. */
import type { ReactNode } from "react"
import { Search } from "./parts"
import { Segmented } from "./segmented"

export type Tab = "own" | "with" | "by"

/** Always there, even at zero, so people know sharing exists and where it would be. */
export function Tabs({
	what,
	tab,
	onTab,
	counts,
	query,
	onQuery,
}: {
	/** "keys", for the search. */
	what: string
	tab: Tab
	onTab: (tab: Tab) => void
	counts: Record<Tab, number>
	query: string
	onQuery: (query: string) => void
}) {
	return (
		<div className="flex flex-wrap items-center gap-3">
			<Segmented
				label={`Which ${what}`}
				value={tab}
				onChange={onTab}
				stretch
				options={[
					{ value: "own", label: "Yours", count: counts.own },
					{
						value: "with",
						label: "Shared with you",
						count: counts.with,
					},
					{ value: "by", label: "Shared by you", count: counts.by },
				]}
			/>
			<Search label={`Search ${what}`} value={query} onChange={onQuery} />
		</div>
	)
}

/** A tab with nothing in it. */
export const NothingIn = ({ children }: { children: ReactNode }) => (
	<p className="text-muted-foreground rounded-xl border border-dashed px-6 py-12 text-center text-pretty">
		{children}
	</p>
)
