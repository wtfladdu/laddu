/** Automations and scheduled tasks: what they do, whose account they run on, and who can edit them. */
import {
	ArrowLeftIcon,
	CalendarClockIcon,
	CircleAlertIcon,
	EyeIcon,
	FileIcon,
	HashIcon,
	InboxIcon,
	LinkIcon,
	MessageSquareIcon,
	FileTextIcon,
	PencilIcon,
	SmileIcon,
	Trash2Icon,
	UserCheckIcon,
	UserMinusIcon,
	UserPlusIcon,
	UsersIcon,
	ZapIcon,
} from "lucide-react"
import { type ComponentType, useEffect, useState } from "react"
import { ask, attempt, go, useData, useTask } from "./lib"
import {
	Busy,
	Confirm,
	CopyButton,
	Empty,
	Initials,
	LoadFailed,
	Mark,
	Modal,
	More,
	NoMatch,
	Page,
	Panel,
	Problem,
	SkeletonRows,
	Tag,
	type Tone,
} from "./parts"
import { type Logo, LogoButton, LogoSite, OwnLogo, usePicture } from "./logo"
import { Choose } from "./picker"
import { MarkdownEditor } from "./markdown-editor"
import { NothingIn, type Tab, Tabs } from "./tabs"
import { Button } from "./ui/button"
import { DropdownMenuItem, DropdownMenuSeparator } from "./ui/dropdown-menu"
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "./ui/select"
import { Switch } from "./ui/switch"

type Item = {
	kind: "rule" | "job"
	id: string
	logo?: Logo
	name: string
	event: string | null
	when: string
	next: string | null
	proactive: "watch" | "inbox" | null
	text: string | null
	on: boolean
	channel: string
	shareable: boolean
	shared: boolean
	mine: boolean
	canEdit: boolean
	owner: string
	runner: string
	runsAsMe: boolean
	backup: boolean
	editors: string[]
	editorNames: string[]
	revision: string
	pending: { id: string; by: string; text: string; mine: boolean } | null
}
type Open = {
	is: "share" | "remove" | "review" | "takeover" | "unshare"
	item: Item
}
type Done = { item: Item; onClose: () => void; onDone: () => Promise<void> }

const of = ({ kind, id, revision }: Item) => ({ kind, id, revision })
const when = new Intl.DateTimeFormat(undefined, {
	weekday: "short",
	day: "numeric",
	month: "short",
	hour: "numeric",
	minute: "2-digit",
})
/** What sets it off, as an icon and colour: the same kind always looks the same. */
const KINDS: Record<string, [ComponentType, Tone]> = {
	message: [MessageSquareIcon, "blue"],
	reaction_added: [SmileIcon, "amber"],
	reaction_removed: [SmileIcon, "amber"],
	member_joined_channel: [UserPlusIcon, "green"],
	member_left_channel: [UserMinusIcon, "red"],
	team_join: [UserPlusIcon, "green"],
	file_shared: [FileIcon, "blue"],
	link_shared: [LinkIcon, "blue"],
	channel_created: [HashIcon, "green"],
	channel_rename: [HashIcon, "amber"],
	channel_archive: [HashIcon, "red"],
}

const markOf = (item: Item): [ComponentType, Tone] =>
	item.proactive === "watch"
		? [EyeIcon, "blue"]
		: item.proactive === "inbox"
			? [InboxIcon, "blue"]
			: item.kind === "job"
				? [CalendarClockIcon, "purple"]
				: (KINDS[item.event ?? ""] ?? [ZapIcon, "plain"])

type Proactive = {
	available: boolean
	on: boolean
	quiet: string
	used: number
	limit: number
	log: { at: string; name: string; what: string }[]
}
const QUIET = ["20:00-08:00", "22:00-07:00", "22:00-08:00", "23:00-07:00"]

/** Watches and the inbox check together: one switch, quiet hours, and what they did. */
function ProactiveControls({ bot }: { bot: string }) {
	const { data, load, show } = useData<Proactive>(
		"/api/automations/proactive",
	)
	const [log, setLog] = useState(false)
	if (!data?.available) return null
	const change = async (part: { on?: boolean; quiet?: string }) => {
		show(now => ({ ...now, ...part }))
		await attempt("Couldn’t change that", () =>
			ask("/api/automations/proactive", part),
		)
		await load()
	}
	const hours = [...new Set(["off", ...QUIET, data.quiet])].map(value => ({
		value,
		label: value === "off" ? "None" : value.replace("-", " to "),
	}))
	return (
		<section
			aria-label="Proactive work"
			className="bg-card grid gap-3 rounded-xl border p-4"
		>
			<div className="flex items-center gap-3">
				<div className="min-w-0 flex-1">
					<h2 className="font-medium">Watches and inbox check</h2>
					<p className="text-muted-foreground text-[13px]">
						{data.on
							? `${data.used} of ${data.limit} checks used today, on your plan`
							: `Paused. ${bot} starts nothing by itself here until you turn this on.`}
					</p>
				</div>
				<Switch
					aria-label="Watches and inbox check"
					checked={data.on}
					onCheckedChange={on => void change({ on })}
				/>
			</div>
			<div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t pt-3">
				<span className="text-[13px]">Quiet hours</span>
				<Select
					items={hours}
					value={data.quiet}
					onValueChange={quiet =>
						quiet && void change({ quiet: String(quiet) })
					}
				>
					<SelectTrigger size="sm" aria-label="Quiet hours">
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						{hours.map(({ value, label }) => (
							<SelectItem key={value} value={value}>
								{label}
							</SelectItem>
						))}
					</SelectContent>
				</Select>
				<Button
					variant="ghost"
					size="sm"
					className="ml-auto"
					onClick={() => setLog(true)}
				>
					What {bot} did
				</Button>
			</div>
			{log && (
				<Panel
					title={`What ${bot} did`}
					about="Watches and inbox checks, newest first."
					onClose={() => setLog(false)}
				>
					{data.log.length ? (
						<ul className="grid gap-4">
							{data.log.map((entry, index) => (
								<li key={index}>
									<p className="font-medium">{entry.name}</p>
									<p className="break-words">{entry.what}</p>
									<p className="text-muted-foreground text-[13px]">
										{when.format(new Date(entry.at))}
									</p>
								</li>
							))}
						</ul>
					) : (
						<p className="text-muted-foreground">Nothing yet.</p>
					)}
				</Panel>
			)}
		</section>
	)
}

type Draft = { name: string; text: string }
/** Unsaved changes by automation, so looking at another page doesn't lose them. */
const drafts = new Map<string, Draft>()

/** A page for one automation, like a skill's: its logo, name and what it does, changed in place. */
function Editor({
	item,
	bot,
	onDone,
	open,
}: {
	item: Item
	bot: string
	onDone: () => Promise<void>
	open: (open: Open) => void
}) {
	const task = useTask()
	const picture = usePicture(item.logo)
	const [site, setSite] = useState(item.logo?.site ?? "")
	const [savedSite, setSavedSite] = useState(item.logo?.site ?? "")
	const saved: Draft = { name: item.name, text: item.text ?? "" }
	const [draft, setDraft] = useState(() => drafts.get(item.id) ?? null)
	/** The version they started changing: saving is refused if there's a newer one. */
	const [from, setFrom] = useState(item.revision)
	const now = draft ?? saved
	const written =
		!!draft && (draft.name !== saved.name || draft.text !== saved.text)
	const siteChanged = site.trim() !== savedSite
	const dirty = written || picture.changed || siteChanged
	const ready = !!now.name.trim() && (item.text === null || !!now.text.trim())
	const change = (part: Partial<Draft>) => {
		if (!draft) setFrom(item.revision)
		const next = { ...now, ...part }
		setDraft(next)
		drafts.set(item.id, next)
	}
	const drop = () => {
		drafts.delete(item.id)
		setDraft(null)
		picture.undo()
	}
	useEffect(() => {
		if (!dirty) return
		const stay = (event: BeforeUnloadEvent) => event.preventDefault()
		addEventListener("beforeunload", stay)
		return () => removeEventListener("beforeunload", stay)
	}, [dirty])
	const save = () => {
		if (!dirty || !ready || !item.canEdit) return
		void task.run(async () => {
			if (written)
				await ask("/api/automations/update", {
					kind: item.kind,
					id: item.id,
					revision: from,
					...(now.name !== saved.name ? { name: now.name } : {}),
					...(now.text !== saved.text ? { text: now.text } : {}),
				})
			if (picture.changed || siteChanged) {
				const logo = await picture.read()
				await ask("/api/logos/save", {
					kind: "automation",
					id: item.id,
					...logo,
					site: site.trim(),
				})
				picture.saved()
				setSite(site.trim())
				setSavedSite(site.trim())
			}
			drafts.delete(item.id)
			await onDone()
			setDraft(null)
		})
	}
	const [Icon, tone] = markOf(item)
	return (
		<>
			<header className="bg-background/85 sticky top-0 z-30 border-b backdrop-blur">
				<div className="mx-auto flex h-14 max-w-4xl items-center gap-2 px-4 sm:px-6">
					<Button
						variant="ghost"
						size="sm"
						className="text-muted-foreground -ml-2"
						onClick={() => go("/automations")}
					>
						<ArrowLeftIcon /> Automations
					</Button>
					{item.canEdit && (
						<div className="ml-auto flex items-center gap-2">
							{dirty && (
								<>
									<Tag tone="amber">Unsaved</Tag>
									<Button
										variant="ghost"
										size="sm"
										disabled={task.busy}
										onClick={drop}
									>
										Undo
									</Button>
								</>
							)}
							{(item.shared || item.shareable) && (
								<Button
									variant="outline"
									size="sm"
									onClick={() => open({ is: "share", item })}
								>
									<UserPlusIcon /> Share
								</Button>
							)}
							<Button
								size="sm"
								disabled={!dirty || !ready || task.busy}
								onClick={save}
							>
								<Busy on={task.busy} /> Save
							</Button>
						</div>
					)}
				</div>
			</header>
			<main className="mx-auto grid max-w-4xl gap-5 px-4 py-6 sm:px-6">
				{task.error && (
					<div
						role="alert"
						className="flex items-center gap-2 rounded-lg bg-red-950 px-3 py-2 text-red-200 [&_svg]:size-4 [&_svg]:shrink-0"
					>
						<CircleAlertIcon aria-hidden /> {task.error}
					</div>
				)}
				{item.pending && (
					<div className="bg-card flex flex-wrap items-center gap-3 rounded-xl border px-4 py-3">
						<p className="min-w-0 flex-1 basis-60">
							{item.pending.mine
								? `${item.pending.by} wants to change what this does. It runs with your access.`
								: `A change from ${item.pending.by} is waiting for ${item.runner} to approve it. Until then it does what’s below.`}
						</p>
						{item.pending.mine && (
							<Button
								size="sm"
								onClick={() => open({ is: "review", item })}
							>
								Review change
							</Button>
						)}
					</div>
				)}
				<div className="grid gap-2">
					<div className="flex items-center gap-3.5">
						{item.canEdit ? (
							<LogoButton
								picture={picture}
								name={now.name}
								site={site}
								large
							>
								<Icon />
							</LogoButton>
						) : (
							<OwnLogo logo={item.logo}>
								<Mark tone={tone}>
									<Icon />
								</Mark>
							</OwnLogo>
						)}
						<input
							aria-label="Name"
							maxLength={100}
							readOnly={!item.canEdit}
							placeholder="Name this automation"
							className="placeholder:text-muted-foreground/60 w-full min-w-0 bg-transparent text-2xl font-semibold tracking-tight outline-none focus-visible:shadow-none"
							value={now.name}
							onChange={event =>
								change({ name: event.target.value })
							}
						/>
					</div>
					<Problem>{picture.problem}</Problem>
					{item.canEdit && (
						<LogoSite
							picture={picture}
							site={site}
							onChange={setSite}
						/>
					)}
					<p className="text-muted-foreground">
						{item.when}
						{item.shared &&
							` · runs as ${item.runsAsMe ? "you" : item.runner}`}
					</p>
					{item.canEdit && item.shared && !item.runsAsMe && (
						<p className="text-muted-foreground text-[13px]">
							It runs with {item.runner}’s access, so they approve
							changes to what it does.
						</p>
					)}
					{!item.canEdit && (
						<p className="text-muted-foreground text-[13px]">
							You can read this one. {item.owner} chooses who can
							edit it.
						</p>
					)}
				</div>
				{item.text === null ? (
					<p className="text-muted-foreground">
						It only adds a reaction. To change that, ask {bot} in
						Slack.
					</p>
				) : (
					<MarkdownEditor
						ariaLabel="What it does"
						placeholder="What should happen, step by step?"
						readOnly={!item.canEdit}
						value={now.text}
						onChange={text => change({ text })}
						onSave={save}
					/>
				)}
			</main>
		</>
	)
}

function Share({ item, onClose, onDone }: Done) {
	const { data, error } = useData<{ id: string; name: string }[]>(
		`/api/automations/people?id=${item.id}`,
	)
	const [editors, setEditors] = useState(item.editors)
	const [list, setList] = useState(false)
	return (
		<Modal
			title={item.shared ? "Who can edit" : `Share ${item.name}`}
			about={`Everyone in ${item.channel} can see it, pause it, or run it as themselves. People you pick can also change what it does; ${item.runsAsMe ? "you approve" : `${item.runner} approves`} each change.`}
			action={item.shared ? "Save" : "Share"}
			ready={!!data}
			submit={async () => {
				await ask("/api/automations/share", { ...of(item), editors })
				await onDone()
			}}
			onClose={onClose}
			onEscape={() => {
				if (list) setList(false)
				return list
			}}
		>
			<Choose
				label="Can edit"
				placeholder={
					data ? `People in ${item.channel}` : "Finding people…"
				}
				options={[
					{
						label: item.channel,
						options: (data ?? []).map(person => ({
							...person,
							icon: <Initials name={person.name} />,
						})),
					},
				]}
				value={editors.filter(id =>
					data?.some(person => person.id === id),
				)}
				onChange={setEditors}
				open={list}
				onOpenChange={setList}
			/>
			<Problem>{error}</Problem>
		</Modal>
	)
}

function Review({ item, onClose, onDone }: Done) {
	const task = useTask()
	const [deciding, setDeciding] = useState<boolean | null>(null)
	const decide = (approved: boolean) => {
		setDeciding(approved)
		void task.run(async () => {
			await ask("/api/automations/decide", {
				...of(item),
				change: item.pending!.id,
				approved,
			})
			await onDone()
			onClose()
		})
	}
	const part = (title: string, text: string | null, fresh?: boolean) => (
		<section>
			<h3 className="text-muted-foreground mb-2 text-[13px] font-medium">
				{title}
			</h3>
			<p
				className={`rounded-lg border px-4 py-3 break-words whitespace-pre-wrap ${fresh ? "border-success/30 bg-success/5" : "bg-card"}`}
			>
				{text}
			</p>
		</section>
	)
	return (
		<Panel
			title={item.name}
			about={`${item.pending!.by} wants to change what this does. It runs with your access.`}
			onClose={onClose}
			footer={
				<>
					<Problem>{task.error}</Problem>
					<Button
						variant="outline"
						disabled={task.busy}
						onClick={() => decide(false)}
					>
						<Busy on={task.busy && deciding === false} /> Deny
					</Button>
					<Button disabled={task.busy} onClick={() => decide(true)}>
						<Busy on={task.busy && deciding === true} /> Approve
					</Button>
				</>
			}
		>
			<div className="grid gap-6">
				{part("New", item.pending!.text, true)}
				{part("Now", item.text)}
			</div>
		</Panel>
	)
}

export function Automations({ bot, id }: { bot: string; id: string }) {
	const { data, error, load, show } = useData<Item[]>("/api/automations")
	const [open, setOpen] = useState<Open | null>(null)
	const [tab, setTab] = useState<Tab>("own")
	const [query, setQuery] = useState("")
	const tabOf = (item: Item): Tab =>
		!item.shared ? "own" : item.mine ? "by" : "with"
	const counts = { own: 0, with: 0, by: 0 }
	for (const item of data ?? []) counts[tabOf(item)]++
	const shown = (data ?? []).filter(
		item =>
			tabOf(item) === tab &&
			`${item.name} ${item.when} ${item.text ?? ""}`
				.toLowerCase()
				.includes(query.trim().toLowerCase()),
	)
	const done = { onClose: () => setOpen(null), onDone: load }
	const example = `Every Monday at 9, summarise #sales`

	const toggle = async (item: Item, on: boolean) => {
		show(now => now.map(one => (one.id === item.id ? { ...one, on } : one)))
		await attempt(`Couldn’t turn ${item.name} ${on ? "on" : "off"}`, () =>
			ask("/api/automations/toggle", { ...of(item), on }),
		)
		await load()
	}

	const row = (item: Item) => {
		const show = (is: Open["is"]) => () => setOpen({ is, item })
		const edit = () => go(`/automations/${item.id}`)
		const [Icon, tone] = markOf(item)
		const shareable = item.shared ? item.canEdit : item.shareable
		return (
			<li
				key={item.id}
				className="hover:bg-foreground/[0.03] relative grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3.5 p-4 transition-colors"
			>
				<span
					className={`transition-opacity ${item.on ? "" : "opacity-40"}`}
				>
					<OwnLogo logo={item.logo}>
						<Mark tone={tone}>
							<Icon />
						</Mark>
					</OwnLogo>
				</span>
				<div
					className={`grid min-w-0 gap-1 transition-opacity ${item.on ? "" : "opacity-60"}`}
				>
					<div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
						<h3 className="min-w-0 font-medium">
							<button
								type="button"
								onClick={edit}
								className="block max-w-full cursor-pointer truncate text-left after:absolute after:inset-0"
							>
								{item.name}
							</button>
						</h3>
						{item.shared && (
							<Tag icon={<UsersIcon />}>
								Runs as {item.runsAsMe ? "you" : item.runner}
							</Tag>
						)}
						{item.pending && !item.pending.mine && (
							<Tag tone="amber">Waiting for {item.runner}</Tag>
						)}
					</div>
					<p className="text-muted-foreground line-clamp-2 text-[13px] leading-[18px]">
						{item.when}
						{item.next &&
							item.on &&
							` · next ${when.format(new Date(item.next))}`}
					</p>
				</div>
				<div className="relative z-10 flex h-9 items-center gap-2">
					{item.pending?.mine && (
						<Button size="sm" onClick={show("review")}>
							Review change
						</Button>
					)}
					<Switch
						aria-label={item.name}
						checked={item.on}
						onCheckedChange={on => void toggle(item, on)}
					/>
					<More label={item.name}>
						<DropdownMenuItem onClick={edit}>
							{item.canEdit ? <PencilIcon /> : <FileTextIcon />}
							{item.canEdit ? "Edit…" : "See instructions"}
						</DropdownMenuItem>
						{shareable && (
							<DropdownMenuItem onClick={show("share")}>
								<UserPlusIcon />{" "}
								{item.shared
									? "Who can edit…"
									: "Share with the channel…"}
							</DropdownMenuItem>
						)}
						{item.shared && !item.runsAsMe && (
							<DropdownMenuItem onClick={show("takeover")}>
								<UserCheckIcon /> Run as me…
							</DropdownMenuItem>
						)}
						{item.shared && item.mine && (
							<DropdownMenuItem onClick={show("unshare")}>
								<UserMinusIcon /> Stop sharing…
							</DropdownMenuItem>
						)}
						{item.canEdit && (
							<>
								<DropdownMenuSeparator />
								<DropdownMenuItem
									variant="destructive"
									onClick={show("remove")}
								>
									<Trash2Icon /> Remove…
								</DropdownMenuItem>
							</>
						)}
					</More>
				</div>
			</li>
		)
	}
	const ask1 = (
		<div className="bg-background flex items-center gap-1 rounded-lg border py-0.5 pr-0.5 pl-3">
			<span className="min-w-0 flex-1 truncate text-[13px]">
				{example}
			</span>
			<CopyButton label="Copy this example" read={async () => example} />
		</div>
	)
	const act = (path: string) => async () => {
		await ask(path, of(open!.item))
		await load()
	}
	const dialogs = (
		<>
			{open?.is === "share" && <Share item={open.item} {...done} />}
			{open?.is === "review" && <Review item={open.item} {...done} />}
			{open?.is === "takeover" && (
				<Confirm
					calm
					title={`Run ${open.item.name} as you?`}
					action="Run as me"
					run={act("/api/automations/takeover")}
					onClose={done.onClose}
				>
					It will use your access and your plan instead of{" "}
					{open.item.runner}’s. What it does:{" "}
					{open.item.text ?? open.item.when}
				</Confirm>
			)}
			{open?.is === "unshare" && (
				<Confirm
					title={`Stop sharing ${open.item.name}?`}
					action="Stop sharing"
					run={act("/api/automations/unshare")}
					onClose={done.onClose}
				>
					It becomes yours alone, and others in {open.item.channel}{" "}
					can’t see or change it any more.
				</Confirm>
			)}
			{open?.is === "remove" && (
				<Confirm
					title={`Remove ${open.item.name}?`}
					action="Remove"
					run={act("/api/automations/remove")}
					onClose={done.onClose}
				>
					{open.item.shared
						? `It stops for everyone in ${open.item.channel}. This can’t be undone.`
						: "It won’t run again. This can’t be undone."}
				</Confirm>
			)}
		</>
	)
	const chosen = data?.find(item => item.id === id)
	if (id && chosen)
		return (
			<>
				<Editor
					key={id}
					item={chosen}
					bot={bot}
					onDone={load}
					open={setOpen}
				/>
				{dialogs}
			</>
		)
	if (id && !error)
		return (
			<Page title="Automations">
				{data ? (
					<Empty
						icon={<ZapIcon />}
						title="This automation is gone"
						action={
							<Button onClick={() => go("/automations")}>
								See the others
							</Button>
						}
					>
						It was removed, or isn’t shared with you any more.
					</Empty>
				) : (
					<SkeletonRows rows={2} />
				)}
			</Page>
		)
	return (
		<Page title="Automations">
			{error && <LoadFailed retry={load}>{error}</LoadFailed>}
			{!data && !error && <SkeletonRows rows={2} />}
			{data && !data.length && (
				<Empty
					icon={<ZapIcon />}
					title="No automations yet"
					action={ask1}
				>
					Ask {bot} in Slack to do something on a schedule or whenever
					something happens in a channel. Try:
				</Empty>
			)}
			{!!data?.length && (
				<div className="grid min-w-0 gap-4">
					<ProactiveControls bot={bot} />
					<Tabs
						what="automations"
						tab={tab}
						onTab={setTab}
						counts={counts}
						query={query}
						onQuery={setQuery}
					/>
					{!shown.length ? (
						query.trim() ? (
							<NoMatch
								what="automations"
								query={query}
								clear={() => setQuery("")}
							/>
						) : (
							<NothingIn>
								{tab === "own"
									? "Every automation here is shared."
									: tab === "with"
										? "Nobody has shared an automation with you yet."
										: "You haven’t shared an automation yet."}
							</NothingIn>
						)
					) : (
						<ul className="bg-card divide-y overflow-hidden rounded-xl border">
							{shown.map(row)}
						</ul>
					)}
				</div>
			)}
			{dialogs}
		</Page>
	)
}
