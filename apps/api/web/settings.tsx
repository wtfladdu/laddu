/** The agent and model, the bot's name and picture, and what's connected. */
import { type ReactNode, useEffect, useState } from "react"
import { ask, Dialog, Failed, Switch, useData, useTask } from "./lib"

type Agent = {
	agent: string
	agents: { id: string; name: string; plan: string }[]
	models: { id: string; name: string }[]
	model: string
	about: string
	efforts: { id: string; name: string }[]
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

const Setting = ({
	title,
	about,
	inline,
	children,
}: {
	title: string
	about?: ReactNode
	/** Its control is small enough to stay beside the title on a phone. */
	inline?: boolean
	children: ReactNode
}) => (
	<li className={inline ? "inline" : undefined}>
		<div>
			<strong>{title}</strong>
			{about && <p>{about}</p>}
		</div>
		<div className="row-actions">{children}</div>
	</li>
)

function Choose({
	label,
	options,
	value,
	disabled,
	onChange,
}: {
	label: string
	options: { id: string; name: string }[]
	value: string
	disabled: boolean
	onChange: (value: string) => void
}) {
	return (
		<select
			aria-label={label}
			className="choose"
			value={value}
			disabled={disabled}
			onChange={event => onChange(event.target.value)}
		>
			{!options.some(option => option.id === value) && (
				<option value={value}>{value || "Default"}</option>
			)}
			{options.map(option => (
				<option key={option.id} value={option.id}>
					{option.name}
				</option>
			))}
		</select>
	)
}

function AgentSettings() {
	const { data, error, load } = useData<Agent>("/api/settings/agent")
	const task = useTask()
	const set = (change: object) =>
		task.run(async () => {
			await ask("/api/settings/agent", change)
			await load()
		})
	return (
		<>
			<div className="head">
				<h2>Agent</h2>
				{data?.changed && (
					<button
						type="button"
						className="button small"
						disabled={task.busy}
						onClick={() => set({ reset: true })}
					>
						Reset
					</button>
				)}
			</div>
			<Failed>{error || task.error}</Failed>
			{!data && !error && <p className="muted">Loading…</p>}
			{data && (
				<ul className="list">
					<Setting
						inline
						title="Agent"
						about={
							data.agents.find(one => one.id === data.agent)?.plan
						}
					>
						<Choose
							label="Agent"
							options={data.agents}
							value={data.agent}
							disabled={task.busy}
							onChange={agent => set({ agent })}
						/>
					</Setting>
					<Setting
						inline
						title="Model"
						about={
							data.models.length
								? data.about
								: "Connect it below to pick a model."
						}
					>
						<Choose
							label="Model"
							options={data.models}
							value={data.model}
							disabled={task.busy || !data.models.length}
							onChange={model => set({ model })}
						/>
					</Setting>
					{!!data.efforts.length && (
						<Setting
							inline
							title="Reasoning"
							about="Higher is slower."
						>
							<Choose
								label="Reasoning"
								options={data.efforts}
								value={data.effort}
								disabled={task.busy}
								onChange={effort => set({ effort })}
							/>
						</Setting>
					)}
					{data.canBeFast && (
						<Setting
							inline
							title="Fast mode"
							about="About twice as fast; uses more of your plan."
						>
							<Switch
								label="Fast mode"
								on={data.fast}
								disabled={task.busy}
								onChange={fast => set({ fast })}
							/>
						</Setting>
					)}
					<Setting inline title="Show the model on replies">
						<Switch
							label="Show the model on replies"
							on={data.attribution}
							disabled={task.busy}
							onChange={attribution => set({ attribution })}
						/>
					</Setting>
				</ul>
			)}
		</>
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

function LookSettings() {
	const { data, error, load } = useData<Look>("/api/settings/look")
	const [editing, setEditing] = useState(false)
	const task = useTask()
	return (
		<>
			<h2>Name and picture</h2>
			<Failed>{error || (!editing && task.error)}</Failed>
			{data && (
				<ul className="list">
					<li>
						{data.picture && (
							<img
								className="picture"
								src={data.picture}
								alt=""
							/>
						)}
						<div>
							<strong>{data.name || data.bot}</strong>
							<p>
								How it appears on messages to you, for everyone
								in the conversation.
							</p>
						</div>
						<div className="row-actions">
							{(data.name || data.picture) && (
								<button
									type="button"
									className="button small"
									disabled={task.busy}
									onClick={() =>
										task.run(async () => {
											await ask("/api/settings/look", {
												reset: true,
											})
											await load()
										})
									}
								>
									Reset
								</button>
							)}
							<button
								type="button"
								className="button small"
								onClick={() => setEditing(true)}
							>
								Change
							</button>
						</div>
					</li>
				</ul>
			)}
			{editing && data && (
				<Dialog
					title="Name and picture"
					about={`You still tag it as @${data.bot}.`}
					onClose={() => setEditing(false)}
				>
					<form
						id="look"
						onSubmit={event => {
							event.preventDefault()
							const form = new FormData(event.currentTarget)
							const file = form.get("picture")
							void task.run(async () => {
								await ask("/api/settings/look", {
									name: form.get("name"),
									...(file instanceof File && file.size
										? { picture: await squarePicture(file) }
										: {}),
								})
								await load()
								setEditing(false)
							})
						}}
					>
						<label>
							Name
							<input
								name="name"
								maxLength={40}
								placeholder={data.bot}
								defaultValue={data.name}
								autoComplete="off"
							/>
						</label>
						{data.canUpload && (
							<label>
								Picture
								<input
									name="picture"
									type="file"
									accept="image/*"
								/>
							</label>
						)}
					</form>
					<Failed>{task.error}</Failed>
					<div className="actions">
						<button
							type="button"
							className="button"
							onClick={() => setEditing(false)}
						>
							Cancel
						</button>
						<button
							type="submit"
							form="look"
							className="button primary"
							disabled={task.busy}
						>
							Save
						</button>
					</div>
				</Dialog>
			)}
		</>
	)
}

type Done = {
	one: Connection
	onClose: () => void
	onDone: () => Promise<void>
}

/** Signs in on the provider's own page: with a code to enter there, or one to paste back here. */
function Connect({
	one,
	connected,
	onClose,
	onDone,
}: Done & { connected: boolean }) {
	const [started, setStarted] = useState<{
		link?: string
		code?: string
	} | null>(null)
	const start = useTask()
	const paste = useTask()
	useEffect(() => {
		void start.run(async () =>
			setStarted(await ask("/api/settings/connect", { id: one.id })),
		)
		// Once, when it opens: each start replaces the sign-in before it.
	}, [])
	// Finished on the provider's page: this one can only find out by asking.
	useEffect(() => {
		if (one.how !== "code" || !started) return
		const timer = setInterval(() => void onDone(), 4000)
		return () => clearInterval(timer)
	}, [started, one.how, onDone])
	useEffect(() => {
		if (connected && one.how === "code") onClose()
	}, [connected, one.how, onClose])
	return (
		<Dialog title={`Connect ${one.name}`} onClose={onClose}>
			{!started && !start.error && <p>Getting a sign-in link…</p>}
			{started && one.how === "dm" && (
				<p>
					Sent you a sign-in link by DM in Slack. Open it to finish.
				</p>
			)}
			{started?.link && (
				<ol className="steps">
					{one.how === "code" && (
						<li>
							In ChatGPT’s security settings, turn on device code
							sign-in for Codex (once).
						</li>
					)}
					<li>
						<a href={started.link} target="_blank" rel="noreferrer">
							Open the sign-in page
						</a>{" "}
						and sign in.
					</li>
					{started.code && (
						<li>
							Enter this code: <strong>{started.code}</strong>
						</li>
					)}
					{one.how === "paste" && (
						<li>Paste the code it shows you here.</li>
					)}
				</ol>
			)}
			{started?.link && one.how === "paste" && (
				<form
					id="paste"
					onSubmit={event => {
						event.preventDefault()
						const code = new FormData(event.currentTarget).get(
							"code",
						)
						void paste.run(async () => {
							await ask("/api/settings/paste", {
								id: one.id,
								code,
							})
							await onDone()
							onClose()
						})
					}}
				>
					<label>
						Code
						<input name="code" required autoComplete="off" />
					</label>
				</form>
			)}
			{started?.code && <p>This closes once you’re connected.</p>}
			<Failed>{start.error || paste.error}</Failed>
			<div className="actions">
				<button type="button" className="button" onClick={onClose}>
					{one.how === "dm" ? "Close" : "Cancel"}
				</button>
				{one.how === "paste" && (
					<button
						type="submit"
						form="paste"
						className="button primary"
						disabled={paste.busy || !started}
					>
						Connect
					</button>
				)}
			</div>
		</Dialog>
	)
}

function UseKey({ one, onClose, onDone }: Done) {
	const task = useTask()
	return (
		<Dialog title={`Use an API key for ${one.name}`} onClose={onClose}>
			<form
				id="api-key"
				onSubmit={event => {
					event.preventDefault()
					const value = new FormData(event.currentTarget).get("value")
					void task.run(async () => {
						await ask("/api/settings/key", { id: one.id, value })
						await onDone()
						onClose()
					})
				}}
			>
				<label>
					API key
					<input
						name="value"
						type="password"
						required
						autoComplete="new-password"
					/>
				</label>
			</form>
			<Failed>{task.error}</Failed>
			<div className="actions">
				<button type="button" className="button" onClick={onClose}>
					Cancel
				</button>
				<button
					type="submit"
					form="api-key"
					className="button primary"
					disabled={task.busy}
				>
					Connect
				</button>
			</div>
		</Dialog>
	)
}

function Disconnect({ one, onClose, onDone }: Done) {
	const task = useTask()
	return (
		<Dialog
			title={`Disconnect ${one.name}?`}
			about="It can’t be used for you until you connect it again."
			onClose={onClose}
		>
			<Failed>{task.error}</Failed>
			<div className="actions">
				<button type="button" className="button" onClick={onClose}>
					Cancel
				</button>
				<button
					type="button"
					className="button danger"
					disabled={task.busy}
					onClick={() =>
						task.run(async () => {
							await ask("/api/settings/disconnect", {
								id: one.id,
							})
							await onDone()
							onClose()
						})
					}
				>
					Disconnect
				</button>
			</div>
		</Dialog>
	)
}

function Connections() {
	const { data, error, load } = useData<{ connections: Connection[] }>(
		"/api/settings/connections",
	)
	const [open, setOpen] = useState<{
		is: "connect" | "key" | "disconnect"
		one: Connection
	} | null>(null)
	const [close] = useState(() => () => setOpen(null))
	const done = { onClose: close, onDone: load }
	return (
		<>
			<h2>Connections</h2>
			<Failed>{error}</Failed>
			{!data && !error && <p className="muted">Checking…</p>}
			{data && (
				<ul className="list">
					{data.connections.map(one => (
						<Setting
							key={one.id}
							title={one.name}
							about={one.connected ?? one.about}
						>
							{one.connected ? (
								<button
									type="button"
									className="button small"
									onClick={() =>
										setOpen({ is: "disconnect", one })
									}
								>
									Disconnect
								</button>
							) : (
								<>
									{one.key && (
										<button
											type="button"
											className="button small"
											onClick={() =>
												setOpen({ is: "key", one })
											}
										>
											Use an API key
										</button>
									)}
									<button
										type="button"
										className="button small primary"
										onClick={() =>
											setOpen({ is: "connect", one })
										}
									>
										Connect
									</button>
								</>
							)}
						</Setting>
					))}
				</ul>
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
				<Disconnect one={open.one} {...done} />
			)}
		</>
	)
}

function ToolList() {
	const { data, error, load } = useData<Tools>("/api/settings/tools")
	const task = useTask()
	if (!data?.mcp.length && !data?.accounts.length && !error) return null
	return (
		<>
			<h2>Tools</h2>
			<Failed>{error || task.error}</Failed>
			{data && (
				<ul className="list">
					{data.mcp.map(server => (
						<Setting
							key={server.name}
							title={server.name}
							about={server.note || server.target}
						>
							<button
								type="button"
								className="button small"
								disabled={task.busy}
								onClick={() =>
									task.run(async () => {
										await ask("/api/settings/remove-tool", {
											name: server.name,
										})
										await load()
									})
								}
							>
								Remove
							</button>
						</Setting>
					))}
					{data.accounts.map(account => (
						<Setting
							key={account.name}
							title={account.name}
							about={account.detail}
						>
							<span className="muted flat">
								Signed in on its computer
							</span>
						</Setting>
					))}
				</ul>
			)}
		</>
	)
}

export function Settings() {
	return (
		<main className="page scroll">
			<div className="column">
				<div className="head">
					<h1>Settings</h1>
				</div>
				<AgentSettings />
				<LookSettings />
				<Connections />
				<ToolList />
			</div>
		</main>
	)
}
