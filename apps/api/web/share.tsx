/** Who, then exactly who that reaches, then Share. For skills and keys. */
import { useState } from "react"
import type { Targets } from "./groups"
import { ask, count, Dialog, Failed, Pick, useData, useTask } from "./ui"

type Preview = {
	id: string
	to: string
	files: string[]
	people: string[]
	version: number
}

export function Share({
	kind,
	name,
	about,
	note: said = "",
	onClose,
	onDone,
}: {
	kind: "skill" | "key"
	name: string
	about?: string
	note?: string
	onClose: () => void
	onDone: () => Promise<void>
}) {
	const { data, error } = useData<Targets>("/api/skills/targets")
	const [to, setTo] = useState<string[]>([])
	const [except, setExcept] = useState<string[]>([])
	const [note, setNote] = useState(said)
	const [preview, setPreview] = useState<Preview | null>(null)
	const [changed, setChanged] = useState(false)
	const task = useTask()
	const people = data?.people ?? []
	const check = () =>
		task.run(async () =>
			setPreview(
				await ask<Preview>("/api/skills/share", {
					kind,
					name,
					to,
					except,
					note,
				}),
			),
		)
	const share = () =>
		task.run(async () => {
			const answer = await ask<{ changed?: Preview }>(
				"/api/skills/confirm",
				{ id: preview!.id },
			)
			if (answer.changed) {
				setPreview(answer.changed)
				setChanged(true)
				return
			}
			await onDone()
			onClose()
		})
	return (
		<Dialog title={`Share ${name}`} about={about} onClose={onClose}>
			{preview ? (
				<div className="summary">
					<strong>{preview.to}</strong>
					<p>
						{preview.people.length
							? `${count(preview.people.length, "person", "people")}: ${preview.people.join(", ")}`
							: "Nobody yet. People who join later will be asked."}
					</p>
					{kind === "skill" && (
						<>
							<strong>
								{count(preview.files.length, "file")}
							</strong>
							<p>{preview.files.join(", ")}</p>
						</>
					)}
				</div>
			) : (
				<form
					id="share"
					onSubmit={event => {
						event.preventDefault()
						void check()
					}}
				>
					<Pick
						label="With"
						placeholder={data ? "Add…" : "Loading…"}
						options={[
							{
								label: "Everyone",
								options: data?.everyone
									? [{ id: "everyone", name: "Everyone" }]
									: [],
							},
							{
								label: "Groups",
								options: (data?.groups ?? []).map(group => ({
									id: `group:${group.id}`,
									name: group.name,
								})),
							},
							{
								label: "Channels",
								options: (data?.channels ?? []).map(
									channel => ({
										id: channel.id,
										name: `#${channel.name}`,
									}),
								),
							},
							{ label: "People", options: people },
						]}
						chosen={to}
						onChange={setTo}
					/>
					{to.some(id => !people.some(p => p.id === id)) && (
						<Pick
							label="Except"
							options={[{ label: "People", options: people }]}
							chosen={except}
							onChange={setExcept}
						/>
					)}
					<label>
						{kind === "key" ? "What it’s for" : "Note (optional)"}
						<input
							required={kind === "key"}
							maxLength={300}
							placeholder={
								kind === "key"
									? undefined
									: "What it’s for, or what changed"
							}
							autoComplete="off"
							value={note}
							onChange={event => setNote(event.target.value)}
						/>
					</label>
				</form>
			)}
			{changed && !task.error && (
				<p role="status">
					Who this reaches just changed. Check it again.
				</p>
			)}
			<Failed>{task.error || error}</Failed>
			<div className="actions">
				<button
					type="button"
					className="button"
					onClick={
						preview
							? () => {
									setPreview(null)
									setChanged(false)
								}
							: onClose
					}
				>
					{preview ? "Back" : "Cancel"}
				</button>
				{preview ? (
					<button
						key="share"
						type="button"
						className="button primary"
						disabled={task.busy}
						onClick={share}
					>
						{kind === "skill" && preview.version > 1
							? `Share version ${preview.version}`
							: "Share"}
					</button>
				) : (
					<button
						key="next"
						type="submit"
						form="share"
						className="button primary"
						disabled={task.busy || !to.length}
					>
						Next
					</button>
				)}
			</div>
		</Dialog>
	)
}
