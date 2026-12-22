/** Lists of people to share with. Each is private to the person who made it. */
import { useState } from "react"
import { ask, Dialog, Failed, Pick, useData, useTask } from "./lib"

export type Targets = {
	everyone: boolean
	groups: { id: string; name: string; members: string[] }[]
	people: { id: string; name: string }[]
	channels: { id: string; name: string }[]
}
type Group = Targets["groups"][number]

function Edit({
	group,
	people,
	onClose,
	onDone,
}: {
	group: Group | null
	people: Targets["people"]
	onClose: () => void
	onDone: () => Promise<void>
}) {
	const [name, setName] = useState(group?.name ?? "")
	const [members, setMembers] = useState(
		(group?.members ?? []).filter(id => people.some(p => p.id === id)),
	)
	const task = useTask()
	return (
		<Dialog
			title={group ? group.name : "New group"}
			about={
				group
					? "Shares that use this group follow it: people you add are asked, people you take out lose access."
					: undefined
			}
			onClose={onClose}
		>
			<form
				id="group"
				onSubmit={event => {
					event.preventDefault()
					void task.run(async () => {
						await ask("/api/skills/group", {
							...(group ? { id: group.id } : {}),
							name,
							members,
						})
						await onDone()
						onClose()
					})
				}}
			>
				<label>
					Name
					<input
						required
						maxLength={40}
						placeholder="CEOs"
						autoComplete="off"
						value={name}
						onChange={event => setName(event.target.value)}
					/>
				</label>
				<Pick
					label="People"
					options={[{ label: "People", options: people }]}
					chosen={members}
					onChange={setMembers}
				/>
			</form>
			<Failed>{task.error}</Failed>
			<div className="actions">
				<button type="button" className="button" onClick={onClose}>
					Cancel
				</button>
				<button
					type="submit"
					form="group"
					className="button primary"
					disabled={task.busy || !members.length}
				>
					Save
				</button>
			</div>
		</Dialog>
	)
}

function Remove({
	group,
	onClose,
	onDone,
}: {
	group: Group
	onClose: () => void
	onDone: () => Promise<void>
}) {
	const task = useTask()
	return (
		<Dialog
			title={`Remove ${group.name}?`}
			about="People lose anything you shared with them only through this group."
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
							await ask("/api/skills/group", { remove: group.id })
							await onDone()
							onClose()
						})
					}
				>
					Remove
				</button>
			</div>
		</Dialog>
	)
}

export function Groups() {
	const { data, error, load } = useData<Targets>("/api/skills/targets")
	const [open, setOpen] = useState<
		| { is: "edit"; group: Group | null }
		| { is: "remove"; group: Group }
		| null
	>(null)
	const nameOf = (id: string) =>
		data?.people.find(person => person.id === id)?.name ??
		"Someone who left"
	const done = { onClose: () => setOpen(null), onDone: load }
	return (
		<main className="page scroll">
			<div className="column">
				<div className="head">
					<h1>Groups</h1>
					<button
						type="button"
						className="button small"
						disabled={!data}
						onClick={() => setOpen({ is: "edit", group: null })}
					>
						New group
					</button>
				</div>
				<Failed>{error}</Failed>
				{!data && !error && <p className="muted">Loading…</p>}
				{data &&
					(data.groups.length ? (
						<ul className="list spaced">
							{data.groups.map(group => (
								<li key={group.id}>
									<div>
										<strong>{group.name}</strong>
										<p>
											{group.members
												.map(nameOf)
												.sort()
												.join(", ")}
										</p>
									</div>
									<div className="row-actions">
										<button
											type="button"
											className="button small"
											onClick={() =>
												setOpen({ is: "remove", group })
											}
										>
											Remove
										</button>
										<button
											type="button"
											className="button small"
											onClick={() =>
												setOpen({ is: "edit", group })
											}
										>
											Edit
										</button>
									</div>
								</li>
							))}
						</ul>
					) : (
						<p className="muted">
							Make a group, such as CEOs, to share with the same
							people again. Only you can see it.
						</p>
					))}
			</div>
			{open?.is === "edit" && (
				<Edit group={open.group} people={data!.people} {...done} />
			)}
			{open?.is === "remove" && <Remove group={open.group} {...done} />}
		</main>
	)
}
