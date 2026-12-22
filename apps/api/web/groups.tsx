/** Lists of people to share with. Each is private to the person who made it. */
import { PencilIcon, PlusIcon, Trash2Icon, UsersIcon } from "lucide-react"
import { useState } from "react"
import { ask, count, useData } from "./lib"
import {
	Confirm,
	Empty,
	Initials,
	LoadFailed,
	Modal,
	More,
	Page,
	Section,
	SkeletonRows,
} from "./parts"
import { Choose } from "./picker"
import { Button } from "./ui/button"
import { DropdownMenuItem, DropdownMenuSeparator } from "./ui/dropdown-menu"
import { Input } from "./ui/input"
import { Label } from "./ui/label"

export type Targets = {
	everyone: boolean
	groups: { id: string; name: string; members: string[] }[]
	people: { id: string; name: string; picture: string | null }[]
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
	const [list, setList] = useState(false)
	return (
		<Modal
			title={group ? `Edit ${group.name}` : "New group"}
			about={
				group
					? "People you add are offered what this group shares. People you take out lose it."
					: "Share with the same people again in one go. Only you can see your groups."
			}
			action={group ? "Save" : "Create group"}
			ready={!!name.trim() && !!members.length}
			submit={async () => {
				await ask("/api/skills/group", {
					...(group ? { id: group.id } : {}),
					name,
					members,
				})
				await onDone()
			}}
			onClose={onClose}
			onEscape={() => {
				if (list) setList(false)
				return list
			}}
		>
			<div className="grid gap-2">
				<Label htmlFor="group-name">Name</Label>
				<Input
					id="group-name"
					maxLength={40}
					placeholder="Sales leads"
					autoComplete="off"
					value={name}
					onChange={event => setName(event.target.value)}
				/>
			</div>
			<Choose
				label="People"
				placeholder="Search people"
				options={[
					{
						label: "People",
						options: people.map(person => ({
							...person,
							icon: (
								<Initials
									name={person.name}
									picture={person.picture}
								/>
							),
						})),
					},
				]}
				value={members}
				onChange={setMembers}
				open={list}
				onOpenChange={setList}
			/>
		</Modal>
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
	const add = (
		<Button
			size="sm"
			disabled={!data}
			onClick={() => setOpen({ is: "edit", group: null })}
		>
			<PlusIcon /> New group
		</Button>
	)
	return (
		<Page title="Groups" action={data?.groups.length ? add : undefined}>
			{error && <LoadFailed retry={load}>{error}</LoadFailed>}
			{!data && !error && <SkeletonRows rows={2} />}
			{data && !data.groups.length && (
				<Empty icon={<UsersIcon />} title="No groups yet" action={add}>
					Put people you often share with in a group, then share
					skills and keys with all of them at once.
				</Empty>
			)}
			{!!data?.groups.length && (
				<Section title="Yours" count={data.groups.length}>
					{data.groups.map(group => {
						const names = group.members.map(nameOf).sort()
						return (
							<li
								key={group.id}
								className="flex items-center gap-4 px-4 py-3.5 sm:px-5"
							>
								<span className="flex shrink-0 -space-x-2">
									{names.slice(0, 3).map((name, index) => (
										<span
											key={`${name}${index}`}
											className="ring-card rounded-md ring-2"
										>
											<Initials name={name} large />
										</span>
									))}
								</span>
								<div className="min-w-0 flex-1">
									<h3 className="truncate font-medium">
										{group.name}
									</h3>
									<p className="text-muted-foreground truncate text-[13px]">
										{count(
											names.length,
											"person",
											"people",
										)}
										: {names.join(", ")}
									</p>
								</div>
								<More label={group.name}>
									<DropdownMenuItem
										onClick={() =>
											setOpen({ is: "edit", group })
										}
									>
										<PencilIcon /> Edit…
									</DropdownMenuItem>
									<DropdownMenuSeparator />
									<DropdownMenuItem
										variant="destructive"
										onClick={() =>
											setOpen({ is: "remove", group })
										}
									>
										<Trash2Icon /> Remove…
									</DropdownMenuItem>
								</More>
							</li>
						)
					})}
				</Section>
			)}
			{open?.is === "edit" && (
				<Edit group={open.group} people={data!.people} {...done} />
			)}
			{open?.is === "remove" && (
				<Confirm
					title={`Remove ${open.group.name}?`}
					action="Remove"
					onClose={done.onClose}
					run={async () => {
						await ask("/api/skills/group", {
							remove: open.group.id,
						})
						await load()
					}}
				>
					People lose anything you shared with them only through this
					group.
				</Confirm>
			)}
		</Page>
	)
}
