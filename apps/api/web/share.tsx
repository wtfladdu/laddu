/** Who to share with, and exactly who that reaches, side by side. For skills and keys. */
import { GlobeIcon, HashIcon, Loader2Icon, UsersIcon } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import type { Targets } from "./groups"
import { ask, count, useData, useTask } from "./lib"
import { Busy, Faces, Initials, Problem } from "./parts"
import { badge, Choose } from "./picker"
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
type Reach = { people: string[] } & Partial<Preview & KeyReach>
/** Someone, or somewhere, a key is already shared with. */
export type Target = {
	id: string
	name: string
	is: "person" | "channel" | "group" | "everyone"
}
type KeyReach = {
	done: boolean
	ids: string[]
	people: string[]
	lost: string[]
}
type Now = { to: Target[]; except: { id: string; name: string }[] }

export function Share({
	kind,
	name,
	title = name,
	about,
	note: said = "",
	now,
	onClose,
	onDone,
}: {
	kind: "skill" | "key"
	name: string
	title?: string
	about?: string
	note?: string
	/** For a key: who has it already. Taking them out here takes it from them. */
	now?: Now
	onClose: () => void
	onDone: () => Promise<void>
}) {
	const { data, error } = useData<Targets>("/api/skills/targets")
	const [open, setOpen] = useState(true)
	const [to, setTo] = useState(() => now?.to.map(({ id }) => id) ?? [])
	const [except, setExcept] = useState(
		() => now?.except.map(({ id }) => id) ?? [],
	)
	const [note, setNote] = useState(said)
	/** They pressed Share without saying what the key is for. */
	const [missing, setMissing] = useState(false)
	const reason = useRef<HTMLInputElement>(null)
	const [reach, setReach] = useState<Reach | null>(null)
	const [checking, setChecking] = useState(false)
	const [problem, setProblem] = useState("")
	const [changed, setChanged] = useState(false)
	const latest = useRef(0)
	const [list, setList] = useState<"to" | "except" | null>(null)
	const task = useTask()
	const had = now?.to ?? []
	/** What they have it shared with, even if it can't be chosen any more. */
	const withHad = <T extends { id: string; name: string }>(
		found: T[],
		is: Target["is"],
		as: (one: Target) => T,
	) => [
		...found,
		...[
			...had.filter(one => one.is === is),
			...(is === "person"
				? (now?.except ?? []).map(one => ({ ...one, is }))
				: []),
		]
			.filter(
				(one, index, all) =>
					!found.some(({ id }) => id === one.id) &&
					all.findIndex(({ id }) => id === one.id) === index,
			)
			.map(as),
	]
	const people = withHad(data?.people ?? [], "person", one => ({
		...one,
		picture: null,
	})).map(person => ({
		...person,
		icon: <Initials name={person.name} picture={person.picture} />,
	}))
	const wide = to.some(id => !people.some(person => person.id === id))
	const without = wide ? except : []
	const same = (a: string[], b: { id: string }[]) =>
		a.length === b.length && b.every(({ id }) => a.includes(id))
	const unchanged =
		!!now &&
		same(to, now.to) &&
		same(without, now.except) &&
		note.trim() === said.trim()
	const shareKey = (agreed?: string[]) =>
		ask<KeyReach>("/api/keys/share", {
			name,
			to,
			except: without,
			note,
			agreed,
		})
	const draft = (look: boolean) =>
		ask<Preview>("/api/skills/share", {
			look,
			kind,
			name,
			to,
			except: without,
			note,
		})

	// Who it reaches, worked out by the bot (it knows who's in the channel), as they choose.
	useEffect(() => {
		const mine = ++latest.current
		setProblem("")
		setChanged(false)
		if (!to.length && !had.length) {
			setReach(null)
			setChecking(false)
			return
		}
		setChecking(true)
		const timer = setTimeout(async () => {
			try {
				const found = await (kind === "key" ? shareKey() : draft(true))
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

	const share = () => {
		if (kind === "key" && to.length && !note.trim()) {
			setMissing(true)
			return reason.current?.focus()
		}
		return task.run(async () => {
			// They agreed to the people on screen, nobody else.
			if (kind === "key") {
				const answer = await shareKey(reach!.ids)
				if (!answer.done) {
					setReach(answer)
					setChanged(true)
					return
				}
				await onDone()
				return setOpen(false)
			}
			const drafted = await draft(false)
			if (drafted.people.join("\n") !== reach!.people.join("\n")) {
				setReach(drafted)
				setChanged(true)
				return
			}
			const answer = await ask<{ changed?: Preview }>(
				"/api/skills/confirm",
				{ id: drafted.id },
			)
			if (answer.changed) {
				setReach(answer.changed)
				setChanged(true)
				return
			}
			await onDone()
			setOpen(false)
		})
	}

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
					noValidate
					className="grid gap-4"
					onSubmit={event => {
						event.preventDefault()
						if (reach && !checking && !unchanged) void share()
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
								options:
									data?.everyone ||
									had.some(one => one.is === "everyone")
										? [
												{
													id: "everyone",
													name: "Everyone",
													icon: badge(<GlobeIcon />),
													mark: <GlobeIcon />,
												},
											]
										: [],
							},
							{
								label: "Groups",
								options: withHad<{ id: string; name: string }>(
									(data?.groups ?? []).map(group => ({
										id: `group:${group.id}`,
										name: group.name,
									})),
									"group",
									one => one,
								).map(group => ({
									id: group.id,
									name: group.name,
									icon: badge(<UsersIcon />),
									mark: <UsersIcon />,
								})),
							},
							{
								label: "Channels",
								options: withHad<{ id: string; name: string }>(
									data?.channels ?? [],
									"channel",
									one => one,
								).map(channel => ({
									id: channel.id,
									name: channel.name,
									search: `#${channel.name}`,
									icon: badge(<HashIcon />),
									mark: <HashIcon />,
								})),
							},
							{ label: "People", options: people },
						]}
						value={to}
						onChange={setTo}
						alone="everyone"
						open={list === "to"}
						onOpenChange={next => setList(next ? "to" : null)}
					/>
					{wide && (
						<Choose
							label="Except"
							placeholder="Nobody"
							options={[
								{
									label: "People",
									options: people.filter(
										person => !to.includes(person.id),
									),
								},
							]}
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
							ref={reason}
							aria-required={kind === "key"}
							aria-invalid={missing || undefined}
							aria-describedby={
								missing ? "share-note-missing" : undefined
							}
							maxLength={300}
							autoComplete="off"
							placeholder={
								kind === "key"
									? "Such as: looking up company details"
									: "What it does, or what changed"
							}
							value={note}
							onChange={event => {
								setNote(event.target.value)
								setMissing(false)
								task.clear()
							}}
						/>
						{missing && (
							<p
								id="share-note-missing"
								role="alert"
								className="text-destructive text-[13px]"
							>
								Say what it’s for, so they know when to use it.
							</p>
						)}
					</div>
					{(!!to.length || !!had.length) && (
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
											: to.length
												? "Nobody yet"
												: "Only you"}
									</p>
									{reach.people.length ? (
										<Faces names={reach.people} />
									) : (
										!!to.length && (
											<p className="text-muted-foreground text-[13px]">
												{kind === "key"
													? "People who join later will get it."
													: "People who join later will be asked."}
											</p>
										)
									)}
									{!!reach.lost?.length && (
										<p className="text-warning mt-2 text-[13px] leading-[18px]">
											{reach.lost.length > 3
												? count(
														reach.lost.length,
														"person",
														"people",
													)
												: new Intl.ListFormat(
														"en",
													).format(reach.lost)}{" "}
											will lose it, but may have copied
											it. Change it at the service too.
										</p>
									)}
									{kind === "skill" && (
										<p className="text-muted-foreground mt-1 truncate text-[13px]">
											{count(reach.files!.length, "file")}
											: {reach.files!.join(", ")}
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
							Who this reaches just changed. Check it, then try
							again.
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
						disabled={task.busy || checking || !reach || unchanged}
					>
						<Busy on={task.busy} />
						{had.length
							? "Save"
							: reach?.version && reach.version > 1
								? `Share version ${reach.version}`
								: "Share"}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	)
}
