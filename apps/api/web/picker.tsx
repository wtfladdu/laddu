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
	ComboboxItemIndicator,
	ComboboxLabel,
	ComboboxList,
	ComboboxValue,
} from "@ui-sdk/react/combobox"
import { CheckIcon, XIcon } from "lucide-react"
import { type KeyboardEvent, type ReactNode, useState } from "react"

export type Option = { id: string; name: string; icon: ReactNode }
export type Options = { label: string; options: Option[] }[]

/** Search and choose several; the choices stay in the field as chips. */
export function Choose({
	label,
	placeholder,
	options,
	value,
	onChange,
	open,
	onOpenChange,
}: {
	label: string
	placeholder: string
	options: Options
	value: string[]
	onChange: (value: string[]) => void
	open: boolean
	onOpenChange: (open: boolean) => void
}) {
	const all = options.flatMap(group => group.options)
	/** How many chips, from the last one back, are selected (Shift+Left, or Select all). */
	const [picked, setPicked] = useState(0)
	const keys = (event: KeyboardEvent<HTMLInputElement>) => {
		// While there's text, these keys are about the text.
		if (event.currentTarget.value || !value.length) return setPicked(0)
		const all = (event.metaKey || event.ctrlKey) && event.key === "a"
		if (all) setPicked(value.length)
		else if (event.shiftKey && event.key === "ArrowLeft")
			setPicked(Math.min(value.length, picked + 1))
		else if (event.shiftKey && event.key === "ArrowRight")
			setPicked(Math.max(0, picked - 1))
		else if (
			picked &&
			(event.key === "Backspace" || event.key === "Delete")
		) {
			onChange(value.slice(0, value.length - picked))
			setPicked(0)
		} else {
			if (
				event.key !== "Shift" &&
				event.key !== "Meta" &&
				event.key !== "Control"
			)
				setPicked(0)
			return
		}
		event.preventDefault()
		event.stopPropagation()
	}
	const named = (id: string) => all.find(entry => entry.id === id)?.name ?? id
	return (
		<Combobox
			multiple
			value={value}
			onValueChange={next => onChange((next ?? []) as string[])}
			itemToLabel={named}
			open={open}
			onOpenChange={onOpenChange}
		>
			<div className="grid gap-2">
				<ComboboxLabel className="text-sm leading-none font-medium">
					{label}
				</ComboboxLabel>
				<ComboboxChips className="border-input bg-input/30 focus-within:border-ring focus-within:ring-ring/50 flex min-h-9 flex-wrap items-center gap-1.5 rounded-lg border px-1.5 py-1.5 transition-colors focus-within:ring-3">
					<ComboboxValue>
						{state =>
							((state.value as string[] | null) ?? []).map(
								(id, index) => (
									<ComboboxChip
										key={id}
										value={id}
										data-picked={
											index >= value.length - picked ||
											undefined
										}
										className="bg-secondary flex h-7 max-w-full items-center gap-1.5 rounded-md pr-1 pl-1 text-[13px] data-picked:bg-blue-800"
									>
										{
											all.find(entry => entry.id === id)
												?.icon
										}
										<span className="truncate">
											{named(id)}
										</span>
										<ComboboxChipRemove
											aria-label={`Remove ${named(id)}`}
											className="text-muted-foreground hover:text-foreground grid size-5 place-items-center rounded [&_svg]:size-3.5"
										>
											<XIcon aria-hidden />
										</ComboboxChipRemove>
									</ComboboxChip>
								),
							)
						}
					</ComboboxValue>
					<ComboboxInput
						onKeyDownCapture={keys}
						onBlur={() => setPicked(0)}
						placeholder={value.length ? "" : placeholder}
						className="placeholder:text-muted-foreground h-6 min-w-24 flex-1 bg-transparent px-1.5 text-base outline-none focus-visible:shadow-none md:text-sm"
					/>
				</ComboboxChips>
			</div>
			<ComboboxContent>
				<ComboboxEmpty>No one by that name.</ComboboxEmpty>
				<ComboboxList>
					{options
						.filter(group => group.options.length)
						.map(group => (
							<ComboboxGroup key={group.label}>
								<ComboboxGroupLabel>
									{group.label}
								</ComboboxGroupLabel>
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
										<ComboboxItemIndicator>
											<CheckIcon
												className="size-4"
												aria-hidden
											/>
										</ComboboxItemIndicator>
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
	<span className="bg-secondary text-muted-foreground grid size-6 shrink-0 place-items-center rounded-md [&_svg]:size-3.5">
		{icon}
	</span>
)
