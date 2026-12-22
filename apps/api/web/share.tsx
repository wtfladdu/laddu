/** Who to share with, and exactly who that reaches, side by side. For skills and keys. */
import {
	Combobox,
	ComboboxChip,
	ComboboxChipRemove,
	ComboboxChips,
	ComboboxContent,
	ComboboxEmpty,
	ComboboxGroup,
	ComboboxGroupLabel,
	ComboboxInput,
	ComboboxItem,
	ComboboxItemIndicator,
	ComboboxLabel,
	ComboboxList,
	ComboboxValue,
} from "@ui-sdk/react/combobox"
import {
	CheckIcon,
	GlobeIcon,
	HashIcon,
	Loader2Icon,
	UsersIcon,
	XIcon,
} from "lucide-react"
import { type ReactNode, useEffect, useRef, useState } from "react"
import type { Targets } from "./groups"
import { ask, count, useData, useTask } from "./lib"
import { Busy, Initials, Problem } from "./parts"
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
import { Input } from "./ui/input"
import { Label } from "./ui/label"

type Preview = {
	id: string
	to: string
	files: string[]
	people: string[]
	version: number
}
type Option = { id: string; name: string; icon: ReactNode }
type Options = { label: string; options: Option[] }[]

/** Search and choose several; the choices stay in the field as chips. */
function Choose({
	label,
	placeholder,
	options,
	value,
	onChange,
	open,
	onOpenChange,
}: {
	label: string
	placeholder: string
	options: Options
	value: string[]
	onChange: (value: string[]) => void
	open: boolean
	onOpenChange: (open: boolean) => void
}) {
	const all = options.flatMap(group => group.options)
	const named = (id: string) => all.find(entry => entry.id === id)?.name ?? id
	return (
		<Combobox
			multiple
			value={value}
			onValueChange={next => onChange((next ?? []) as string[])}
			itemToLabel={named}
			open={open}
			onOpenChange={onOpenChange}
		>
			<div className="grid gap-2">
				<ComboboxLabel className="text-sm leading-none font-medium">
					{label}
				</ComboboxLabel>
				<ComboboxChips className="border-input bg-input/30 focus-within:border-ring focus-within:ring-ring/50 flex min-h-9 flex-wrap items-center gap-1.5 rounded-lg border px-1.5 py-1.5 transition-colors focus-within:ring-3">
					<ComboboxValue>
						{state =>
							((state.value as string[] | null) ?? []).map(id => (
								<ComboboxChip
									key={id}
									value={id}
									className="bg-secondary flex h-6 items-center gap-1 rounded-md pr-0.5 pl-2 text-[13px]"
								>
									{named(id)}
									<ComboboxChipRemove
										aria-label={`Remove ${named(id)}`}
										className="text-muted-foreground hover:text-foreground grid size-5 place-items-center rounded [&_svg]:size-3.5"
									>
										<XIcon aria-hidden />
									</ComboboxChipRemove>
								</ComboboxChip>
							))
						}
					</ComboboxValue>
					<ComboboxInput
						placeholder={value.length ? "" : placeholder}
						className="placeholder:text-muted-foreground h-6 min-w-24 flex-1 bg-transparent px-1.5 text-base outline-none focus-visible:shadow-none md:text-sm"
					/>
				</ComboboxChips>
			</div>
			<ComboboxContent>
				<ComboboxEmpty>No one by that name.</ComboboxEmpty>
				<ComboboxList>
					{options
						.filter(group => group.options.length)
						.map(group => (
							<ComboboxGroup key={group.label}>
								<ComboboxGroupLabel>
									{group.label}
								</ComboboxGroupLabel>
								{group.options.map(entry => (
									<ComboboxItem
										key={entry.id}
										value={entry.id}
										label={entry.name}
									>
										{entry.icon}
										<span className="truncate">
											{entry.name}
										</span>
										<ComboboxItemIndicator>
											<CheckIcon
												className="size-4"
												aria-hidden
											/>
										</ComboboxItemIndicator>
									</ComboboxItem>
								))}
							</ComboboxGroup>
						))}
				</ComboboxList>
			</ComboboxContent>
		</Combobox>
	)
}

const badge = (icon: ReactNode) => (
	<span className="bg-secondary text-muted-foreground grid size-6 shrink-0 place-items-center rounded-md [&_svg]:size-3.5">
		{icon}
	</span>
)

export function Share({
	kind,
	name,
	title = name,
	about,
	note: said = "",
	onClose,
	onDone,
}: {
	kind: "skill" | "key"
	name: string
	title?: string
	about?: string
	note?: string
	onClose: () => void
	onDone: () => Promise<void>
}) {
	const { data, error } = useData<Targets>("/api/skills/targets")
	const [open, setOpen] = useState(true)
	const [to, setTo] = useState<string[]>([])
	const [except, setExcept] = useState<string[]>([])
	const [note, setNote] = useState(said)
	const [reach, setReach] = useState<Preview | null>(null)
	const [checking, setChecking] = useState(false)
	const [problem, setProblem] = useState("")
	const [changed, setChanged] = useState(false)
	const latest = useRef(0)
	const [list, setList] = useState<"to" | "except" | null>(null)
	const task = useTask()
	const people = (data?.people ?? []).map(person => ({
		...person,
		icon: <Initials name={person.name} />,
	}))
	const wide = to.some(id => !people.some(person => person.id === id))
	const draft = () =>
		ask<Preview>("/api/skills/share", {
			kind,
			name,
			to,
			except: wide ? except : [],
			note,
		})

	// Who it reaches, worked out by the bot (it knows who's in the channel), as they choose.
	useEffect(() => {
		const mine = ++latest.current
		setProblem("")
		setChanged(false)
		if (!to.length) {
			setReach(null)
			setChecking(false)
			return
		}
		setChecking(true)
		const timer = setTimeout(async () => {
			try {
				const found = await draft()
				if (mine === latest.current) setReach(found)
			} catch (failed) {
				if (mine !== latest.current) return
				setReach(null)
				setProblem((failed as Error).message)
			}
			if (mine === latest.current) setChecking(false)
		}, 250)
		return () => clearTimeout(timer)
		// The note doesn't change who it reaches; it goes along when they press Share.
	}, [to, except, wide])

	const share = () =>
		task.run(async () => {
			const now = await draft()
			// They agreed to the people on screen, nobody else.
			if (now.people.join("\n") !== reach!.people.join("\n")) {
				setReach(now)
				setChanged(true)
				return
			}
			const answer = await ask<{ changed?: Preview }>(
				"/api/skills/confirm",
				{ id: now.id },
			)
			if (answer.changed) {
				setReach(answer.changed)
				setChanged(true)
				return
			}
			await onDone()
			setOpen(false)
		})

	return (
		<Dialog
			open={open}
			onOpenChange={(next, details) => {
				// Escape closes the list first, and only then the dialog.
				if (task.busy) return details.cancel()
				if (list && details.reason === "escape-key") {
					setList(null)
					return details.cancel()
				}
				setOpen(next)
			}}
			onOpenChangeComplete={next => !next && onClose()}
		>
			<DialogContent className="sm:max-w-md">
				<DialogHeader>
					<DialogTitle>Share {title}</DialogTitle>
					{about && <DialogDescription>{about}</DialogDescription>}
				</DialogHeader>
				<form
					id="share"
					className="grid gap-4"
					onSubmit={event => {
						event.preventDefault()
						if (reach && !checking) void share()
					}}
				>
					<Choose
						label="Share with"
						placeholder={
							data
								? "People, channels or groups"
								: "Finding people…"
						}
						options={[
							{
								label: "Everyone",
								options: data?.everyone
									? [
											{
												id: "everyone",
												name: "Everyone",
												icon: badge(<GlobeIcon />),
											},
										]
									: [],
							},
							{
								label: "Groups",
								options: (data?.groups ?? []).map(group => ({
									id: `group:${group.id}`,
									name: group.name,
									icon: badge(<UsersIcon />),
								})),
							},
							{
								label: "Channels",
								options: (data?.channels ?? []).map(
									channel => ({
										id: channel.id,
										name: `#${channel.name}`,
										icon: badge(<HashIcon />),
									}),
								),
							},
							{ label: "People", options: people },
						]}
						value={to}
						onChange={setTo}
						open={list === "to"}
						onOpenChange={next => setList(next ? "to" : null)}
					/>
					{wide && (
						<Choose
							label="Except"
							placeholder="Nobody"
							options={[{ label: "People", options: people }]}
							value={except}
							onChange={setExcept}
							open={list === "except"}
							onOpenChange={next =>
								setList(next ? "except" : null)
							}
						/>
					)}
					<div className="grid gap-2">
						<Label htmlFor="share-note">
							{kind === "key" ? "What it’s for" : "Note"}
							{kind === "skill" && (
								<span className="text-muted-foreground font-normal">
									optional
								</span>
							)}
						</Label>
						<Input
							id="share-note"
							required={kind === "key"}
							maxLength={300}
							autoComplete="off"
							placeholder={
								kind === "key"
									? "Such as: looking up company details"
									: "What it does, or what changed"
							}
							value={note}
							onChange={event => setNote(event.target.value)}
						/>
					</div>
					{!!to.length && (
						<div
							role="status"
							className="bg-card min-h-[62px] rounded-lg border px-3 py-2.5"
						>
							{reach ? (
								<div
									className={`transition-opacity duration-150 ${checking ? "opacity-50" : ""}`}
								>
									<p className="font-medium">
										{reach.people.length
											? `Reaches ${count(reach.people.length, "person", "people")}`
											: "Nobody yet"}
									</p>
									<p className="text-muted-foreground line-clamp-2 text-[13px]">
										{reach.people.length
											? reach.people.join(", ")
											: "People who join later will be asked."}
									</p>
									{kind === "skill" && (
										<p className="text-muted-foreground mt-1 truncate text-[13px]">
											{count(reach.files.length, "file")}:{" "}
											{reach.files.join(", ")}
										</p>
									)}
								</div>
							) : (
								!problem && (
									<p className="text-muted-foreground flex h-10 items-center gap-2">
										<Loader2Icon
											className="size-4 animate-spin"
											aria-hidden
										/>
										Checking who this reaches
									</p>
								)
							)}
							<Problem>{problem}</Problem>
						</div>
					)}
					{changed && (
						<p role="status" className="text-warning text-[13px]">
							Who this reaches just changed. Check it, then share.
						</p>
					)}
					<Problem>{task.error || error}</Problem>
				</form>
				<DialogFooter>
					<DialogClose
						render={
							<Button variant="outline" disabled={task.busy} />
						}
					>
						Cancel
					</DialogClose>
					<Button
						type="submit"
						form="share"
						disabled={task.busy || checking || !reach}
					>
						<Busy on={task.busy} />
						{kind === "skill" && reach && reach.version > 1
							? `Share version ${reach.version}`
							: "Share"}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	)
}
