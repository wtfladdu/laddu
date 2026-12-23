/** What pages are made of: a title bar, sections of rows, and the states around them. */
import { Dialog as Sheet } from "@base-ui/react/dialog"
import {
	CheckIcon,
	CopyIcon,
	Loader2Icon,
	MoreHorizontalIcon,
	RotateCwIcon,
	SearchIcon,
	XIcon,
} from "lucide-react"
import {
	type ReactElement,
	type ReactNode,
	useEffect,
	useId,
	useRef,
	useState,
	createContext,
	use,
} from "react"
import { toast } from "sonner"
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "./ui/alert-dialog"
import { useTask } from "./lib"
import { Button } from "./ui/button"
import {
	Dialog,
	DialogClose,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "./ui/dialog"
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuTrigger,
} from "./ui/dropdown-menu"
import { caretAtEnd, Input } from "./ui/input"
import { Label } from "./ui/label"
import { Skeleton } from "./ui/skeleton"
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip"

export function Page({
	title,
	action,
	children,
}: {
	title: string
	action?: ReactNode
	children: ReactNode
}) {
	return (
		<>
			<header className="bg-background/85 sticky top-0 z-30 border-b backdrop-blur">
				<div className="mx-auto flex h-14 max-w-4xl items-center justify-between gap-3 px-4 sm:px-6">
					<h1 className="text-base font-semibold">{title}</h1>
					{action}
				</div>
			</header>
			<main className="mx-auto grid max-w-4xl gap-8 px-4 py-6 sm:px-6">
				{children}
			</main>
		</>
	)
}

export function Section({
	title,
	count,
	children,
}: {
	title: string
	count?: number
	children: ReactNode
}) {
	const id = useId()
	return (
		<section aria-labelledby={id} className="min-w-0">
			<h2
				id={id}
				className="mb-3 flex items-center gap-2 text-sm font-medium"
			>
				{title}
				{count !== undefined && (
					<span className="tabular text-muted-foreground">
						{count}
					</span>
				)}
			</h2>
			<ul className="bg-card divide-y overflow-hidden rounded-xl border">
				{children}
			</ul>
		</section>
	)
}

/** The page's shape while it's first read; later visits show what was there and refresh quietly. */
export const SkeletonRows = ({ rows = 3 }: { rows?: number }) => (
	<div role="status" aria-label="Loading" className="late">
		<Skeleton className="mb-3 h-5 w-20" />
		<div className="bg-card divide-y rounded-xl border">
			{Array.from({ length: rows }, (_, index) => (
				<div
					key={index}
					className="flex items-center gap-4 px-4 py-4 sm:px-5"
				>
					<Skeleton className="size-10 rounded-lg" />
					<div className="grid flex-1 gap-2">
						<Skeleton className="h-4 w-28" />
						<Skeleton className="h-3.5 w-3/5" />
					</div>
					<Skeleton className="hidden h-8 w-48 rounded-lg sm:block" />
				</div>
			))}
		</div>
	</div>
)

export const Empty = ({
	icon,
	title,
	children,
	action,
}: {
	icon: ReactNode
	title: string
	children: ReactNode
	action?: ReactNode
}) => (
	<div className="grid justify-items-center gap-1 rounded-xl border border-dashed px-6 py-14 text-center">
		<span className="bg-card text-muted-foreground mb-3 grid size-11 place-items-center rounded-xl border [&_svg]:size-5">
			{icon}
		</span>
		<h2 className="text-[15px] font-medium">{title}</h2>
		<p className="text-muted-foreground max-w-sm text-pretty">{children}</p>
		{action && <div className="mt-4">{action}</div>}
	</div>
)

export const LoadFailed = ({
	children,
	retry,
}: {
	children: ReactNode
	retry: () => void
}) => (
	<div
		role="alert"
		className="bg-card flex items-center justify-between gap-4 rounded-xl border px-5 py-4"
	>
		<p>{children}</p>
		<Button variant="outline" size="sm" onClick={retry}>
			<RotateCwIcon /> Try again
		</Button>
	</div>
)

/** An icon that says what it does, on hover and to screen readers. */
export function IconButton({
	label,
	children,
	...props
}: { label: string } & React.ComponentProps<typeof Button>) {
	return (
		<Tooltip>
			<TooltipTrigger
				render={
					<Button
						variant="ghost"
						size="icon-sm"
						aria-label={label}
						className="text-muted-foreground"
						{...props}
					/>
				}
			>
				{children}
			</TooltipTrigger>
			<TooltipContent>{label}</TooltipContent>
		</Tooltip>
	)
}

/** Two icons in one place; the change blurs from one to the other. */
export function Swap({
	on,
	a,
	b,
}: {
	on: boolean
	a: ReactNode
	b: ReactNode
}) {
	const at =
		"absolute inset-0 transition-[opacity,scale,filter] duration-200 ease-[var(--ease-out)] [&_svg]:size-4"
	const away = "scale-50 opacity-0 blur-[4px]"
	return (
		<span className="relative size-4" aria-hidden>
			<span className={`${at} ${on ? away : ""}`}>{a}</span>
			<span className={`${at} ${on ? "" : away}`}>{b}</span>
		</span>
	)
}

/** Copies what `read` finds. Success shows on the button; only a failure says so in words. */
export function CopyButton({
	label,
	read,
}: {
	label: string
	read: () => Promise<string>
}) {
	const [copied, setCopied] = useState(false)
	const [busy, setBusy] = useState(false)
	const timer = useRef(0)
	useEffect(() => () => clearTimeout(timer.current), [])
	const copy = async () => {
		if (busy) return
		setBusy(true)
		try {
			// Safari only lets a page copy during the click, so hand it the promise, not the text.
			const text = read()
			if (typeof ClipboardItem !== "undefined")
				await navigator.clipboard.write([
					new ClipboardItem({
						"text/plain": text.then(
							value => new Blob([value], { type: "text/plain" }),
						),
					}),
				])
			else await navigator.clipboard.writeText(await text)
			setCopied(true)
			clearTimeout(timer.current)
			timer.current = window.setTimeout(() => setCopied(false), 2000)
		} catch {
			toast.error("Couldn’t copy", {
				description: "Show it and copy it from there.",
			})
		} finally {
			setBusy(false)
		}
	}
	return (
		<IconButton
			label={copied ? "Copied" : label}
			aria-busy={busy || undefined}
			onClick={copy}
		>
			{busy ? (
				<Loader2Icon className="animate-spin" />
			) : (
				<Swap
					on={copied}
					a={<CopyIcon />}
					b={<CheckIcon className="text-success" />}
				/>
			)}
		</IconButton>
	)
}

export const Busy = ({ on }: { on: boolean }) =>
	on ? <Loader2Icon className="animate-spin" aria-hidden /> : null

export const Problem = ({
	id,
	children,
}: {
	id?: string
	children: ReactNode
}) =>
	children ? (
		<p
			id={id}
			role="alert"
			className="text-destructive text-[13px] leading-[18px]"
		>
			{children}
		</p>
	) : null

/** A form in a dialog. It closes once it's saved; a failure stays in it, with what they typed. */
export function Modal({
	title,
	about,
	action,
	submit,
	ready = true,
	wide,
	onClose,
	children,
	onEscape,
}: {
	title: string
	about?: ReactNode
	action: ReactNode
	submit: () => Promise<unknown>
	ready?: boolean
	wide?: boolean
	onClose: () => void
	children?: ReactNode
	/** Something inside is open and takes this Escape; true if so. */
	onEscape?: () => boolean
}) {
	const task = useTask()
	const id = useId()
	const [open, setOpen] = useState(true)
	return (
		<Dialog
			open={open}
			onOpenChange={(next, details) => {
				if (
					task.busy ||
					(details.reason === "escape-key" && onEscape?.())
				)
					return details.cancel()
				setOpen(next)
			}}
			onOpenChangeComplete={next => !next && onClose()}
		>
			<DialogContent className={wide ? "sm:max-w-xl" : "sm:max-w-md"}>
				<DialogHeader>
					<DialogTitle>{title}</DialogTitle>
					{about && <DialogDescription>{about}</DialogDescription>}
				</DialogHeader>
				<form
					id={id}
					className="grid min-w-0 gap-4"
					onSubmit={event => {
						event.preventDefault()
						if (!ready) return
						void task.run(async () => {
							await submit()
							setOpen(false)
						})
					}}
				>
					{children}
					<Problem>{task.error}</Problem>
				</form>
				<DialogFooter>
					<DialogClose
						render={
							<Button variant="outline" disabled={task.busy} />
						}
					>
						Cancel
					</DialogClose>
					<Button
						type="submit"
						form={id}
						disabled={task.busy || !ready}
					>
						<Busy on={task.busy} />
						{action}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	)
}

/** Grows with its text and can be dragged taller, but never hides itself or pushes Save off screen. */
export const FieldText = ({
	label,
	hint,
	...props
}: { label: string; hint?: string } & React.ComponentProps<"textarea">) => {
	const id = useId()
	return (
		<div className="grid gap-2">
			<Label htmlFor={id}>
				{label}
				{hint && (
					<span className="text-muted-foreground font-normal">
						{hint}
					</span>
				)}
			</Label>
			<textarea
				id={id}
				ref={caretAtEnd}
				{...props}
				className={`border-input bg-input/30 placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-ring/50 field-sizing-content max-h-[45dvh] min-h-24 w-full resize-y rounded-lg border px-3 py-2 text-base transition-colors outline-none focus-visible:ring-3 md:text-sm ${props.className ?? ""}`}
			/>
		</div>
	)
}

/** Everything about one thing, beside the list it came from. */
export function Panel({
	title,
	about,
	onClose,
	footer,
	children,
}: {
	title: string
	about?: ReactNode
	onClose: () => void
	footer?: ReactNode
	children: ReactNode
}) {
	const [open, setOpen] = useState(true)
	return (
		<Sheet.Root
			open={open}
			onOpenChange={setOpen}
			onOpenChangeComplete={next => !next && onClose()}
		>
			<Sheet.Portal>
				<Sheet.Backdrop className="fixed inset-0 z-40 bg-black/50 transition-opacity duration-200 data-ending-style:opacity-0 data-starting-style:opacity-0" />
				<Sheet.Popup className="bg-background fixed inset-y-0 right-0 z-40 flex w-full max-w-xl flex-col border-l transition-transform duration-250 ease-[var(--ease-out)] outline-none data-ending-style:translate-x-full data-starting-style:translate-x-full">
					<div className="flex items-start gap-3 border-b px-5 py-4">
						<div className="min-w-0 flex-1">
							<Sheet.Title className="text-base font-semibold text-balance">
								{title}
							</Sheet.Title>
							{about && (
								<div className="text-muted-foreground mt-1 text-[13px]">
									{about}
								</div>
							)}
						</div>
						<Sheet.Close
							render={
								<Button
									variant="ghost"
									size="icon-sm"
									aria-label="Close"
									className="text-muted-foreground -mr-1.5"
								/>
							}
						>
							<XIcon />
						</Sheet.Close>
					</div>
					<div className="min-h-0 flex-1 overflow-y-auto px-5 py-5">
						{children}
					</div>
					{footer && (
						<div className="flex flex-wrap items-center justify-end gap-2 border-t px-5 py-3">
							{footer}
						</div>
					)}
				</Sheet.Popup>
			</Sheet.Portal>
		</Sheet.Root>
	)
}

/** The rest of what can be done to a row, behind one button. */
export function More({
	label,
	children,
}: {
	label: string
	children: ReactNode
}) {
	return (
		<DropdownMenu>
			<DropdownMenuTrigger
				render={
					<Button
						variant="ghost"
						size="icon-sm"
						aria-label={`More for ${label}`}
						className="text-muted-foreground"
					/>
				}
			>
				<MoreHorizontalIcon />
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end" className="w-56">
				{children}
			</DropdownMenuContent>
		</DropdownMenu>
	)
}

const TONES = {
	plain: "bg-secondary text-secondary-foreground",
	green: "bg-green-950 text-green-300",
	amber: "bg-amber-950 text-amber-300",
	red: "bg-red-950 text-red-300",
	blue: "bg-blue-950 text-blue-300",
	purple: "bg-purple-950 text-purple-300",
}
export type Tone = keyof typeof TONES

export const Tag = ({
	icon,
	tone = "plain",
	children,
}: {
	icon?: ReactNode
	tone?: Tone
	children: ReactNode
}) => (
	<span
		className={`inline-flex h-5 max-w-full items-center gap-1 rounded-full px-2 text-xs font-medium whitespace-nowrap [&_svg]:size-3 [&_svg]:shrink-0 ${TONES[tone]}`}
	>
		{icon}
		<span className="truncate">{children}</span>
	</span>
)

/** A small coloured square that says what kind of thing a row is. */
export const Mark = ({
	tone,
	children,
}: {
	tone: Tone
	children: ReactNode
}) => (
	<span
		aria-hidden
		className={`grid size-9 shrink-0 place-items-center rounded-lg text-sm font-semibold [&_svg]:size-[18px] ${TONES[tone]}`}
	>
		{children}
	</span>
)

/** Always the same colour for the same name. */
export const toneOf = (name: string): Tone => {
	const tones = ["blue", "purple", "green", "amber", "red"] as const
	let sum = 0
	for (const letter of name) sum = (sum * 31 + letter.charCodeAt(0)) >>> 0
	return tones[sum % tones.length]!
}

export const NoMatch = ({
	what,
	query,
	clear,
}: {
	what: string
	query: string
	clear: () => void
}) => (
	<div className="grid justify-items-center gap-3 rounded-xl border border-dashed px-6 py-12">
		<p role="status" className="max-w-full text-center break-words">
			No {what} match “{query}”
		</p>
		<Button variant="outline" size="sm" onClick={clear}>
			Clear search
		</Button>
	</div>
)

export function Search({
	label,
	value,
	onChange,
}: {
	label: string
	value: string
	onChange: (value: string) => void
}) {
	const field = useRef<HTMLInputElement>(null)
	useEffect(() => {
		const slash = (event: KeyboardEvent) => {
			if (
				event.key !== "/" ||
				event.metaKey ||
				event.ctrlKey ||
				(event.target as HTMLElement).closest?.(
					"input, textarea, [role=dialog], [role=alertdialog]",
				)
			)
				return
			event.preventDefault()
			field.current?.focus()
		}
		addEventListener("keydown", slash)
		return () => removeEventListener("keydown", slash)
	}, [])
	return (
		<div className="relative min-w-0 flex-1">
			<SearchIcon
				aria-hidden
				className="text-muted-foreground pointer-events-none absolute top-2.5 left-3 size-4"
			/>
			<Input
				ref={field}
				aria-label={label}
				placeholder={label}
				className="pr-9 pl-9"
				value={value}
				onChange={event => onChange(event.target.value)}
				onKeyDown={event => event.key === "Escape" && onChange("")}
			/>
			{!value && (
				<kbd className="text-muted-foreground pointer-events-none absolute top-2 right-2.5 hidden rounded border px-1.5 font-mono text-xs sm:block">
					/
				</kbd>
			)}
		</div>
	)
}

/** For what can't be undone: says what goes, and stays open if it fails. */
export function Confirm({
	title,
	children,
	action,
	run,
	calm,
	extra,
	onClose,
}: {
	title: string
	children: ReactNode
	action: string
	/** It can be undone, so its button isn't red. */
	calm?: boolean
	extra?: ReactNode
	run: () => Promise<unknown>
	onClose: () => void
}) {
	const task = useTask()
	const [open, setOpen] = useState(true)
	return (
		<AlertDialog
			open={open}
			onOpenChange={next => !task.busy && setOpen(next)}
			onOpenChangeComplete={next => !next && onClose()}
		>
			<AlertDialogContent className="sm:max-w-md">
				<AlertDialogHeader>
					<AlertDialogTitle>{title}</AlertDialogTitle>
					<AlertDialogDescription>{children}</AlertDialogDescription>
				</AlertDialogHeader>
				{extra}
				<Problem>{task.error}</Problem>
				<AlertDialogFooter>
					<AlertDialogCancel disabled={task.busy}>
						Cancel
					</AlertDialogCancel>
					<AlertDialogAction
						variant={calm ? "default" : "destructive"}
						disabled={task.busy}
						onClick={() =>
							task.run(async () => {
								await run()
								setOpen(false)
							})
						}
					>
						<Busy on={task.busy} />
						{action}
					</AlertDialogAction>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	)
}

/** People's pictures by name, once they're known (app.tsx). */
export const Pictures = createContext<Map<string, string | null>>(new Map())

/** Someone, as their picture from Slack, or their initials. */
export function Initials({
	name,
	picture,
	large,
}: {
	name: string
	picture?: string | null
	large?: boolean
}) {
	const known = use(Pictures).get(name)
	const [failed, setFailed] = useState(false)
	const src = picture ?? known
	const size = large ? "size-8 text-xs" : "size-6 text-[11px]"
	if (src && !failed)
		return (
			<img
				src={src}
				alt=""
				onError={() => setFailed(true)}
				className={`shrink-0 rounded-md object-cover ${size}`}
			/>
		)
	return (
		<span
			aria-hidden
			className={`bg-secondary text-muted-foreground grid shrink-0 place-items-center rounded-md font-medium ${size}`}
		>
			{name
				.split(/\s+/)
				.slice(0, 2)
				.map(word => word.charAt(0).toUpperCase())
				.join("")}
		</span>
	)
}

const named = (node: ReactElement, name: string) => (
	<Tooltip>
		<TooltipTrigger render={node} />
		<TooltipContent>{name}</TooltipContent>
	</Tooltip>
)

/** More about something small, on hover. */
export const Hint = ({
	text,
	children,
}: {
	text: string
	children: ReactNode
}) => named(<span className="inline-flex">{children}</span>, text)

/** Someone's picture, with their name on hover. */
export const Face = ({ name, large }: { name: string; large?: boolean }) =>
	named(
		<span className="ring-card relative rounded-md ring-2 hover:z-10">
			<Initials name={name} large={large} />
		</span>,
		name,
	)

/** Everyone in a list as pictures. Past a dozen, the rest are one press away. */
export function Faces({ names }: { names: string[] }) {
	const [every, setEvery] = useState(false)
	const shown = every || names.length <= 13 ? names : names.slice(0, 12)
	return (
		<div className="mt-2 flex max-h-32 flex-wrap items-center gap-1.5 overflow-y-auto p-0.5">
			<span className="sr-only">{names.join(", ")}</span>
			{shown.map((name, index) => (
				<Face key={`${name}${index}`} name={name} />
			))}
			{shown.length < names.length && (
				<button
					type="button"
					onClick={() => setEvery(true)}
					className="bg-secondary text-muted-foreground hover:text-foreground h-6 cursor-pointer rounded-md px-1.5 text-[11px] font-medium"
				>
					+{names.length - shown.length}
				</button>
			)}
		</div>
	)
}
