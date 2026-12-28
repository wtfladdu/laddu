/** The pages their agent published for them: open one, copy its link, or take it down. */
import { ArrowUpRightIcon, PanelsTopLeftIcon, Trash2Icon } from "lucide-react"
import { useState } from "react"
import { ask, count, useData } from "./lib"
import {
	Confirm,
	CopyButton,
	Empty,
	IconButton,
	LoadFailed,
	NoMatch,
	Page,
	Search,
	SkeletonRows,
} from "./parts"

type Artifact = {
	id: string
	title: string
	url: string
	files: number
	size: number
	updatedAt: number
	expiresAt: number | null
}

const day = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" })
const sizeOf = (bytes: number) =>
	bytes < 1024 * 1024
		? `${Math.max(1, Math.round(bytes / 1024))} KB`
		: `${(bytes / 1024 / 1024).toFixed(1)} MB`

export function Artifacts({ bot }: { bot: string }) {
	const { data, error, load, show } = useData<Artifact[]>("/api/artifacts")
	const [query, setQuery] = useState("")
	const [removing, setRemoving] = useState<Artifact | null>(null)
	const shown = (data ?? []).filter(({ title }) =>
		title.toLowerCase().includes(query.trim().toLowerCase()),
	)
	return (
		<Page title="Artifacts">
			{error && <LoadFailed retry={load}>{error}</LoadFailed>}
			{!data && !error && <SkeletonRows />}
			{data && !data.length && (
				<Empty icon={<PanelsTopLeftIcon />} title="Nothing published">
					Ask {bot} to publish a report, dashboard or chart as a page.
					You get a link to share, and the page is listed here.
				</Empty>
			)}
			{!!data?.length && (
				<div className="grid min-w-0 gap-4">
					<Search
						label="Search artifacts"
						value={query}
						onChange={setQuery}
					/>
					<p className="text-muted-foreground text-pretty">
						Anyone with a page’s link can open it, without signing
						in.
					</p>
					{shown.length ? (
						<ul className="bg-card divide-y overflow-hidden rounded-xl border">
							{shown.map(artifact => (
								<li
									key={artifact.id}
									className="flex items-center gap-1 py-3 pr-3 pl-4 sm:pl-5"
								>
									<div className="mr-2 min-w-0 flex-1">
										<a
											href={artifact.url}
											target="_blank"
											rel="noreferrer"
											className="group inline-flex max-w-full items-center gap-1 font-medium hover:underline"
										>
											<span className="truncate">
												{artifact.title}
											</span>
											<ArrowUpRightIcon
												aria-hidden
												className="text-muted-foreground size-3.5 shrink-0"
											/>
										</a>
										<p className="text-muted-foreground text-[13px]">
											Published{" "}
											{day.format(artifact.updatedAt)} ·{" "}
											{artifact.expiresAt
												? `Expires ${day.format(artifact.expiresAt)}`
												: "Doesn’t expire"}{" "}
											·{" "}
											{artifact.files > 1 &&
												`${count(artifact.files, "file")}, `}
											{sizeOf(artifact.size)}
										</p>
									</div>
									<CopyButton
										label="Copy link"
										read={async () => artifact.url}
									/>
									<IconButton
										label="Delete"
										className="text-muted-foreground hover:bg-destructive/15 hover:text-destructive"
										onClick={() => setRemoving(artifact)}
									>
										<Trash2Icon />
									</IconButton>
								</li>
							))}
						</ul>
					) : (
						<NoMatch
							what="artifacts"
							query={query}
							clear={() => setQuery("")}
						/>
					)}
				</div>
			)}
			{removing && (
				<Confirm
					title={`Delete “${removing.title}”?`}
					action="Delete"
					onClose={() => setRemoving(null)}
					run={async () => {
						await ask("/api/artifacts/remove", { id: removing.id })
						show(now => now.filter(({ id }) => id !== removing.id))
						void load()
					}}
				>
					Its link stops working for everyone. This can’t be undone.
				</Confirm>
			)}
		</Page>
	)
}
