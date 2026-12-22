import type { ReactNode } from "react"
import {
	SegmentedControl,
	SegmentedControlIndicator,
	SegmentedControlItem,
} from "@ui-sdk/react/segmented-control"

type Option<T extends string> = {
	value: T
	label: string
	count?: number
	icon?: ReactNode
}

/** 2–4 choices: one tab stop, arrow keys, and a highlight that slides. */
export function Segmented<T extends string>({
	label,
	value,
	onChange,
	options,
	stretch = false,
	small = false,
}: {
	label: string
	value: T
	onChange: (value: T) => void
	options: readonly Option<T>[]
	stretch?: boolean
	small?: boolean
}) {
	return (
		<SegmentedControl
			aria-label={label}
			value={value}
			onValueChange={next => next && onChange(next as T)}
			className={stretch ? "stretch" : small ? "small" : undefined}
		>
			<SegmentedControlIndicator />
			{options.map(option => (
				<SegmentedControlItem key={option.value} value={option.value}>
					{option.icon}
					{option.label}
					{option.count !== undefined && (
						<span className="tabular text-muted-foreground ml-1.5">
							{option.count}
						</span>
					)}
				</SegmentedControlItem>
			))}
		</SegmentedControl>
	)
}
