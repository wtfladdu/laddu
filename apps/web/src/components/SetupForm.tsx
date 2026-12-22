import { useState } from "react"
import { INSTALL_COMMAND } from "../data/showcase"
import { CopyButton } from "./CopyButton"

type Size = "small" | "medium" | "large"

const SIZES: { id: Size; name: string; about: string }[] = [
	{
		id: "small",
		name: "About 4 GB",
		about: "A small team, without a computer",
	},
	{ id: "medium", name: "8 GB", about: "A few people using a computer" },
	{ id: "large", name: "16 GB or more", about: "Everyone with a computer" },
]

/** Quoted for a shell, whatever they typed. */
const quoted = (value: string) =>
	/^[\w@%+=:,./-]+$/.test(value)
		? value
		: `'${value.replaceAll("'", `'\\''`)}'`

function Options<T extends string>({
	legend,
	name,
	options,
	value,
	onChange,
}: {
	legend: string
	name: string
	options: { id: T; name: string; about?: string }[]
	value: T
	onChange: (value: T) => void
}) {
	return (
		<fieldset className="setup-set">
			<legend>{legend}</legend>
			<div className="setup-options">
				{options.map(option => (
					<label key={option.id} className="setup-option">
						<input
							type="radio"
							name={name}
							checked={option.id === value}
							onChange={() => onChange(option.id)}
						/>
						<span>
							<strong>{option.name}</strong>
							{option.about && <small>{option.about}</small>}
						</span>
					</label>
				))}
			</div>
		</fieldset>
	)
}

export function SetupForm() {
	const [name, setName] = useState("laddu")
	const [size, setSize] = useState<Size>("large")
	const [computer, setComputer] = useState<"yes" | "no">("yes")
	const [access, setAccess] = useState<"me" | "everyone">("me")
	const [url, setUrl] = useState("")
	const address = url.trim().replace(/\/$/, "")
	const badAddress = !!address && !/^https:\/\/[^\s/]+(\/\S*)?$/.test(address)
	const parts = [
		`--bot-name ${quoted(name.trim() || "laddu")}`,
		`--computer ${computer}`,
		`--for ${access}`,
		...(address && !badAddress ? [`--url ${quoted(address)}`] : []),
	]
	const command = `${INSTALL_COMMAND} -s -- ${parts.join(" ")}`
	return (
		<div className="setup-form">
			<label className="setup-field">
				<span>Name in Slack</span>
				<input
					value={name}
					maxLength={35}
					autoComplete="off"
					onChange={event => setName(event.target.value)}
				/>
				<small>You can add a picture once it’s installed.</small>
			</label>
			<Options
				legend="Your server’s memory"
				name="size"
				options={SIZES}
				value={size}
				onChange={next => {
					setSize(next)
					setComputer(next === "small" ? "no" : "yes")
				}}
			/>
			<Options
				legend="A computer for everyone"
				name="computer"
				options={[
					{
						id: "yes",
						name: "Yes",
						about: "A desktop and browser it can use and you can watch",
					},
					{
						id: "no",
						name: "No",
						about: "Lighter; it still reads, writes, codes and runs commands",
					},
				]}
				value={computer}
				onChange={setComputer}
			/>
			{size === "small" && computer === "yes" && (
				<p className="setup-note" role="status">
					That’s tight on 4 GB. Expect it to be slow when several
					people use it.
				</p>
			)}
			<Options
				legend="Who can use it at first"
				name="access"
				options={[
					{
						id: "me",
						name: "Just me",
						about: "Try it, then open it up",
					},
					{ id: "everyone", name: "Everyone in the workspace" },
				]}
				value={access}
				onChange={setAccess}
			/>
			<label className="setup-field">
				<span>Web address (optional)</span>
				<input
					value={url}
					type="url"
					placeholder="https://laddu.example.com"
					autoComplete="off"
					aria-invalid={badAddress}
					aria-describedby="address-about"
					onChange={event => setUrl(event.target.value)}
				/>
				<small id="address-about">
					{badAddress
						? "Use a full address that starts with https://."
						: "For its web app. It can be private, such as a Tailscale address. Setup shows the port to point it at."}
				</small>
			</label>
			<div className="setup-command">
				<h2>Run this on your Linux server</h2>
				<div className="cmd-pill">
					<code className="cmd-str">
						<span className="cmd-p" aria-hidden="true">
							$
						</span>
						{command}
					</code>
					<CopyButton text={command} onCopied={() => {}} />
				</div>
				<p>
					It installs what’s missing, then asks you to paste one
					command in Slack and approve the app. That’s the only step
					outside your terminal.
				</p>
			</div>
		</div>
	)
}
