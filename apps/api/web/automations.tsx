/** Automations and scheduled tasks: what they do, whose account they run on, and who can edit them. */
import { useState } from "react"
import { ask, Dialog, Failed, Pick, Switch, useData, useTask } from "./lib"

type Item = {
	kind: "rule" | "job"
	id: string
	name: string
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
	is: "edit" | "share" | "remove" | "review" | "takeover"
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

function Footer({
	busy,
	action,
	danger,
	form,
	onClose,
	onAct,
}: {
	busy: boolean
	action: string
	danger?: boolean
	form?: string
	onClose: () => void
	onAct?: () => void
}) {
	return (
		<div className="actions">
			<button type="button" className="button" onClick={onClose}>
				Cancel
			</button>
			<button
				type={form ? "submit" : "button"}
				form={form}
				className={danger ? "button danger" : "button primary"}
				disabled={busy}
				onClick={onAct}
			>
				{action}
			</button>
		</div>
	)
}

function Edit({ item, onClose, onDone }: Done) {
	const task = useTask()
	return (
		<Dialog
			wide
			title={item.name}
			about={
				item.runsAsMe
					? item.when
					: `It runs as ${item.runner}, who approves the change first.`
			}
			onClose={onClose}
		>
			<form
				id="edit"
				onSubmit={event => {
					event.preventDefault()
					const text = new FormData(event.currentTarget).get("text")
					void task.run(async () => {
						await ask("/api/automations/edit", {
							...of(item),
							text,
						})
						await onDone()
						onClose()
					})
				}}
			>
				<label>
					What it does
					<textarea
						name="text"
						required
						rows={10}
						maxLength={4000}
						defaultValue={item.text ?? ""}
					/>
				</label>
			</form>
			<Failed>{task.error}</Failed>
			<Footer
				busy={task.busy}
				form="edit"
				action={item.runsAsMe ? "Save" : "Ask to change"}
				onClose={onClose}
			/>
		</Dialog>
	)
}

function Share({ item, onClose, onDone }: Done) {
	const { data, error } = useData<{ id: string; name: string }[]>(
		`/api/automations/people?id=${item.id}`,
	)
	const [editors, setEditors] = useState(item.editors)
	const task = useTask()
	const run = (path: string, body: object) =>
		task.run(async () => {
			await ask(path, { ...of(item), ...body })
			await onDone()
			onClose()
		})
	return (
		<Dialog
			title={`Share editing of ${item.name}`}
			about={`Everyone in ${item.channel} can see it, pause it or take it over. People you pick can also change it. It keeps running as ${item.runsAsMe ? "you, and you approve" : `${item.runner}, who approves`} new instructions first.`}
			onClose={onClose}
		>
			<form
				id="editors"
				onSubmit={event => {
					event.preventDefault()
					void run("/api/automations/share", { editors })
				}}
			>
				<Pick
					label="Can edit"
					placeholder={data ? "Add…" : "Loading…"}
					options={[{ label: item.channel, options: data ?? [] }]}
					chosen={editors.filter(id => data?.some(p => p.id === id))}
					onChange={setEditors}
				/>
			</form>
			<Failed>{task.error || error}</Failed>
			<div className="actions">
				{item.shared && item.mine && (
					<button
						type="button"
						className="button start"
						disabled={task.busy}
						onClick={() => run("/api/automations/unshare", {})}
					>
						Stop sharing
					</button>
				)}
				<button type="button" className="button" onClick={onClose}>
					Cancel
				</button>
				<button
					type="submit"
					form="editors"
					className="button primary"
					disabled={task.busy || !data}
				>
					{item.shared ? "Save" : "Share"}
				</button>
			</div>
		</Dialog>
	)
}

function Review({ item, onClose, onDone }: Done) {
	const task = useTask()
	const decide = (approved: boolean) =>
		task.run(async () => {
			await ask("/api/automations/decide", {
				...of(item),
				change: item.pending!.id,
				approved,
			})
			await onDone()
			onClose()
		})
	return (
		<Dialog
			wide
			title={item.name}
			about={`${item.pending!.by} wants to change what this does. It runs with your access.`}
			onClose={onClose}
		>
			<div className="files">
				<section>
					<h3>Now</h3>
					<pre className="wrap">{item.text}</pre>
				</section>
				<section>
					<h3>New</h3>
					<pre className="wrap">{item.pending!.text}</pre>
				</section>
			</div>
			<Failed>{task.error}</Failed>
			<div className="actions">
				<button
					type="button"
					className="button"
					disabled={task.busy}
					onClick={() => decide(false)}
				>
					Deny
				</button>
				<button
					type="button"
					className="button primary"
					disabled={task.busy}
					onClick={() => decide(true)}
				>
					Approve
				</button>
			</div>
		</Dialog>
	)
}

function Confirm({
	item,
	title,
	about,
	action,
	path,
	danger,
	onClose,
	onDone,
}: Done & {
	title: string
	about: string
	action: string
	path: string
	danger?: boolean
}) {
	const task = useTask()
	return (
		<Dialog title={title} about={about} onClose={onClose}>
			<Failed>{task.error}</Failed>
			<Footer
				busy={task.busy}
				action={action}
				danger={danger}
				onClose={onClose}
				onAct={() =>
					void task.run(async () => {
						await ask(path, of(item))
						await onDone()
						onClose()
					})
				}
			/>
		</Dialog>
	)
}

export function Automations({ bot }: { bot: string }) {
	const { data, error, load } = useData<Item[]>("/api/automations")
	const [open, setOpen] = useState<Open | null>(null)
	const task = useTask()
	const row = (item: Item) => {
		const show = (is: Open["is"]) => () => setOpen({ is, item })
		return (
			<li key={item.id}>
				<div>
					<strong>{item.name}</strong>
					{item.pending && (
						<span className="badge">
							{item.pending.mine
								? "Needs your OK"
								: `Waiting for ${item.runner}`}
						</span>
					)}
					<p>
						{item.when}
						{item.next &&
							item.on &&
							` · next ${when.format(new Date(item.next))}`}
					</p>
					{item.shared && (
						<small>
							Runs as {item.runsAsMe ? "you" : item.runner}
							{!item.mine && ` · Owned by ${item.owner}`}
							{!!item.editorNames.length &&
								` · ${item.editorNames.join(", ")} can edit`}
						</small>
					)}
				</div>
				<div className="row-actions">
					{item.pending?.mine && (
						<button
							type="button"
							className="button small primary"
							onClick={show("review")}
						>
							Review
						</button>
					)}
					{item.canEdit && (
						<button
							type="button"
							className="button small"
							onClick={show("remove")}
						>
							Remove
						</button>
					)}
					{(item.shared ? item.canEdit : item.shareable) && (
						<button
							type="button"
							className="button small"
							onClick={show("share")}
						>
							Share editing
						</button>
					)}
					{item.shared && !item.runsAsMe && (
						<button
							type="button"
							className="button small"
							onClick={show("takeover")}
						>
							Run as me
						</button>
					)}
					{item.canEdit && item.text !== null && (
						<button
							type="button"
							className="button small"
							onClick={show("edit")}
						>
							Edit
						</button>
					)}
					<Switch
						label={item.name}
						on={item.on}
						disabled={task.busy}
						onChange={on =>
							task.run(async () => {
								await ask("/api/automations/toggle", {
									...of(item),
									on,
								})
								await load()
							})
						}
					/>
				</div>
			</li>
		)
	}
	const group = (title: string, items: Item[]) =>
		!!items.length && (
			<>
				<h2>{title}</h2>
				<ul className="list">{items.map(row)}</ul>
			</>
		)
	const done = { onClose: () => setOpen(null), onDone: load }
	const own = data?.filter(item => !item.shared) ?? []
	return (
		<main className="page scroll">
			<div className="column">
				<div className="head">
					<h1>Automations</h1>
				</div>
				<Failed>{error || task.error}</Failed>
				{!data && !error && <p className="muted">Loading…</p>}
				{group(
					"Shared in your channels",
					data?.filter(item => item.shared) ?? [],
				)}
				{group(
					"When something happens",
					own.filter(item => item.kind === "rule"),
				)}
				{group(
					"On a schedule",
					own.filter(item => item.kind === "job"),
				)}
				{data && (
					<p className="muted">
						{data.length ? "To add one, ask" : "None yet. Ask"}{" "}
						{bot} in Slack, such as “every Monday at 9, summarise
						#sales”.
					</p>
				)}
			</div>
			{open?.is === "edit" && <Edit item={open.item} {...done} />}
			{open?.is === "share" && <Share item={open.item} {...done} />}
			{open?.is === "review" && <Review item={open.item} {...done} />}
			{open?.is === "takeover" && (
				<Confirm
					item={open.item}
					title={`Run ${open.item.name} as you?`}
					about={`It will use your access and your plan instead of ${open.item.runner}’s. What it does now: ${open.item.text ?? open.item.when}`}
					action="Run as me"
					path="/api/automations/takeover"
					{...done}
				/>
			)}
			{open?.is === "remove" && (
				<Confirm
					item={open.item}
					danger
					title={`Remove ${open.item.name}?`}
					about={
						open.item.shared
							? `It stops for everyone in ${open.item.channel}. This can’t be undone.`
							: "It won’t run again. This can’t be undone."
					}
					action="Remove"
					path="/api/automations/remove"
					{...done}
				/>
			)}
		</main>
	)
}
