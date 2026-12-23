/** Who a skill is shared with. Keys have the same in their own dialog (keys.tsx). */
import { useState } from "react"
import { Loses, Reaches, type Shared, useAudience, useReach } from "./audience"
import { ask, count } from "./lib"
import { FieldText, Modal, Problem } from "./parts"

type Reach = {
	done: boolean
	ids: string[]
	people: string[]
	lost: string[]
	files: string[]
	/** The version they'd be offered, when it changed since it was shared. */
	update: number | null
}

export function Share({
	skill,
	title,
	onClose,
	onDone,
}: {
	skill: { name: string; using: number } & Shared
	title: string
	onClose: () => void
	onDone: () => Promise<void>
}) {
	const audience = useAudience(skill)
	const { to, except } = audience
	const [note, setNote] = useState("")
	const had = !!skill.to.length
	const change = (agreed?: string[]) =>
		ask<Reach>("/api/skills/change", {
			name: skill.name,
			to,
			except,
			note,
			agreed,
		})
	const reach = useReach(audience, !!to.length || had, () => change())
	const { found } = reach
	const update = to.length ? found?.update : null
	return (
		<Modal
			title={`Share ${title}`}
			about="They see its files first, and choose whether to add it."
			action={update ? `Share version ${update}` : had ? "Save" : "Share"}
			ready={!!found && !reach.checking && (audience.changed || !!update)}
			submit={async () => {
				// They agreed to the people on screen, nobody else.
				const answer = await change(found!.ids)
				if (!answer.done) {
					reach.differs(answer)
					return false
				}
				await onDone()
			}}
			onClose={onClose}
			onEscape={audience.escape}
		>
			{audience.field("Share with")}
			{!!to.length && (audience.changed || !!update) && (
				<FieldText
					label="Note"
					hint="optional"
					rows={2}
					maxLength={300}
					placeholder="What it does, or what changed"
					className="min-h-16!"
					value={note}
					onChange={event => setNote(event.target.value)}
				/>
			)}
			{(!!to.length || had) && (
				<Reaches
					reach={reach}
					nobody={to.length ? "Nobody yet" : "Only you"}
					later={
						to.length
							? "People who join later will be asked."
							: undefined
					}
				>
					{found && !!to.length && (
						<p className="text-muted-foreground mt-1 truncate text-[13px]">
							{had &&
								`${skill.using ? `${count(skill.using, "person", "people")} added it` : "Nobody has added it yet"} · `}
							{count(found.files.length, "file")}:{" "}
							{found.files.join(", ")}
						</p>
					)}
					{!!update && (
						<p className="text-muted-foreground mt-1 text-[13px]">
							You changed it since you shared it. People who have
							it are offered the update.
						</p>
					)}
					{!!found?.lost.length && (
						<Loses names={found.lost}>
							will lose it, and any copy they added.
						</Loses>
					)}
				</Reaches>
			)}
			<Problem>{audience.error}</Problem>
		</Modal>
	)
}
