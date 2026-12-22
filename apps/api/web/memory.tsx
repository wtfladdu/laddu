/** What's remembered about the person, for them to check, correct and forget. */
import {
	BrainIcon,
	PencilIcon,
	PlusIcon,
	Trash2Icon,
	UserRoundIcon,
} from "lucide-react"
import { useState } from "react"
import { toast } from "sonner"
import { ask, attempt, useData } from "./lib"
import {
	Confirm,
	Empty,
	FieldText,
	IconButton,
	LoadFailed,
	Modal,
	More,
	NoMatch,
	Page,
	Search,
	SkeletonRows,
} from "./parts"
import { Segmented } from "./segmented"
import { Button } from "./ui/button"
import { DropdownMenuItem } from "./ui/dropdown-menu"

type Store = "user" | "notes"
type Open =
	| { is: "forget"; entry: string }
	| { is: "edit"; was: string | null }
	| { is: "clear" }

function Edit({
	store,
	was,
	onClose,
	onDone,
}: {
	store: Store
	was: string | null
	onClose: () => void
	onDone: () => Promise<void>
}) {
	const [entry, setEntry] = useState(was ?? "")
	return (
		<Modal
			title={was ? "Edit memory" : "Add a memory"}
			about="It’s used from your next conversation."
			action={was ? "Save" : "Add"}
			ready={!!entry.trim() && entry !== was}
			submit={async () => {
				await ask("/api/memory/save", {
					store,
					entry,
					...(was ? { was } : {}),
				})
				await onDone()
			}}
			onClose={onClose}
		>
			<FieldText
				label={store === "user" ? "About you" : "Note"}
				rows={4}
				placeholder={
					store === "user"
						? "I prefer short answers with the result first."
						: "Reports go out on Fridays."
				}
				value={entry}
				onChange={event => setEntry(event.target.value)}
			/>
		</Modal>
	)
}

export function Memory({ bot }: { bot: string }) {
	const { data, error, load } =
		useData<Record<Store, string[]>>("/api/memory")
	const [store, setStore] = useState<Store>("user")
	const [query, setQuery] = useState("")
	const [open, setOpen] = useState<Open | null>(null)
	const done = { onClose: () => setOpen(null), onDone: load }
	const total = (data?.user.length ?? 0) + (data?.notes.length ?? 0)
	const entries = data?.[store] ?? []
	const shown = entries.filter(entry =>
		entry.toLowerCase().includes(query.trim().toLowerCase()),
	)
	const forget = async (entry: string) => {
		const from = store
		await ask("/api/memory/forget", { store: from, was: entry })
		await load()
		toast("Forgotten", {
			action: {
				label: "Undo",
				onClick: () =>
					void attempt("Couldn’t bring it back", async () => {
						await ask("/api/memory/save", { store: from, entry })
						await load()
					}),
			},
		})
	}
	const add = (
		<Button size="sm" onClick={() => setOpen({ is: "edit", was: null })}>
			<PlusIcon /> Add memory
		</Button>
	)
	return (
		<Page
			title="Memory"
			action={
				<div className="flex items-center gap-1">
					{add}
					{!!total && (
						<More label="Memory">
							<DropdownMenuItem
								variant="destructive"
								onClick={() => setOpen({ is: "clear" })}
							>
								<Trash2Icon /> Forget everything…
							</DropdownMenuItem>
						</More>
					)}
				</div>
			}
		>
			{error && <LoadFailed retry={load}>{error}</LoadFailed>}
			{!data && !error && <SkeletonRows />}
			{data && (
				<div className="grid min-w-0 gap-4">
					<div className="flex flex-wrap items-center gap-3">
						<Segmented
							label="Which memories"
							value={store}
							onChange={next => {
								setStore(next)
								setQuery("")
							}}
							stretch
							options={[
								{
									value: "user",
									label: "About you",
									count: data.user.length,
								},
								{
									value: "notes",
									label: `${bot}’s notes`,
									count: data.notes.length,
								},
							]}
						/>
						{!!entries.length && (
							<Search
								label="Search memories"
								value={query}
								onChange={setQuery}
							/>
						)}
					</div>
					{shown.length ? (
						<ul className="bg-card divide-y overflow-hidden rounded-xl border">
							{shown.map(entry => (
								<li
									key={entry}
									className="flex items-start gap-3 py-2.5 pr-3 pl-4 sm:pl-5"
								>
									<p className="min-w-0 flex-1 py-1.5 break-words">
										{entry}
									</p>
									<div className="flex shrink-0">
										<IconButton
											label="Edit"
											onClick={() =>
												setOpen({
													is: "edit",
													was: entry,
												})
											}
										>
											<PencilIcon />
										</IconButton>
										<IconButton
											label="Forget"
											className="text-destructive/80 hover:bg-destructive/15 hover:text-destructive"
											onClick={() =>
												setOpen({ is: "forget", entry })
											}
										>
											<Trash2Icon />
										</IconButton>
									</div>
								</li>
							))}
						</ul>
					) : entries.length ? (
						<NoMatch
							what="memories"
							query={query}
							clear={() => setQuery("")}
						/>
					) : store === "user" ? (
						<Empty
							icon={<UserRoundIcon />}
							title="Nothing about you yet"
							action={add}
						>
							{bot} remembers who you are and how you like things
							done as you work together. You can also tell it
							here.
						</Empty>
					) : (
						<Empty
							icon={<BrainIcon />}
							title="No notes yet"
							action={add}
						>
							{bot} keeps notes here about your work, such as
							where files live and when things are due.
						</Empty>
					)}
				</div>
			)}
			{open?.is === "edit" && (
				<Edit store={store} was={open.was} {...done} />
			)}
			{open?.is === "forget" && (
				<Confirm
					title="Forget this?"
					action="Forget"
					onClose={done.onClose}
					run={() => forget(open.entry)}
				>
					<span className="line-clamp-6 break-words">
						“{open.entry}”
					</span>
				</Confirm>
			)}
			{open?.is === "clear" && (
				<Confirm
					title="Forget everything?"
					action="Forget everything"
					onClose={done.onClose}
					run={async () => {
						await ask("/api/memory/clear", {})
						await load()
					}}
				>
					All {total} memories are deleted, about you and {bot}’s
					notes. This can’t be undone.
				</Confirm>
			)}
		</Page>
	)
}
