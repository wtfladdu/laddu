/** Search and choose several people, channels or groups. */
import {
	Combobox,
	ComboboxChip,
	ComboboxChipRemove,
	ComboboxChips,
	ComboboxContent,
	ComboboxEmpty,
	ComboboxGroup,
	ComboboxGroupLabel,
	ComboboxInput,
	ComboboxItem,
	ComboboxLabel,
	ComboboxList,
	ComboboxValue,
} from "@ui-sdk/react/combobox"
import { XIcon } from "lucide-react"
import { type KeyboardEvent, type ReactNode, useRef, useState } from "react"

export type Option = {
	id: string
	name: string
	icon: ReactNode
	/** Instead of the icon in a chip, where a boxed one is a box in a box. */
	mark?: ReactNode
	/** Also found by this. */
	search?: string
}
export type Options = { label?: string; options: Option[] }[]
/** The selected chips: from the one it started at to the one the arrows are on. */
type Selection = { from: number; to: number } | null

/** How well a name matches: it starts with the text, one of its words does, or it's just in there. */
function rank({ name, search = "" }: Option, text: string): number {
	const [whole, looked] = [name.toLowerCase(), text.trim().toLowerCase()]
	if (whole.startsWith(looked) || search.toLowerCase().startsWith(looked))
		return 0
	if (whole.split(/[\s_-]+/).some(word => word.startsWith(looked))) return 1
	return whole.includes(looked) ? 2 : Infinity
}

/** The options that match, the best first, in the groups they came in: best group first too. */
function matching(options: Options, text: string): Options {
	if (!text.trim()) return options
	return options
		.map(group => ({
			...group,
			options: group.options
				.map(entry => ({ entry, score: rank(entry, text) }))
				.filter(({ score }) => score < Infinity)
				.sort((a, b) => a.score - b.score)
				.map(({ entry }) => entry),
		}))
		.filter(group => group.options.length)
		.sort((a, b) => rank(a.options[0]!, text) - rank(b.options[0]!, text))
}

/**
 * Search and choose several; the choices stay in the field as chips, like Slack's "Add people".
 * Choosing one ends that search: the list closes until they type, click or press Down again.
 * `alone` is a choice that covers all the others (Everyone), so it replaces them.
 */
export function Choose({
	label,
	hint,
	placeholder,
	options,
	value,
	onChange,
	open,
	onOpenChange,
	alone,
}: {
	label: string
	hint?: string
	placeholder: string
	options: Options
	value: string[]
	onChange: (value: string[]) => void
	open: boolean
	onOpenChange: (open: boolean) => void
	alone?: string
}) {
	const all = options.flatMap(group => group.options)
	const covered = !!alone && value.includes(alone)
	const field = useRef<HTMLInputElement>(null)
	const [text, setText] = useState("")
	const [selection, setSelection] = useState<Selection>(null)
	const first = selection ? Math.min(selection.from, selection.to) : -1
	const last = selection ? Math.max(selection.from, selection.to) : -1
	const selected = (index: number) => index >= first && index <= last
	const change = (next: string[]) => {
		setSelection(null)
		const added = next.filter(id => !value.includes(id))
		if (added.length) onOpenChange(false)
		onChange(alone && added.includes(alone) ? [alone] : next)
	}
	// One selection for every way of making it: arrows, Shift with them, Select all, a click.
	const keys = (event: KeyboardEvent<HTMLInputElement>) => {
		const { key, shiftKey } = event
		if (["Shift", "Meta", "Control", "Alt"].includes(key)) return
		// While there's text, these keys are about the text.
		if (event.currentTarget.value || !value.length)
			return setSelection(null)
		const end = value.length - 1
		if ((event.metaKey || event.ctrlKey) && key.toLowerCase() === "a")
			setSelection({ from: 0, to: end })
		else if (key === "ArrowLeft") {
			const to = selection ? Math.max(0, selection.to - 1) : end
			setSelection({
				from: shiftKey && selection ? selection.from : to,
				to,
			})
		} else if (key === "ArrowRight" && selection) {
			const to = selection.to + 1
			if (to > end) setSelection(shiftKey ? selection : null)
			else setSelection({ from: shiftKey ? selection.from : to, to })
		} else if (selection && (key === "Backspace" || key === "Delete"))
			change(value.filter((_, index) => !selected(index)))
		else return setSelection(null)
		event.preventDefault()
		event.stopPropagation()
	}
	const found = matching(
		(covered ? [] : options)
			.map(group => ({
				...group,
				options: group.options.filter(
					entry => !value.includes(entry.id),
				),
			}))
			.filter(group => group.options.length),
		text,
	)
	const named = (id: string) => all.find(entry => entry.id === id)?.name ?? id
	return (
		<Combobox
			multiple
			value={value}
			onValueChange={next => change((next ?? []) as string[])}
			autoHighlight
			query={text}
			onQueryChange={setText}
			filter={false}
			itemToLabel={named}
			open={open}
			onOpenChange={onOpenChange}
		>
			<div className="grid gap-2">
				<ComboboxLabel className="flex items-center gap-2 text-sm leading-none font-medium">
					{label}
					{hint && (
						<span className="text-muted-foreground font-normal">
							{hint}
						</span>
					)}
				</ComboboxLabel>
				<ComboboxChips
					onPointerDown={() => setSelection(null)}
					className="border-input bg-input/30 focus-within:border-ring focus-within:ring-ring/50 flex min-h-9 cursor-text flex-wrap items-center gap-1 rounded-lg border p-[5px] transition-colors focus-within:ring-3"
				>
					<ComboboxValue>
						{state =>
							((state.value as string[] | null) ?? []).map(
								(id, index) => {
									const entry = all.find(one => one.id === id)
									return (
										<ComboboxChip
											key={id}
											value={id}
											data-picked={
												selected(index) || undefined
											}
											// It selects the chip; it isn't a search, so the list stays as it is.
											onPointerDown={event => {
												if (
													(
														event.target as Element
													).closest("button")
												)
													return
												event.preventDefault()
												event.stopPropagation()
												field.current?.focus()
												setSelection({
													from: event.shiftKey
														? (selection?.from ??
															index)
														: index,
													to: index,
												})
											}}
											onClick={event =>
												event.stopPropagation()
											}
											className="bg-foreground/10 text-foreground data-picked:bg-foreground data-picked:text-background flex h-6 max-w-full cursor-default items-center gap-1.5 overflow-hidden rounded-md text-[13px] outline-none select-none"
										>
											{entry?.mark ? (
												<span className="-mr-0.5 ml-1.5 shrink-0 opacity-70 [&_svg]:size-3.5">
													{entry.mark}
												</span>
											) : (
												entry?.icon
											)}
											<span className="truncate">
												{named(id)}
											</span>
											<ComboboxChipRemove
												aria-label={`Remove ${named(id)}`}
												className="-ml-0.5 grid size-6 shrink-0 cursor-pointer place-items-center opacity-70 hover:opacity-100 [&_svg]:size-3.5"
											>
												<XIcon aria-hidden />
											</ComboboxChipRemove>
										</ComboboxChip>
									)
								},
							)
						}
					</ComboboxValue>
					<ComboboxInput
						onKeyDownCapture={keys}
						onBlur={() => setSelection(null)}
						ref={field}
						placeholder={value.length ? "" : placeholder}
						className={`placeholder:text-muted-foreground h-6 min-w-24 flex-1 bg-transparent px-1.5 text-base outline-none focus-visible:shadow-none md:text-sm ${selection ? "caret-transparent" : ""}`}
					/>
				</ComboboxChips>
				<span role="status" className="sr-only">
					{selection &&
						`${value
							.slice(first, last + 1)
							.map(named)
							.join(", ")} selected`}
				</span>
			</div>
			<ComboboxContent>
				<ComboboxEmpty>
					{covered
						? `${named(alone!)} is already included.`
						: "No one else by that name."}
				</ComboboxEmpty>
				<ComboboxList>
					{found.map(group => (
						<ComboboxGroup
							key={group.label ?? group.options[0]!.id}
						>
							{group.label && (
								<ComboboxGroupLabel>
									{group.label}
								</ComboboxGroupLabel>
							)}
							{group.options.map(entry => (
								<ComboboxItem
									key={entry.id}
									value={entry.id}
									label={entry.name}
								>
									{entry.icon}
									<span className="truncate">
										{entry.name}
									</span>
								</ComboboxItem>
							))}
						</ComboboxGroup>
					))}
				</ComboboxList>
			</ComboboxContent>
		</Combobox>
	)
}

export const badge = (icon: ReactNode) => (
	<span className="text-muted-foreground grid size-6 shrink-0 place-items-center [&_svg]:size-4">
		{icon}
	</span>
)
