/**
 * Skills: what others offer, what the person has, and what they share. A shared skill runs with
 * their own access, so its files are shown before it's added, and changes before it's updated.
 */
import {
	ArrowLeftIcon,
	CircleAlertIcon,
	CircleArrowUpIcon,
	CopyPlusIcon,
	FileCode2Icon,
	FileTextIcon,
	ImageIcon,
	PencilIcon,
	PlusIcon,
	SparklesIcon,
	Trash2Icon,
	UserMinusIcon,
	UserPlusIcon,
	UsersIcon,
} from "lucide-react"
import { type ReactNode, useEffect, useState } from "react"
import { ask, attempt, count, forget, go, useData, useTask } from "./lib"
import { MarkdownEditor } from "./markdown-editor"
import {
	Busy,
	Confirm,
	Empty,
	Initials,
	LoadFailed,
	Mark,
	More,
	NoMatch,
	Page,
	Panel,
	Problem,
	Search,
	Section,
	SkeletonRows,
	Tag,
	toneOf,
} from "./parts"
import { type Logo, LogoEdit, OwnLogo } from "./logo"
import { Segmented } from "./segmented"
import { Share } from "./share"
import { Button } from "./ui/button"
import { Checkbox } from "./ui/checkbox"
import { DropdownMenuItem, DropdownMenuSeparator } from "./ui/dropdown-menu"
import { Label } from "./ui/label"
import { Skeleton } from "./ui/skeleton"

type Own = {
	name: string
	description: string
	linked: boolean
	logo?: Logo
}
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
	| { is: "share"; name: string }
	| { is: "logo"; skill: Own }
	| { is: "remove"; name: string }
	| { is: "drop"; skill: Shared }
	| { is: "stop"; share: Sharing }

/** Skills' names start with a letter or digit, so this can't be one. */
const NEW = "/skills/-new"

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
						{file.script && <Tag tone="amber">Runs code</Tag>}
						{file.is !== "same" && <Tag>{titled(file.is)}</Tag>}
					</h3>
					{file.lines ? (
						<pre
							tabIndex={0}
							className="max-h-96 overflow-auto py-2 font-mono text-xs leading-5 focus-visible:shadow-[inset_0_0_0_2px_var(--ring)]"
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

type Draft = { title: string; description: string; steps: string }
/** Unsaved changes by skill, so looking at another page doesn't lose them. */
const drafts = new Map<string, Draft>()
const BLANK: Draft = { title: "", description: "", steps: "" }

/** A page for one skill: its name, when it's used, and its steps, all changed in place. */
function Editor({
	name,
	skill,
	sharing,
	onDone,
	open,
}: {
	/** Null for a new one. */
	name: string | null
	skill?: Own
	sharing: Sharing[]
	onDone: () => Promise<void>
	open: (open: Open) => void
}) {
	const path = `/api/skills/own?name=${name}`
	const { data, error, load } = useData<{
		text: string
		description: string
		steps: string
	}>(name ? path : "/api/skills", { fresh: !!name })
	const id = name ?? ""
	const [draft, setDraft] = useState<Draft | null>(
		() => drafts.get(id) ?? (name ? null : BLANK),
	)
	const task = useTask()
	const locked = !!skill?.linked
	const saved: Draft | null = !name
		? BLANK
		: data && {
				title: titled(name),
				description: data.description,
				steps: data.steps,
			}
	const now = draft ?? saved
	const dirty =
		!!draft &&
		!!saved &&
		(draft.title !== saved.title ||
			draft.description !== saved.description ||
			draft.steps !== saved.steps)
	const ready = !!(
		now?.title.trim() &&
		now.description.trim() &&
		now.steps.trim()
	)
	const change = (part: Partial<Draft>) => {
		const next = { ...now!, ...part }
		setDraft(next)
		drafts.set(id, next)
	}
	const drop = () => {
		drafts.delete(id)
		setDraft(name ? null : BLANK)
	}
	useEffect(() => {
		if (!dirty) return
		const stay = (event: BeforeUnloadEvent) => event.preventDefault()
		addEventListener("beforeunload", stay)
		return () => removeEventListener("beforeunload", stay)
	}, [dirty])
	const save = () => {
		if (!dirty || !ready) return
		void task.run(async () => {
			// Only a changed title renames it: "Call log" and call-log are the same name.
			const called =
				name && now!.title === saved!.title ? name : now!.title.trim()
			const answer = await ask<{ name: string }>("/api/skills/save", {
				name: called,
				description: now!.description,
				steps: now!.steps,
				...(name ? { was: name, before: data!.text } : {}),
			})
			drafts.delete(id)
			forget(path)
			await onDone()
			if (answer.name === name) {
				await load()
				setDraft(null)
			} else go(`/skills/${answer.name}`, true)
		})
	}
	return (
		<>
			<header className="bg-background/85 sticky top-0 z-30 border-b backdrop-blur">
				<div className="mx-auto flex h-14 max-w-4xl items-center gap-2 px-4 sm:px-6">
					<Button
						variant="ghost"
						size="sm"
						className="text-muted-foreground -ml-2"
						onClick={() => go("/skills")}
					>
						<ArrowLeftIcon /> Skills
					</Button>
					<div className="ml-auto flex items-center gap-2">
						{dirty && name && (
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
						{name && !locked && (
							<Button
								variant="outline"
								size="sm"
								onClick={() => open({ is: "share", name })}
							>
								<UserPlusIcon /> Share
							</Button>
						)}
						{!locked && (
							<Button
								size="sm"
								disabled={!dirty || !ready || task.busy}
								onClick={save}
							>
								<Busy on={task.busy} />
								{name ? "Save" : "Create"}
							</Button>
						)}
						{name && (
							<More label={titled(name)}>
								{sharing.map(share => (
									<DropdownMenuItem
										key={share.id}
										onClick={() =>
											open({ is: "stop", share })
										}
									>
										<UserMinusIcon />
										<span className="truncate">
											Stop sharing with {share.to}…
										</span>
									</DropdownMenuItem>
								))}
								<DropdownMenuItem
									variant="destructive"
									onClick={() => open({ is: "remove", name })}
								>
									<Trash2Icon /> Remove…
								</DropdownMenuItem>
							</More>
						)}
					</div>
				</div>
			</header>
			<main className="mx-auto grid max-w-4xl gap-5 px-4 py-6 sm:px-6">
				{error && name && <LoadFailed retry={load}>{error}</LoadFailed>}
				{task.error && (
					<div
						role="alert"
						className="flex items-center gap-2 rounded-lg bg-red-950 px-3 py-2 text-red-200 [&_svg]:size-4 [&_svg]:shrink-0"
					>
						<CircleAlertIcon aria-hidden /> {task.error}
					</div>
				)}
				{!now && !error && <Waiting />}
				{now && (
					<>
						<div className="grid gap-2">
							<input
								aria-label="Title"
								maxLength={64}
								readOnly={locked}
								autoFocus={!name}
								placeholder="Name this skill"
								className="placeholder:text-muted-foreground/60 w-full bg-transparent text-2xl font-semibold tracking-tight outline-none focus-visible:shadow-none"
								value={now.title}
								onChange={event =>
									change({ title: event.target.value })
								}
							/>
							<textarea
								aria-label="When it’s used"
								maxLength={1000}
								readOnly={locked}
								rows={1}
								placeholder="When should it be used? Such as: when someone asks for this week’s sales numbers."
								className="text-muted-foreground placeholder:text-muted-foreground/60 focus:text-foreground field-sizing-content w-full resize-none bg-transparent leading-5 outline-none focus-visible:shadow-none"
								value={now.description}
								onChange={event =>
									change({
										description: event.target.value.replace(
											/\n/g,
											" ",
										),
									})
								}
							/>
							{!!sharing.length && (
								<p className="flex flex-wrap gap-1.5">
									{sharing.map(share => (
										<Tag
											key={share.id}
											tone="blue"
											icon={<UsersIcon />}
										>
											{share.to} ·{" "}
											{share.using
												? `${count(share.using, "person", "people")} using it`
												: "not added yet"}
										</Tag>
									))}
								</p>
							)}
							{locked && (
								<p className="text-muted-foreground text-[13px]">
									This one comes from somewhere else, so it
									can’t be changed here.
								</p>
							)}
						</div>
						<MarkdownEditor
							ariaLabel="Steps"
							placeholder="Write the steps, one after another."
							readOnly={locked}
							value={now.steps}
							onChange={steps => change({ steps })}
							onSave={save}
						/>
					</>
				)}
			</main>
		</>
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
	mark,
	name,
	tags,
	about,
	onOpen,
	children,
}: {
	mark: ReactNode
	name: string
	tags?: ReactNode
	about: string
	onOpen: () => void
	children?: ReactNode
}) {
	return (
		<li className="hover:bg-foreground/[0.03] relative flex items-center gap-3.5 p-4 transition-colors">
			{mark}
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
				<p
					className="text-muted-foreground truncate text-[13px] leading-[18px]"
					title={about}
				>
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

export function Skills({ bot, name }: { bot: string; name: string }) {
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
		<Button size="sm" onClick={() => go(NEW)}>
			<PlusIcon /> New skill
		</Button>
	)
	const from = (skill: Shared) =>
		`${skill.from}${skill.where ? ` in ${skill.where}` : ""}`
	const dialogs = (
		<>
			{open?.is === "look" && (
				<Look
					skill={open.skill}
					onDrop={() => setOpen({ is: "drop", skill: open.skill })}
					{...done}
				/>
			)}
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
						drafts.delete(open.name)
						forget(`/api/skills/own?name=${open.name}`)
						await load()
						if (name === open.name) go("/skills", true)
					}}
				>
					The skill and its files are deleted. This can’t be undone.
					Copies you’ve shared stay shared.
				</Confirm>
			)}
			{open?.is === "logo" && (
				<LogoEdit
					of={{ kind: "skill", id: open.skill.name }}
					title={titled(open.skill.name)}
					logo={open.skill.logo}
					{...done}
				>
					<span className="font-semibold">
						{titled(open.skill.name).charAt(0)}
					</span>
				</LogoEdit>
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
		</>
	)
	if (name)
		return (
			<>
				<Editor
					key={name}
					name={name === NEW.split("/")[2] ? null : name}
					skill={own.find(skill => skill.name === name)}
					sharing={
						data?.sharing.filter(share => share.name === name) ?? []
					}
					onDone={load}
					open={setOpen}
				/>
				{dialogs}
			</>
		)
	return (
		<Page title="Skills" action={add}>
			{error && <LoadFailed retry={load}>{error}</LoadFailed>}
			{!data && !error && <SkeletonRows rows={4} />}
			{!!offers.length && (
				<Section title="Waiting for you" count={offers.length}>
					{offers.map(skill => (
						<Row
							key={skill.id}
							mark={<Initials name={skill.from} large />}
							name={skill.name}
							tags={
								!!skill.scripts && (
									<Tag tone="amber">Runs code</Tag>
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
												mark={
													<OwnLogo logo={skill.logo}>
														<Mark
															tone={toneOf(
																skill.name,
															)}
														>
															{titled(
																skill.name,
															).charAt(0)}
														</Mark>
													</OwnLogo>
												}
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
													go(`/skills/${skill.name}`)
												}
											>
												<More
													label={titled(skill.name)}
												>
													{!skill.linked && (
														<>
															<DropdownMenuItem
																onClick={() =>
																	go(
																		`/skills/${skill.name}`,
																	)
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
													<DropdownMenuItem
														onClick={() =>
															setOpen({
																is: "logo",
																skill,
															})
														}
													>
														<ImageIcon /> Change
														logo…
													</DropdownMenuItem>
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
												mark={
													<Initials
														name={skill.from}
														large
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
					) : query ? (
						<NoMatch
							what="skills"
							query={query}
							clear={() => setQuery("")}
						/>
					) : (
						<p className="text-muted-foreground py-10 text-center">
							None of your own yet.
						</p>
					)}
				</div>
			)}
			{dialogs}
		</Page>
	)
}
