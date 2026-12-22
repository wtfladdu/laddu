import * as React from "react"
import { Input as InputPrimitive } from "@base-ui/react/input"
import { cn } from "cn"

/** Editing carries on from the end of what's there; browsers put the cursor before it. */
export function caretAtEnd(
	field: HTMLInputElement | HTMLTextAreaElement | null,
) {
	if (!field?.value) return
	try {
		field.setSelectionRange(field.value.length, field.value.length)
	} catch {
		// Not a kind of field with a cursor to place.
	}
	field.scrollTop = field.scrollHeight
}

function Input({ className, type, ...props }: React.ComponentProps<"input">) {
	return (
		<InputPrimitive
			ref={caretAtEnd}
			type={type}
			data-slot="input"
			className={cn(
				"border-input file:text-foreground placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-ring/50 disabled:bg-input/50 aria-invalid:border-destructive aria-invalid:ring-destructive/20 dark:bg-input/30 dark:disabled:bg-input/80 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40 h-9 w-full min-w-0 rounded-lg border bg-transparent px-3 py-1 text-base transition-colors outline-none file:inline-flex file:h-6 file:border-0 file:bg-transparent file:text-sm file:font-medium focus-visible:ring-3 disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:ring-3 md:text-sm",
				className,
			)}
			{...props}
		/>
	)
}

export { Input }
