/** What's remembered about the person, for them to check, correct and forget. */
import { PlusIcon, Trash2Icon } from "lucide-react"
import { useRef, useState } from "react"
import { toast } from "sonner"
import { ask, attempt, useData } from "./lib"
import {
	Confirm,
	IconButton,
	LoadFailed,
	More,
	NoMatch,
	Page,
	Problem,
	Search,
	SkeletonRows,
} from "./parts"
import { Segmented } from "./segmented"
import { NothingIn } from "./tabs"
import { DropdownMenuItem } from "./ui/dropdown-menu"
import { caretAtEnd } from "./ui/input"

type Store = "user" | "notes"

/** One memory being written, in the list. Enter saves, Escape leaves it as it was. */
function Line({
	label,
	placeholder,
	was = "",
	save,
	onClose,
}: {
	label: string
	placeholder?: string
	was?: string
	/** Why it can't be saved, or nothing. */
	save: (entry: string) => Promise<string | undefined>
	onClose: () => void
}) {
	const [entry, setEntry] = useState(was)
	const [busy, setBusy] = useState(false)
	const [problem, setProblem] = useState("")
	const leaving = useRef(false)
	const submit = async () => {
		if (busy || leaving.current) return
		const next = entry.trim()
		if (!next || next === was) {
			leaving.current = true
			return onClose()
		}
		setBusy(true)
		const wrong = await save(next)
		setBusy(false)
		if (wrong) return setProblem(wrong)
		leaving.current = true
		onClose()
	}
	return (
		<div className="min-w-0 flex-1 py-1.5">
			<textarea
				ref={caretAtEnd}
				autoFocus
				aria-label={label}
				aria-invalid={!!problem}
				placeholder={placeholder}
				rows={1}
				readOnly={busy}
				className={`placeholder:text-muted-foreground block field-sizing-content w-full resize-none bg-transparent break-words outline-none focus-visible:shadow-none ${busy ? "opacity-60" : ""}`}
				value={entry}
				onChange={event => {
					setProblem("")
					setEntry(event.target.value)
				}}
				onBlur={() => void submit()}
				onKeyDown={event => {
					if (event.nativeEvent.isComposing) return
					if (event.key === "Escape") {
						leaving.current = true
						onClose()
					}
					if (event.key !== "Enter" || event.shiftKey) return
					event.preventDefault()
					void submit()
				}}
			/>
			<Problem>{problem}</Problem>
		</div>
	)
}

export function Memory({ bot }: { bot: string }) {
	const { data, error, load, show } =
		useData<Record<Store, string[]>>("/api/memory")
	const [store, setStore] = useState<Store>("user")
	const [query, setQuery] = useState("")
	const [clearing, setClearing] = useState(false)
	/** The one being written: its text now, or null for a new one. */
	const [editing, setEditing] = useState<string | null | undefined>()
	const save = async (entry: string, was?: string) => {
		try {
			await ask("/api/memory/save", { store, entry, was })
		} catch (problem) {
			return (problem as Error).message
		}
		show(now => ({
			...now,
			[store]:
				was === undefined
					? [...now[store], entry]
					: now[store].map(one => (one === was ? entry : one)),
		}))
		void load()
	}
	const total = (data?.user.length ?? 0) + (data?.notes.length ?? 0)
	const entries = data?.[store] ?? []
	const shown = entries.filter(entry =>
		entry.toLowerCase().includes(query.trim().toLowerCase()),
	)
	const forget = async (entry: string) => {
		const from = store
		// Gone at once; if that fails, what's true comes back with the reason.
		show(now => ({
			...now,
			[from]: now[from].filter(one => one !== entry),
		}))
		const gone = await attempt("Couldn’t forget it", () =>
			ask("/api/memory/forget", { store: from, was: entry }),
		)
		await load()
		if (!gone) return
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
	return (
		<Page
			title="Memory"
			action={
				total ? (
					<More label="Memory">
						<DropdownMenuItem
							variant="destructive"
							onClick={() => setClearing(true)}
						>
							<Trash2Icon /> Forget everything…
						</DropdownMenuItem>
					</More>
				) : undefined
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
								setEditing(undefined)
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
					<ul className="bg-card divide-y overflow-hidden rounded-xl border">
						<li className="flex items-start gap-3 py-1 pr-3 pl-4 sm:pl-5">
							<PlusIcon
								aria-hidden
								className="text-muted-foreground mt-2 size-4 shrink-0"
							/>
							{editing === null ? (
								<Line
									label="New memory"
									placeholder={
										store === "user"
											? "I prefer short answers with the result first."
											: "Reports go out on Fridays."
									}
									save={entry => save(entry)}
									onClose={() => setEditing(undefined)}
								/>
							) : (
								<button
									type="button"
									onClick={() => setEditing(null)}
									className="text-muted-foreground hover:text-foreground flex-1 cursor-text py-1.5 text-left transition-colors"
								>
									Add something to remember
								</button>
							)}
						</li>
						{shown.map(entry => (
							<li
								key={entry}
								className="group hover:bg-foreground/[0.03] focus-within:bg-foreground/[0.03] flex items-start gap-3 py-1 pr-3 pl-4 transition-colors sm:pl-5"
							>
								{editing === entry ? (
									<Line
										label="Memory"
										was={entry}
										save={next => save(next, entry)}
										onClose={() => setEditing(undefined)}
									/>
								) : (
									<button
										type="button"
										title="Edit"
										onClick={() => setEditing(entry)}
										className="min-w-0 flex-1 cursor-text py-1.5 text-left break-words"
									>
										{entry}
									</button>
								)}
								<IconButton
									label="Forget"
									className="text-muted-foreground hover:bg-destructive/15 hover:text-destructive opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100"
									onMouseDown={event =>
										event.preventDefault()
									}
									onClick={() => {
										setEditing(undefined)
										void forget(entry)
									}}
								>
									<Trash2Icon />
								</IconButton>
							</li>
						))}
					</ul>
					{!shown.length &&
						(entries.length ? (
							<NoMatch
								what="memories"
								query={query}
								clear={() => setQuery("")}
							/>
						) : (
							<NothingIn>
								{store === "user"
									? `${bot} remembers who you are and how you like things done as you work together. You can also tell it here.`
									: `${bot} keeps notes here about your work, such as where files live and when things are due.`}
							</NothingIn>
						))}
				</div>
			)}
			{clearing && (
				<Confirm
					title="Forget everything?"
					action="Forget everything"
					onClose={() => setClearing(false)}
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
