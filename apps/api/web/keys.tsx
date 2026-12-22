/** Keys, like a shared vault: see, copy, replace and share them. Values load only when asked for. */
import { type ReactNode, useEffect, useRef, useState } from "react"
import { Share } from "./share"
import { ask, Dialog, Failed, useData, useTask } from "./ui"

type Own = { name: string; note: string; shares: { id: string; to: string }[] }
type Shared = {
	id: string
	name: string
	note: string
	from: string
	where: string
	removed: boolean
	own: boolean
}
type Open =
	| { is: "save"; replace: Own | null }
	| { is: "share"; key: Own }
	| { is: "remove"; key: Own }
	| { is: "stop"; key: Own; share: Own["shares"][number] }

/** Shown keys hide themselves, in case someone walks up to the screen. */
const SHOWN_MS = 30_000

/** One key: hidden until they press Reveal; Copy never shows it. */
function Key({
	which,
	name,
	about,
	children,
}: {
	which: { name: string } | { id: string }
	name: string
	about: ReactNode
	children: ReactNode
}) {
	const [value, setValue] = useState<string | null>(null)
	const [copied, setCopied] = useState(false)
	const timer = useRef(0)
	const task = useTask()
	useEffect(() => () => clearTimeout(timer.current), [])
	const read = async () =>
		(await ask<{ value: string }>("/api/keys/reveal", which)).value
	const reveal = () => {
		clearTimeout(timer.current)
		if (value !== null) return setValue(null)
		void task.run(async () => {
			setValue(await read())
			timer.current = window.setTimeout(() => setValue(null), SHOWN_MS)
		})
	}
	const copy = () =>
		task.run(async () => {
			await navigator.clipboard
				.writeText(value ?? (await read()))
				.catch(() => {
					throw new Error("Couldn’t copy. Reveal it instead.")
				})
			setCopied(true)
			setTimeout(() => setCopied(false), 1500)
		})
	return (
		<li>
			<div>
				<strong className="mono">{name}</strong>
				<p className="mono value">{value ?? "••••••••••••"}</p>
				{about}
				<Failed>{task.error}</Failed>
			</div>
			<div className="row-actions">
				<button
					type="button"
					className="button small"
					disabled={task.busy}
					onClick={reveal}
				>
					{value === null ? "Reveal" : "Hide"}
				</button>
				<button
					type="button"
					className="button small"
					disabled={task.busy}
					onClick={copy}
				>
					{copied ? "Copied" : "Copy"}
				</button>
				{children}
			</div>
		</li>
	)
}

type Done = { onClose: () => void; onDone: () => Promise<void> }

function Save({ replace, onClose, onDone }: { replace: Own | null } & Done) {
	const task = useTask()
	return (
		<Dialog
			title={replace ? `Replace ${replace.name}` : "Add a key"}
			about={
				replace?.shares.length
					? "Everyone you share it with gets the new one."
					: undefined
			}
			onClose={onClose}
		>
			<form
				id="key"
				autoComplete="off"
				onSubmit={event => {
					event.preventDefault()
					const form = new FormData(event.currentTarget)
					void task.run(async () => {
						await ask("/api/keys/save", {
							name: replace?.name ?? form.get("name"),
							note: form.get("note"),
							value: form.get("value"),
							replace: !!replace,
						})
						await onDone()
						onClose()
					})
				}}
			>
				{!replace && (
					<label>
						Name
						<input
							name="name"
							required
							maxLength={64}
							pattern="[A-Z][A-Z0-9_]*"
							title="Capitals, digits and _"
							placeholder="GITHUB_TOKEN"
							className="mono"
						/>
					</label>
				)}
				<label>
					Key
					<input
						name="value"
						type="password"
						required
						autoComplete="new-password"
						className="mono"
					/>
				</label>
				<label>
					What it’s for
					<input
						name="note"
						maxLength={200}
						defaultValue={replace?.note}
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
					form="key"
					className="button primary"
					disabled={task.busy}
				>
					{replace ? "Replace" : "Add"}
				</button>
			</div>
		</Dialog>
	)
}

function Confirm({
	title,
	about,
	action,
	run,
	onClose,
	onDone,
}: {
	title: string
	about: string
	action: string
	run: () => Promise<unknown>
} & Done) {
	const task = useTask()
	return (
		<Dialog title={title} about={about} onClose={onClose}>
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
							await run()
							await onDone()
							onClose()
						})
					}
				>
					{action}
				</button>
			</div>
		</Dialog>
	)
}

export function Keys() {
	const { data, error, load } = useData<{ own: Own[]; shared: Shared[] }>(
		"/api/keys",
	)
	const [open, setOpen] = useState<Open | null>(null)
	const task = useTask()
	const done = { onClose: () => setOpen(null), onDone: load }
	const choose = (key: Shared, add: boolean) =>
		task.run(async () => {
			await ask("/api/keys/choose", { id: key.id, add })
			await load()
		})
	const shared = data?.shared.filter(key => !key.removed) ?? []
	const removed = data?.shared.filter(key => key.removed) ?? []
	return (
		<main className="page scroll">
			<div className="column">
				<div className="head">
					<h1>Keys</h1>
					<button
						type="button"
						className="button small"
						onClick={() => setOpen({ is: "save", replace: null })}
					>
						Add key
					</button>
				</div>
				<Failed>{error || task.error}</Failed>
				{!data && !error && <p className="muted">Loading…</p>}
				{!!shared.length && (
					<>
						<h2>Shared with you</h2>
						<ul className="list">
							{shared.map(key => (
								<Key
									key={key.id}
									which={{ id: key.id }}
									name={key.name}
									about={
										<>
											<p>{key.note}</p>
											<small>
												From {key.from}
												{key.where && `, ${key.where}`}
												{key.own &&
													(key.where
														? ` · Used in ${key.where}; yours everywhere else`
														: " · Yours is used instead")}
											</small>
										</>
									}
								>
									<button
										type="button"
										className="button small"
										disabled={task.busy}
										onClick={() => choose(key, false)}
									>
										Remove
									</button>
								</Key>
							))}
						</ul>
					</>
				)}
				{data && (
					<>
						<h2>Yours</h2>
						{data.own.length ? (
							<ul className="list">
								{data.own.map(key => (
									<Key
										key={key.name}
										which={{ name: key.name }}
										name={key.name}
										about={
											<>
												<p>{key.note}</p>
												{key.shares.map(share => (
													<small key={share.id}>
														Shared with {share.to}{" "}
														<button
															type="button"
															className="link"
															onClick={() =>
																setOpen({
																	is: "stop",
																	key,
																	share,
																})
															}
														>
															Stop
														</button>
													</small>
												))}
											</>
										}
									>
										<button
											type="button"
											className="button small"
											onClick={() =>
												setOpen({ is: "share", key })
											}
										>
											Share
										</button>
										<button
											type="button"
											className="button small"
											onClick={() =>
												setOpen({
													is: "save",
													replace: key,
												})
											}
										>
											Replace
										</button>
										<button
											type="button"
											className="button small"
											onClick={() =>
												setOpen({ is: "remove", key })
											}
										>
											Remove
										</button>
									</Key>
								))}
							</ul>
						) : (
							<p className="muted">
								No keys yet. Commands use a key by its name, so
								its value stays out of the chat.
							</p>
						)}
					</>
				)}
				{!!removed.length && (
					<>
						<h2>Removed</h2>
						<ul className="list">
							{removed.map(key => (
								<li key={key.id}>
									<div>
										<strong className="mono">
											{key.name}
										</strong>
										<p>From {key.from}</p>
									</div>
									<div className="row-actions">
										<button
											type="button"
											className="button small"
											disabled={task.busy}
											onClick={() => choose(key, true)}
										>
											Add
										</button>
									</div>
								</li>
							))}
						</ul>
					</>
				)}
			</div>
			{open?.is === "save" && <Save replace={open.replace} {...done} />}
			{open?.is === "share" && (
				<Share
					kind="key"
					name={open.key.name}
					about="They can see, copy and use it. If you replace it, they get the new one."
					note={open.key.note}
					{...done}
				/>
			)}
			{open?.is === "remove" && (
				<Confirm
					title={`Remove ${open.key.name}?`}
					about={
						open.key.shares.length
							? "This deletes your key and stops sharing it. It can’t be undone. People may have copied it, so replace it with the provider too."
							: "This deletes the key. It can’t be undone."
					}
					action="Remove"
					run={async () => {
						for (const share of open.key.shares)
							await ask("/api/skills/stop", { id: share.id })
						await ask("/api/keys/remove", { name: open.key.name })
					}}
					{...done}
				/>
			)}
			{open?.is === "stop" && (
				<Confirm
					title={`Stop sharing ${open.key.name}?`}
					about={`It’s removed for ${open.share.to}. They may have copied it, so replace it with the provider too.`}
					action="Stop sharing"
					run={() => ask("/api/skills/stop", { id: open.share.id })}
					{...done}
				/>
			)}
		</main>
	)
}
