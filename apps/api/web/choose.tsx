/** Choosing several people, channels or groups (picker.tsx), loaded when it's needed. */
import { type ComponentProps, lazy, type ReactNode, Suspense } from "react"
import type { Choose as Picker } from "./picker"

type Props = ComponentProps<typeof Picker>

const Frame = ({
	label,
	children,
}: {
	label: string
	children?: ReactNode
}) => (
	<div className="grid gap-2">
		<span className="text-sm leading-none font-medium">{label}</span>
		<div className="border-input bg-input/30 text-muted-foreground flex min-h-9 items-center rounded-lg border px-3 text-sm">
			{children}
		</div>
	</div>
)

/** An older tab asks for a file that's gone after an update. Their choices stay as they are. */
const Unavailable = ({ label }: Props) => (
	<Frame label={label}>Reload the page to change this.</Frame>
)

/**
 * The picker's combobox is an eighth of the app's first download and only shows in dialogs about
 * sharing, so it comes in a file of its own.
 */
const load = () => import("./picker")
const Loaded = lazy(() =>
	load().then(
		found => ({ default: found.Choose }),
		() => ({ default: Unavailable }),
	),
)

/** Fetches it ahead, so it's there when they open one of those dialogs. */
export const preparePicker = () =>
	load()
		.then(() => {})
		.catch(() => {})

export const Choose = (props: Props) => (
	<Suspense fallback={<Frame label={props.label} />}>
		<Loaded {...props} />
	</Suspense>
)

export const badge = (icon: ReactNode) => (
	<span className="text-muted-foreground grid size-6 shrink-0 place-items-center [&_svg]:size-4">
		{icon}
	</span>
)
