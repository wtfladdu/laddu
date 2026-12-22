/** What's remembered about the person, for them to check, correct and forget. */
import { useState } from "react"
import { ask, Dialog, Failed, useData, useTask } from "./lib"

type Store = "user" | "notes"
type Open = { is: "edit"; store: Store; was: string | null } | { is: "clear" }

function Edit({
	store,
	was,
	onClose,
	onDone,
}: {
	store: Store
	was: string | null
	onClose: () => void
	onDone: () => Promise<void>
}) {
	const task = useTask()
	return (
		<Dialog title={was ? "Edit memory" : "Add memory"} onClose={onClose}>
			<form
				id="memory"
				onSubmit={event => {
					event.preventDefault()
					const entry = new FormData(event.currentTarget).get("entry")
					void task.run(async () => {
						await ask("/api/memory/save", {
							store,
							entry,
							...(was ? { was } : {}),
						})
						await onDone()
						onClose()
					})
				}}
			>
				<label>
					{store === "user" ? "About you" : "Note"}
					<textarea
						name="entry"
						required
						rows={4}
						defaultValue={was ?? ""}
					/>
				</label>
			</form>
			<Failed>{task.error}</Failed>
			<div className="actions">
				<button type="button" className="button" onClick={onClose}>
					Cancel
				</button>
				<button
					type="submit"
					form="memory"
					className="button primary"
					disabled={task.busy}
				>
					Save
				</button>
			</div>
		</Dialog>
	)
}

function Clear({
	onClose,
	onDone,
}: {
	onClose: () => void
	onDone: () => Promise<void>
}) {
	const task = useTask()
	return (
		<Dialog
			title="Forget everything?"
			about="Everything on this page is deleted and learned again from scratch. This can’t be undone."
			onClose={onClose}
		>
			<Failed>{task.error}</Failed>
			<div className="actions">
				<button type="button" className="button" onClick={onClose}>
					Cancel
				</button>
				<button
					type="button"
					className="button danger"
					disabled={task.busy}
					onClick={() =>
						task.run(async () => {
							await ask("/api/memory/clear", {})
							await onDone()
							onClose()
						})
					}
				>
					Forget everything
				</button>
			</div>
		</Dialog>
	)
}

export function Memory({ bot }: { bot: string }) {
	const { data, error, load } =
		useData<Record<Store, string[]>>("/api/memory")
	const [open, setOpen] = useState<Open | null>(null)
	const task = useTask()
	const done = { onClose: () => setOpen(null), onDone: load }
	const section = (store: Store, title: string, empty: string) => (
		<>
			<div className="head">
				<h2>{title}</h2>
				<button
					type="button"
					className="button small"
					onClick={() => setOpen({ is: "edit", store, was: null })}
				>
					Add
				</button>
			</div>
			{data![store].length ? (
				<ul className="list">
					{data![store].map(entry => (
						<li key={entry}>
							<div>{entry}</div>
							<div className="row-actions">
								<button
									type="button"
									className="button small"
									disabled={task.busy}
									onClick={() =>
										task.run(async () => {
											await ask("/api/memory/forget", {
												store,
												was: entry,
											})
											await load()
										})
									}
								>
									Forget
								</button>
								<button
									type="button"
									className="button small"
									onClick={() =>
										setOpen({
											is: "edit",
											store,
											was: entry,
										})
									}
								>
									Edit
								</button>
							</div>
						</li>
					))}
				</ul>
			) : (
				<p className="muted">{empty}</p>
			)}
		</>
	)
	return (
		<main className="page scroll">
			<div className="column">
				<div className="head">
					<h1>Memory</h1>
					{!!data && !!(data.user.length + data.notes.length) && (
						<button
							type="button"
							className="button small"
							onClick={() => setOpen({ is: "clear" })}
						>
							Forget everything
						</button>
					)}
				</div>
				<Failed>{error || task.error}</Failed>
				{!data && !error && <p className="muted">Loading…</p>}
				{data && (
					<>
						{section(
							"user",
							"About you",
							`Nothing yet. ${bot} saves things as you work together.`,
						)}
						{section("notes", "Notes", "No notes yet.")}
						<p className="muted">
							Changes apply to new conversations.
						</p>
					</>
				)}
			</div>
			{open?.is === "edit" && (
				<Edit store={open.store} was={open.was} {...done} />
			)}
			{open?.is === "clear" && <Clear {...done} />}
		</main>
	)
}
