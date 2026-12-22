/** Keys, like a shared vault: see, copy, replace and share them. Values load only when asked for. */
import {
	EyeIcon,
	EyeOffIcon,
	KeyRoundIcon,
	Loader2Icon,
	MoreHorizontalIcon,
	PencilIcon,
	PlusIcon,
	RefreshCwIcon,
	SearchIcon,
	Trash2Icon,
	UserPlusIcon,
	UsersIcon,
	XIcon,
} from "lucide-react"
import { type ReactNode, useEffect, useRef, useState } from "react"
import { toast } from "sonner"
import { ask, useData, useTask } from "./lib"
import {
	Busy,
	Confirm,
	CopyButton,
	Empty,
	IconButton,
	LoadFailed,
	Page,
	Problem,
	Section,
	SkeletonRows,
	Swap,
} from "./parts"
import { service, ServiceTile } from "./services"
import { Share } from "./share"
import { Button } from "./ui/button"
import {
	Dialog,
	DialogClose,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "./ui/dialog"
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "./ui/dropdown-menu"
import { Input } from "./ui/input"
import { Label } from "./ui/label"

type Own = { name: string; note: string; shares: { id: string; to: string }[] }
type Shared = {
	id: string
	name: string
	note: string
	from: string
	where: string
	removed: boolean
	own: boolean
}
type Open =
	| { is: "add" }
	| { is: "replace"; key: Own }
	| { is: "describe"; key: Own }
	| { is: "share"; key: Own }
	| { is: "remove"; key: Own }
	| { is: "stop"; key: Own; share: Own["shares"][number] }

/** Shown keys hide themselves, in case someone walks up to the screen. */
const SHOWN_MS = 30_000
/** Few enough to see at a glance need no search. */
const SEARCH_FROM = 6

const read = async (which: { name: string } | { id: string }) =>
	(await ask<{ value: string }>("/api/keys/reveal", which)).value

/** The key itself: hidden until they ask, then for half a minute. Copying never shows it. */
function Value({
	which,
	label,
}: {
	which: { name: string } | { id: string }
	label: string
}) {
	const [value, setValue] = useState<string | null>(null)
	const [busy, setBusy] = useState(false)
	const timer = useRef(0)
	useEffect(() => () => clearTimeout(timer.current), [])
	const toggle = async () => {
		clearTimeout(timer.current)
		if (value !== null) return setValue(null)
		if (busy) return
		setBusy(true)
		try {
			setValue(await read(which))
			timer.current = window.setTimeout(() => setValue(null), SHOWN_MS)
		} catch (problem) {
			toast.error(`Couldn’t show ${label}`, {
				description: (problem as Error).message,
			})
		} finally {
			setBusy(false)
		}
	}
	const shown = value !== null
	return (
		<div className="bg-background relative flex h-9 w-full items-center overflow-hidden rounded-lg border pr-0.5 pl-3 sm:w-60">
			<code
				className={`no-scrollbar min-w-0 flex-1 overflow-x-auto font-mono text-[13px] whitespace-nowrap ${shown ? "select-all" : "text-muted-foreground select-none"}`}
			>
				{shown ? (
					value
				) : (
					<>
						<span aria-hidden className="tracking-[0.15em]">
							••••••••••••
						</span>
						<span className="sr-only">Hidden</span>
					</>
				)}
			</code>
			<IconButton
				label={shown ? `Hide ${label}` : `Show ${label}`}
				aria-pressed={shown}
				onClick={toggle}
			>
				{busy ? (
					<Loader2Icon className="animate-spin" />
				) : (
					<Swap on={shown} a={<EyeIcon />} b={<EyeOffIcon />} />
				)}
			</IconButton>
			<CopyButton
				label={`Copy ${label}`}
				read={async () => value ?? (await read(which))}
			/>
			{shown && (
				<span
					aria-hidden
					className="hides bg-foreground/60 absolute inset-x-0 bottom-0 h-px"
					style={{ "--for": `${SHOWN_MS}ms` } as React.CSSProperties}
				/>
			)}
		</div>
	)
}

function Row({
	name,
	note,
	details,
	children,
}: {
	name: string
	note: string
	details?: ReactNode
	children: ReactNode
}) {
	return (
		<li className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-4 gap-y-3 px-4 py-3.5 sm:grid-cols-[auto_minmax(0,1fr)_auto] sm:px-5">
			<ServiceTile name={name} />
			<div className="min-w-0">
				<div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
					<h3 className="truncate font-medium">
						{service(name).name}
					</h3>
					<span className="text-muted-foreground truncate font-mono text-xs">
						{name}
					</span>
					{details}
				</div>
				{note && (
					<p
						className="text-muted-foreground line-clamp-2 text-[13px] leading-[18px]"
						title={note}
					>
						{note}
					</p>
				)}
			</div>
			<div className="col-span-2 flex min-w-0 items-center gap-1 sm:col-span-1">
				{children}
			</div>
		</li>
	)
}

const Tag = ({ icon, children }: { icon: ReactNode; children: ReactNode }) => (
	<span className="bg-secondary text-muted-foreground inline-flex h-5 max-w-full items-center gap-1 rounded-full px-2 text-xs [&_svg]:size-3">
		{icon}
		<span className="truncate">{children}</span>
	</span>
)

function More({ label, children }: { label: string; children: ReactNode }) {
	return (
		<DropdownMenu>
			<DropdownMenuTrigger
				render={
					<Button
						variant="ghost"
						size="icon-sm"
						aria-label={`More for ${label}`}
						className="text-muted-foreground"
					/>
				}
			>
				<MoreHorizontalIcon />
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end" className="w-56">
				{children}
			</DropdownMenuContent>
		</DropdownMenu>
	)
}

type Done = { onClose: () => void; onDone: () => Promise<void> }

function Save({
	is,
	replace,
	onClose,
	onDone,
}: { is: "add" | "replace" | "describe"; replace?: Own } & Done) {
	const task = useTask()
	const [open, setOpen] = useState(true)
	const [name, setName] = useState(replace?.name ?? "")
	const [value, setValue] = useState("")
	const [note, setNote] = useState(replace?.note ?? "")
	const [seen, setSeen] = useState(false)
	const [missing, setMissing] = useState<{ name?: string; value?: string }>(
		{},
	)
	const called = service(replace?.name ?? name).name
	const submit = () => {
		const next: typeof missing = {}
		if (is === "add" && !/^[A-Z][A-Z0-9_]*$/.test(name))
			next.name = name
				? "Start with a letter, then letters, digits and _."
				: "Give it a name."
		if (is !== "describe" && !value.trim()) next.value = "Paste the key."
		setMissing(next)
		if (next.name || next.value)
			return document
				.getElementById(next.name ? "key-name" : "key-value")
				?.focus()
		void task.run(async () => {
			await (is === "describe"
				? ask("/api/keys/describe", { name, note })
				: ask("/api/keys/save", {
						name,
						note,
						value,
						replace: !!replace,
					}))
			await onDone()
			setOpen(false)
		})
	}
	return (
		<Dialog
			open={open}
			onOpenChange={next => !task.busy && setOpen(next)}
			onOpenChangeComplete={next => !next && onClose()}
		>
			<DialogContent className="sm:max-w-md">
				<DialogHeader>
					<DialogTitle>
						{is === "add"
							? "Add a key"
							: is === "replace"
								? `Replace ${called}`
								: `Edit ${called}`}
					</DialogTitle>
					{is === "replace" && !!replace?.shares.length && (
						<DialogDescription>
							Everyone you share it with gets the new one.
						</DialogDescription>
					)}
				</DialogHeader>
				<form
					id="key"
					noValidate
					autoComplete="off"
					className="grid gap-4"
					onSubmit={event => {
						event.preventDefault()
						submit()
					}}
				>
					{is === "add" && (
						<div className="grid gap-2">
							<Label htmlFor="key-name">Name</Label>
							<div className="flex items-center gap-2">
								{name && <ServiceTile name={name} />}
								<Input
									id="key-name"
									maxLength={64}
									spellCheck={false}
									autoCapitalize="characters"
									placeholder="GITHUB_TOKEN"
									className="h-10 font-mono"
									value={name}
									aria-invalid={!!missing.name}
									aria-describedby={
										missing.name
											? "key-name-problem"
											: undefined
									}
									onChange={event => {
										setMissing({
											...missing,
											name: undefined,
										})
										setName(
											event.target.value
												.toUpperCase()
												.replace(/[\s-]+/g, "_"),
										)
									}}
								/>
							</div>
							<Problem id="key-name-problem">
								{missing.name}
							</Problem>
						</div>
					)}
					{is !== "describe" && (
						<div className="grid gap-2">
							<Label htmlFor="key-value">
								{is === "replace" ? "New key" : "Key"}
							</Label>
							<div className="relative">
								<Input
									id="key-value"
									type={seen ? "text" : "password"}
									autoComplete="new-password"
									spellCheck={false}
									className="pr-10 font-mono"
									value={value}
									aria-invalid={!!missing.value}
									aria-describedby={
										missing.value
											? "key-value-problem"
											: undefined
									}
									onChange={event => {
										setMissing({
											...missing,
											value: undefined,
										})
										setValue(event.target.value)
									}}
								/>
								<span className="absolute top-0.5 right-0.5">
									<IconButton
										label={
											seen
												? "Hide what you typed"
												: "Show what you typed"
										}
										aria-pressed={seen}
										onClick={() => setSeen(!seen)}
									>
										<Swap
											on={seen}
											a={<EyeIcon />}
											b={<EyeOffIcon />}
										/>
									</IconButton>
								</span>
							</div>
							<Problem id="key-value-problem">
								{missing.value}
							</Problem>
						</div>
					)}
					<div className="grid gap-2">
						<Label htmlFor="key-note">
							What it’s for
							<span className="text-muted-foreground font-normal">
								optional
							</span>
						</Label>
						<Input
							id="key-note"
							maxLength={200}
							placeholder="Reading and creating issues"
							value={note}
							onChange={event => setNote(event.target.value)}
						/>
					</div>
					<Problem>{task.error}</Problem>
				</form>
				<DialogFooter>
					<DialogClose
						render={
							<Button variant="outline" disabled={task.busy} />
						}
					>
						Cancel
					</DialogClose>
					<Button type="submit" form="key" disabled={task.busy}>
						<Busy on={task.busy} />
						{is === "add"
							? "Add key"
							: is === "replace"
								? "Replace"
								: "Save"}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	)
}

export function Keys() {
	const { data, error, load } = useData<{ own: Own[]; shared: Shared[] }>(
		"/api/keys",
	)
	const [open, setOpen] = useState<Open | null>(null)
	const [query, setQuery] = useState("")
	const search = useRef<HTMLInputElement>(null)
	const task = useTask()
	const done = { onClose: () => setOpen(null), onDone: load }
	const choose = (key: Shared, add: boolean) =>
		task.run(async () => {
			try {
				await ask("/api/keys/choose", { id: key.id, add })
				await load()
			} catch (problem) {
				toast.error(
					`Couldn’t ${add ? "add" : "remove"} ${service(key.name).name}`,
					{
						description: (problem as Error).message,
					},
				)
			}
		})
	const matches = (key: { name: string; note: string }) =>
		`${key.name} ${service(key.name).name} ${key.note}`
			.toLowerCase()
			.includes(query.trim().toLowerCase())
	const total = (data?.own.length ?? 0) + (data?.shared.length ?? 0)
	const searchable = total >= SEARCH_FROM
	const own = data?.own.filter(matches) ?? []
	const shared =
		data?.shared.filter(key => !key.removed && matches(key)) ?? []
	const removed =
		data?.shared.filter(key => key.removed && matches(key)) ?? []

	useEffect(() => {
		if (!searchable) return
		const slash = (event: KeyboardEvent) => {
			if (
				event.key !== "/" ||
				event.metaKey ||
				event.ctrlKey ||
				(event.target as HTMLElement).closest?.(
					"input, textarea, [role=dialog], [role=alertdialog]",
				)
			)
				return
			event.preventDefault()
			search.current?.focus()
		}
		addEventListener("keydown", slash)
		return () => removeEventListener("keydown", slash)
	}, [searchable])

	const add = (
		<Button size="sm" onClick={() => setOpen({ is: "add" })}>
			<PlusIcon /> Add key
		</Button>
	)
	return (
		<Page title="Keys" action={total ? add : undefined}>
			{error && <LoadFailed retry={load}>{error}</LoadFailed>}
			{!data && !error && <SkeletonRows />}
			{searchable && (
				<div className="relative">
					<SearchIcon
						aria-hidden
						className="text-muted-foreground pointer-events-none absolute top-2.5 left-3 size-4"
					/>
					<Input
						ref={search}
						aria-label="Search keys"
						placeholder="Search keys"
						className="pr-9 pl-9"
						value={query}
						onChange={event => setQuery(event.target.value)}
						onKeyDown={event =>
							event.key === "Escape" && setQuery("")
						}
					/>
					{!query && (
						<kbd className="text-muted-foreground pointer-events-none absolute top-2 right-2.5 hidden rounded border px-1.5 font-mono text-xs sm:block">
							/
						</kbd>
					)}
				</div>
			)}
			{data && !total && (
				<Empty icon={<KeyRoundIcon />} title="No keys yet" action={add}>
					Add a key for a service you use. It’s used by name, so the
					key itself stays out of your chats.
				</Empty>
			)}
			{!!own.length && (
				<Section title="Yours" count={own.length}>
					{own.map(key => {
						const label = service(key.name).name
						return (
							<Row
								key={key.name}
								name={key.name}
								note={key.note}
								details={
									!!key.shares.length && (
										<Tag icon={<UsersIcon />}>
											{key.shares
												.map(share => share.to)
												.join(", ")}
										</Tag>
									)
								}
							>
								<Value
									which={{ name: key.name }}
									label={label}
								/>
								<More label={label}>
									<DropdownMenuItem
										onClick={() =>
											setOpen({ is: "share", key })
										}
									>
										<UserPlusIcon /> Share…
									</DropdownMenuItem>
									<DropdownMenuItem
										onClick={() =>
											setOpen({ is: "describe", key })
										}
									>
										<PencilIcon /> Edit what it’s for…
									</DropdownMenuItem>
									<DropdownMenuItem
										onClick={() =>
											setOpen({ is: "replace", key })
										}
									>
										<RefreshCwIcon /> Replace…
									</DropdownMenuItem>
									<DropdownMenuSeparator />
									{key.shares.map(share => (
										<DropdownMenuItem
											key={share.id}
											onClick={() =>
												setOpen({
													is: "stop",
													key,
													share,
												})
											}
										>
											<XIcon />
											<span className="truncate">
												Stop sharing with {share.to}…
											</span>
										</DropdownMenuItem>
									))}
									<DropdownMenuItem
										variant="destructive"
										onClick={() =>
											setOpen({ is: "remove", key })
										}
									>
										<Trash2Icon /> Remove…
									</DropdownMenuItem>
								</More>
							</Row>
						)
					})}
				</Section>
			)}
			{!!shared.length && (
				<Section title="Shared with you" count={shared.length}>
					{shared.map(key => {
						const label = service(key.name).name
						return (
							<Row
								key={key.id}
								name={key.name}
								note={key.note}
								details={
									<>
										<Tag icon={<UsersIcon />}>
											{key.from}
											{key.where && ` in ${key.where}`}
										</Tag>
										{key.own && (
											<Tag icon={<KeyRoundIcon />}>
												{key.where
													? `Used in ${key.where} only`
													: "Yours is used instead"}
											</Tag>
										)}
									</>
								}
							>
								<Value which={{ id: key.id }} label={label} />
								<More label={label}>
									<DropdownMenuItem
										disabled={task.busy}
										onClick={() => choose(key, false)}
									>
										<XIcon /> Remove from your keys
									</DropdownMenuItem>
								</More>
							</Row>
						)
					})}
				</Section>
			)}
			{!!removed.length && (
				<Section title="Removed" count={removed.length}>
					{removed.map(key => (
						<Row
							key={key.id}
							name={key.name}
							note={`From ${key.from}`}
						>
							<Button
								variant="outline"
								size="sm"
								disabled={task.busy}
								onClick={() => choose(key, true)}
							>
								<PlusIcon /> Add back
							</Button>
						</Row>
					))}
				</Section>
			)}
			{!!total && !own.length && !shared.length && !removed.length && (
				<p
					role="status"
					className="text-muted-foreground py-10 text-center"
				>
					No keys match “{query}”.
				</p>
			)}

			{open?.is === "add" && <Save is="add" {...done} />}
			{(open?.is === "replace" || open?.is === "describe") && (
				<Save is={open.is} replace={open.key} {...done} />
			)}
			{open?.is === "share" && (
				<Share
					kind="key"
					name={open.key.name}
					title={service(open.key.name).name}
					about="They can see, copy and use it. If you replace it, they get the new one."
					note={open.key.note}
					{...done}
				/>
			)}
			{open?.is === "remove" && (
				<Confirm
					title={`Remove ${service(open.key.name).name}?`}
					action="Remove"
					onClose={done.onClose}
					run={async () => {
						for (const share of open.key.shares)
							await ask("/api/skills/stop", { id: share.id })
						await ask("/api/keys/remove", { name: open.key.name })
						await load()
					}}
				>
					{open.key.shares.length
						? `${open.key.name} is deleted for you and everyone you share it with. They may have copied it, so replace it at the service too.`
						: `${open.key.name} is deleted. This can’t be undone.`}
				</Confirm>
			)}
			{open?.is === "stop" && (
				<Confirm
					title={`Stop sharing ${service(open.key.name).name}?`}
					action="Stop sharing"
					onClose={done.onClose}
					run={async () => {
						await ask("/api/skills/stop", { id: open.share.id })
						await load()
					}}
				>
					It’s removed for {open.share.to}. They may have copied it,
					so replace it at the service too.
				</Confirm>
			)}
		</Page>
	)
}
