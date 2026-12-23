/** Automations and scheduled tasks: what they do, whose account they run on, and who can edit them. */
import {
	CalendarClockIcon,
	FileIcon,
	HashIcon,
	ImageIcon,
	LinkIcon,
	MessageSquareIcon,
	FileTextIcon,
	SmileIcon,
	Trash2Icon,
	UserCheckIcon,
	UserMinusIcon,
	UserPlusIcon,
	UsersIcon,
	ZapIcon,
} from "lucide-react"
import { type ComponentType, useState } from "react"
import { ask, attempt, useData, useTask } from "./lib"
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
	Page,
	Panel,
	Problem,
	SkeletonRows,
	Tag,
	type Tone,
} from "./parts"
import { type Logo, LogoEdit, OwnLogo } from "./logo"
import { Choose } from "./picker"
import { Segmented } from "./segmented"
import { Button } from "./ui/button"
import { DropdownMenuItem, DropdownMenuSeparator } from "./ui/dropdown-menu"
import { Switch } from "./ui/switch"

type Item = {
	kind: "rule" | "job"
	id: string
	logo?: Logo
	name: string
	event: string | null
	when: string
	next: string | null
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
	is:
		| "instructions"
		| "share"
		| "remove"
		| "review"
		| "takeover"
		| "unshare"
		| "logo"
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
	item.kind === "job"
		? [CalendarClockIcon, "purple"]
		: (KINDS[item.event ?? ""] ?? [ZapIcon, "plain"])

/** A logo's place in its dialog, while there's none. */
function PlainMark({ item }: { item: Item }) {
	const [Icon] = markOf(item)
	return <Icon />
}

/** All of what it does. laddu writes these for itself, so changing them goes through laddu too. */
function Instructions({ item, bot, onClose }: Done & { bot: string }) {
	return (
		<Panel title={item.name} about={item.when} onClose={onClose}>
			<div className="grid gap-4">
				<p className="leading-6 break-words whitespace-pre-wrap">
					{item.text}
				</p>
				{item.canEdit && (
					<p className="text-muted-foreground text-[13px] leading-5">
						To change this, ask {bot} in Slack.
					</p>
				)}
			</div>
		</Panel>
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

export function Automations({ bot }: { bot: string }) {
	const { data, error, load, show } = useData<Item[]>("/api/automations")
	const [open, setOpen] = useState<Open | null>(null)
	const [which, setWhich] = useState<"all" | "mine" | "team">("all")
	const team = data?.filter(item => item.shared) ?? []
	const mine = data?.filter(item => !item.shared) ?? []
	const both = !!team.length && !!mine.length
	const shown =
		!both || which === "all" ? data : which === "mine" ? mine : team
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
		const [Icon, tone] = markOf(item)
		const shareable = item.shared ? item.canEdit : item.shareable
		return (
			<li
				key={item.id}
				className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-x-3.5 p-4"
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
						<h3 className="truncate font-medium">{item.name}</h3>
						{item.shared && (
							<Tag icon={<UsersIcon />}>
								Runs as {item.runsAsMe ? "you" : item.runner}
							</Tag>
						)}
						{item.pending && !item.pending.mine && (
							<Tag tone="amber">Waiting for {item.runner}</Tag>
						)}
					</div>
					{item.text && (
						<p
							className="line-clamp-2 leading-5 break-words"
							title={item.text}
						>
							{item.text}
						</p>
					)}
					<p className="text-muted-foreground line-clamp-2 text-[13px] leading-[18px]">
						{item.when}
						{item.next &&
							item.on &&
							` · next ${when.format(new Date(item.next))}`}
						{!!item.editorNames.length &&
							` · ${item.editorNames.join(", ")} can edit`}
					</p>
				</div>
				<div className="flex h-9 items-center gap-2">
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
					{(item.text ||
						shareable ||
						item.canEdit ||
						item.shared) && (
						<More label={item.name}>
							{item.text && (
								<DropdownMenuItem
									onClick={show("instructions")}
								>
									<FileTextIcon /> See instructions
								</DropdownMenuItem>
							)}
							{shareable && (
								<DropdownMenuItem onClick={show("share")}>
									<UserPlusIcon />{" "}
									{item.shared
										? "Who can edit…"
										: "Share with the channel…"}
								</DropdownMenuItem>
							)}
							{item.canEdit && (
								<DropdownMenuItem onClick={show("logo")}>
									<ImageIcon /> Change logo…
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
					)}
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
					{both && (
						<div className="flex">
							<Segmented
								label="Which automations"
								value={which}
								onChange={setWhich}
								stretch
								options={[
									{
										value: "all",
										label: "All",
										count: data.length,
									},
									{
										value: "mine",
										label: "Only you",
										count: mine.length,
									},
									{
										value: "team",
										label: "Shared",
										count: team.length,
									},
								]}
							/>
						</div>
					)}
					<ul className="bg-card divide-y overflow-hidden rounded-xl border">
						{shown!.map(row)}
					</ul>
				</div>
			)}
			{open?.is === "instructions" && (
				<Instructions item={open.item} bot={bot} {...done} />
			)}
			{open?.is === "share" && <Share item={open.item} {...done} />}
			{open?.is === "review" && <Review item={open.item} {...done} />}
			{open?.is === "logo" && (
				<LogoEdit
					of={{ kind: "automation", id: open.item.id }}
					title={open.item.name}
					about={
						open.item.shared
							? `Everyone in ${open.item.channel} sees it.`
							: undefined
					}
					logo={open.item.logo}
					{...done}
				>
					<PlainMark item={open.item} />
				</LogoEdit>
			)}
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
		</Page>
	)
}
