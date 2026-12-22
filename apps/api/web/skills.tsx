/**
 * Skills: what others offer, what the person has, and what they share. A shared skill runs with
 * their own access, so its files are shown before it's added, and changes before it's updated.
 */
import {
	CircleArrowUpIcon,
	CopyPlusIcon,
	FileCode2Icon,
	FileTextIcon,
	PencilIcon,
	PlusIcon,
	SparklesIcon,
	Trash2Icon,
	UserMinusIcon,
	UserPlusIcon,
	UsersIcon,
} from "lucide-react"
import { type ReactNode, useState } from "react"
import { ask, attempt, count, useData, useTask } from "./lib"
import {
	Busy,
	Confirm,
	Empty,
	FieldText,
	Initials,
	LoadFailed,
	Modal,
	More,
	Page,
	Panel,
	Problem,
	Search,
	Section,
	SkeletonRows,
	Tag,
} from "./parts"
import { Segmented } from "./segmented"
import { Share } from "./share"
import { Button } from "./ui/button"
import { Checkbox } from "./ui/checkbox"
import { DropdownMenuItem, DropdownMenuSeparator } from "./ui/dropdown-menu"
import { Input } from "./ui/input"
import { Label } from "./ui/label"
import { Skeleton } from "./ui/skeleton"

type Own = { name: string; description: string; linked: boolean }
type Shared = {
	id: string
	name: string
	description: string
	note: string
	from: string
	where: string
	version: number
	have: number | null
	declined: boolean
	stopped: boolean
	shadowed: boolean
	files: number
	scripts: number
}
type Sharing = {
	id: string
	name: string
	to: string
	version: number
	using: number
}
type Overview = { own: Own[]; shared: Shared[]; sharing: Sharing[] }
type Open =
	| { is: "look"; skill: Shared }
	| { is: "view"; skill: Own }
	| { is: "edit"; name: string | null }
	| { is: "share"; name: string }
	| { is: "remove"; name: string }
	| { is: "drop"; skill: Shared }
	| { is: "stop"; share: Sharing }

/** Skills are named like files; people read "Weekly report", not weekly-report. */
const titled = (name: string) => {
	const words = name.replace(/[-_]+/g, " ").trim()
	return words.charAt(0).toUpperCase() + words.slice(1)
}

type ShownFile = {
	path: string
	is: "same" | "added" | "changed" | "removed"
	script: boolean
	lines: { is: "same" | "added" | "removed"; text: string }[] | null
}
const LINE = {
	same: "",
	added: "bg-success/10 text-success",
	removed: "bg-destructive/10 text-destructive",
}

/** A skill's files: what's in them, or what an update changes. */
function Files({ files }: { files: ShownFile[] }) {
	return (
		<div className="grid min-w-0 gap-4">
			{files.map(file => (
				<section
					key={file.path}
					className="bg-card min-w-0 overflow-hidden rounded-lg border"
				>
					<h3 className="[&_svg]:text-muted-foreground flex items-center gap-2 border-b px-3 py-2 text-[13px] font-medium [&_svg]:size-4">
						{file.script ? <FileCode2Icon /> : <FileTextIcon />}
						<span className="truncate">{file.path}</span>
						{file.script && (
							<Tag tone="bg-warning/15 text-warning">
								Runs code
							</Tag>
						)}
						{file.is !== "same" && <Tag>{titled(file.is)}</Tag>}
					</h3>
					{file.lines ? (
						<pre
							tabIndex={0}
							className="max-h-96 overflow-auto py-2 font-mono text-xs leading-5"
						>
							{file.lines.map((line, index) => (
								<span
									key={index}
									className={`block min-w-fit px-3 whitespace-pre-wrap ${LINE[line.is]}`}
								>
									{line.is === "added"
										? "+ "
										: line.is === "removed"
											? "- "
											: ""}
									{line.text || " "}
								</span>
							))}
						</pre>
					) : (
						<p className="text-muted-foreground px-3 py-3 text-[13px]">
							This file can’t be shown here.
						</p>
					)}
				</section>
			))}
		</div>
	)
}

const Waiting = () => (
	<div role="status" aria-label="Loading" className="grid gap-3">
		<Skeleton className="h-4 w-2/3" />
		<Skeleton className="h-4 w-1/2" />
		<Skeleton className="mt-3 h-64 w-full rounded-lg" />
	</div>
)

type Done = { onClose: () => void; onDone: () => Promise<void> }

/** Adding, updating, or just reading a shared skill. */
function Look({
	skill,
	onClose,
	onDone,
	onDrop,
}: { skill: Shared; onDrop: () => void } & Done) {
	const { data, error, load } = useData<{
		version: number
		files: ShownFile[]
	}>(`/api/skills/shared?id=${skill.id}`)
	const task = useTask()
	const has = skill.have !== null
	const update = has && !!data && data.version > skill.have!
	const act = (path: string, body: object) =>
		task.run(async () => {
			try {
				await ask(path, body)
			} catch (problem) {
				// It may have changed since: show what's there now next to why.
				await load()
				throw problem
			}
			await onDone()
			onClose()
		})
	return (
		<Panel
			title={titled(skill.name)}
			about={
				<span className="flex items-center gap-2">
					<Initials name={skill.from} />
					From {skill.from}
					{skill.where && ` in ${skill.where}`}. It runs with your
					access.
				</span>
			}
			onClose={onClose}
			footer={
				<>
					<span className="mr-auto">
						<Problem>{task.error}</Problem>
					</span>
					{has && (
						<Button
							variant="destructive"
							disabled={task.busy}
							onClick={onDrop}
						>
							<Trash2Icon /> Remove
						</Button>
					)}
					{has && !update && (
						<Button
							variant="outline"
							disabled={task.busy || !data}
							onClick={() =>
								act("/api/skills/copy", { id: skill.id })
							}
						>
							{task.busy ? <Busy on /> : <CopyPlusIcon />} Make my
							own copy
						</Button>
					)}
					{(!has || update) && (
						<Button
							disabled={task.busy || !data}
							onClick={() =>
								act("/api/skills/add", {
									id: skill.id,
									version: data!.version,
								})
							}
						>
							{task.busy ? (
								<Busy on />
							) : update ? (
								<CircleArrowUpIcon />
							) : (
								<PlusIcon />
							)}
							{update ? "Update" : "Add skill"}
						</Button>
					)}
				</>
			}
		>
			<div className="grid min-w-0 gap-5">
				<p className="text-pretty">{skill.note || skill.description}</p>
				{update && (
					<p className="text-muted-foreground text-[13px]">
						What {skill.from} changed since you added it:
					</p>
				)}
				{error ? (
					<LoadFailed retry={load}>{error}</LoadFailed>
				) : data ? (
					<Files files={data.files} />
				) : (
					<Waiting />
				)}
			</div>
		</Panel>
	)
}

/** One of their own, to read. */
function View({
	skill,
	sharing,
	onClose,
	go,
}: {
	skill: Own
	sharing: Sharing[]
	onClose: () => void
	go: (open: Open) => void
}) {
	const { data, error, load } = useData<{ steps: string }>(
		`/api/skills/own?name=${skill.name}`,
	)
	return (
		<Panel
			title={titled(skill.name)}
			about={<span className="font-mono text-xs">{skill.name}</span>}
			onClose={onClose}
			footer={
				<>
					<Button
						variant="destructive"
						className="mr-auto"
						onClick={() => go({ is: "remove", name: skill.name })}
					>
						<Trash2Icon /> Remove
					</Button>
					{!skill.linked && (
						<>
							<Button
								variant="outline"
								onClick={() =>
									go({ is: "share", name: skill.name })
								}
							>
								<UserPlusIcon /> Share
							</Button>
							<Button
								onClick={() =>
									go({ is: "edit", name: skill.name })
								}
							>
								<PencilIcon /> Edit
							</Button>
						</>
					)}
				</>
			}
		>
			<div className="grid min-w-0 gap-6">
				<section>
					<h3 className="text-muted-foreground mb-1 text-[13px] font-medium">
						When it’s used
					</h3>
					<p className="text-pretty">{skill.description}</p>
				</section>
				{sharing.map(share => (
					<div
						key={share.id}
						className="bg-card flex items-center gap-3 rounded-lg border py-2 pr-2 pl-3"
					>
						<UsersIcon
							className="text-muted-foreground size-4 shrink-0"
							aria-hidden
						/>
						<p className="min-w-0 flex-1 truncate">
							Shared with {share.to}
							<span className="text-muted-foreground">
								{" "}
								· {count(share.using, "person", "people")} using
								it
							</span>
						</p>
						<Button
							variant="ghost"
							size="sm"
							onClick={() => go({ is: "stop", share })}
						>
							Stop
						</Button>
					</div>
				))}
				<section className="min-w-0">
					<h3 className="text-muted-foreground mb-2 text-[13px] font-medium">
						Steps
					</h3>
					{error ? (
						<LoadFailed retry={load}>{error}</LoadFailed>
					) : data ? (
						<p className="bg-card rounded-lg border px-4 py-3 text-[13px] leading-5 break-words whitespace-pre-wrap">
							{data.steps}
						</p>
					) : (
						<Waiting />
					)}
				</section>
			</div>
		</Panel>
	)
}

function EditForm({
	name,
	from,
	onClose,
	onDone,
}: {
	name: string | null
	from: { text?: string; description: string; steps: string }
} & Done) {
	const [called, setCalled] = useState("")
	const [description, setDescription] = useState(from.description)
	const [steps, setSteps] = useState(from.steps)
	return (
		<Modal
			wide
			title={name ? `Edit ${titled(name)}` : "New skill"}
			about={
				name
					? undefined
					: "Steps it follows whenever the work fits, so you don’t have to explain twice."
			}
			action={name ? "Save" : "Create skill"}
			ready={
				!!(name || called.trim()) &&
				!!description.trim() &&
				!!steps.trim()
			}
			submit={async () => {
				await ask("/api/skills/save", {
					name: name ?? called,
					description,
					steps,
					...(name ? { before: from.text } : {}),
				})
				await onDone()
			}}
			onClose={onClose}
		>
			{!name && (
				<div className="grid gap-2">
					<Label htmlFor="skill-name">Name</Label>
					<Input
						id="skill-name"
						maxLength={64}
						placeholder="Weekly sales report"
						autoComplete="off"
						value={called}
						onChange={event => setCalled(event.target.value)}
					/>
				</div>
			)}
			<FieldText
				label="When to use it"
				rows={2}
				maxLength={1000}
				placeholder="When someone asks for this week’s sales numbers."
				value={description}
				onChange={event => setDescription(event.target.value)}
			/>
			<FieldText
				label="Steps"
				rows={12}
				className="max-h-[45dvh] text-[13px]!"
				placeholder={
					"1. Open the sales sheet.\n2. Compare this week with last week.\n3. Write three lines on what changed."
				}
				value={steps}
				onChange={event => setSteps(event.target.value)}
			/>
		</Modal>
	)
}

function Edit({ name, ...done }: { name: string } & Done) {
	const { data, error, load } = useData<{
		text: string
		description: string
		steps: string
	}>(`/api/skills/own?name=${name}`, { fresh: true })
	if (data) return <EditForm name={name} from={data} {...done} />
	return (
		<Panel title={`Edit ${titled(name)}`} onClose={done.onClose}>
			{error ? (
				<LoadFailed retry={load}>{error}</LoadFailed>
			) : (
				<Waiting />
			)}
		</Panel>
	)
}

function Stop({ share, onClose, onDone }: { share: Sharing } & Done) {
	const [recall, setRecall] = useState(false)
	return (
		<Confirm
			title={`Stop sharing ${titled(share.name)}?`}
			action="Stop sharing"
			run={async () => {
				await ask("/api/skills/stop", { id: share.id, recall })
				await onDone()
			}}
			onClose={onClose}
			extra={
				share.using > 0 && (
					<Label className="items-start leading-5 font-normal">
						<Checkbox
							className="mt-0.5"
							checked={recall}
							onCheckedChange={on => setRecall(on === true)}
						/>
						Also remove it from{" "}
						{count(share.using, "person", "people")} who added it
					</Label>
				)
			}
		>
			Nobody new can add it. People who added it keep their copy, without
			updates.
		</Confirm>
	)
}

/** A row that opens; its own buttons sit above that. */
function Row({
	icon,
	name,
	tags,
	about,
	onOpen,
	children,
}: {
	icon: ReactNode
	name: string
	tags?: ReactNode
	about: ReactNode
	onOpen: () => void
	children?: ReactNode
}) {
	return (
		<li className="hover:bg-foreground/[0.03] relative flex items-center gap-4 px-4 py-3 transition-colors sm:px-5">
			<span
				aria-hidden
				className="bg-secondary grid size-10 shrink-0 place-items-center rounded-lg border [&_svg]:size-[18px]"
			>
				{icon}
			</span>
			<div className="min-w-0 flex-1">
				<div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
					<h3 className="min-w-0 truncate font-medium">
						<button
							type="button"
							onClick={onOpen}
							className="cursor-pointer text-left after:absolute after:inset-0 focus-visible:shadow-none focus-visible:after:shadow-[inset_0_0_0_2px_var(--ring)]"
						>
							{titled(name)}
						</button>
					</h3>
					{tags}
				</div>
				<p className="text-muted-foreground truncate text-[13px]">
					{about}
				</p>
			</div>
			{children && (
				<div className="relative z-10 flex shrink-0 items-center gap-2">
					{children}
				</div>
			)}
		</li>
	)
}

export function Skills({ bot }: { bot: string }) {
	const { data, error, load } = useData<Overview>("/api/skills")
	const [open, setOpen] = useState<Open | null>(null)
	const [which, setWhich] = useState<"own" | "others">("own")
	const [query, setQuery] = useState("")
	const task = useTask()
	const done = { onClose: () => setOpen(null), onDone: load }
	const fits = (skill: { name: string; description: string }) =>
		`${skill.name} ${titled(skill.name)} ${skill.description}`
			.toLowerCase()
			.includes(query.trim().toLowerCase())
	const shared = data?.shared ?? []
	const offers = shared.filter(
		skill => skill.have === null && !skill.declined,
	)
	const others = shared.filter(skill => skill.have !== null || skill.declined)
	const own = data?.own ?? []
	const tab = others.length ? which : "own"
	const list = (tab === "own" ? own : others).filter(fits)
	const total = tab === "own" ? own.length : others.length
	const add = (
		<Button size="sm" onClick={() => setOpen({ is: "edit", name: null })}>
			<PlusIcon /> New skill
		</Button>
	)
	const from = (skill: Shared) =>
		`${skill.from}${skill.where ? ` in ${skill.where}` : ""}`
	return (
		<Page title="Skills" action={add}>
			{error && <LoadFailed retry={load}>{error}</LoadFailed>}
			{!data && !error && <SkeletonRows rows={4} />}
			{!!offers.length && (
				<Section title="Waiting for you" count={offers.length}>
					{offers.map(skill => (
						<Row
							key={skill.id}
							icon={<Initials name={skill.from} />}
							name={skill.name}
							tags={
								!!skill.scripts && (
									<Tag tone="bg-warning/15 text-warning">
										Runs code
									</Tag>
								)
							}
							about={`${from(skill)} · ${skill.note || skill.description}`}
							onOpen={() => setOpen({ is: "look", skill })}
						>
							<Button
								variant="ghost"
								size="sm"
								disabled={task.busy}
								onClick={() =>
									task.run(() =>
										attempt(
											"Couldn’t decline it",
											async () => {
												await ask("/api/skills/drop", {
													id: skill.id,
												})
												await load()
											},
										),
									)
								}
							>
								Decline
							</Button>
							<Button
								size="sm"
								onClick={() => setOpen({ is: "look", skill })}
							>
								Review
							</Button>
						</Row>
					))}
				</Section>
			)}
			{data && !own.length && !others.length && (
				<Empty
					icon={<SparklesIcon />}
					title="No skills yet"
					action={add}
				>
					A skill is a set of steps {bot} follows. Write one, or let{" "}
					{bot} save its own as it learns how you work.
				</Empty>
			)}
			{data && !!(own.length || others.length) && (
				<div className="grid min-w-0 gap-4">
					{(!!others.length || total > 5) && (
						<div className="flex flex-wrap items-center gap-3">
							{!!others.length && (
								<Segmented
									label="Which skills"
									value={which}
									onChange={setWhich}
									stretch
									options={[
										{
											value: "own",
											label: "Yours",
											count: own.length,
										},
										{
											value: "others",
											label: "From others",
											count: others.length,
										},
									]}
								/>
							)}
							{(total > 5 || query) && (
								<Search
									label="Search skills"
									value={query}
									onChange={setQuery}
								/>
							)}
						</div>
					)}
					{list.length ? (
						<ul className="bg-card divide-y overflow-hidden rounded-xl border">
							{tab === "own"
								? (list as Own[]).map(skill => {
										const sharing = data.sharing.filter(
											share => share.name === skill.name,
										)
										return (
											<Row
												key={skill.name}
												icon={<SparklesIcon />}
												name={skill.name}
												tags={
													!!sharing.length && (
														<Tag
															icon={<UsersIcon />}
														>
															{sharing
																.map(
																	share =>
																		share.to,
																)
																.join(", ")}
														</Tag>
													)
												}
												about={skill.description}
												onOpen={() =>
													setOpen({
														is: "view",
														skill,
													})
												}
											>
												<More
													label={titled(skill.name)}
												>
													{!skill.linked && (
														<>
															<DropdownMenuItem
																onClick={() =>
																	setOpen({
																		is: "edit",
																		name: skill.name,
																	})
																}
															>
																<PencilIcon />{" "}
																Edit…
															</DropdownMenuItem>
															<DropdownMenuItem
																onClick={() =>
																	setOpen({
																		is: "share",
																		name: skill.name,
																	})
																}
															>
																<UserPlusIcon />{" "}
																Share…
															</DropdownMenuItem>
														</>
													)}
													{sharing.map(share => (
														<DropdownMenuItem
															key={share.id}
															onClick={() =>
																setOpen({
																	is: "stop",
																	share,
																})
															}
														>
															<UserMinusIcon />
															<span className="truncate">
																Stop sharing
																with {share.to}…
															</span>
														</DropdownMenuItem>
													))}
													<DropdownMenuSeparator />
													<DropdownMenuItem
														variant="destructive"
														onClick={() =>
															setOpen({
																is: "remove",
																name: skill.name,
															})
														}
													>
														<Trash2Icon /> Remove…
													</DropdownMenuItem>
												</More>
											</Row>
										)
									})
								: (list as Shared[]).map(skill => {
										const has = skill.have !== null
										const update =
											has && skill.version > skill.have!
										return (
											<Row
												key={skill.id}
												icon={
													<Initials
														name={skill.from}
													/>
												}
												name={skill.name}
												tags={
													<>
														{skill.stopped && (
															<Tag>
																No more updates
															</Tag>
														)}
														{skill.shadowed && (
															<Tag>
																Yours is used
																instead
															</Tag>
														)}
														{!has && (
															<Tag>Not added</Tag>
														)}
													</>
												}
												about={`${from(skill)} · ${skill.description}`}
												onOpen={() =>
													setOpen({
														is: "look",
														skill,
													})
												}
											>
												{update && (
													<Button
														size="sm"
														onClick={() =>
															setOpen({
																is: "look",
																skill,
															})
														}
													>
														<CircleArrowUpIcon />{" "}
														Update
													</Button>
												)}
												{has && (
													<More
														label={titled(
															skill.name,
														)}
													>
														<DropdownMenuItem
															variant="destructive"
															onClick={() =>
																setOpen({
																	is: "drop",
																	skill,
																})
															}
														>
															<Trash2Icon />{" "}
															Remove…
														</DropdownMenuItem>
													</More>
												)}
											</Row>
										)
									})}
						</ul>
					) : (
						<p
							role="status"
							className="text-muted-foreground py-10 text-center"
						>
							{query
								? `No skills match “${query}”.`
								: "None of your own yet. Write one with New skill."}
						</p>
					)}
				</div>
			)}
			{open?.is === "look" && (
				<Look
					skill={open.skill}
					onDrop={() => setOpen({ is: "drop", skill: open.skill })}
					{...done}
				/>
			)}
			{open?.is === "view" && (
				<View
					skill={open.skill}
					sharing={
						data?.sharing.filter(
							share => share.name === open.skill.name,
						) ?? []
					}
					onClose={done.onClose}
					go={setOpen}
				/>
			)}
			{open?.is === "edit" &&
				(open.name ? (
					<Edit name={open.name} {...done} />
				) : (
					<EditForm
						name={null}
						from={{ description: "", steps: "" }}
						{...done}
					/>
				))}
			{open?.is === "share" && (
				<Share
					kind="skill"
					name={open.name}
					title={titled(open.name)}
					about="They see its files first, and choose whether to add it."
					{...done}
				/>
			)}
			{open?.is === "remove" && (
				<Confirm
					title={`Remove ${titled(open.name)}?`}
					action="Remove"
					onClose={done.onClose}
					run={async () => {
						await ask("/api/skills/remove", { name: open.name })
						await load()
					}}
				>
					The skill and its files are deleted. This can’t be undone.
					Copies you’ve shared stay shared.
				</Confirm>
			)}
			{open?.is === "drop" && (
				<Confirm
					title={`Remove ${titled(open.skill.name)}?`}
					action="Remove"
					onClose={done.onClose}
					run={async () => {
						await ask("/api/skills/drop", { id: open.skill.id })
						await load()
					}}
				>
					{open.skill.stopped
						? `${open.skill.from} no longer shares it, so you can’t add it again. Make your own copy first if you might need it.`
						: `You can add it again while ${open.skill.from} shares it.`}
				</Confirm>
			)}
			{open?.is === "stop" && <Stop share={open.share} {...done} />}
		</Page>
	)
}
