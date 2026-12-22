/** What pages are made of: a title bar, sections of rows, and the states around them. */
import { CheckIcon, CopyIcon, Loader2Icon, RotateCwIcon } from "lucide-react"
import { type ReactNode, useEffect, useId, useRef, useState } from "react"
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
	<div role="status" aria-label="Loading">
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

/** For what can't be undone: says what goes, and stays open if it fails. */
export function Confirm({
	title,
	children,
	action,
	run,
	onClose,
}: {
	title: string
	children: ReactNode
	action: string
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
				<Problem>{task.error}</Problem>
				<AlertDialogFooter>
					<AlertDialogCancel disabled={task.busy}>
						Cancel
					</AlertDialogCancel>
					<AlertDialogAction
						variant="destructive"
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

/** Someone, as their initials. */
export const Initials = ({ name }: { name: string }) => (
	<span
		aria-hidden
		className="bg-secondary text-muted-foreground grid size-6 shrink-0 place-items-center rounded-full text-[11px] font-medium"
	>
		{name
			.split(/\s+/)
			.slice(0, 2)
			.map(word => word.charAt(0).toUpperCase())
			.join("")}
	</span>
)
