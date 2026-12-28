/**
 * Plugins: what laddu can be given, what's on for this person and for everyone, and the ones people
 * make. A plugin's own page (/plugins/<id>) opens beside the list.
 */
import {
	CircleAlertIcon,
	ExternalLinkIcon,
	KeyRoundIcon,
	PencilIcon,
	PlusIcon,
	PuzzleIcon,
	Trash2Icon,
} from "lucide-react"
import { type ReactNode, useId, useState } from "react"
import { ask, attempt, go, useData, useTask } from "./lib"
import { iconAt, Loaded } from "./logo"
import {
	Busy,
	Confirm,
	CopyButton,
	Empty,
	FieldText,
	LoadFailed,
	Mark,
	Modal,
	NoMatch,
	Page,
	Panel,
	Problem,
	Search,
	Section,
	SkeletonRows,
	Tag,
	toneOf,
} from "./parts"
import { Segmented } from "./segmented"
import { Button } from "./ui/button"
import { Input } from "./ui/input"
import { Label } from "./ui/label"
import { Switch } from "./ui/switch"

type Setting = {
	name: string
	label: string
	about: string
	for: "workspace" | "person"
	required: boolean
	pattern: string
	invalid: string
	placeholder: string
	value: string
	fixed: string
}
type Account = {
	id: string
	name: string
	about: string
	connected: string | null
	note: string
	canConnect: boolean
	warning: string
}
type Key = { name: string; about: string; site?: string }
type Manifest = {
	name: string
	summary: string
	site?: string
	instructions?: string
	keys?: Key[]
	mcp?: {
		name: string
		url?: string
		bearer?: string
		headers?: Record<string, string>
		command?: string[]
		env?: string[]
	}[]
}
type Plugin = {
	id: string
	name: string
	summary: string
	about: string
	category: string
	site: string
	docs: string
	icon: boolean
	from: "laddu" | "local" | "custom"
	scope: "workspace" | "person"
	mine: boolean
	by: string
	everyone: boolean
	on: boolean
	forAll: boolean
	changed: boolean
	problem: string | null
	needs: string[]
	settings: Setting[]
	keys: Key[]
	commands: { name: string; about: string }[]
	servers: { name: string; target: string; keys: string[] }[]
	setup: string[]
	instructions: string
	accounts: Account[]
	manifest: Manifest | null
}
type Overview = {
	admin: boolean
	broken: { id: string; from: string; problem: string }[]
	plugins: Plugin[]
}

const PATH = "/api/plugins"

/** A plugin's own picture, else its service's logo, else its first letter. */
export const pluginIcon = (id: string) =>
	`${PATH}/icon?id=${encodeURIComponent(id)}`
function PluginLogo({ plugin }: { plugin: Plugin }) {
	if (plugin.icon)
		return (
			<span
				aria-hidden
				className="grid size-9 shrink-0 place-items-center p-0.5"
			>
				<img
					src={pluginIcon(plugin.id)}
					alt=""
					className="size-full object-contain"
				/>
			</span>
		)
	const letter = (
		<Mark tone={toneOf(plugin.name)}>{plugin.name.charAt(0)}</Mark>
	)
	return plugin.site ? (
		<Loaded src={iconAt(plugin.name, plugin.site)}>{letter}</Loaded>
	) : (
		letter
	)
}

/** On for this person once it's fine to be: an admin's part comes first for some. */
const waitsForAdmin = (plugin: Plugin) =>
	plugin.scope === "workspace" && !plugin.forAll

function State({ plugin }: { plugin: Plugin }) {
	if (plugin.problem) return <Tag tone="amber">Needs attention</Tag>
	if (plugin.changed) return <Tag tone="amber">Changed</Tag>
	if (plugin.from === "custom")
		return (
			<Tag>
				{plugin.mine
					? plugin.everyone
						? "Offered to everyone"
						: "Only you"
					: `By ${plugin.by}`}
			</Tag>
		)
	return null
}

type Act = {
	/** For themselves; asks first for one someone else wrote. */
	turn: (plugin: Plugin, on: boolean) => void
	install: (plugin: Plugin, on: boolean) => void
}

function Row({
	plugin,
	admin,
	turn,
	install,
}: { plugin: Plugin; admin: boolean } & Act) {
	const open = () => go(`/plugins/${plugin.id}`)
	return (
		<li className="hover:bg-secondary/20 relative flex items-center gap-3.5 p-4 transition-colors">
			<PluginLogo plugin={plugin} />
			<div className="min-w-0 flex-1">
				<div className="flex flex-wrap items-center gap-x-2 gap-y-1">
					<h3 className="min-w-0 font-medium">
						{/* The whole row opens it; the switch sits above this. */}
						<button
							type="button"
							onClick={open}
							className="block max-w-full cursor-pointer truncate rounded-sm text-left after:absolute after:inset-0"
						>
							{plugin.name}
						</button>
					</h3>
					<State plugin={plugin} />
				</div>
				<p className="text-muted-foreground line-clamp-2 text-[13px] leading-[18px]">
					{plugin.summary}
				</p>
			</div>
			<div className="relative flex shrink-0 items-center">
				{waitsForAdmin(plugin) ? (
					admin ? (
						<Button
							variant="outline"
							size="sm"
							onClick={() =>
								plugin.needs.length
									? open()
									: install(plugin, true)
							}
						>
							{plugin.needs.length ? "Set up" : "Turn on"}
						</Button>
					) : (
						<span className="text-muted-foreground text-[13px]">
							Off
						</span>
					)
				) : plugin.needs.length && !plugin.on ? (
					<Button variant="outline" size="sm" onClick={open}>
						Set up
					</Button>
				) : (
					<Switch
						aria-label={`${plugin.name}, for you`}
						checked={plugin.on}
						onCheckedChange={on => turn(plugin, on)}
					/>
				)}
			</div>
		</li>
	)
}

const Part = ({ title, children }: { title: string; children: ReactNode }) => (
	<section className="min-w-0">
		<h3 className="mb-2 text-sm font-medium">{title}</h3>
		{children}
	</section>
)
const Box = ({ children }: { children: ReactNode }) => (
	<div className="bg-card divide-y overflow-hidden rounded-xl border">
		{children}
	</div>
)
const Line = ({
	title,
	about,
	id,
	code,
	children,
}: {
	title: string
	about?: string
	id?: string
	code?: boolean
	children?: ReactNode
}) => (
	<div className="flex min-h-14 items-center gap-4 px-4 py-3">
		<div className="min-w-0 flex-1">
			<p
				id={id}
				className={`leading-5 font-medium ${code ? "truncate font-mono text-[13px]" : ""}`}
			>
				{title}
			</p>
			{about && (
				<p className="text-muted-foreground text-[13px] leading-[18px] [overflow-wrap:anywhere]">
					{about}
				</p>
			)}
		</div>
		{children}
	</div>
)

/** What it's told to do, exactly as the agent reads it. */
const Told = ({ children }: { children: string }) => (
	<pre
		tabIndex={0}
		className="bg-card max-h-72 overflow-auto rounded-xl border px-4 py-3 font-mono text-xs leading-5 whitespace-pre-wrap focus-visible:shadow-[inset_0_0_0_2px_var(--ring)]"
	>
		{children.trim()}
	</pre>
)

/** Settings for the whole bot, or the person's own. */
function SettingsForm({
	plugin,
	reach,
	reload,
}: {
	plugin: Plugin
	reach: "workspace" | "person"
	reload: () => Promise<void>
}) {
	const id = useId()
	const settings = plugin.settings.filter(entry => entry.for === reach)
	const [typed, setTyped] = useState<Record<string, string>>({})
	const [wrong, setWrong] = useState<Record<string, string>>({})
	const task = useTask()
	const changed = settings.filter(
		({ name, value }) =>
			typed[name] !== undefined && typed[name].trim() !== value,
	)
	if (!settings.length) return null
	return (
		<Part title={reach === "workspace" ? "Setup" : "Your settings"}>
			<form
				className="grid gap-4"
				onSubmit={event => {
					event.preventDefault()
					// The bot checks too; this says it by the field.
					const bad = changed.filter(({ name, pattern }) => {
						const value = typed[name]!.trim()
						return (
							value && pattern && !new RegExp(pattern).test(value)
						)
					})
					setWrong(
						Object.fromEntries(
							bad.map(({ name, label, invalid }) => [
								name,
								invalid || `${label} doesn’t look right.`,
							]),
						),
					)
					if (bad[0])
						return document
							.getElementById(`${id}${bad[0].name}`)
							?.focus()
					void task.run(async () => {
						await ask(`${PATH}/configure`, {
							id: plugin.id,
							for: reach,
							values: Object.fromEntries(
								changed.map(({ name }) => [name, typed[name]!]),
							),
						})
						await reload()
						setTyped({})
					})
				}}
			>
				{settings.map(entry => (
					<div key={entry.name} className="grid gap-2">
						<Label htmlFor={`${id}${entry.name}`}>
							{entry.label}
							{!entry.required && (
								<span className="text-muted-foreground font-normal">
									Optional
								</span>
							)}
						</Label>
						<Input
							id={`${id}${entry.name}`}
							spellCheck={false}
							autoComplete="off"
							disabled={!!entry.fixed}
							placeholder={entry.placeholder}
							value={typed[entry.name] ?? entry.value}
							aria-invalid={!!wrong[entry.name]}
							aria-describedby={`${id}${entry.name}-about`}
							onChange={event => {
								setWrong({ ...wrong, [entry.name]: "" })
								setTyped({
									...typed,
									[entry.name]: event.target.value,
								})
							}}
						/>
						<Problem>{wrong[entry.name]}</Problem>
						<p
							id={`${id}${entry.name}-about`}
							className="text-muted-foreground text-[13px] leading-[18px]"
						>
							{[entry.about, entry.fixed && `${entry.fixed}.`]
								.filter(Boolean)
								.join(" ")}
						</p>
					</div>
				))}
				<Problem>{task.error}</Problem>
				{settings.some(entry => !entry.fixed) && (
					<Button
						type="submit"
						size="sm"
						className="w-fit"
						disabled={task.busy || !changed.length}
					>
						<Busy on={task.busy} /> Save
					</Button>
				)}
			</form>
		</Part>
	)
}

function AddKey({
	wanted,
	onClose,
	onDone,
}: {
	wanted: Key
	onClose: () => void
	onDone: () => Promise<void>
}) {
	const [value, setValue] = useState("")
	return (
		<Modal
			title={`Add ${wanted.name}`}
			about={wanted.about}
			action="Add key"
			ready={!!value.trim()}
			submit={async () => {
				await ask("/api/keys/save", {
					name: wanted.name,
					note: wanted.about,
					value,
					...(wanted.site ? { site: wanted.site } : {}),
				})
				await onDone()
			}}
			onClose={onClose}
		>
			<div className="grid gap-2">
				<Label htmlFor="plugin-key">Key</Label>
				<Input
					id="plugin-key"
					autoFocus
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

function AccountLine({
	account,
	reload,
}: {
	account: Account
	reload: () => Promise<void>
}) {
	const [sent, setSent] = useState(false)
	const [leaving, setLeaving] = useState(false)
	const task = useTask()
	return (
		<Line
			title={account.name}
			about={
				task.error ||
				(sent && !account.connected
					? "Check your DMs in Slack. Open the link there to finish."
					: (account.connected ?? (account.note || account.about)))
			}
		>
			{account.connected ? (
				<>
					{account.canConnect && (
						<Button
							variant="ghost"
							size="sm"
							onClick={() => setLeaving(true)}
						>
							Disconnect
						</Button>
					)}
				</>
			) : (
				account.canConnect && (
					<Button
						variant="outline"
						size="sm"
						disabled={task.busy}
						onClick={() =>
							task.run(async () => {
								await ask("/api/settings/connect", {
									id: account.id,
								})
								setSent(true)
							})
						}
					>
						<Busy on={task.busy} />{" "}
						{sent ? "Send again" : "Connect"}
					</Button>
				)
			)}
			{leaving && (
				<Confirm
					title={`Disconnect ${account.name}?`}
					action="Disconnect"
					onClose={() => setLeaving(false)}
					run={async () => {
						await ask("/api/settings/disconnect", {
							id: account.id,
						})
						setSent(false)
						await reload()
					}}
				>
					{account.warning ||
						"It can’t be used for you until you connect it again."}
				</Confirm>
			)}
		</Line>
	)
}

function Details({
	plugin,
	admin,
	reload,
	onClose,
	onEdit,
	onRemove,
	turn,
	install,
}: {
	plugin: Plugin
	admin: boolean
	reload: () => Promise<void>
	onClose: () => void
	onEdit: () => void
	onRemove: () => void
} & Act) {
	const id = useId()
	const keys = useData<{ own: { name: string }[] }>("/api/keys")
	const [adding, setAdding] = useState<Key | null>(null)
	const waiting = waitsForAdmin(plugin)
	const canRemove = plugin.mine || (admin && plugin.from === "custom")
	return (
		<Panel
			title={plugin.name}
			about={plugin.about || plugin.summary}
			onClose={onClose}
			footer={
				(plugin.manifest || canRemove) && (
					<>
						{canRemove && (
							<Button
								variant="ghost"
								className="text-destructive mr-auto"
								onClick={onRemove}
							>
								<Trash2Icon /> Remove
							</Button>
						)}
						{plugin.manifest && (
							<>
								<CopyButton
									label="Copy as JSON"
									read={async () =>
										JSON.stringify(plugin.manifest, null, 2)
									}
								/>
								<Button variant="outline" onClick={onEdit}>
									<PencilIcon /> Edit
								</Button>
							</>
						)}
					</>
				)
			}
		>
			<div className="grid gap-7">
				{plugin.problem && (
					<p
						role="alert"
						className="flex gap-2.5 rounded-xl border border-amber-300/20 bg-amber-950/40 px-4 py-3 text-amber-200"
					>
						<CircleAlertIcon
							aria-hidden
							className="mt-0.5 size-4 shrink-0"
						/>
						{plugin.problem}
					</p>
				)}
				<Box>
					<Line
						id={`${id}you`}
						title="For you"
						about={
							waiting
								? admin
									? "Turn it on for everyone first."
									: "An admin has to turn it on first."
								: plugin.changed
									? `${plugin.by} changed it since you turned it on. Look it over, then turn it on again.`
									: undefined
						}
					>
						<Switch
							aria-labelledby={`${id}you`}
							checked={plugin.on}
							disabled={
								waiting || (!plugin.on && !!plugin.needs.length)
							}
							onCheckedChange={on => turn(plugin, on)}
						/>
					</Line>
					{admin && plugin.scope === "workspace" && (
						<Line
							id={`${id}all`}
							title="For everyone"
							about="Each person can still turn it off for themselves."
						>
							<Switch
								aria-labelledby={`${id}all`}
								checked={plugin.forAll}
								disabled={
									!plugin.forAll && !!plugin.needs.length
								}
								onCheckedChange={on => install(plugin, on)}
							/>
						</Line>
					)}
				</Box>
				{!!plugin.accounts.length && (
					<Part title="Your account">
						<Box>
							{plugin.accounts.map(account => (
								<AccountLine
									key={account.id}
									account={account}
									reload={reload}
								/>
							))}
						</Box>
					</Part>
				)}
				{!!plugin.keys.length && (
					<Part title="Keys it uses">
						<Box>
							{plugin.keys.map(key => {
								const to = plugin.servers
									.filter(server =>
										server.keys.includes(key.name),
									)
									.map(server => server.target)
								const have = keys.data?.own.some(
									({ name }) => name === key.name,
								)
								return (
									<Line
										key={key.name}
										title={key.name}
										code
										about={`${key.about}${to.length ? `. Goes to ${to.join(", ")}` : ""}`}
									>
										{have ? (
											<Tag tone="green">Added</Tag>
										) : (
											keys.data && (
												<Button
													variant="outline"
													size="sm"
													onClick={() =>
														setAdding(key)
													}
												>
													<KeyRoundIcon /> Add key
												</Button>
											)
										)}
									</Line>
								)
							})}
						</Box>
					</Part>
				)}
				{!!plugin.setup.length &&
					(waiting ? admin : !!plugin.needs.length) && (
						<Part title="Before it works">
							<ol className="grid gap-2.5">
								{plugin.setup.map((step, index) => (
									<li key={step} className="flex gap-3">
										<span
											aria-hidden
											className="bg-secondary grid size-5 shrink-0 place-items-center rounded-full text-xs font-medium"
										>
											{index + 1}
										</span>
										<span className="min-w-0">{step}</span>
									</li>
								))}
							</ol>
							{plugin.docs && (
								<Button
									variant="outline"
									size="sm"
									className="mt-3"
									nativeButton={false}
									render={
										<a
											href={plugin.docs}
											target="_blank"
											rel="noreferrer"
										/>
									}
								>
									Full guide <ExternalLinkIcon />
								</Button>
							)}
						</Part>
					)}
				<SettingsForm
					plugin={plugin}
					reach="workspace"
					reload={reload}
				/>
				<SettingsForm plugin={plugin} reach="person" reload={reload} />
				{!!(plugin.commands.length + plugin.servers.length) && (
					<Part title="What it adds">
						<Box>
							{plugin.commands.map(({ name, about }) => (
								<Line
									key={name}
									title={name}
									code
									about={about}
								/>
							))}
							{plugin.servers.map(({ name, target }) => (
								<Line
									key={`mcp ${name}`}
									title={name}
									code
									about={`MCP server: ${target}`}
								/>
							))}
						</Box>
					</Part>
				)}
				{plugin.instructions.trim() && (
					<Part title="What it’s told">
						<Told>{plugin.instructions}</Told>
					</Part>
				)}
			</div>
			{adding && (
				<AddKey
					wanted={adding}
					onClose={() => setAdding(null)}
					onDone={keys.load}
				/>
			)}
		</Panel>
	)
}

/** `npx -y "my server"` as the words a program gets. */
const wordsOf = (line: string) =>
	[...line.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map(
		([, double, single, plain]) => double ?? single ?? plain ?? "",
	)
const lineOf = (words: string[]) =>
	words.map(word => (/\s/.test(word) || !word ? `"${word}"` : word)).join(" ")
const slugOf = (name: string) =>
	name
		.normalize("NFKD")
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 32) || "server"

/** One server and one key is what the form shows; anything more is edited as JSON. */
const fitsForm = ({ mcp = [], keys = [] }: Manifest) =>
	mcp.length <= 1 &&
	keys.length <= 1 &&
	!mcp[0]?.headers &&
	(!keys.length ||
		mcp[0]?.bearer === keys[0]!.name ||
		mcp[0]?.env?.[0] === keys[0]!.name)

type Kind = "none" | "url" | "command"

function Edit({
	was,
	admin,
	onClose,
	onDone,
}: {
	was?: Plugin
	admin: boolean
	onClose: () => void
	onDone: (id: string) => Promise<void>
}) {
	const start = was?.manifest ?? null
	const server = start?.mcp?.[0]
	const [mode, setMode] = useState<"form" | "json">(
		!start || fitsForm(start) ? "form" : "json",
	)
	const [name, setName] = useState(start?.name ?? "")
	const [summary, setSummary] = useState(start?.summary ?? "")
	const [instructions, setInstructions] = useState(start?.instructions ?? "")
	const [kind, setKind] = useState<Kind>(
		server?.url ? "url" : server?.command ? "command" : "none",
	)
	const [url, setUrl] = useState(server?.url ?? "")
	const [command, setCommand] = useState(lineOf(server?.command ?? []))
	const [key, setKey] = useState(start?.keys?.[0]?.name ?? "")
	const [keyFor, setKeyFor] = useState(start?.keys?.[0]?.about ?? "")
	const [everyone, setEveryone] = useState(was?.everyone ?? false)
	const [json, setJson] = useState(
		start ? JSON.stringify(start, null, 2) : "",
	)
	const made = (): Manifest => {
		const secret = kind !== "none" && key.trim()
		return {
			// Kept, though the form doesn't show it.
			...(start?.site ? { site: start.site } : {}),
			name,
			summary,
			instructions,
			keys: secret
				? [{ ...start?.keys?.[0], name: secret, about: keyFor }]
				: [],
			mcp:
				kind === "none"
					? []
					: [
							{
								name: server?.name ?? slugOf(name),
								...(kind === "url"
									? {
											url: url.trim(),
											...(secret
												? { bearer: secret }
												: {}),
										}
									: {
											command: wordsOf(command),
											...(secret
												? { env: [secret] }
												: {}),
										}),
							},
						],
		}
	}
	const switchTo = (next: "form" | "json") => {
		if (next === "json" && name) setJson(JSON.stringify(made(), null, 2))
		setMode(next)
	}
	const submit = async () => {
		let manifest: unknown
		if (mode === "json")
			try {
				manifest = JSON.parse(json)
			} catch {
				throw new Error("That isn’t valid JSON.")
			}
		else manifest = made()
		const { id } = await ask<{ id: string }>(`${PATH}/save`, {
			manifest,
			everyone,
			...(was ? { was: was.id } : {}),
		})
		await onDone(id)
	}
	return (
		<Modal
			wide
			title={was ? `Edit ${was.name}` : "Create a plugin"}
			action={was ? "Save" : "Create"}
			ready={
				mode === "json"
					? !!json.trim()
					: !!name.trim() &&
						!!summary.trim() &&
						(kind === "none"
							? !!instructions.trim()
							: !!(kind === "url" ? url : command).trim()) &&
						(kind === "none" || !key.trim() || !!keyFor.trim())
			}
			submit={submit}
			onClose={onClose}
		>
			{(!start || fitsForm(start)) && (
				<div className="flex">
					<Segmented
						label="How to write it"
						value={mode}
						onChange={switchTo}
						options={[
							{ value: "form", label: "Form" },
							{ value: "json", label: "JSON" },
						]}
					/>
				</div>
			)}
			{mode === "json" ? (
				<FieldText
					label="plugin.json"
					spellCheck={false}
					className="min-h-64 font-mono md:text-xs"
					placeholder={
						'{\n  "name": "Linear",\n  "summary": "Issues and projects",\n  "instructions": "…"\n}'
					}
					value={json}
					onChange={event => setJson(event.target.value)}
				/>
			) : (
				<>
					<div className="grid gap-2">
						<Label htmlFor="plugin-name">Name</Label>
						<Input
							id="plugin-name"
							autoFocus
							maxLength={60}
							autoComplete="off"
							value={name}
							onChange={event => setName(event.target.value)}
						/>
					</div>
					<div className="grid gap-2">
						<Label htmlFor="plugin-summary">What it’s for</Label>
						<Input
							id="plugin-summary"
							maxLength={160}
							autoComplete="off"
							placeholder="Reads and creates our Linear issues"
							value={summary}
							onChange={event => setSummary(event.target.value)}
						/>
					</div>
					<FieldText
						label="Instructions"
						hint={kind === "none" ? undefined : "Optional"}
						maxLength={20_000}
						placeholder="When to use it, and how"
						value={instructions}
						onChange={event => setInstructions(event.target.value)}
					/>
					<div className="grid gap-2">
						<Label>MCP server</Label>
						<div className="flex">
							<Segmented
								label="MCP server"
								value={kind}
								onChange={setKind}
								options={[
									{ value: "none", label: "None" },
									{ value: "url", label: "Web address" },
									{ value: "command", label: "Command" },
								]}
							/>
						</div>
						{kind === "url" && (
							<Input
								aria-label="Address"
								type="url"
								autoComplete="off"
								placeholder="https://mcp.example.com/mcp"
								value={url}
								onChange={event => setUrl(event.target.value)}
							/>
						)}
						{kind === "command" && (
							<Input
								aria-label="Command"
								spellCheck={false}
								autoComplete="off"
								className="font-mono"
								placeholder="npx -y some-mcp-server"
								value={command}
								onChange={event =>
									setCommand(event.target.value)
								}
							/>
						)}
					</div>
					{kind !== "none" && (
						<div className="grid gap-4 sm:grid-cols-2">
							<div className="grid gap-2">
								<Label htmlFor="plugin-key-name">
									Key it needs
									<span className="text-muted-foreground font-normal">
										Optional
									</span>
								</Label>
								<Input
									id="plugin-key-name"
									spellCheck={false}
									autoComplete="off"
									className="font-mono"
									placeholder="LINEAR_API_KEY"
									value={key}
									onChange={event =>
										setKey(
											event.target.value
												.toUpperCase()
												.replace(/[\s-]+/g, "_"),
										)
									}
								/>
							</div>
							<div className="grid gap-2">
								<Label htmlFor="plugin-key-for">
									What the key is for
								</Label>
								<Input
									id="plugin-key-for"
									disabled={!key.trim()}
									maxLength={200}
									autoComplete="off"
									placeholder="Reading and creating issues"
									value={keyFor}
									onChange={event =>
										setKeyFor(event.target.value)
									}
								/>
							</div>
						</div>
					)}
				</>
			)}
			{admin && (
				<div className="grid gap-2">
					<Label>Who can turn it on</Label>
					<div className="flex">
						<Segmented
							label="Who can turn it on"
							value={everyone ? "all" : "me"}
							onChange={who => setEveryone(who === "all")}
							options={[
								{ value: "me", label: "Only you" },
								{ value: "all", label: "Everyone" },
							]}
						/>
					</div>
					{everyone && (
						<p className="text-muted-foreground text-[13px] leading-[18px]">
							Each person turns it on, with their own keys, and
							again when you change it.
						</p>
					)}
				</div>
			)}
		</Modal>
	)
}

type Which = "all" | "on" | "made"
type Doing =
	| { is: "create" }
	| { is: "edit" | "remove" | "agree" | "off"; plugin: Plugin }

export function Plugins({ bot, id }: { bot: string; id: string }) {
	const { data, error, load, show } = useData<Overview>(PATH)
	const [which, setWhich] = useState<Which>("all")
	const [query, setQuery] = useState("")
	const [doing, setDoing] = useState<Doing | null>(null)
	const close = () => setDoing(null)
	const plugins = data?.plugins ?? []
	const opened = plugins.find(plugin => plugin.id === id)
	const admin = !!data?.admin

	const change = async (
		plugin: Plugin,
		more: Partial<Plugin>,
		what: string,
		path: string,
		body: object,
	) => {
		show(now => ({
			...now,
			plugins: now.plugins.map(one =>
				one.id === plugin.id ? { ...one, ...more } : one,
			),
		}))
		await attempt(what, () => ask(`${PATH}/${path}`, body))
		// What's true, whether or not it worked.
		await load()
	}
	const turnNow = (plugin: Plugin, on: boolean) =>
		change(
			plugin,
			{ on, changed: false },
			`Couldn’t turn ${plugin.name} ${on ? "on" : "off"}`,
			"turn",
			{ id: plugin.id, on },
		)
	const installNow = (plugin: Plugin, on: boolean) =>
		change(
			plugin,
			{ forAll: on, on },
			`Couldn’t turn ${plugin.name} ${on ? "on" : "off"}`,
			"install",
			{ id: plugin.id, on },
		)
	const act: Act = {
		turn: (plugin, on) =>
			on && plugin.from === "custom" && !plugin.mine
				? setDoing({ is: "agree", plugin })
				: void turnNow(plugin, on),
		install: (plugin, on) =>
			on ? void installNow(plugin, on) : setDoing({ is: "off", plugin }),
	}

	const count = {
		all: plugins.length,
		on: plugins.filter(plugin => plugin.on).length,
		made: plugins.filter(plugin => plugin.from === "custom").length,
	}
	const shown = plugins.filter(
		plugin =>
			(which === "all" ||
				(which === "on" ? plugin.on : plugin.from === "custom")) &&
			`${plugin.name} ${plugin.summary} ${plugin.category}`
				.toLowerCase()
				.includes(query.trim().toLowerCase()),
	)
	const categories = [...new Set(shown.map(plugin => plugin.category))]
	return (
		<Page
			title="Plugins"
			action={
				<Button size="sm" onClick={() => setDoing({ is: "create" })}>
					<PlusIcon /> Create plugin
				</Button>
			}
		>
			{error && !data && <LoadFailed retry={load}>{error}</LoadFailed>}
			{!data && !error && <SkeletonRows rows={4} />}
			{data && (
				<div className="flex flex-wrap items-center gap-3">
					<Segmented
						label="Which plugins"
						value={which}
						onChange={setWhich}
						stretch
						options={[
							{ value: "all", label: "All", count: count.all },
							{ value: "on", label: "On", count: count.on },
							{
								value: "made",
								label: "Made here",
								count: count.made,
							},
						]}
					/>
					<Search
						label="Search plugins"
						value={query}
						onChange={setQuery}
					/>
				</div>
			)}
			{data?.broken.map(({ id, problem }) => (
				<p
					key={id}
					role="alert"
					className="bg-card flex gap-3 rounded-xl border px-4 py-3"
				>
					<CircleAlertIcon
						aria-hidden
						className="mt-0.5 size-4 shrink-0 text-amber-300"
					/>
					<span className="min-w-0">
						<b className="font-medium">{id}</b> isn’t loaded.{" "}
						{problem}
					</span>
				</p>
			))}
			{categories.map(category => (
				<Section key={category} title={category}>
					{shown
						.filter(plugin => plugin.category === category)
						.map(plugin => (
							<Row
								key={plugin.id}
								plugin={plugin}
								admin={admin}
								{...act}
							/>
						))}
				</Section>
			))}
			{data &&
				!shown.length &&
				(query ? (
					<NoMatch
						what="plugins"
						query={query}
						clear={() => setQuery("")}
					/>
				) : (
					<Empty
						icon={<PuzzleIcon />}
						title={which === "on" ? "None on yet" : "None made yet"}
						action={
							which === "on" ? (
								<Button
									size="sm"
									variant="outline"
									onClick={() => setWhich("all")}
								>
									See all plugins
								</Button>
							) : (
								<Button
									size="sm"
									onClick={() => setDoing({ is: "create" })}
								>
									<PlusIcon /> Create plugin
								</Button>
							)
						}
					>
						{which === "on"
							? `Plugins let ${bot} use another service for you.`
							: `Give ${bot} instructions, a server to connect to, or both.`}
					</Empty>
				))}
			{opened && (
				<Details
					key={opened.id}
					plugin={opened}
					admin={admin}
					reload={load}
					onClose={() => go("/plugins")}
					onEdit={() => setDoing({ is: "edit", plugin: opened })}
					onRemove={() => setDoing({ is: "remove", plugin: opened })}
					{...act}
				/>
			)}
			{doing?.is === "create" && (
				<Edit
					admin={admin}
					onClose={close}
					onDone={async made => {
						await load()
						go(`/plugins/${made}`)
					}}
				/>
			)}
			{doing?.is === "edit" && (
				<Edit
					was={doing.plugin}
					admin={admin}
					onClose={close}
					onDone={load}
				/>
			)}
			{doing?.is === "agree" && (
				<Confirm
					calm
					title={`Turn on ${doing.plugin.name}?`}
					action="Turn on"
					onClose={close}
					run={async () => {
						await ask(`${PATH}/turn`, {
							id: doing.plugin.id,
							on: true,
						})
						await load()
					}}
					extra={
						<div className="grid min-w-0 gap-3">
							{doing.plugin.servers.map(server => (
								<p
									key={server.name}
									className="[overflow-wrap:anywhere]"
								>
									Connects to{" "}
									<code className="font-mono text-[13px]">
										{server.target}
									</code>
									{server.keys.length
										? ` with your ${server.keys.join(", ")}`
										: ""}
									.
								</p>
							))}
							{doing.plugin.instructions && (
								<Told>{doing.plugin.instructions}</Told>
							)}
						</div>
					}
				>
					{doing.plugin.by} made it. It acts as you, with your access.
				</Confirm>
			)}
			{doing?.is === "off" && (
				<Confirm
					title={`Turn off ${doing.plugin.name} for everyone?`}
					action="Turn off"
					onClose={close}
					run={() => installNow(doing.plugin, false)}
				>
					{bot} stops using it for anyone, right away. People’s
					sign-ins are kept for when it’s on again.
				</Confirm>
			)}
			{doing?.is === "remove" && (
				<Confirm
					title={`Remove ${doing.plugin.name}?`}
					action="Remove"
					onClose={close}
					run={async () => {
						await ask(`${PATH}/remove`, { id: doing.plugin.id })
						go("/plugins")
						await load()
					}}
				>
					{doing.plugin.everyone
						? "It’s gone for everyone who turned it on. This can’t be undone."
						: "This can’t be undone."}
				</Confirm>
			)}
		</Page>
	)
}
