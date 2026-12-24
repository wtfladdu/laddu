import { cn } from "cn"
import { type ComponentProps, lazy, Suspense } from "react"
import type { MarkdownEditor as Editor } from "./markdown-editor"

type Props = ComponentProps<typeof Editor>

/** Plain, for when the real editor can't be loaded: what they write must never depend on it. */
const PlainEditor = ({
	value,
	onChange,
	ariaLabel,
	placeholder,
	className,
	readOnly,
}: Props) => (
	<textarea
		aria-label={ariaLabel}
		className={cn(
			"bg-card min-h-[540px] w-full rounded-xl border p-5 font-mono text-sm",
			className,
		)}
		placeholder={placeholder}
		readOnly={readOnly}
		value={value}
		onChange={event => onChange(event.target.value)}
	/>
)

/**
 * The editor is a third of the app's code and only shows inside a skill or automation, so it comes in
 * a file of its own. An older tab asks for one that's gone after an update; it gets the plain one.
 */
const load = () =>
	import("./markdown-editor").then(
		found => ({ default: found.MarkdownEditor }),
		() => ({ default: PlainEditor }),
	)
const Loaded = lazy(load)

/** Fetches it once the page has settled, so it's there when they open something. */
export const prepareEditor = () => {
	const idle =
		window.requestIdleCallback ?? ((run: () => void) => setTimeout(run, 1))
	idle(() => void import("./markdown-editor").catch(() => {}))
}

export const MarkdownEditor = (props: Props) => (
	<Suspense
		fallback={
			<div
				aria-busy
				className="bg-card min-h-[540px] rounded-xl border"
			/>
		}
	>
		<Loaded {...props} />
	</Suspense>
)
