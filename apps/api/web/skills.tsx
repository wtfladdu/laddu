/**
 * Skills: what others offer, what the person has, and what they share. A shared skill runs with
 * their own access, so its files are shown before it's added, and changes before it's updated.
 */
import { type FormEvent, type ReactNode, useState } from "react"
import { Share } from "./share"
import { ask, count, Dialog, Failed, useData, useTask } from "./lib"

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
type Overview = {
	own: { name: string; description: string; linked: boolean }[]
	shared: Shared[]
	sharing: Sharing[]
}
type Open =
	| { is: "look"; skill: Shared }
	| { is: "edit"; name: string | null }
	| { is: "share"; name: string }
	| { is: "remove"; name: string }
	| { is: "drop"; skill: Shared }
	| { is: "stop"; share: Sharing }

function Item({
	name,
	badge,
	children,
	actions,
}: {
	name: string
	badge?: string | false
	children: ReactNode
	actions: ReactNode
}) {
	return (
		<li>
			<div>
				<strong>{name}</strong>
				{badge && <span className="badge">{badge}</span>}
				<p>{children}</p>
			</div>
			<div className="row-actions">{actions}</div>
		</li>
	)
}

/** A skill's files: what's in them, or what an update changes. */
function Files({ files }: { files: ShownFile[] }) {
	return (
		<div className="files">
			{files.map(file => (
				<section key={file.path}>
					<h3>
						{file.path}
						{file.script && <span className="badge">Script</span>}
						{file.is !== "same" && (
							<span className="badge">
								{file.is[0]!.toUpperCase() + file.is.slice(1)}
							</span>
						)}
					</h3>
					{file.lines ? (
						<pre tabIndex={0}>
							{file.lines.map((line, index) => (
								<span key={index} className={line.is}>
									{line.is === "added"
										? "+ "
										: line.is === "removed"
											? "- "
											: "  "}
									{line.text}
									{"\n"}
								</span>
							))}
						</pre>
					) : (
						<p>This file can’t be shown here.</p>
					)}
				</section>
			))}
		</div>
	)
}
type ShownFile = {
	path: string
	is: "same" | "added" | "changed" | "removed"
	script: boolean
	lines: { is: "same" | "added" | "removed"; text: string }[] | null
}

type Done = { onClose: () => void; onDone: () => Promise<void> }

/** Adding, updating, or just reading a shared skill. */
function Look({ skill, onClose, onDone }: { skill: Shared } & Done) {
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
		<Dialog
			wide
			title={update ? `Update ${skill.name}` : skill.name}
			about={
				update
					? `What ${skill.from} changed. It runs with your access.`
					: `From ${skill.from}. It runs with your access.`
			}
			onClose={onClose}
		>
			{data ? <Files files={data.files} /> : !error && <p>Loading…</p>}
			<Failed>{task.error || error}</Failed>
			<div className="actions">
				<button type="button" className="button" onClick={onClose}>
					{has && !update ? "Close" : "Not now"}
				</button>
				{has && !update && (
					<button
						type="button"
						className="button"
						disabled={task.busy || !data}
						onClick={() =>
							act("/api/skills/copy", { id: skill.id })
						}
					>
						Make my own copy
					</button>
				)}
				{(!has || update) && (
					<button
						type="button"
						className="button primary"
						disabled={task.busy || !data}
						onClick={() =>
							act("/api/skills/add", {
								id: skill.id,
								version: data!.version,
							})
						}
					>
						{update ? "Update" : "Add"}
					</button>
				)}
			</div>
		</Dialog>
	)
}

function Edit({ name, onClose, onDone }: { name: string | null } & Done) {
	const { data, error } = useData<{
		text?: string
		description: string
		steps: string
	}>(name ? `/api/skills/own?name=${name}` : "/api/skills")
	const task = useTask()
	const save = (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault()
		const form = new FormData(event.currentTarget)
		void task.run(async () => {
			await ask("/api/skills/save", {
				name: name ?? form.get("name"),
				description: form.get("description"),
				steps: form.get("steps"),
				...(name ? { before: data!.text } : {}),
			})
			await onDone()
			onClose()
		})
	}
	return (
		<Dialog wide title={name ?? "New skill"} onClose={onClose}>
			{!data ? (
				!error && <p>Loading…</p>
			) : (
				<form id="skill" onSubmit={save}>
					{!name && (
						<label>
							Name
							<input
								name="name"
								required
								maxLength={64}
								placeholder="weekly-sales-report"
								autoComplete="off"
							/>
						</label>
					)}
					<label>
						When to use it
						<textarea
							name="description"
							required
							rows={2}
							maxLength={1000}
							defaultValue={name ? data.description : ""}
						/>
					</label>
					<label>
						Steps
						<textarea
							name="steps"
							required
							rows={14}
							className="mono"
							defaultValue={name ? data.steps : ""}
						/>
					</label>
				</form>
			)}
			<Failed>{task.error || error}</Failed>
			<div className="actions">
				<button type="button" className="button" onClick={onClose}>
					Cancel
				</button>
				<button
					type="submit"
					form="skill"
					className="button primary"
					disabled={task.busy || !data}
				>
					Save
				</button>
			</div>
		</Dialog>
	)
}

function Stop({ share, onClose, onDone }: { share: Sharing } & Done) {
	const [recall, setRecall] = useState(false)
	const task = useTask()
	return (
		<Dialog
			title={`Stop sharing ${share.name}?`}
			about="Nobody new can add it. People who added it keep their copy, without updates."
			onClose={onClose}
		>
			{share.using > 0 && (
				<label className="check">
					<input
						type="checkbox"
						checked={recall}
						onChange={event => setRecall(event.target.checked)}
					/>
					Also remove it from {count(share.using, "person", "people")}{" "}
					who added it
				</label>
			)}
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
							await ask("/api/skills/stop", {
								id: share.id,
								recall,
							})
							await onDone()
							onClose()
						})
					}
				>
					Stop sharing
				</button>
			</div>
		</Dialog>
	)
}

function Confirm({
	title,
	about,
	action,
	path,
	body,
	onClose,
	onDone,
}: {
	title: string
	about: string
	action: string
	path: string
	body: object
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
							await ask(path, body)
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

export function Skills() {
	const { data, error, load } = useData<Overview>("/api/skills")
	const [open, setOpen] = useState<Open | null>(null)
	const task = useTask()
	const done = { onClose: () => setOpen(null), onDone: load }
	const offers = data?.shared.filter(
		skill => skill.have === null && !skill.declined,
	)
	const declined = data?.shared.filter(
		skill => skill.have === null && skill.declined,
	)
	const added = data?.shared.filter(skill => skill.have !== null)
	const from = (skill: Shared) =>
		`${skill.from}${skill.where ? `, ${skill.where}` : ""}`
	const look = (skill: Shared, label: string, primary = false) => (
		<button
			type="button"
			className={primary ? "button small primary" : "button small"}
			onClick={() => setOpen({ is: "look", skill })}
		>
			{label}
		</button>
	)

	return (
		<main className="page scroll">
			<div className="column">
				<div className="head">
					<h1>Skills</h1>
					<button
						type="button"
						className="button small"
						onClick={() => setOpen({ is: "edit", name: null })}
					>
						New skill
					</button>
				</div>
				{error && (
					<div className="problem">
						<Failed>{error}</Failed>
						<button
							type="button"
							className="button small"
							onClick={load}
						>
							Try again
						</button>
					</div>
				)}
				<Failed>{task.error}</Failed>
				{!data && !error && <p className="muted">Loading…</p>}
				{!!offers?.length && (
					<>
						<h2>Shared with you</h2>
						<ul className="list">
							{offers.map(skill => (
								<Item
									key={skill.id}
									name={skill.name}
									actions={
										<>
											<button
												type="button"
												className="button small"
												disabled={task.busy}
												onClick={() =>
													task.run(async () => {
														await ask(
															"/api/skills/drop",
															{ id: skill.id },
														)
														await load()
													})
												}
											>
												Decline
											</button>
											{look(skill, "Review", true)}
										</>
									}
								>
									{skill.note || skill.description}
									<small>
										{from(skill)} ·{" "}
										{count(skill.files, "file")}
										{skill.scripts
											? `, ${count(skill.scripts, "script")}`
											: ""}
									</small>
								</Item>
							))}
						</ul>
					</>
				)}
				{data && (
					<>
						<h2>Yours</h2>
						{data.own.length || added!.length ? (
							<ul className="list">
								{added!.map(skill => (
									<Item
										key={skill.id}
										name={skill.name}
										badge={
											skill.version > skill.have! &&
											"Update available"
										}
										actions={
											<>
												<button
													type="button"
													className="button small"
													onClick={() =>
														setOpen({
															is: "drop",
															skill,
														})
													}
												>
													Remove
												</button>
												{skill.version > skill.have!
													? look(
															skill,
															"See changes",
															true,
														)
													: look(skill, "View")}
											</>
										}
									>
										{skill.description}
										<small>
											From {from(skill)}
											{skill.stopped &&
												" · No longer shared, so it won’t get updates"}
											{skill.shadowed &&
												" · Another skill with this name is used instead"}
										</small>
									</Item>
								))}
								{data.own.map(skill => (
									<Item
										key={skill.name}
										name={skill.name}
										actions={
											<>
												<button
													type="button"
													className="button small"
													onClick={() =>
														setOpen({
															is: "remove",
															name: skill.name,
														})
													}
												>
													Remove
												</button>
												{!skill.linked && (
													<>
														<button
															type="button"
															className="button small"
															onClick={() =>
																setOpen({
																	is: "share",
																	name: skill.name,
																})
															}
														>
															Share
														</button>
														<button
															type="button"
															className="button small"
															onClick={() =>
																setOpen({
																	is: "edit",
																	name: skill.name,
																})
															}
														>
															Edit
														</button>
													</>
												)}
											</>
										}
									>
										{skill.description}
									</Item>
								))}
							</ul>
						) : (
							<p className="muted">
								No skills yet. New ones also appear here as the
								bot learns your work.
							</p>
						)}
					</>
				)}
				{!!data?.sharing.length && (
					<>
						<h2>Shared by you</h2>
						<ul className="list">
							{data.sharing.map(share => (
								<Item
									key={share.id}
									name={share.name}
									actions={
										<button
											type="button"
											className="button small"
											onClick={() =>
												setOpen({ is: "stop", share })
											}
										>
											Stop sharing
										</button>
									}
								>
									With {share.to} · version {share.version} ·{" "}
									{count(share.using, "person", "people")}{" "}
									added it
								</Item>
							))}
						</ul>
					</>
				)}
				{!!declined?.length && (
					<>
						<h2>Declined or removed</h2>
						<ul className="list">
							{declined.map(skill => (
								<Item
									key={skill.id}
									name={skill.name}
									actions={look(skill, "Review")}
								>
									From {from(skill)}
								</Item>
							))}
						</ul>
					</>
				)}
			</div>
			{open?.is === "look" && <Look skill={open.skill} {...done} />}
			{open?.is === "edit" && <Edit name={open.name} {...done} />}
			{open?.is === "share" && (
				<Share kind="skill" name={open.name} {...done} />
			)}
			{open?.is === "remove" && (
				<Confirm
					title={`Remove ${open.name}?`}
					about="This deletes the skill and its files. It can’t be undone. Copies you’ve shared stay shared."
					action="Remove"
					path="/api/skills/remove"
					body={{ name: open.name }}
					{...done}
				/>
			)}
			{open?.is === "drop" && (
				<Confirm
					title={`Remove ${open.skill.name}?`}
					about={
						open.skill.stopped
							? `${open.skill.from} no longer shares it, so you can’t add it again. Make your own copy first if you might need it.`
							: `You can add it again while ${open.skill.from} shares it.`
					}
					action="Remove"
					path="/api/skills/drop"
					body={{ id: open.skill.id }}
					{...done}
				/>
			)}
			{open?.is === "stop" && <Stop share={open.share} {...done} />}
		</main>
	)
}
