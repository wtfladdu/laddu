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
	ExternalLinkIcon,
	ImageUpIcon,
	KeyRoundIcon,
	MailIcon,
	MonitorIcon,
	PlugIcon,
	RotateCcwIcon,
	Trash2Icon,
	UnplugIcon,
} from "lucide-react"
import {
	type ReactNode,
	useCallback,
	useEffect,
	useId,
	useRef,
	useState,
} from "react"
import { ask, attempt, useData, useTask } from "./lib"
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
	LoadFailed,
	Modal,
	More,
	Page,
	Problem,
} from "./parts"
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
	how: "code" | "paste" | "dm"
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
const Logo = ({ id, small }: { id: string; small?: boolean }) =>
	LOGOS[id] ? (
		<img
			src={LOGOS[id]}
			alt=""
			className={`shrink-0 rounded-[4px] object-contain ${small ? "size-4" : "size-5"} ${id === "codex" ? "scale-140" : ""}`}
		/>
	) : null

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
	children: ReactNode
}) {
	return (
		<div className="flex min-h-14 flex-wrap items-center gap-x-4 gap-y-3 px-4 py-3.5 sm:px-5">
			{icon && (
				<span
					aria-hidden
					className="bg-secondary grid size-10 shrink-0 place-items-center rounded-lg border [&_svg]:size-[18px]"
				>
					{icon}
				</span>
			)}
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
		<div ref={field} className="px-4 py-3.5 sm:px-5">
			<div className="flex items-baseline justify-between gap-3">
				<span className="font-medium">Reasoning</span>
				<span className="text-muted-foreground">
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
				className="mt-2"
			>
				<SliderControl>
					<SliderTrack>
						<SliderIndicator />
						{options.map((option, index) => (
							<span
								key={option.id}
								aria-hidden
								className={`absolute top-1/2 size-1 -translate-1/2 rounded-full ${index <= at ? "bg-background/50" : "bg-foreground/30"}`}
								style={{
									left: `${(index / (options.length - 1)) * 100}%`,
								}}
							/>
						))}
						<SliderThumb aria-label="Reasoning" />
					</SliderTrack>
				</SliderControl>
			</Slider>
			<div className="text-muted-foreground mt-0.5 flex justify-between text-[13px]">
				<span>Faster</span>
				<span>Thinks longer</span>
			</div>
		</div>
	)
}

function AgentSettings({ connected }: { connected?: Connection[] }) {
	const { data, error, load, show } = useData<Agent>("/api/settings/agent")
	const [picking, setPicking] = useState<string | null>(null)
	const fast = useId()
	const attribution = useId()
	/** Shows it at once; the bot's answer follows quietly. */
	const set = async (change: Partial<Agent>) => {
		show(now => ({ ...now, ...change, changed: true }))
		await attempt("Couldn’t save that", () =>
			ask("/api/settings/agent", change),
		)
		await load()
	}
	const pick = async (agent: string) => {
		if (agent === data!.agent || picking) return
		setPicking(agent)
		await attempt("Couldn’t switch", () =>
			ask("/api/settings/agent", { agent }),
		)
		await load()
		setPicking(null)
	}
	const reset = async () => {
		await attempt("Couldn’t reset", () =>
			ask("/api/settings/agent", { reset: true }),
		)
		await load()
	}
	const state = (id: string) => {
		const one = connected?.find(entry => entry.id === id)
		return one ? (one.connected ? "Connected" : "Not connected") : null
	}
	const current = picking ?? data?.agent
	return (
		<Group
			title="AI"
			action={
				data?.changed && (
					<Button variant="ghost" size="sm" onClick={reset}>
						<RotateCcwIcon /> Reset
					</Button>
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
						className="grid grid-cols-2 gap-3 lg:grid-cols-4"
					>
						{data.agents.map(one => {
							const on = one.id === current
							return (
								<label
									key={one.id}
									className={`bg-card hover:border-input relative grid cursor-pointer gap-3 rounded-xl border p-3.5 transition-colors has-focus-visible:shadow-[0_0_0_3px_rgb(115_115_115/50%)] ${on ? "border-primary/70! bg-secondary/40" : ""}`}
								>
									<input
										type="radio"
										name="agent"
										value={one.id}
										checked={on}
										onChange={() => void pick(one.id)}
										className="sr-only"
									/>
									<span className="flex h-5 items-center justify-between">
										<Logo id={one.id} />
										{picking === one.id ? (
											<Busy on />
										) : (
											on && (
												<span className="bg-primary text-primary-foreground grid size-4 place-items-center rounded-full">
													<CheckIcon
														className="size-3"
														aria-hidden
													/>
												</span>
											)
										)}
									</span>
									<span className="grid min-w-0">
										<span className="truncate font-medium">
											{one.name}
										</span>
										<span className="text-muted-foreground truncate text-[13px]">
											{state(one.id) ?? one.plan}
										</span>
									</span>
								</label>
							)
						})}
					</div>
					<div
						className={`transition-opacity duration-150 ${picking ? "pointer-events-none opacity-50" : ""}`}
					>
						<Rows>
							<Setting
								title="Model"
								about={
									data.models.length
										? data.about
										: "Connect it below to pick a model."
								}
							>
								<Select
									value={data.model}
									disabled={!data.models.length}
									onValueChange={model =>
										model &&
										void set({ model: String(model) })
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
									onChange={effort => void set({ effort })}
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
											void set({ fast: on })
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
										void set({ attribution: on })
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
	const [preview, setPreview] = useState<string | null>(null)
	const picker = useRef<HTMLInputElement>(null)
	useEffect(() => {
		if (!file) return
		const url = URL.createObjectURL(file)
		setPreview(url)
		return () => URL.revokeObjectURL(url)
	}, [file])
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
			<div className="flex items-center gap-4">
				<img
					src={preview ?? look.picture ?? "/_laddu/bot-picture"}
					alt=""
					className="size-16 shrink-0 rounded-xl border object-cover"
				/>
				{look.canUpload && (
					<>
						<input
							ref={picker}
							type="file"
							accept="image/*"
							className="hidden"
							onChange={event =>
								setFile(event.target.files?.[0] ?? null)
							}
						/>
						<Button
							type="button"
							variant="outline"
							size="sm"
							onClick={() => picker.current?.click()}
						>
							<ImageUpIcon /> Choose a picture
						</Button>
					</>
				)}
			</div>
			<div className="grid gap-2">
				<Label htmlFor="look-name">Name</Label>
				<Input
					id="look-name"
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
	const task = useTask()
	return (
		<Group title="Name and picture">
			{error && <LoadFailed retry={load}>{error}</LoadFailed>}
			{!data && !error && <Skeleton className="h-[74px] rounded-xl" />}
			{data && (
				<div className="bg-card flex flex-wrap items-center gap-4 rounded-xl border px-4 py-3.5 sm:px-5">
					<img
						src={data.picture ?? "/_laddu/bot-picture"}
						alt=""
						className="size-10 shrink-0 rounded-lg object-cover"
					/>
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
							disabled={task.busy}
							onClick={() =>
								task.run(() =>
									attempt("Couldn’t reset", async () => {
										await ask("/api/settings/look", {
											reset: true,
										})
										await load()
									}),
								)
							}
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
}: Done & { connected: boolean }) {
	const [open, setOpen] = useState(true)
	const [code, setCode] = useState("")
	const [started, setStarted] = useState<{
		link?: string
		code?: string
	} | null>(null)
	const start = useTask()
	const paste = useTask()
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
	const link = started?.link && (
		<Button
			variant={one.how === "paste" ? "outline" : "default"}
			size="sm"
			className="mt-2"
			nativeButton={false}
			render={<a href={started.link} target="_blank" rel="noreferrer" />}
		>
			<ExternalLinkIcon /> Open {one.name}
		</Button>
	)
	return (
		<Dialog
			open={open}
			onOpenChange={setOpen}
			onOpenChangeComplete={next => !next && onClose()}
		>
			<DialogContent className="sm:max-w-md">
				<DialogHeader>
					<DialogTitle className="flex items-center gap-2">
						<Logo id={one.id} /> Connect {one.name}
					</DialogTitle>
					<DialogDescription>{one.about}</DialogDescription>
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
				{started?.link && one.how === "code" && (
					<ol className="grid gap-4">
						<Step n={1}>
							In ChatGPT’s security settings, turn on device code
							sign-in for Codex. You only do this once.
						</Step>
						<Step n={2}>
							Copy this code:
							<span className="bg-background mt-2 flex items-center justify-between rounded-lg border py-1 pr-1 pl-3">
								<code className="font-mono text-base tracking-widest">
									{started.code}
								</code>
								<CopyButton
									label="Copy code"
									read={async () => started.code!}
								/>
							</span>
						</Step>
						<Step n={3}>
							<p>
								Sign in there and enter it. This closes by
								itself.
							</p>
							{link}
						</Step>
					</ol>
				)}
				{started?.link && one.how === "paste" && (
					<form
						id="paste"
						onSubmit={event => {
							event.preventDefault()
							void paste.run(async () => {
								await ask("/api/settings/paste", {
									id: one.id,
									code,
								})
								await onDone()
								setOpen(false)
							})
						}}
					>
						<ol className="grid gap-4">
							<Step n={1}>
								<p>Sign in on its page.</p>
								{link}
							</Step>
							<Step n={2}>
								<Label
									htmlFor="connect-code"
									className="leading-5 font-normal"
								>
									Paste the code it gives you:
								</Label>
								<Input
									id="connect-code"
									className="mt-2 font-mono"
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
				<DialogFooter>
					<DialogClose render={<Button variant="outline" />}>
						{one.how === "dm" ? "Done" : "Cancel"}
					</DialogClose>
					{one.how === "paste" && (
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
					className="font-mono"
					autoComplete="new-password"
					value={value}
					onChange={event => setValue(event.target.value)}
				/>
			</div>
		</Modal>
	)
}

function Connections({
	data,
	error,
	load,
}: {
	data: { connections: Connection[] } | null
	error: string
	load: () => Promise<void>
}) {
	const [open, setOpen] = useState<{
		is: "connect" | "key" | "disconnect"
		one: Connection
	} | null>(null)
	const close = useCallback(() => setOpen(null), [])
	const done = { onClose: close, onDone: load }
	return (
		<Group title="Accounts">
			{error && <LoadFailed retry={load}>{error}</LoadFailed>}
			{!data && !error && <Skeleton className="h-52 rounded-xl" />}
			{data && (
				<Rows>
					{data.connections.map(one => (
						<Setting
							key={one.id}
							title={one.name}
							icon={<Logo id={one.id} />}
							about={
								one.connected ? (
									<>
										<span
											aria-hidden
											className="bg-success mr-1.5 inline-block size-1.5 rounded-full align-middle"
										/>
										{one.connected}
									</>
								) : (
									one.about
								)
							}
						>
							<div className="flex items-center gap-1">
								{!one.connected && (
									<Button
										variant="outline"
										size="sm"
										onClick={() =>
											setOpen({ is: "connect", one })
										}
									>
										<PlugIcon /> Connect
									</Button>
								)}
								{(one.connected || one.key) && (
									<More label={one.name}>
										{one.connected ? (
											<DropdownMenuItem
												variant="destructive"
												onClick={() =>
													setOpen({
														is: "disconnect",
														one,
													})
												}
											>
												<UnplugIcon /> Disconnect…
											</DropdownMenuItem>
										) : (
											<DropdownMenuItem
												onClick={() =>
													setOpen({ is: "key", one })
												}
											>
												<KeyRoundIcon /> Use an API key…
											</DropdownMenuItem>
										)}
									</More>
								)}
							</div>
						</Setting>
					))}
				</Rows>
			)}
			{open?.is === "connect" && (
				<Connect
					one={open.one}
					connected={
						!!data?.connections.find(one => one.id === open.one.id)
							?.connected
					}
					{...done}
				/>
			)}
			{open?.is === "key" && <UseKey one={open.one} {...done} />}
			{open?.is === "disconnect" && (
				<Confirm
					title={`Disconnect ${open.one.name}?`}
					action="Disconnect"
					onClose={close}
					run={async () => {
						await ask("/api/settings/disconnect", {
							id: open.one.id,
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
							icon={<PlugIcon />}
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
					{data.accounts.map(account => (
						<Setting
							key={account.name}
							title={account.name}
							icon={<MonitorIcon />}
							about={account.detail}
						>
							<span className="text-muted-foreground text-[13px]">
								Signed in on its computer
							</span>
						</Setting>
					))}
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
	return (
		<Page title="Settings">
			<AgentSettings connected={accounts.data?.connections} />
			<Connections {...accounts} />
			<LookSettings />
			<ToolList />
		</Page>
	)
}
