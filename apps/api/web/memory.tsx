/** What's remembered about the person: Global, and each channel's own. Theirs to check and change. */
import { GlobeIcon, PlusIcon, Trash2Icon } from "lucide-react"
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
import { Button } from "./ui/button"
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "./ui/dropdown-menu"
import { caretAtEnd } from "./ui/input"

type Place = { id: string; name: string; entries: string[] }
type Memories = { global: string[]; channels: Place[] }

const GLOBAL = "global"
const DM = "dm"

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

const ROW_ACTION =
	"text-muted-foreground opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100"

/** One memory's entries, with a line to add another. */
function Entries({
	name,
	entries,
	placeholder,
	editing,
	onEdit,
	save,
	forget,
	share,
}: {
	/** What it's the memory of, for screen readers. */
	name: string
	entries: string[]
	placeholder: string
	/** The one being written: its text now, or null for a new one. */
	editing: string | null | undefined
	onEdit: (entry: string | null | undefined) => void
	save: (entry: string, was?: string) => Promise<string | undefined>
	forget: (entry: string) => void
	/** Makes it Global; not there for what already is. */
	share?: (entry: string) => void
}) {
	return (
		<ul
			aria-label={name}
			className="bg-card divide-y overflow-hidden rounded-xl border"
		>
			<li className="flex items-start gap-3 py-1 pr-3 pl-4 sm:pl-5">
				<PlusIcon
					aria-hidden
					className="text-muted-foreground mt-2 size-4 shrink-0"
				/>
				{editing === null ? (
					<Line
						label={`New memory in ${name}`}
						placeholder={placeholder}
						save={entry => save(entry)}
						onClose={() => onEdit(undefined)}
					/>
				) : (
					<button
						type="button"
						aria-label={`Add to ${name}`}
						onClick={() => onEdit(null)}
						className="text-muted-foreground hover:text-foreground flex-1 cursor-text py-1.5 text-left transition-colors"
					>
						Add something to remember
					</button>
				)}
			</li>
			{entries.map(entry => (
				<li
					key={entry}
					className="group hover:bg-foreground/[0.03] focus-within:bg-foreground/[0.03] flex items-start gap-1 py-1 pr-3 pl-4 transition-colors sm:pl-5"
				>
					{editing === entry ? (
						<Line
							label="Memory"
							was={entry}
							save={next => save(next, entry)}
							onClose={() => onEdit(undefined)}
						/>
					) : (
						<button
							type="button"
							title="Edit"
							onClick={() => onEdit(entry)}
							className="mr-2 min-w-0 flex-1 cursor-text py-1.5 text-left break-words"
						>
							{entry}
						</button>
					)}
					{share && (
						<IconButton
							label="Make global"
							className={ROW_ACTION}
							onMouseDown={event => event.preventDefault()}
							onClick={() => {
								onEdit(undefined)
								share(entry)
							}}
						>
							<GlobeIcon />
						</IconButton>
					)}
					<IconButton
						label="Forget"
						className={`${ROW_ACTION} hover:bg-destructive/15 hover:text-destructive`}
						onMouseDown={event => event.preventDefault()}
						onClick={() => {
							onEdit(undefined)
							forget(entry)
						}}
					>
						<Trash2Icon />
					</IconButton>
				</li>
			))}
		</ul>
	)
}

/** The same memories with one place's entries changed. */
const changed = (
	now: Memories,
	scope: string,
	change: (entries: string[]) => string[],
): Memories =>
	scope === GLOBAL
		? { ...now, global: change(now.global) }
		: {
				...now,
				channels: now.channels.map(place =>
					place.id === scope
						? { ...place, entries: change(place.entries) }
						: place,
				),
			}

export function Memory({ bot }: { bot: string }) {
	const { data, error, load, show } = useData<Memories>("/api/memory")
	const [tab, setTab] = useState<"global" | "channels">("global")
	const [query, setQuery] = useState("")
	const [clearing, setClearing] = useState(false)
	const [sharing, setSharing] = useState<{ scope: string; entry: string }>()
	const [editing, setEditing] = useState<{
		scope: string
		entry: string | null
	}>()
	const save = async (scope: string, entry: string, was?: string) => {
		try {
			await ask("/api/memory/save", { scope, entry, was })
		} catch (problem) {
			return (problem as Error).message
		}
		show(now =>
			changed(now, scope, entries =>
				was === undefined
					? [...entries.filter(one => one !== entry), entry]
					: entries.map(one => (one === was ? entry : one)),
			),
		)
		void load()
	}
	const forget = async (scope: string, entry: string) => {
		// Gone at once; if that fails, what's true comes back with the reason.
		show(now =>
			changed(now, scope, entries =>
				entries.filter(one => one !== entry),
			),
		)
		const gone = await attempt("Couldn’t forget it", () =>
			ask("/api/memory/forget", { scope, was: entry }),
		)
		await load()
		if (!gone) return
		toast("Forgotten", {
			action: {
				label: "Undo",
				onClick: () =>
					void attempt("Couldn’t bring it back", async () => {
						await ask("/api/memory/save", { scope, entry })
						await load()
					}),
			},
		})
	}
	const nameOf = (place: Place) =>
		place.id === DM ? `Your DM with ${bot}` : place.name
	const found = (entries: string[]) =>
		entries.filter(entry =>
			entry.toLowerCase().includes(query.trim().toLowerCase()),
		)
	const editingIn = (scope: string) =>
		editing?.scope === scope ? editing.entry : undefined
	const list = (scope: string, name: string, entries: string[]) => (
		<Entries
			name={name}
			entries={found(entries)}
			placeholder={
				scope === GLOBAL
					? "I prefer short answers with the result first."
					: "Reports go out on Fridays."
			}
			editing={editingIn(scope)}
			onEdit={entry =>
				setEditing(entry === undefined ? undefined : { scope, entry })
			}
			save={(entry, was) => save(scope, entry, was)}
			forget={entry => void forget(scope, entry)}
			share={
				scope === GLOBAL
					? undefined
					: entry => setSharing({ scope, entry })
			}
		/>
	)

	const channels = data?.channels ?? []
	const inChannels = channels.reduce(
		(sum, place) => sum + place.entries.length,
		0,
	)
	const total = (data?.global.length ?? 0) + inChannels
	const searching = !!query.trim()
	const listed = channels.filter(place =>
		searching
			? found(place.entries).length
			: place.entries.length ||
				place.id === DM ||
				editing?.scope === place.id,
	)
	const others = channels.filter(place => !listed.includes(place))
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
							value={tab}
							onChange={next => {
								setTab(next)
								setEditing(undefined)
								setQuery("")
							}}
							stretch
							options={[
								{
									value: "global",
									label: "Global",
									count: data.global.length,
								},
								{
									value: "channels",
									label: "Channels",
									count: inChannels,
								},
							]}
						/>
						{!!(tab === "global"
							? data.global.length
							: inChannels) && (
							<Search
								label="Search memories"
								value={query}
								onChange={setQuery}
							/>
						)}
					</div>
					<p className="text-muted-foreground text-pretty">
						{tab === "global"
							? "Used in every conversation."
							: "Each stays in its own channel or DM."}
					</p>
					{tab === "global" ? (
						<>
							{list(GLOBAL, "Global", data.global)}
							{!data.global.length && (
								<NothingIn>
									{bot} remembers who you are and how you like
									things done as you work together. You can
									also tell it here.
								</NothingIn>
							)}
							{searching && !found(data.global).length && (
								<NoMatch
									what="memories"
									query={query}
									clear={() => setQuery("")}
								/>
							)}
						</>
					) : (
						<>
							{listed.map(place => (
								<section
									key={place.id}
									className="grid min-w-0 gap-2"
								>
									<h2 className="truncate font-medium">
										{nameOf(place)}
									</h2>
									{list(
										place.id,
										nameOf(place),
										place.entries,
									)}
								</section>
							))}
							{searching && !listed.length && (
								<NoMatch
									what="memories"
									query={query}
									clear={() => setQuery("")}
								/>
							)}
							{!searching && !!others.length && (
								<DropdownMenu>
									<DropdownMenuTrigger
										render={
											<Button
												variant="outline"
												className="justify-self-start"
											/>
										}
									>
										<PlusIcon /> Another channel
									</DropdownMenuTrigger>
									<DropdownMenuContent
										align="start"
										className="max-h-72"
									>
										{others.map(place => (
											<DropdownMenuItem
												key={place.id}
												onClick={() =>
													setEditing({
														scope: place.id,
														entry: null,
													})
												}
											>
												{nameOf(place)}
											</DropdownMenuItem>
										))}
									</DropdownMenuContent>
								</DropdownMenu>
							)}
						</>
					)}
				</div>
			)}
			{sharing && (
				<Confirm
					title="Make it global?"
					action="Make global"
					calm
					onClose={() => setSharing(undefined)}
					run={async () => {
						await ask("/api/memory/global", {
							scope: sharing.scope,
							was: sharing.entry,
						})
						await load()
					}}
				>
					{bot} will use “{sharing.entry}” in every conversation,
					public channels included.
				</Confirm>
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
					All {total} memories are deleted, global and in every
					channel. This can’t be undone.
				</Confirm>
			)}
		</Page>
	)
}
