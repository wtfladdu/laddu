/** Keys, like a shared vault: see, copy, change and share them. Values load only when asked for. */
import {
	EyeIcon,
	EyeOffIcon,
	KeyRoundIcon,
	Loader2Icon,
	PencilIcon,
	PlusIcon,
	Trash2Icon,
	XIcon,
} from "lucide-react"
import { type ReactNode, useEffect, useRef, useState } from "react"
import { toast } from "sonner"
import {
	Loses,
	Reaches,
	type Shared as Has,
	useAudience,
	useReach,
} from "./audience"
import { ask, attempt, useData } from "./lib"
import { LogoButton, usePicture } from "./logo"
import {
	Confirm,
	CopyButton,
	Empty,
	FieldText,
	IconButton,
	LoadFailed,
	Modal,
	More,
	NoMatch,
	Page,
	Problem,
	Section,
	SkeletonRows,
	Swap,
} from "./parts"
import { service, ServiceLogo } from "./services"
import { NothingIn, type Tab, Tabs } from "./tabs"
import { Button } from "./ui/button"
import { DropdownMenuItem, DropdownMenuSeparator } from "./ui/dropdown-menu"
import { Input } from "./ui/input"
import { Label } from "./ui/label"

type Own = {
	site: string
	picture?: string
	name: string
	note: string
} & Has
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
	| { is: "remove"; key: Own }
	| { is: "drop"; key: Shared }
type Reach = { done: boolean; ids: string[]; people: string[]; lost: string[] }

/** Shown keys hide themselves, in case someone walks up to the screen. */
const SHOWN_MS = 30_000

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

function Row({
	name,
	site,
	picture,
	about,
	children,
}: {
	name: string
	site?: string
	picture?: string
	about: string
	children: ReactNode
}) {
	return (
		<li className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3.5 gap-y-3 p-4 sm:grid-cols-[auto_minmax(0,1fr)_auto]">
			<ServiceLogo name={name} site={site} picture={picture} />
			<div className="min-w-0">
				<h3 className="truncate font-medium" title={name}>
					{service(name)}
				</h3>
				{about && (
					<p
						className="text-muted-foreground line-clamp-2 text-[13px] leading-[18px] break-words"
						title={about}
					>
						{about}
					</p>
				)}
			</div>
			<div className="col-span-2 flex min-w-0 items-center gap-1 sm:col-span-1">
				{children}
			</div>
		</li>
	)
}

/** Everything about one key: its logo, name, value, what it's for, and who has it. */
function Edit({
	was,
	onClose,
	onDone,
}: {
	was?: Own
	onClose: () => void
	/** Its new name, and whether anyone has it now. */
	onDone: (shared: boolean) => Promise<void>
}) {
	const [name, setName] = useState(was?.name ?? "")
	const [value, setValue] = useState("")
	/** The key as it is, once they've asked to see it. */
	const [current, setCurrent] = useState<string | null>(null)
	const [reading, setReading] = useState(false)
	const [seen, setSeen] = useState(false)
	const [note, setNote] = useState(was?.note ?? "")
	const picture = usePicture({ picture: was?.picture, site: was?.site })
	const [missing, setMissing] = useState<{
		name?: string
		value?: string
		note?: string
	}>({})
	/** What it's saved as: a new key whose sharing didn't work out is there already. */
	const saved = useRef(was?.name)
	const audience = useAudience(was)
	const { to, except } = audience
	const had = !!was?.to.length
	const share = (agreed?: string[]) =>
		ask<Reach>("/api/keys/share", {
			// A new one reaches the same people whatever it's called.
			name: agreed ? name : (saved.current ?? "NEW_KEY"),
			to,
			except,
			note,
			agreed,
		})
	const reach = useReach(audience, !!to.length || had, () => share())
	const { found } = reach
	const look = async () => {
		if (reading) return
		if (was && !seen && !value && current === null) {
			setReading(true)
			const ok = await attempt("Couldn’t show the key", async () => {
				const key = await read({ name: was.name })
				setCurrent(key)
				setValue(typed => typed || key)
			})
			setReading(false)
			if (!ok) return
		}
		setSeen(!seen)
	}
	const dirty =
		!was ||
		name !== was.name ||
		note.trim() !== was.note.trim() ||
		(!!value.trim() && value !== current) ||
		picture.changed ||
		audience.changed
	const submit = async () => {
		const next: typeof missing = {}
		if (!/^[A-Z][A-Z0-9_]*$/.test(name))
			next.name = name
				? "Start with a letter, then letters, digits and _."
				: "Give it a name."
		if (!value.trim() && (!saved.current || current !== null))
			next.value = "Paste the key."
		if (to.length && !note.trim())
			next.note = "Say what it’s for, so they know when to use it."
		setMissing(next)
		const [first] = Object.keys(next)
		if (first) {
			document.getElementById(`key-${first}`)?.focus()
			return false
		}
		await ask("/api/keys/save", {
			name,
			note,
			...(saved.current ? { was: saved.current } : {}),
			...(value.trim() && value !== current ? { value } : {}),
			...(await picture.read()),
		})
		saved.current = name
		const sharing =
			audience.changed || (had && note.trim() !== was?.note.trim())
		if (sharing) {
			// They agreed to the people on screen, nobody else.
			const answer = await share(found!.ids)
			if (!answer.done) {
				reach.differs(answer)
				return false
			}
		}
		await onDone(!!to.length)
	}
	return (
		<Modal
			title={was ? `Edit ${service(was.name)}` : "Add a key"}
			action={was ? "Save" : "Add key"}
			ready={dirty && !reach.checking && !reach.problem}
			submit={submit}
			onClose={onClose}
			onEscape={audience.escape}
		>
			<div className="grid gap-2">
				<Label htmlFor="key-name">Name</Label>
				<div className="flex items-center gap-2">
					<LogoButton picture={picture} name={name}>
						<KeyRoundIcon aria-hidden />
					</LogoButton>
					<Input
						id="key-name"
						autoFocus
						maxLength={64}
						spellCheck={false}
						autoComplete="off"
						autoCapitalize="characters"
						placeholder="GITHUB_TOKEN"
						className="h-10 font-mono"
						value={name}
						aria-invalid={!!missing.name}
						aria-describedby={
							missing.name ? "key-name-problem" : undefined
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
				<Problem id="key-name-problem">
					{missing.name || picture.problem}
				</Problem>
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
							was && current === null ? "••••••••••••" : undefined
						}
						className={`pr-10 font-mono ${seen ? "" : "masked"}`}
						value={value}
						aria-invalid={!!missing.value}
						aria-describedby={
							missing.value ? "key-value-problem" : undefined
						}
						onChange={event => {
							setMissing({ ...missing, value: undefined })
							setValue(event.target.value)
						}}
					/>
					<span className="absolute top-0.5 right-0.5">
						<IconButton
							label={seen ? "Hide the key" : "Show the key"}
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
				<Problem id="key-value-problem">{missing.value}</Problem>
			</div>
			<div className="grid gap-2">
				<FieldText
					id="key-note"
					label="What it’s for"
					hint={to.length ? undefined : "optional"}
					rows={2}
					maxLength={200}
					className="min-h-16!"
					placeholder="Reading and creating issues"
					value={note}
					aria-invalid={!!missing.note}
					onChange={event => {
						setMissing({ ...missing, note: undefined })
						setNote(event.target.value.replace(/\n/g, " "))
					}}
				/>
				<Problem>{missing.note}</Problem>
			</div>
			{audience.field("Share with", had ? undefined : "optional")}
			{(!!to.length || had) && (
				<Reaches
					reach={reach}
					nobody={to.length ? "Nobody yet" : "Only you"}
					later={
						to.length
							? "People who join later will get it."
							: undefined
					}
				>
					{!!found?.lost.length && (
						<Loses names={found.lost}>
							will lose it, but may have copied it. Change it at
							the service too.
						</Loses>
					)}
				</Reaches>
			)}
			<Problem>{audience.error}</Problem>
		</Modal>
	)
}

export function Keys() {
	const { data, error, load, show } = useData<{
		own: Own[]
		shared: Shared[]
	}>("/api/keys")
	const [open, setOpen] = useState<Open | null>(null)
	const [tab, setTab] = useState<Tab>("own")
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
	const matches = (key: { name: string; note: string }) =>
		`${key.name} ${service(key.name)} ${key.note}`
			.toLowerCase()
			.includes(query.trim().toLowerCase())
	const own = data?.own ?? []
	const shared = data?.shared ?? []
	const total = own.length + shared.length
	const mine = own.filter(key => !!key.to.length === (tab === "by"))
	const shown =
		tab === "with"
			? shared.filter(key => !key.removed && matches(key))
			: mine.filter(matches)
	const removed = shared.filter(
		key => tab === "with" && key.removed && matches(key),
	)
	const add = (
		<Button size="sm" onClick={() => setOpen({ is: "add" })}>
			<PlusIcon /> Add key
		</Button>
	)
	return (
		<Page title="Keys" action={total ? add : undefined}>
			{error && <LoadFailed retry={load}>{error}</LoadFailed>}
			{!data && !error && <SkeletonRows />}
			{data && !total && (
				<Empty icon={<KeyRoundIcon />} title="No keys yet" action={add}>
					Add a key for a service you use. It’s used by name, so the
					key itself stays out of your chats.
				</Empty>
			)}
			{!!total && (
				<div className="grid min-w-0 gap-4">
					<Tabs
						what="keys"
						tab={tab}
						onTab={setTab}
						counts={{
							own: own.filter(key => !key.to.length).length,
							with: shared.filter(key => !key.removed).length,
							by: own.filter(key => key.to.length).length,
						}}
						query={query}
						onQuery={setQuery}
					/>
					{!!shown.length && (
						<ul className="bg-card divide-y overflow-hidden rounded-xl border">
							{tab === "with"
								? (shown as Shared[]).map(key => {
										const label = service(key.name)
										return (
											<Row
												key={key.id}
												name={key.name}
												picture={key.picture}
												about={[
													`From ${key.from}${key.where ? ` in ${key.where}` : ""}`,
													key.own &&
														(key.where
															? `used in ${key.where} only`
															: "yours is used instead"),
													key.note,
												]
													.filter(Boolean)
													.join(" · ")}
											>
												<Value
													which={{ id: key.id }}
													label={label}
												/>
												<More label={label}>
													<DropdownMenuItem
														variant="destructive"
														onClick={() =>
															setOpen({
																is: "drop",
																key,
															})
														}
													>
														<XIcon /> Remove…
													</DropdownMenuItem>
												</More>
											</Row>
										)
									})
								: (shown as Own[]).map(key => {
										const label = service(key.name)
										return (
											<Row
												key={key.name}
												name={key.name}
												site={key.site}
												picture={key.picture}
												about={key.note}
											>
												<Value
													which={{ name: key.name }}
													label={label}
												/>
												<More label={label}>
													<DropdownMenuItem
														onClick={() =>
															setOpen({
																is: "edit",
																key,
															})
														}
													>
														<PencilIcon /> Edit…
													</DropdownMenuItem>
													<DropdownMenuSeparator />
													<DropdownMenuItem
														variant="destructive"
														onClick={() =>
															setOpen({
																is: "remove",
																key,
															})
														}
													>
														<Trash2Icon /> Remove…
													</DropdownMenuItem>
												</More>
											</Row>
										)
									})}
						</ul>
					)}
					{!!removed.length && (
						<Section title="Removed" count={removed.length}>
							{removed.map(key => (
								<Row
									key={key.id}
									name={key.name}
									picture={key.picture}
									about={`From ${key.from}`}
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
					{!shown.length &&
						!removed.length &&
						(query.trim() ? (
							<NoMatch
								what="keys"
								query={query}
								clear={() => setQuery("")}
							/>
						) : (
							<NothingIn>
								{tab === "own"
									? "Every key you have is shared."
									: tab === "with"
										? "Nobody has shared a key with you yet."
										: "You haven’t shared a key yet. Edit one to choose who gets it."}
							</NothingIn>
						))}
				</div>
			)}

			{(open?.is === "add" || open?.is === "edit") && (
				<Edit
					was={open.is === "edit" ? open.key : undefined}
					onClose={() => {
						close()
						// A new key can be there even if they gave up on sharing it.
						void load()
					}}
					onDone={async isShared => {
						await load()
						setTab(isShared ? "by" : "own")
					}}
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
					{open.key.to.length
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
