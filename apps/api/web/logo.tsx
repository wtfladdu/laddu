/** Someone's own logo for a key, skill or automation: showing it, and picking one. */
import { ImageUpIcon, Loader2Icon } from "lucide-react"
import { type ReactNode, useEffect, useRef, useState } from "react"
import { ask } from "./lib"
import { Modal, Problem } from "./parts"
import { Button } from "./ui/button"
import { Input } from "./ui/input"
import { Label } from "./ui/label"

export type Logo = { picture?: string; site?: string }

/** Any picture the browser can show, as a square PNG: the middle of it, or all of it. */
export async function squarePicture(
	file: File,
	size: number,
	whole = false,
): Promise<string> {
	const url = URL.createObjectURL(file)
	try {
		// An <img> reads SVGs too, which createImageBitmap doesn't.
		const image = new Image()
		image.src = url
		await image.decode().catch(() => {
			throw new Error("Couldn’t read that picture. Try a PNG or JPEG.")
		})
		const width = image.naturalWidth || size
		const height = image.naturalHeight || size
		const scale = (whole ? Math.min : Math.max)(size / width, size / height)
		const canvas = document.createElement("canvas")
		canvas.width = canvas.height = size
		canvas
			.getContext("2d")!
			.drawImage(
				image,
				(size - width * scale) / 2,
				(size - height * scale) / 2,
				width * scale,
				height * scale,
			)
		return canvas.toDataURL("image/png").split(",")[1]!
	} finally {
		URL.revokeObjectURL(url)
	}
}

/** Pictures dropped anywhere on the page or pasted. One that misses must not make the browser open it. */
export function useDropped(
	on: boolean,
	take: (picture: File | null) => void,
): boolean {
	const [over, setOver] = useState(false)
	const latest = useRef(take)
	latest.current = take
	useEffect(() => {
		if (!on) return
		const found = (files: FileList | undefined) =>
			latest.current(
				[...(files ?? [])].find(one => one.type.startsWith("image/")) ??
					null,
			)
		const hasFiles = (event: DragEvent) =>
			!!event.dataTransfer?.types.includes("Files")
		const drag = (event: DragEvent) => {
			if (!hasFiles(event)) return
			event.preventDefault()
			setOver(true)
		}
		// Leaving the page has nowhere it's going to; moving between elements does.
		const leave = (event: DragEvent) =>
			!event.relatedTarget && setOver(false)
		const drop = (event: DragEvent) => {
			setOver(false)
			if (!hasFiles(event)) return
			event.preventDefault()
			found(event.dataTransfer?.files)
		}
		const paste = (event: ClipboardEvent) => {
			if (event.clipboardData?.files.length)
				found(event.clipboardData.files)
		}
		addEventListener("dragover", drag)
		addEventListener("dragleave", leave)
		addEventListener("drop", drop)
		addEventListener("paste", paste)
		return () => {
			removeEventListener("dragover", drag)
			removeEventListener("dragleave", leave)
			removeEventListener("drop", drop)
			removeEventListener("paste", paste)
		}
	}, [on])
	return over
}

export const iconAt = (name: string, site: string) =>
	`/api/keys/icon?${new URLSearchParams({ name, site })}`
export const pictureAt = (picture: string) =>
	`/api/logos/picture?${new URLSearchParams({ name: picture })}`

/** The logo they picked, or what stands in until it's there and if there's none. */
export function OwnLogo({
	logo,
	children,
}: {
	logo?: Logo
	children: ReactNode
}) {
	const src = logo?.picture
		? pictureAt(logo.picture)
		: logo?.site
			? iconAt("", logo.site)
			: ""
	return <Loaded src={src}>{children}</Loaded>
}

export function Loaded({
	src,
	children,
}: {
	src: string
	children: ReactNode
}) {
	const [loaded, setLoaded] = useState("")
	const [missing, setMissing] = useState("")
	const shown = !!src && loaded === src
	return (
		<span className="relative block size-9 shrink-0">
			{!shown && children}
			{src && missing !== src && (
				<img
					key={src}
					src={src}
					alt=""
					onLoad={() => setLoaded(src)}
					onError={() => setMissing(src)}
					className={`absolute inset-0 size-9 rounded-lg object-contain ${shown ? "" : "opacity-0"}`}
				/>
			)}
		</span>
	)
}

/** Long enough to finish a word, short enough to feel live. */
const TYPING_MS = 400

/** A picture being picked: the one it has, a new file, or none. */
export function usePicture(was?: string) {
	const [file, setFile] = useState<File | null>(null)
	const [kept, setKept] = useState(was)
	const [preview, setPreview] = useState("")
	const [problem, setProblem] = useState("")
	useEffect(() => {
		if (!file) return setPreview("")
		const url = URL.createObjectURL(file)
		setPreview(url)
		return () => URL.revokeObjectURL(url)
	}, [file])
	const take = (picture: File | null) => {
		if (picture) setFile(picture)
		setProblem(picture ? "" : "That isn’t a picture.")
	}
	return {
		src: preview || (kept ? pictureAt(kept) : ""),
		problem,
		take,
		clear: () => {
			setFile(null)
			setKept(undefined)
			setProblem("")
		},
		changed: !!file || kept !== was,
		/** What to send: nothing when it's as it was. */
		read: async (): Promise<{ picture?: string | null }> =>
			file
				? { picture: await squarePicture(file, 256, true) }
				: kept !== was
					? { picture: null }
					: {},
	}
}

/**
 * The logo as it will be, and the button to pick a picture. Without a picture it follows the website
 * and name as they're typed, with a spinner while it's looked for. Its place never moves.
 */
export function LogoButton({
	picture,
	name = "",
	site,
	children,
}: {
	picture: ReturnType<typeof usePicture>
	name?: string
	site: string
	/** Until there's a logo. */
	children: ReactNode
}) {
	const picker = useRef<HTMLInputElement>(null)
	const over = useDropped(true, picture.take)
	const typed = site.trim()
	const src = picture.src || (name || typed ? iconAt(name, typed) : "")
	const [settled, setSettled] = useState(src)
	const [found, setFound] = useState<{ src: string; ok: boolean } | null>(
		null,
	)
	useEffect(() => {
		// Nothing to wait for once it's empty, or it's a picture they have here.
		const wait = src && !picture.src ? TYPING_MS : 0
		const timer = setTimeout(() => setSettled(src), wait)
		return () => clearTimeout(timer)
	}, [src, picture.src])
	const done = !src || found?.src === src
	const shown = !!src && done && !!found?.ok
	return (
		<>
			<button
				type="button"
				aria-label="Choose a logo"
				title="Choose, drop or paste a picture"
				onClick={() => picker.current?.click()}
				className={`group text-muted-foreground focus-visible:border-ring focus-visible:ring-ring/50 relative grid size-10 shrink-0 cursor-pointer place-items-center overflow-hidden rounded-lg border outline-none focus-visible:ring-3 [&_svg]:size-[18px] ${over ? "border-foreground/60 bg-accent" : "bg-input/30"}`}
			>
				{done ? (
					!shown && children
				) : (
					<Loader2Icon aria-hidden className="animate-spin" />
				)}
				{settled && settled === src && (
					<img
						key={src}
						src={src}
						alt=""
						onLoad={() => setFound({ src, ok: true })}
						onError={() => setFound({ src, ok: false })}
						className={`absolute inset-0 size-full object-contain p-1 ${shown ? "" : "opacity-0"}`}
					/>
				)}
				<span className="text-foreground absolute inset-0 grid place-items-center bg-black/65 opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100">
					<ImageUpIcon aria-hidden />
				</span>
			</button>
			<span role="status" className="sr-only">
				{done ? "" : "Finding its logo"}
			</span>
			<input
				ref={picker}
				type="file"
				accept="image/*"
				aria-label="Logo picture"
				className="hidden"
				onChange={event => {
					const chosen = event.target.files?.[0]
					// The same file can be picked again after it's removed.
					event.target.value = ""
					if (chosen) picture.take(chosen)
				}}
			/>
		</>
	)
}

/** Where the logo comes from, when there's no picture. With one, a way to take it away. */
export function LogoSite({
	picture,
	site,
	onChange,
}: {
	picture: ReturnType<typeof usePicture>
	site: string
	onChange: (site: string) => void
}) {
	return (
		<div className="grid gap-2">
			<Label htmlFor="logo-site">
				Website
				<span className="text-muted-foreground font-normal">
					optional, for its logo
				</span>
			</Label>
			<Input
				id="logo-site"
				maxLength={200}
				inputMode="url"
				autoCapitalize="none"
				autoComplete="off"
				spellCheck={false}
				placeholder="linear.app"
				value={site}
				onChange={event => onChange(event.target.value)}
			/>
			{picture.src && (
				<p className="text-muted-foreground flex flex-wrap items-center gap-x-2 text-[13px]">
					Your picture is used instead.
					<Button
						variant="link"
						size="sm"
						className="h-auto p-0 text-[13px]"
						onClick={picture.clear}
					>
						Remove picture
					</Button>
				</p>
			)}
			<Problem>{picture.problem}</Problem>
		</div>
	)
}

/** A skill's or automation's logo. Emptying it goes back to the letter or icon it started with. */
export function LogoEdit({
	of,
	title,
	about,
	logo = {},
	onClose,
	onDone,
	children,
}: {
	of: { kind: "skill" | "automation"; id: string }
	title: string
	about?: string
	logo?: Logo
	onClose: () => void
	onDone: () => Promise<void>
	children: ReactNode
}) {
	const picture = usePicture(logo.picture)
	const [site, setSite] = useState(logo.site ?? "")
	const picker = useRef<HTMLDivElement>(null)
	return (
		<Modal
			title={`Logo for ${title}`}
			about={about}
			action="Save"
			ready={picture.changed || site.trim() !== (logo.site ?? "")}
			submit={async () => {
				await ask("/api/logos/save", {
					...of,
					site,
					...(await picture.read()),
				})
				await onDone()
			}}
			onClose={onClose}
		>
			<div ref={picker} className="flex items-center gap-3">
				<LogoButton picture={picture} site={site}>
					{children}
				</LogoButton>
				<div className="min-w-0">
					<Button
						variant="outline"
						size="sm"
						onClick={() =>
							picker.current
								?.querySelector<HTMLInputElement>(
									"input[type=file]",
								)
								?.click()
						}
					>
						<ImageUpIcon /> Choose a picture
					</Button>
					<p className="text-muted-foreground mt-1 text-[13px] pointer-coarse:hidden">
						or drop or paste one here
					</p>
				</div>
			</div>
			<LogoSite picture={picture} site={site} onChange={setSite} />
		</Modal>
	)
}
