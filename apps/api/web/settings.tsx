/** The agent and model, the bot's name and picture, and what's connected. */
import {
	Slider,
	SliderControl,
	SliderIndicator,
	SliderThumb,
	SliderTrack,
} from "@ui-sdk/react/slider"
import {
	CheckIcon,
	CircleAlertIcon,
	CopyIcon,
	ExternalLinkIcon,
	ImageUpIcon,
	MailIcon,
	PlugIcon,
	PlusIcon,
	RotateCcwIcon,
	Trash2Icon,
	UnplugIcon,
	SquareTerminalIcon,
} from "lucide-react"
import {
	type ReactNode,
	useCallback,
	useEffect,
	useId,
	useRef,
	useState,
} from "react"
import { ask, attempt, forget, known, prefetch, useData, useTask } from "./lib"
import antigravity from "./logos/antigravity.svg"
import claude from "./logos/claude.svg"
import microsoft from "./logos/microsoft.svg"
import openai from "./logos/openai.svg"
import opencode from "./logos/opencode.svg"
import slack from "./logos/slack.svg"
import {
	Busy,
	Confirm,
	CopyButton,
	Empty,
	LoadFailed,
	Mark,
	Modal,
	More,
	Page,
	Problem,
	Tag,
} from "./parts"
import { ServiceLogo } from "./services"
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
import { DropdownMenuItem } from "./ui/dropdown-menu"
import { Input } from "./ui/input"
import { Label } from "./ui/label"
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "./ui/select"
import { Skeleton } from "./ui/skeleton"
import { Switch } from "./ui/switch"

type Choice = { id: string; name: string }
type Agent = {
	agent: string
	agents: { id: string; name: string; plan: string }[]
	models: Choice[]
	model: string
	about: string
	efforts: Choice[]
	effort: string
	canBeFast: boolean
	fast: boolean
	attribution: boolean
	changed: boolean
}
type Look = {
	bot: string
	name: string
	picture: string | null
	canUpload: boolean
}
type Connection = {
	id: string
	name: string
	about: string
	connected: string | null
	how: "code" | "paste" | "key" | "dm"
	key: boolean
}
type Tools = {
	mcp: { name: string; target: string; note: string }[]
	accounts: { name: string; detail: string }[]
}

const LOGOS: Record<string, string> = {
	codex: openai,
	claude,
	agy: antigravity,
	antigravity,
	opencode,
	slack,
	graph: microsoft,
	devops: microsoft,
}
/** OpenAI's and OpenCode's have a wide margin inside the picture. */
const TIGHT = new Set(["codex"])
function Logo({
	id,
	small,
	big,
}: {
	id: string
	small?: boolean
	big?: boolean
}) {
	if (!LOGOS[id]) return null
	return (
		<span
			aria-hidden
			className={`grid shrink-0 place-items-center overflow-hidden ${small ? "size-4" : big ? "size-9 p-0.5" : "size-7"}`}
		>
			<img
				src={LOGOS[id]}
				alt=""
				className={`size-full rounded-[4px] object-contain ${TIGHT.has(id) ? "scale-135" : ""}`}
			/>
		</span>
	)
}

function Group({
	title,
	action,
	children,
}: {
	title: string
	action?: ReactNode
	children: ReactNode
}) {
	const id = useId()
	return (
		<section aria-labelledby={id} className="min-w-0">
			<div className="mb-3 flex min-h-8 items-center justify-between gap-3">
				<h2 id={id} className="text-sm font-medium">
					{title}
				</h2>
				{action}
			</div>
			{children}
		</section>
	)
}

const Rows = ({ children }: { children: ReactNode }) => (
	<div className="bg-card divide-y overflow-hidden rounded-xl border">
		{children}
	</div>
)

function Setting({
	title,
	about,
	icon,
	htmlFor,
	children,
}: {
	title: string
	about?: ReactNode
	icon?: ReactNode
	htmlFor?: string
	children?: ReactNode
}) {
	return (
		<div className="flex min-h-14 flex-wrap items-center gap-x-4 gap-y-3 p-4">
			{icon}
			<div className="grid min-w-0 flex-1 basis-40">
				{htmlFor ? (
					<Label htmlFor={htmlFor} className="leading-5">
						{title}
					</Label>
				) : (
					<span className="leading-5 font-medium">{title}</span>
				)}
				{about && (
					<span className="text-muted-foreground truncate text-[13px] leading-[18px]">
						{about}
					</span>
				)}
			</div>
			{children}
		</div>
	)
}

/** How hard it thinks, as a scale: the names only mean something next to each other. */
function Reasoning({
	options,
	value,
	onChange,
}: {
	options: Choice[]
	value: string
	onChange: (value: string) => void
}) {
	const saved = Math.max(
		0,
		options.findIndex(option => option.id === value),
	)
	const [at, setAt] = useState(saved)
	useEffect(() => setAt(saved), [saved])
	const timer = useRef(0)
	useEffect(() => () => clearTimeout(timer.current), [])
	// The slider says its number ("3"); a screen reader should hear the name.
	const field = useRef<HTMLDivElement>(null)
	useEffect(() => {
		field.current
			?.querySelector("input[type=range]")
			?.setAttribute("aria-valuetext", options[at]?.name ?? "")
	})
	return (
		<div
			ref={field}
			className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 p-4"
		>
			<div className="grid">
				<span className="leading-5 font-medium">Reasoning</span>
				<span className="text-muted-foreground text-[13px] leading-[18px]">
					{options[at]?.name}
				</span>
			</div>
			<Slider
				min={0}
				max={options.length - 1}
				step={1}
				value={at}
				onValueChange={next => {
					const index = Number(next)
					setAt(index)
					// Saved once they settle on one, not at every step on the way.
					clearTimeout(timer.current)
					timer.current = window.setTimeout(() => {
						if (options[index]!.id !== value)
							onChange(options[index]!.id)
					}, 400)
				}}
				className="w-full sm:w-[55%]"
			>
				<SliderControl>
					<SliderTrack>
						<SliderIndicator />
						{options.map((option, index) => (
							<span
								key={option.id}
								aria-hidden
								className={`absolute top-1/2 size-1 -translate-1/2 rounded-full ${index <= at ? "bg-white/0" : "bg-foreground/25"}`}
								style={{
									left: `${(index / (options.length - 1)) * 100}%`,
								}}
							/>
						))}
						<SliderThumb aria-label="Reasoning" />
					</SliderTrack>
				</SliderControl>
			</Slider>
		</div>
	)
}

const as = (agent: string) => `/api/settings/agent?agent=${agent}`

function AgentSettings({
	connected,
	connect,
}: {
	connected?: Connection[]
	connect: (one: Connection) => void
}) {
	const { data, error, load, show } = useData<Agent>("/api/settings/agent")
	/** Switched to one whose models aren't here yet. */
	const [waiting, setWaiting] = useState(false)
	// Connecting or disconnecting an account changes which models there are.
	const accounts = connected
		?.map(one => `${one.id}:${one.connected ?? ""}`)
		.join()
	const before = useRef(accounts)
	const ids = data?.agents.map(one => one.id).join()
	useEffect(() => {
		if (!ids) return
		const changed =
			before.current !== undefined && before.current !== accounts
		before.current = accounts
		if (changed) void load()
		// Every AI's models, ahead of time, so switching is instant.
		for (const id of ids.split(",")) {
			if (changed) forget(as(id))
			prefetch(as(id))
		}
	}, [accounts, ids, load])
	/** Changes are sent one after another; only the last one's answer is shown. */
	const sending = useRef({ last: 0, queue: Promise.resolve() })
	const send = (what: string, change: object) => {
		const mine = ++sending.current.last
		sending.current.queue = sending.current.queue.then(async () => {
			await attempt(what, () => ask("/api/settings/agent", change))
			if (mine !== sending.current.last) return
			await load()
			if (mine === sending.current.last) setWaiting(false)
		})
	}
	const fast = useId()
	const attribution = useId()
	/** Shows it at once; the bot's answer follows quietly. */
	const set = (change: Partial<Agent>) => {
		forget(as(data!.agent))
		show(now => ({ ...now, ...change, changed: true }))
		send("Couldn’t save that", change)
	}
	const pick = (agent: string) => {
		if (agent === data!.agent) return
		const ready = known<Agent>(as(agent))
		show(now =>
			ready
				? { ...ready, attribution: now.attribution }
				: { ...now, agent, changed: true },
		)
		setWaiting(!ready)
		send("Couldn’t switch", { agent })
	}
	const reset = () => {
		for (const one of data!.agents) forget(as(one.id))
		send("Couldn’t reset", { reset: true })
	}
	const [refreshing, setRefreshing] = useState(false)
	const refreshModels = async () => {
		if (!data || refreshing) return
		setRefreshing(true)
		try {
			await attempt("Couldn’t refresh models", async () => {
				forget(as(data.agent))
				const res = await fetch(
					`/api/settings/agent?agent=${encodeURIComponent(data.agent)}&refresh=1`,
				)
				if (!res.ok) throw new Error()
				const fresh = (await res.json()) as Agent
				show(() => fresh)
			})
		} finally {
			setRefreshing(false)
		}
	}
	const missing = connected?.find(
		entry =>
			// OpenCode works without an account, on its free models.
			entry.id !== "opencode" &&
			entry.id === data?.agent &&
			!entry.connected,
	)
	return (
		<Group
			title="AI"
			action={
				data && (
					<div className="flex items-center gap-1">
						<Button
							variant="ghost"
							size="sm"
							disabled={refreshing}
							onClick={refreshModels}
						>
							<RotateCcwIcon
								className={refreshing ? "animate-spin" : ""}
							/>
							Refresh models
						</Button>
						{data.changed && (
							<Button variant="ghost" size="sm" onClick={reset}>
								<RotateCcwIcon /> Reset
							</Button>
						)}
					</div>
				)
			}
		>
			{error && <LoadFailed retry={load}>{error}</LoadFailed>}
			{!data && !error && (
				<div role="status" aria-label="Loading" className="grid gap-4">
					<div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
						{[0, 1, 2, 3].map(index => (
							<Skeleton
								key={index}
								className="h-[92px] rounded-xl"
							/>
						))}
					</div>
					<Skeleton className="h-52 rounded-xl" />
				</div>
			)}
			{data && (
				<div className="grid gap-4">
					<div
						role="radiogroup"
						aria-label="AI"
						className="grid grid-cols-[repeat(auto-fill,minmax(190px,1fr))] gap-2.5"
					>
						{data.agents.map(one => {
							const on = one.id === data.agent
							return (
								<label
									key={one.id}
									className={`flex min-w-0 cursor-pointer items-center gap-3 rounded-xl border p-3 transition-colors has-focus-visible:shadow-[0_0_0_3px_rgb(115_115_115/50%)] ${on ? "border-primary bg-secondary/40" : "bg-card hover:border-input"}`}
								>
									<input
										type="radio"
										name="agent"
										value={one.id}
										checked={on}
										onChange={() => pick(one.id)}
										className="sr-only"
									/>
									<Logo id={one.id} />
									<span className="grid min-w-0 flex-1">
										<span className="truncate leading-5 font-medium">
											{one.name}
										</span>
										<span className="text-muted-foreground truncate text-[13px] leading-[18px]">
											{one.plan}
										</span>
									</span>
								</label>
							)
						})}
					</div>
					{missing && (
						<div className="bg-card flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border py-3 pr-4 pl-4">
							<CircleAlertIcon
								className="size-4 shrink-0 text-amber-300"
								aria-hidden
							/>
							<p className="min-w-0 flex-1 basis-52">
								Connect {missing.name} so it can work for you.
							</p>
							<Button size="sm" onClick={() => connect(missing)}>
								<PlugIcon /> Connect
							</Button>
						</div>
					)}
					<div
						className={`transition-opacity duration-150 ${waiting ? "pointer-events-none opacity-50" : ""}`}
					>
						<Rows>
							<Setting
								title="Model"
								about={
									data.models.length
										? data.about
										: "Connect it to pick a model."
								}
							>
								<Select
									value={data.model}
									disabled={!data.models.length}
									onValueChange={model =>
										model && set({ model: String(model) })
									}
									items={data.models.map(one => ({
										value: one.id,
										label: one.name,
									}))}
								>
									<SelectTrigger
										aria-label="Model"
										className="max-w-full"
									>
										<Logo id={data.agent} small />
										<SelectValue placeholder="Default" />
									</SelectTrigger>
									<SelectContent
										align="end"
										alignItemWithTrigger={false}
									>
										{data.models.map(one => (
											<SelectItem
												key={one.id}
												value={one.id}
											>
												<Logo id={data.agent} small />
												{one.name}
											</SelectItem>
										))}
									</SelectContent>
								</Select>
							</Setting>
							{data.efforts.length > 1 && (
								<Reasoning
									key={data.model}
									options={data.efforts}
									value={data.effort}
									onChange={effort => set({ effort })}
								/>
							)}
							{data.canBeFast && (
								<Setting
									title="Fast mode"
									about="About twice as fast; uses more of your plan."
									htmlFor={fast}
								>
									<Switch
										id={fast}
										checked={data.fast}
										onCheckedChange={on =>
											set({ fast: on })
										}
									/>
								</Setting>
							)}
							<Setting
								title="Show the model on replies"
								about="A small line under each answer."
								htmlFor={attribution}
							>
								<Switch
									id={attribution}
									checked={data.attribution}
									onCheckedChange={on =>
										set({ attribution: on })
									}
								/>
							</Setting>
						</Rows>
					</div>
				</div>
			)}
		</Group>
	)
}

/** Slack shows it small and square, so it's made small and square here before it's sent. */
async function squarePicture(file: File): Promise<string> {
	const image = await createImageBitmap(file).catch(() => {
		throw new Error("Couldn’t read that picture. Try a PNG or JPEG.")
	})
	const side = Math.min(image.width, image.height)
	const canvas = new OffscreenCanvas(512, 512)
	canvas
		.getContext("2d")!
		.drawImage(
			image,
			(image.width - side) / 2,
			(image.height - side) / 2,
			side,
			side,
			0,
			0,
			512,
			512,
		)
	const bytes = new Uint8Array(
		await (await canvas.convertToBlob({ type: "image/png" })).arrayBuffer(),
	)
	let text = ""
	for (const byte of bytes) text += String.fromCharCode(byte)
	return btoa(text)
}

function LookEdit({
	look,
	onClose,
	onDone,
}: {
	look: Look
	onClose: () => void
	onDone: () => Promise<void>
}) {
	const [name, setName] = useState(look.name)
	const [file, setFile] = useState<File | null>(null)
	const [problem, setProblem] = useState<string | null>(null)
	const [over, setOver] = useState(false)
	const [preview, setPreview] = useState<string | null>(null)
	const picker = useRef<HTMLInputElement>(null)
	useEffect(() => {
		if (!file) return
		const url = URL.createObjectURL(file)
		setPreview(url)
		return () => URL.revokeObjectURL(url)
	}, [file])
	// Dropped anywhere on the page or pasted. One that misses must not make the browser open it.
	useEffect(() => {
		if (!look.canUpload) return
		const take = (files: FileList | undefined) => {
			const picture = [...(files ?? [])].find(one =>
				one.type.startsWith("image/"),
			)
			if (picture) setFile(picture)
			setProblem(picture ? null : "That isn’t a picture.")
		}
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
			take(event.dataTransfer?.files)
		}
		const paste = (event: ClipboardEvent) => {
			if (event.clipboardData?.files.length)
				take(event.clipboardData.files)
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
	}, [look.canUpload])
	const picture = (
		<img
			src={preview ?? look.picture ?? "/_laddu/bot-picture"}
			alt=""
			className="size-14 shrink-0 rounded-xl object-cover"
		/>
	)
	return (
		<Modal
			title="Name and picture"
			about={`Everyone sees them on its replies to you. You still tag it as @${look.bot}.`}
			action="Save"
			ready={name !== look.name || !!file}
			submit={async () => {
				await ask("/api/settings/look", {
					name,
					...(file ? { picture: await squarePicture(file) } : {}),
				})
				await onDone()
			}}
			onClose={onClose}
		>
			{look.canUpload ? (
				<div className="grid gap-2">
					<button
						type="button"
						onClick={() => picker.current?.click()}
						className={`focus-visible:border-ring focus-visible:ring-ring/50 flex cursor-pointer items-center gap-4 rounded-xl border border-dashed p-3 text-left transition-colors outline-none focus-visible:ring-3 ${over ? "border-foreground/60 bg-accent" : "border-input hover:bg-accent/50"}`}
					>
						{picture}
						<span className="grid gap-0.5">
							<span className="flex items-center gap-1.5 font-medium [&_svg]:size-4">
								<ImageUpIcon />
								{over
									? "Drop it to use it"
									: file
										? "Choose another picture"
										: "Choose a picture"}
							</span>
							<span className="text-muted-foreground text-[13px] pointer-coarse:hidden">
								{over
									? "Anywhere on the page works"
									: "or drop or paste one here"}
							</span>
						</span>
					</button>
					<input
						ref={picker}
						type="file"
						accept="image/*"
						className="hidden"
						onChange={event => {
							const chosen = event.target.files?.[0]
							if (!chosen) return
							setFile(chosen)
							setProblem(null)
						}}
					/>
					<Problem>{problem}</Problem>
				</div>
			) : (
				<div className="flex items-center gap-4">
					{picture}
					<p className="text-muted-foreground text-[13px]">
						The picture can’t be changed here: this bot has no
						public address for Slack to load it from.
					</p>
				</div>
			)}
			<div className="grid gap-2">
				<Label htmlFor="look-name">Name</Label>
				<Input
					id="look-name"
					autoFocus
					maxLength={40}
					placeholder={look.bot}
					autoComplete="off"
					value={name}
					onChange={event => setName(event.target.value)}
				/>
			</div>
		</Modal>
	)
}

function LookSettings() {
	const { data, error, load } = useData<Look>("/api/settings/look")
	const [editing, setEditing] = useState(false)
	const [resetting, setResetting] = useState(false)
	return (
		<Group title="Name and picture">
			{error && <LoadFailed retry={load}>{error}</LoadFailed>}
			{!data && !error && <Skeleton className="h-[74px] rounded-xl" />}
			{data && (
				<div className="bg-card flex flex-wrap items-center gap-4 rounded-xl border p-4">
					<button
						type="button"
						aria-label="Change its picture"
						onClick={() => setEditing(true)}
						className="group relative size-10 shrink-0 cursor-pointer overflow-hidden rounded-lg"
					>
						<img
							src={data.picture ?? "/_laddu/bot-picture"}
							alt=""
							className="size-full object-cover"
						/>
						<span className="absolute inset-0 grid place-items-center bg-black/55 opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100 [&_svg]:size-4">
							<ImageUpIcon />
						</span>
					</button>
					<div className="min-w-0 flex-1 basis-40">
						<p className="truncate font-medium">
							{data.name || data.bot}
						</p>
						<p className="text-muted-foreground text-[13px]">
							How it appears when it replies to you
						</p>
					</div>
					{(data.name || data.picture) && (
						<Button
							variant="ghost"
							size="sm"
							onClick={() => setResetting(true)}
						>
							<RotateCcwIcon /> Reset
						</Button>
					)}
					<Button
						variant="outline"
						size="sm"
						onClick={() => setEditing(true)}
					>
						Change
					</Button>
				</div>
			)}
			{resetting && data && (
				<Confirm
					title="Reset the name and picture?"
					action="Reset"
					onClose={() => setResetting(false)}
					run={async () => {
						await ask("/api/settings/look", { reset: true })
						await load()
					}}
				>
					It goes back to being called {data.bot}, with its own
					picture. The one you uploaded is deleted.
				</Confirm>
			)}
			{editing && data && (
				<LookEdit
					look={data}
					onClose={() => setEditing(false)}
					onDone={load}
				/>
			)}
		</Group>
	)
}

type Done = {
	one: Connection
	onClose: () => void
	onDone: () => Promise<void>
}

const Step = ({ n, children }: { n: number; children: ReactNode }) => (
	<li className="flex gap-3">
		<span
			aria-hidden
			className="bg-secondary grid size-6 shrink-0 place-items-center rounded-full text-xs font-medium"
		>
			{n}
		</span>
		<div className="min-w-0 flex-1 pt-0.5">{children}</div>
	</li>
)

/** Signs in on the provider's own page: with a code to enter there, or one to paste back here. */
function Connect({
	one,
	connected,
	onClose,
	onDone,
	useKey,
}: Done & { connected: boolean; useKey: () => void }) {
	const [open, setOpen] = useState(true)
	const [code, setCode] = useState("")
	const [sent, setSent] = useState(false)
	const [started, setStarted] = useState<{
		link?: string
		code?: string
	} | null>(null)
	const start = useTask()
	const paste = useTask()
	const pastes = one.how === "paste" || one.how === "key"
	const begin = () =>
		start.run(async () =>
			setStarted(
				(await ask("/api/settings/connect", { id: one.id })) ?? {},
			),
		)
	useEffect(() => {
		void begin()
		// Once, when it opens: each start replaces the sign-in before it.
	}, [])
	// Finished on the provider's page: this one can only find out by asking.
	useEffect(() => {
		if (one.how !== "code" || !started) return
		const timer = setInterval(() => void onDone(), 4000)
		return () => clearInterval(timer)
	}, [started, one.how, onDone])
	useEffect(() => {
		if (connected && one.how === "code") setOpen(false)
	}, [connected, one.how])
	return (
		<Dialog
			open={open}
			onOpenChange={setOpen}
			onOpenChangeComplete={next => !next && onClose()}
		>
			<DialogContent className="sm:max-w-md">
				<DialogHeader className="flex-row items-center gap-3.5">
					<Logo id={one.id} big />
					<div className="grid min-w-0">
						<DialogTitle>Connect {one.name}</DialogTitle>
						<DialogDescription>{one.about}</DialogDescription>
					</div>
				</DialogHeader>
				{!started && !start.error && (
					<p
						role="status"
						className="text-muted-foreground flex items-center gap-2 py-4"
					>
						<Busy on /> Getting your sign-in ready
					</p>
				)}
				{start.error && (
					<LoadFailed retry={() => void begin()}>
						{start.error}
					</LoadFailed>
				)}
				{started && one.how === "dm" && (
					<p className="bg-card flex items-center gap-3 rounded-lg border px-4 py-3">
						<MailIcon className="size-4 shrink-0" aria-hidden />
						Check your DMs in Slack. Open the link there to finish.
					</p>
				)}
				{started?.code && (
					<div className="grid gap-4">
						<div className="bg-background relative rounded-xl border py-5 text-center">
							<code className="font-mono text-2xl font-medium tracking-[0.12em] select-all">
								{started.code}
							</code>
							<span className="absolute top-1.5 right-1.5">
								<CopyButton
									label="Copy code"
									read={async () => started.code!}
								/>
							</span>
						</div>
						<p className="text-pretty">
							Sign in to {one.name} and enter this code. This
							closes by itself when you’re done.
						</p>
						<p className="text-muted-foreground text-[13px] leading-[18px] text-pretty">
							First time? In ChatGPT’s security settings, turn on
							device code sign‑in for Codex.
						</p>
					</div>
				)}
				{started?.link && pastes && (
					<form
						id="paste"
						onSubmit={event => {
							event.preventDefault()
							void paste.run(async () => {
								await (one.how === "key"
									? ask("/api/settings/key", {
											id: one.id,
											value: code,
										})
									: ask("/api/settings/paste", {
											id: one.id,
											code,
										}))
								await onDone()
								setOpen(false)
							})
						}}
					>
						<ol className="grid gap-5">
							<Step n={1}>
								<p>
									{one.how === "key"
										? "Sign in on its page and create a key."
										: "Sign in on its page."}
								</p>
								<div className="mt-2.5 flex items-center gap-2">
									<Button
										variant="outline"
										className="flex-1"
										nativeButton={false}
										render={
											<a
												href={started.link}
												target="_blank"
												rel="noreferrer"
											/>
										}
									>
										Open {one.name} <ExternalLinkIcon />
									</Button>
									<CopyButton
										label="Copy sign-in link"
										read={async () => started.link!}
									/>
								</div>
							</Step>
							<Step n={2}>
								<Label
									htmlFor="connect-code"
									className="leading-5 font-normal"
								>
									{one.how === "key"
										? "Paste the key:"
										: "Paste the code it gives you:"}
								</Label>
								<Input
									id="connect-code"
									type={
										one.how === "key" ? "password" : "text"
									}
									className="mt-2.5 font-mono"
									autoComplete="off"
									spellCheck={false}
									value={code}
									onChange={event =>
										setCode(event.target.value)
									}
								/>
							</Step>
						</ol>
					</form>
				)}
				<Problem>{paste.error}</Problem>
				{one.key && started && (
					<button
						type="button"
						onClick={useKey}
						className="text-muted-foreground hover:text-foreground w-fit cursor-pointer rounded-sm text-[13px] underline decoration-from-font underline-offset-4 transition-colors"
					>
						Use an API key instead
					</button>
				)}
				<DialogFooter>
					<DialogClose render={<Button variant="outline" />}>
						{one.how === "dm" ? "Done" : "Cancel"}
					</DialogClose>
					{started?.code && started.link && (
						<div className="flex items-center gap-2">
							<Button
								className="flex-1"
								nativeButton={false}
								render={
									<a
										href={started.link}
										target="_blank"
										rel="noreferrer"
										onClick={() => {
											// If the browser won't, the code is still there to copy.
											void navigator.clipboard
												.writeText(started.code!)
												.then(
													() => setSent(true),
													() => {},
												)
										}}
									/>
								}
							>
								{sent ? <CheckIcon /> : <CopyIcon />}
								{sent
									? `Copied. Open ${one.name}`
									: `Copy and open ${one.name}`}
							</Button>

							<CopyButton
								label="Copy sign-in link"
								read={async () => started.link!}
							/>
						</div>
					)}
					{pastes && (
						<Button
							type="submit"
							form="paste"
							disabled={paste.busy || !started || !code.trim()}
						>
							<Busy on={paste.busy} /> Connect
						</Button>
					)}
				</DialogFooter>
			</DialogContent>
		</Dialog>
	)
}

function UseKey({ one, onClose, onDone }: Done) {
	const [value, setValue] = useState("")
	return (
		<Modal
			title={`Use an API key for ${one.name}`}
			about="You pay per use with the provider, instead of using a plan."
			action="Connect"
			ready={!!value.trim()}
			submit={async () => {
				await ask("/api/settings/key", { id: one.id, value })
				await onDone()
			}}
			onClose={onClose}
		>
			<div className="grid gap-2">
				<Label htmlFor="api-key">API key</Label>
				<Input
					id="api-key"
					type="password"
					className="masked font-mono"
					autoComplete="new-password"
					value={value}
					onChange={event => setValue(event.target.value)}
				/>
			</div>
		</Modal>
	)
}

type Doing =
	{ is: "add" } | { is: "connect" | "key" | "disconnect"; one: Connection }

/** Everything that isn't connected yet; choosing one starts its sign-in. */
function AddAccount({
	options,
	onPick,
	onClose,
}: {
	options: Connection[]
	onPick: (one: Connection) => void
	onClose: () => void
}) {
	const [open, setOpen] = useState(true)
	const [query, setQuery] = useState("")
	const picked = useRef<Connection | null>(null)
	const shown = options.filter(one =>
		`${one.name} ${one.about}`.toLowerCase().includes(query.toLowerCase()),
	)
	return (
		<Dialog
			open={open}
			onOpenChange={setOpen}
			onOpenChangeComplete={next => {
				if (next) return
				if (picked.current) onPick(picked.current)
				else onClose()
			}}
		>
			<DialogContent className="sm:max-w-lg">
				<DialogHeader>
					<DialogTitle>Add an account</DialogTitle>
					<DialogDescription>
						You sign in on its own page. Only you can use it.
					</DialogDescription>
				</DialogHeader>
				{options.length > 8 && (
					<Input
						aria-label="Search accounts"
						placeholder="Search"
						value={query}
						onChange={event => setQuery(event.target.value)}
					/>
				)}
				<div className="-m-1 grid max-h-[50dvh] gap-2 overflow-y-auto p-1 sm:grid-cols-2">
					{shown.map(one => (
						<button
							key={one.id}
							type="button"
							onClick={() => {
								picked.current = one
								setOpen(false)
							}}
							className="bg-card hover:border-input hover:bg-secondary/40 flex min-w-0 cursor-pointer items-center gap-3 rounded-lg border p-3 text-left transition-colors"
						>
							<Logo id={one.id} />
							<span className="grid min-w-0">
								<span className="truncate leading-5 font-medium">
									{one.name}
								</span>
								<span className="text-muted-foreground line-clamp-2 text-[13px] leading-[18px]">
									{one.about}
								</span>
							</span>
						</button>
					))}
				</div>
			</DialogContent>
		</Dialog>
	)
}

function Connections({
	data,
	error,
	load,
	doing,
	setDoing,
}: {
	data: { connections: Connection[] } | null
	error: string
	load: () => Promise<void>
	doing: Doing | null
	setDoing: (doing: Doing | null) => void
}) {
	const close = useCallback(() => setDoing(null), [setDoing])
	const done = { onClose: close, onDone: load }
	const connected = data?.connections.filter(one => one.connected) ?? []
	const others = data?.connections.filter(one => !one.connected) ?? []
	return (
		<Group
			title="Accounts"
			action={
				!!others.length &&
				!!connected.length && (
					<Button
						variant="outline"
						size="sm"
						onClick={() => setDoing({ is: "add" })}
					>
						<PlusIcon /> Add account
					</Button>
				)
			}
		>
			{error && <LoadFailed retry={load}>{error}</LoadFailed>}
			{!data && !error && (
				<Skeleton className="late h-[70px] rounded-xl" />
			)}
			{data && !connected.length && (
				<Empty
					icon={<PlugIcon />}
					title="No accounts connected"
					action={
						<Button
							size="sm"
							onClick={() => setDoing({ is: "add" })}
						>
							<PlusIcon /> Add account
						</Button>
					}
				>
					Connect the AI plan you already pay for, and the services it
					should use for you.
				</Empty>
			)}
			{!!connected.length && (
				<Rows>
					{connected.map(one => (
						<Setting
							key={one.id}
							title={one.name}
							icon={<Logo id={one.id} big />}
							about={one.connected}
						>
							<div className="flex items-center gap-2">
								<Tag tone="green">Connected</Tag>
								<More label={one.name}>
									<DropdownMenuItem
										variant="destructive"
										onClick={() =>
											setDoing({ is: "disconnect", one })
										}
									>
										<UnplugIcon /> Disconnect…
									</DropdownMenuItem>
								</More>
							</div>
						</Setting>
					))}
				</Rows>
			)}
			{doing?.is === "add" && (
				<AddAccount
					options={others}
					onPick={one => setDoing({ is: "connect", one })}
					onClose={close}
				/>
			)}
			{doing?.is === "connect" && (
				<Connect
					one={doing.one}
					connected={
						!!data?.connections.find(one => one.id === doing.one.id)
							?.connected
					}
					useKey={() => setDoing({ is: "key", one: doing.one })}
					{...done}
				/>
			)}
			{doing?.is === "key" && <UseKey one={doing.one} {...done} />}
			{doing?.is === "disconnect" && (
				<Confirm
					title={`Disconnect ${doing.one.name}?`}
					action="Disconnect"
					onClose={close}
					run={async () => {
						await ask("/api/settings/disconnect", {
							id: doing.one.id,
						})
						await load()
					}}
				>
					It can’t be used for you until you connect it again.
				</Confirm>
			)}
		</Group>
	)
}

function toolDetail(detail: string) {
	const parts = detail.split(/(`[^`\n]+`)/)
	if (parts.length === 1) return detail
	return (
		<span className="block leading-5 text-balance [overflow-wrap:anywhere] whitespace-normal">
			{parts.map((part, index) =>
				index % 2 ? (
					<code
						key={index}
						className="bg-secondary text-foreground rounded box-decoration-clone px-1 py-0.5 font-mono text-xs"
					>
						{part.slice(1, -1)}
					</code>
				) : (
					part
				),
			)}
		</span>
	)
}

/** Whose logo a sign-in found on its computer gets, and what it's for when the details don't say. */
const SIGN_INS: Record<
	string,
	{ logo?: [name: string, site: string]; about?: string; title?: string }
> = {
	AWS: { logo: ["AWS", "aws.amazon.com"] },
	"GitHub CLI": { logo: ["GITHUB", "github.com"] },
	"Azure CLI": { logo: ["AZURE", "azure.microsoft.com"] },
	"Google Cloud": { logo: ["GOOGLE_CLOUD", "cloud.google.com"] },
	Kubernetes: { logo: ["KUBERNETES", "kubernetes.io"] },
	"Docker registries": { logo: ["DOCKER", "docker.com"] },
	npm: { logo: ["NPM", "npmjs.com"] },
	Git: { logo: ["GIT", "git-scm.com"] },
	Tailscale: {
		logo: ["TAILSCALE", "tailscale.com"],
		about: "Puts its computer on your private network:",
	},
	"Computers over SSH": { title: "SSH", about: "It can sign in to" },
}

function ToolList() {
	const { data, error, load } = useData<Tools>("/api/settings/tools")
	const [removing, setRemoving] = useState<string | null>(null)
	if (!data?.mcp.length && !data?.accounts.length && !error) return null
	return (
		<Group title="Tools it can use">
			{error && <LoadFailed retry={load}>{error}</LoadFailed>}
			{data && (
				<Rows>
					{data.mcp.map(server => (
						<Setting
							key={server.name}
							title={server.name}
							icon={
								<Mark tone="plain">
									<PlugIcon />
								</Mark>
							}
							about={server.note || server.target}
						>
							<More label={server.name}>
								<DropdownMenuItem
									variant="destructive"
									onClick={() => setRemoving(server.name)}
								>
									<Trash2Icon /> Remove…
								</DropdownMenuItem>
							</More>
						</Setting>
					))}
					{data.accounts.map(({ name, detail }) => {
						const { logo, about, title } = SIGN_INS[name] ?? {}
						return (
							<Setting
								key={name}
								title={title ?? name}
								icon={
									logo ? (
										<ServiceLogo
											name={logo[0]}
											site={logo[1]}
										/>
									) : (
										<Mark tone="plain">
											<SquareTerminalIcon />
										</Mark>
									)
								}
								about={toolDetail(
									about
										? `${about} ${detail.replace(/^joined /, "")}`
										: detail,
								)}
							/>
						)
					})}
				</Rows>
			)}
			{removing && (
				<Confirm
					title={`Remove ${removing}?`}
					action="Remove"
					onClose={() => setRemoving(null)}
					run={async () => {
						await ask("/api/settings/remove-tool", {
							name: removing,
						})
						await load()
					}}
				>
					It can’t use this tool for you any more. You can ask it to
					connect it again.
				</Confirm>
			)}
		</Group>
	)
}

export function Settings() {
	const accounts = useData<{ connections: Connection[] }>(
		"/api/settings/connections",
	)
	const [doing, setDoing] = useState<Doing | null>(null)
	return (
		<Page title="Settings">
			<AgentSettings
				connected={accounts.data?.connections}
				connect={one => setDoing({ is: "connect", one })}
			/>
			<Connections {...accounts} doing={doing} setDoing={setDoing} />
			<LookSettings />
			<ToolList />
		</Page>
	)
}
