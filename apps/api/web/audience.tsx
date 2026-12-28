/** Choosing who something is shared with, and showing exactly who that reaches. */
import { GlobeIcon, HashIcon, Loader2Icon, UsersIcon } from "lucide-react"
import { type ReactNode, useEffect, useRef, useState } from "react"
import type { Targets } from "./groups"
import { count, useData } from "./lib"
import { Faces, Initials, Problem } from "./parts"
import { badge, Choose } from "./choose"

/** Someone, or somewhere, it's shared with. */
export type Target = {
	id: string
	name: string
	is: "person" | "channel" | "group" | "everyone"
}
export type Shared = { to: Target[]; except: { id: string; name: string }[] }
const NOBODY: Shared = { to: [], except: [] }

/** Who they've chosen so far, starting from who has it. */
export function useAudience(had: Shared = NOBODY) {
	const { data, error } = useData<Targets>("/api/skills/targets")
	const [to, setTo] = useState(() => had.to.map(({ id }) => id))
	const [left, setLeft] = useState(() => had.except.map(({ id }) => id))
	const [list, setList] = useState<"to" | "except" | null>(null)
	/** What they have it shared with, even if it can't be chosen any more. */
	const withHad = (
		is: Target["is"],
		found: { id: string; name: string }[],
	) => {
		const all = new Map(found.map(({ id, name }) => [id, name]))
		for (const { id, name } of [
			...had.to.filter(one => one.is === is),
			...(is === "person" ? had.except : []),
		])
			if (!all.has(id)) all.set(id, name)
		return [...all].map(([id, name]) => ({ id, name }))
	}
	const pictures = new Map(data?.people.map(one => [one.id, one.picture]))
	const people = withHad("person", data?.people ?? []).map(person => ({
		...person,
		icon: <Initials name={person.name} picture={pictures.get(person.id)} />,
	}))
	const place = (icon: ReactNode) => (one: { id: string; name: string }) => ({
		...one,
		icon: badge(icon),
		mark: icon,
	})
	const wide = to.some(id => !people.some(person => person.id === id))
	const except = wide ? left : []
	const same = (a: string[], b: { id: string }[]) =>
		a.length === b.length && b.every(({ id }) => a.includes(id))
	return {
		to,
		except,
		changed: !same(to, had.to) || !same(except, had.except),
		error,
		/** An open list takes Escape before the dialog does. */
		escape: () => {
			setList(null)
			return !!list
		},
		field: (label: string, hint?: string) => (
			<>
				<Choose
					label={label}
					hint={hint}
					placeholder={
						data ? "People, channels or groups" : "Finding people…"
					}
					options={[
						{
							options: withHad(
								"everyone",
								data?.everyone
									? [{ id: "everyone", name: "Everyone" }]
									: [],
							).map(place(<GlobeIcon />)),
						},
						{
							label: "Groups",
							options: withHad(
								"group",
								(data?.groups ?? []).map(({ id, name }) => ({
									id: `group:${id}`,
									name,
								})),
							).map(place(<UsersIcon />)),
						},
						{
							label: "Channels",
							options: withHad("channel", data?.channels ?? [])
								.map(place(<HashIcon />))
								.map(one => ({
									...one,
									search: `#${one.name}`,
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
						value={left}
						onChange={setLeft}
						open={list === "except"}
						onOpenChange={next => setList(next ? "except" : null)}
					/>
				)}
			</>
		),
	}
}
export type Audience = ReturnType<typeof useAudience>

/** Who it reaches, worked out by the bot (it knows who's in a channel), as they choose. */
export function useReach<T extends { people: string[] }>(
	{ to, except }: Audience,
	on: boolean,
	look: () => Promise<T>,
) {
	const [found, setFound] = useState<T | null>(null)
	const [checking, setChecking] = useState(on)
	const [problem, setProblem] = useState("")
	const [changed, setChanged] = useState(false)
	const latest = useRef(0)
	const chosen = JSON.stringify([to, except])
	useEffect(() => {
		const mine = ++latest.current
		setProblem("")
		setChanged(false)
		setChecking(on)
		if (!on) return setFound(null)
		const timer = setTimeout(async () => {
			try {
				const answer = await look()
				if (mine === latest.current) setFound(answer)
			} catch (failed) {
				if (mine !== latest.current) return
				setFound(null)
				setProblem((failed as Error).message)
			}
			if (mine === latest.current) setChecking(false)
		}, 250)
		return () => clearTimeout(timer)
	}, [chosen, on])
	return {
		found,
		checking,
		problem,
		changed,
		/** It reaches other people than they agreed to: they look again. */
		differs: (now: T) => {
			setFound(now)
			setChanged(true)
		},
	}
}

export function Reaches({
	reach: { found, checking, problem, changed },
	nobody,
	later,
	children,
}: {
	reach: Omit<ReturnType<typeof useReach>, "differs">
	/** When it reaches no one. */
	nobody: string
	later?: string
	children?: ReactNode
}) {
	return (
		<>
			<div
				role="status"
				className="bg-card min-h-[62px] rounded-lg border px-3 py-2.5"
			>
				{found ? (
					<div
						className={`transition-opacity duration-150 ${checking ? "opacity-50" : ""}`}
					>
						<p className="font-medium">
							{found.people.length
								? `Reaches ${count(found.people.length, "person", "people")}`
								: nobody}
						</p>
						{found.people.length ? (
							<Faces names={found.people} />
						) : (
							later && (
								<p className="text-muted-foreground text-[13px]">
									{later}
								</p>
							)
						)}
						{children}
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
			{changed && (
				<p role="status" className="text-warning text-[13px]">
					Who this reaches just changed. Check it, then try again.
				</p>
			)}
		</>
	)
}

/** Who won't have it any more, and what that means. */
export const Loses = ({
	names,
	children,
}: {
	names: string[]
	children: ReactNode
}) => (
	<p className="text-warning mt-2 text-[13px] leading-[18px]">
		{names.length > 3
			? count(names.length, "person", "people")
			: new Intl.ListFormat("en").format(names)}{" "}
		{children}
	</p>
)
