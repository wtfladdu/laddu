/** Keys, like a shared vault: see, copy, replace and share them. Values load only when asked for. */
import {
	EyeIcon,
	EyeOffIcon,
	GlobeIcon,
	HashIcon,
	KeyRoundIcon,
	Loader2Icon,
	PencilIcon,
	PlusIcon,
	Trash2Icon,
	UserPlusIcon,
	UsersIcon,
	XIcon,
} from "lucide-react"
import { type ReactNode, useEffect, useRef, useState } from "react"
import { toast } from "sonner"
import { ask, attempt, useData, useTask } from "./lib"
import {
	Busy,
	Confirm,
	CopyButton,
	Empty,
	Face,
	Hint,
	IconButton,
	LoadFailed,
	More,
	NoMatch,
	Page,
	Problem,
	Search,
	Section,
	SkeletonRows,
	Swap,
	Tag,
} from "./parts"
import { LogoButton, LogoSite, usePicture } from "./logo"
import { service, ServiceLogo } from "./services"
import { Share, type Target } from "./share"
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
import { DropdownMenuItem, DropdownMenuSeparator } from "./ui/dropdown-menu"
import { Input } from "./ui/input"
import { Label } from "./ui/label"

type Own = {
	site: string
	picture?: string
	name: string
	note: string
	shares: { id: string; to: string }[]
	to: Target[]
	except: { id: string; name: string }[]
}
type Shared = {
	id: string
	name: string
	note: string
	from: string
	picture?: string
	where: string
	removed: boolean
	own: boolean
}
type Open =
	| { is: "add" }
	| { is: "edit"; key: Own }
	| { is: "share"; key: Own }
	| { is: "remove"; key: Own }
	| { is: "drop"; key: Shared }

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
		<div className="bg-background flex h-9 w-full items-center rounded-lg border pr-0.5 pl-3 sm:w-60">
			<code
				className={`no-scrollbar min-w-0 flex-1 overflow-x-auto font-mono text-[13px] whitespace-nowrap ${shown ? "select-all" : "select-none"}`}
			>
				{shown ? (
					value
				) : (
					<>
						<span aria-hidden className="masked">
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
		</div>
	)
}

/** This many of each at a glance; the rest are a count. */
const PLACES_SHOWN = 2
const FACES_SHOWN = 3

/** Who has it: people as their pictures, places as tags, and how many more. */
function SharedWith({ to, except }: Pick<Own, "to" | "except">) {
	const people = to.filter(one => one.is === "person")
	const places = to.filter(one => one.is !== "person")
	const named = (one: Target) =>
		one.is === "channel" ? `#${one.name}` : one.name
	const list = new Intl.ListFormat("en")
	const hidden = [
		...places.slice(PLACES_SHOWN),
		...people.slice(FACES_SHOWN),
	].map(named)
	const without = except.length
		? `Except ${list.format(except.map(({ name }) => name))}`
		: ""
	return (
		<span className="flex min-w-0 flex-wrap items-center gap-1.5">
			<span className="sr-only">
				Shared with {list.format(to.map(named))}. {without}
			</span>
			<span aria-hidden className="contents">
				{places.slice(0, PLACES_SHOWN).map(one => (
					<Tag
						key={one.id}
						icon={
							one.is === "channel" ? (
								<HashIcon />
							) : one.is === "group" ? (
								<UsersIcon />
							) : (
								<GlobeIcon />
							)
						}
					>
						{one.name}
					</Tag>
				))}
				{!!people.length && (
					<span className="flex gap-1">
						{people.slice(0, FACES_SHOWN).map(one => (
							<Face key={one.id} name={one.name} />
						))}
					</span>
				)}
				{!!hidden.length && (
					<Hint text={list.format(hidden)}>
						<Tag>+{hidden.length}</Tag>
					</Hint>
				)}
				{without && (
					<Hint text={without}>
						<Tag>{except.length} left out</Tag>
					</Hint>
				)}
			</span>
		</span>
	)
}

function Row({
	name,
	site,
	picture,
	note,
	details,
	children,
}: {
	name: string
	site?: string
	picture?: string
	note: string
	details?: ReactNode
	children: ReactNode
}) {
	return (
		<li className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3.5 gap-y-3 p-4 sm:grid-cols-[auto_minmax(0,1fr)_auto]">
			<ServiceLogo name={name} site={site} picture={picture} />
			<div className="min-w-0">
				<div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
					<h3 className="truncate font-medium" title={name}>
						{service(name)}
					</h3>
					{details}
				</div>
				{note && (
					<p
						className="text-muted-foreground line-clamp-2 text-[13px] leading-[18px] break-words"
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

/** Adds a key, or changes everything about one they have. */
function Save({
	was,
	onClose,
	onDone,
}: {
	was?: Own
	onClose: () => void
	onDone: (saved: Pick<Own, "name" | "note" | "site">) => void
}) {
	const task = useTask()
	const [open, setOpen] = useState(true)
	const [name, setName] = useState(was?.name ?? "")
	const [value, setValue] = useState("")
	/** The key as it is, once they've asked to see it. */
	const [current, setCurrent] = useState<string | null>(null)
	const [reading, setReading] = useState(false)
	const [note, setNote] = useState(was?.note ?? "")
	const [site, setSite] = useState(was?.site ?? "")
	const picture = usePicture(was?.picture)
	const [seen, setSeen] = useState(false)
	const [missing, setMissing] = useState<{ name?: string; value?: string }>(
		{},
	)
	const fresh = !!value.trim() && value !== current
	const look = async () => {
		if (reading) return
		if (was && !seen && !value && current === null) {
			setReading(true)
			const ok = await attempt("Couldn’t show the key", async () => {
				const found = await read({ name: was.name })
				setCurrent(found)
				setValue(typed => typed || found)
			})
			setReading(false)
			if (!ok) return
		}
		setSeen(!seen)
	}
	const submit = () => {
		const next: typeof missing = {}
		if (!/^[A-Z][A-Z0-9_]*$/.test(name))
			next.name = name
				? "Start with a letter, then letters, digits and _."
				: "Give it a name."
		if (!value.trim() && (!was || current !== null))
			next.value = "Paste the key."
		setMissing(next)
		if (next.name || next.value)
			return document
				.getElementById(next.name ? "key-name" : "key-value")
				?.focus()
		void task.run(async () => {
			await ask("/api/keys/save", {
				name,
				note,
				site,
				...(was ? { was: was.name } : {}),
				...(fresh ? { value } : {}),
				...(await picture.read()),
			})
			onDone({ name, note: note.trim(), site: site.trim() })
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
						{was ? `Edit ${service(was.name)}` : "Add a key"}
					</DialogTitle>
					{!!was?.shares.length && (
						<DialogDescription>
							If you change the key, everyone you share it with
							gets the new one.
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
					<div className="grid gap-2">
						<Label htmlFor="key-name">Name</Label>
						<div className="flex items-center gap-2">
							<LogoButton
								picture={picture}
								name={name}
								site={site}
							>
								<KeyRoundIcon aria-hidden />
							</LogoButton>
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
									setMissing({ ...missing, name: undefined })
									setName(
										event.target.value
											.toUpperCase()
											.replace(/[\s-]+/g, "_"),
									)
								}}
							/>
						</div>
						<Problem id="key-name-problem">{missing.name}</Problem>
					</div>
					<div className="grid gap-2">
						<Label htmlFor="key-value">Key</Label>
						<div className="relative">
							<Input
								id="key-value"
								type={seen ? "text" : "password"}
								autoComplete="new-password"
								spellCheck={false}
								placeholder={
									was && current === null
										? "••••••••••••"
										: undefined
								}
								className={`pr-10 font-mono ${seen ? "" : "masked"}`}
								value={value}
								aria-invalid={!!missing.value}
								aria-describedby={
									missing.value
										? "key-value-problem"
										: undefined
								}
								onChange={event => {
									setMissing({ ...missing, value: undefined })
									setValue(event.target.value)
								}}
							/>
							<span className="absolute top-0.5 right-0.5">
								<IconButton
									label={
										seen ? "Hide the key" : "Show the key"
									}
									aria-pressed={seen}
									onClick={look}
								>
									{reading ? (
										<Loader2Icon className="animate-spin" />
									) : (
										<Swap
											on={seen}
											a={<EyeIcon />}
											b={<EyeOffIcon />}
										/>
									)}
								</IconButton>
							</span>
						</div>
						<Problem id="key-value-problem">
							{missing.value}
						</Problem>
					</div>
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
					<LogoSite
						picture={picture}
						site={site}
						onChange={setSite}
					/>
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
						{was ? "Save" : "Add key"}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	)
}

export function Keys() {
	const { data, error, load, show } = useData<{
		own: Own[]
		shared: Shared[]
	}>("/api/keys")
	const [open, setOpen] = useState<Open | null>(null)
	const [query, setQuery] = useState("")
	const close = () => setOpen(null)
	/** On the page at once; if the bot refuses, what's true comes back with the reason. */
	const change = async (
		what: string,
		to: Parameters<typeof show>[0],
		run: () => Promise<unknown>,
	) => {
		show(to)
		await attempt(what, run)
		await load()
	}
	const choose = (key: Shared, add: boolean) =>
		change(
			`Couldn’t ${add ? "add" : "remove"} ${service(key.name)}`,
			now => ({
				...now,
				shared: now.shared.map(one =>
					one.id === key.id ? { ...one, removed: !add } : one,
				),
			}),
			() => ask("/api/keys/choose", { id: key.id, add }),
		)
	const saved = (was?: Own) => (key: Pick<Own, "name" | "note" | "site">) => {
		show(now => ({
			...now,
			own: [
				...now.own.filter(one => one.name !== was?.name),
				{ shares: [], to: [], except: [], ...was, ...key },
			].sort((a, b) => (a.name < b.name ? -1 : 1)),
		}))
		void load()
	}
	const matches = (key: { name: string; note: string }) =>
		`${key.name} ${service(key.name)} ${key.note}`
			.toLowerCase()
			.includes(query.trim().toLowerCase())
	const total = (data?.own.length ?? 0) + (data?.shared.length ?? 0)
	const searchable = total >= SEARCH_FROM
	const own = data?.own.filter(matches) ?? []
	const shared =
		data?.shared.filter(key => !key.removed && matches(key)) ?? []
	const removed =
		data?.shared.filter(key => key.removed && matches(key)) ?? []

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
				<Search label="Search keys" value={query} onChange={setQuery} />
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
						const label = service(key.name)
						return (
							<Row
								key={key.name}
								name={key.name}
								site={key.site}
								picture={key.picture}
								note={key.note}
								details={
									!!key.to.length && (
										<SharedWith
											to={key.to}
											except={key.except}
										/>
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
											setOpen({ is: "edit", key })
										}
									>
										<PencilIcon /> Edit…
									</DropdownMenuItem>
									<DropdownMenuSeparator />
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
						const label = service(key.name)
						return (
							<Row
								key={key.id}
								name={key.name}
								picture={key.picture}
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
										variant="destructive"
										onClick={() =>
											setOpen({ is: "drop", key })
										}
									>
										<XIcon /> Remove…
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
								onClick={() => choose(key, true)}
							>
								<PlusIcon /> Add back
							</Button>
						</Row>
					))}
				</Section>
			)}
			{!!total && !own.length && !shared.length && !removed.length && (
				<NoMatch what="keys" query={query} clear={() => setQuery("")} />
			)}

			{open?.is === "add" && <Save onClose={close} onDone={saved()} />}
			{open?.is === "edit" && (
				<Save was={open.key} onClose={close} onDone={saved(open.key)} />
			)}
			{open?.is === "share" && (
				<Share
					kind="key"
					name={open.key.name}
					title={service(open.key.name)}
					about="They can see, copy and use it. If you change it, they get the new one."
					note={open.key.note}
					now={open.key}
					onClose={close}
					onDone={load}
				/>
			)}
			{open?.is === "remove" && (
				<Confirm
					title={`Remove ${service(open.key.name)}?`}
					action="Remove"
					onClose={close}
					run={async () => {
						const { name } = open.key
						void change(
							`Couldn’t remove ${service(name)}`,
							now => ({
								...now,
								own: now.own.filter(one => one.name !== name),
							}),
							() => ask("/api/keys/remove", { name }),
						)
					}}
				>
					{open.key.shares.length
						? `${open.key.name} is deleted for you and everyone you share it with. They may have copied it, so replace it at the service too.`
						: `${open.key.name} is deleted. This can’t be undone.`}
				</Confirm>
			)}
			{open?.is === "drop" && (
				<Confirm
					title={`Remove ${service(open.key.name)}?`}
					action="Remove"
					onClose={close}
					run={async () => void choose(open.key, false)}
				>
					It can’t be used for you any more. You can add it back while{" "}
					{open.key.from} shares it.
				</Confirm>
			)}
		</Page>
	)
}
