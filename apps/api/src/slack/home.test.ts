import { expect, spyOn, test } from "bun:test"
import { AGENTS } from "../agent/agents"
import type { BotConfig } from "../config"
import * as memory from "../memory"
import { setPreferences } from "../preferences"
import {
	agentSection,
	agyConnectView,
	claudeConnectView,
	memorySection,
	skillEditView,
	submittedSteps,
} from "./home"

test("Connect Claude and Antigravity modals separate steps with clear hierarchy and no intro blurb", () => {
	const cases = [
		{
			view: claudeConnectView("https://claude.ai/oauth/authorize?x=1"),
			callbackId: "home_claude_code",
			title: "Connect Claude",
			step1Title: "*Step 1 · Sign in with Claude*",
			buttonText: "Open Claude sign-in ↗",
			url: "https://claude.ai/oauth/authorize?x=1",
			placeholder: "Code from Claude",
		},
		{
			view: agyConnectView(
				"https://accounts.google.com/o/oauth2/auth?x=1",
			),
			callbackId: "home_agy_code",
			title: "Connect Antigravity",
			step1Title: "*Step 1 · Sign in with Google*",
			buttonText: "Open Google sign-in ↗",
			url: "https://accounts.google.com/o/oauth2/auth?x=1",
			placeholder: "Code or callback URL",
		},
	] as const

	for (const c of cases) {
		expect(c.view.callback_id).toBe(c.callbackId)
		expect(c.view.title.text).toBe(c.title)
		expect(c.view.submit?.text).toBe("Connect")
		expect(c.view.blocks.map(b => b.type)).toEqual([
			"section",
			"context",
			"actions",
			"divider",
			"input",
		])
		const [step1, , actions, , input] = c.view.blocks
		expect(step1).toMatchObject({
			type: "section",
			text: { type: "mrkdwn", text: c.step1Title },
		})
		expect("accessory" in step1!).toBe(false)
		const btn = (
			actions as unknown as { elements: Record<string, unknown>[] }
		).elements[0]!
		expect(btn).toMatchObject({
			type: "button",
			action_id: "system_link",
			text: { text: c.buttonText },
			url: c.url,
		})
		expect(btn.style).toBeUndefined()
		expect(input).toMatchObject({
			type: "input",
			block_id: "code",
			label: { text: "Step 2 · Paste the code" },
			element: { placeholder: { text: c.placeholder } },
		})
	}
})

test("Connect modals show only loading context while waiting for a link, and prepend retry warnings", () => {
	const loading = agyConnectView(null)
	expect(loading.submit).toBeUndefined()
	expect(loading.blocks.map(b => b.type)).toEqual(["context"])

	const retry = claudeConnectView(
		"https://claude.ai/oauth/authorize?x=2",
		"That code didn't work.",
	)
	expect(retry.blocks.map(b => b.type)).toEqual([
		"section",
		"section",
		"context",
		"actions",
		"divider",
		"input",
	])
	expect(retry.blocks[0]).toMatchObject({
		type: "section",
		text: { text: ":warning:  That code didn't work." },
	})
})

test("Agent settings include Model attribution toggle enabled by default and honoring opt-out", async () => {
	const person = { teamId: "T_HOME_ATTR", userId: "U_HOME_ATTR" }
	const listSpy = spyOn(AGENTS.codex, "listModels").mockResolvedValue([
		{
			id: "gpt-6.2-sol",
			name: "GPT-6.2 Sol",
			description: "Default model",
			efforts: [{ id: "high", description: "" }],
			defaultEffort: "high",
			fast: true,
			images: true,
			isDefault: true,
		},
	])
	const config = {
		agent: "codex",
		model: "",
		claudeModel: "",
		agyModel: "",
		opencodeModel: "",
		reasoningEffort: "high",
		claudeEffort: "",
		agyEffort: "",
		opencodeEffort: "",
		fast: false,
	} as unknown as BotConfig
	try {
		const initial = await agentSection(config, person)
		const findToggle = (blocks: typeof initial) =>
			blocks.find(
				block =>
					block.type === "section" &&
					"accessory" in block &&
					block.accessory &&
					"action_id" in block.accessory &&
					block.accessory.action_id === "home_attribution",
			) as
				| {
						accessory?: {
							initial_option?: {
								value?: string
								text?: { text?: string }
							}
						}
				  }
				| undefined
		expect(findToggle(initial)?.accessory?.initial_option?.value).toBe("on")

		await setPreferences(person, { attribution: false })
		const disabled = await agentSection(config, person)
		expect(findToggle(disabled)?.accessory?.initial_option?.value).toBe(
			"off",
		)
	} finally {
		await setPreferences(person, { attribution: undefined })
		listSpy.mockRestore()
	}
})

test("each button in a shared item's row has its own action_id", async () => {
	const { sharedSection } = await import("./home")
	const person = {
		teamId: `T_${crypto.randomUUID().slice(0, 8)}`,
		userId: "U_PIYUSH",
	}
	const rule = {
		...person,
		userId: "U_KAMAL",
		id: "rule-1",
		name: "Lead triage",
		event: "message",
		channel: "C_PIPE",
		action: "task",
		text: "Research the lead.",
		enabled: true,
		createdAt: new Date().toISOString(),
		shared: true,
		maintainers: ["U_PIYUSH"],
	}
	const blocks = await sharedSection(
		{} as never,
		{ manage: async () => [rule] } as never,
		person,
	)
	const rows = blocks.filter(
		block => block.type === "actions",
	) as unknown as {
		elements: { action_id: string; value: string }[]
	}[]
	expect(rows).toHaveLength(1)
	const ids = rows[0]!.elements.map(button => button.action_id)
	// Take over, Pause, Be a backup, History, Remove.
	expect(ids).toHaveLength(5)
	expect(new Set(ids).size).toBe(ids.length)
	// Take over and Be a backup carry the version shown, so they can't approve a newer one.
	const { ruleRevision } = await import("./automations")
	const shown = ruleRevision(rule as never)
	expect(rows[0]!.elements[0]).toMatchObject({
		value: `takeover|rule|rule-1|${shown}`,
	})
	expect(rows[0]!.elements[2]).toMatchObject({
		value: `backup-on|rule|rule-1|${shown}`,
	})
})

test("long skill fields preserve line breaks, emoji and edits in modal order", () => {
	const body =
		"a".repeat(2499) +
		"🙂" +
		"b".repeat(1900) +
		"\n\n    code\n" +
		"end ".repeat(8500).trim()
	const view = skillEditView({ name: "report", description: "Reports", body })
	const fields = view.blocks.slice(2).map(block => {
		if (
			!("element" in block) ||
			block.type !== "input" ||
			block.element.type !== "plain_text_input"
		)
			throw new Error("Expected steps")
		const text = block.element.initial_value!
		expect(text.length).toBeLessThan(3000)
		expect(decodeURIComponent(encodeURIComponent(text))).toBe(text)
		return [block.block_id!, { value: { value: text } }] as const
	})
	expect(fields.length).toBeGreaterThan(10)
	const values = Object.fromEntries([...fields].reverse())
	expect(submittedSteps(view.blocks, values)).toBe(body)
	values.body_1 = { value: { value: "changed" } }
	expect(submittedSteps(view.blocks, values)).toBe(
		fields
			.map(([, field], i) => (i === 1 ? "changed" : field.value.value))
			.join(""),
	)
	delete values.body_1
	expect(submittedSteps(view.blocks, values)).toBeNull()
})

test("short skills keep one field and oversized skills cannot save a partial copy", () => {
	expect(skillEditView(null).blocks).toHaveLength(3)
	const skill = { name: "report", description: "Reports", body: "run" }
	expect(skillEditView(skill).blocks).toHaveLength(3)
	expect(
		skillEditView({ ...skill, body: "x".repeat(250000) }).submit,
	).toBeUndefined()
})

test("the Memory tab shows Global apart from each channel, and never goes over Slack's block limit", async () => {
	const person = { teamId: "T_HOME_MEM", userId: "U_HOME_MEM" }
	await memory.legacyDone(person)
	await memory.add(person, memory.GLOBAL, "Likes tea")
	await memory.add(person, "CSALES111", "Closes on Fridays")
	await memory.namePlace(person, "CSALES111", "#sales")
	const drawn = async () =>
		(await memorySection({} as BotConfig, person)) as unknown as {
			type: string
			text?: { text: string }
			accessory?: { options: { value: string }[] }
		}[]
	const blocks = await drawn()
	const texts = blocks.map(block => block.text?.text ?? "")
	const at = (text: string) => texts.findIndex(found => found.includes(text))
	expect(at("Global")).toBe(0)
	expect(at("Likes tea")).toBeLessThan(at("Channels"))
	expect(at("Channels")).toBeLessThan(at("*#sales*"))
	expect(at("*#sales*")).toBeLessThan(at("Closes on Fridays"))
	expect(blocks[at("Closes on Fridays")]!.accessory!.options).toMatchObject([
		{ value: expect.stringMatching(/^edit\|CSALES111\|/) },
		{ value: expect.stringMatching(/^forget\|CSALES111\|/) },
	])

	for (let channel = 0; channel < 6; channel++)
		for (let entry = 0; entry < 30; entry++)
			await memory.add(person, `CMANY000${channel}`, `Fact ${entry}`)
	for (let entry = 0; entry < memory.LIMITS.global.entries - 1; entry++)
		await memory.add(person, memory.GLOBAL, `Trait ${entry}`)
	const full = await drawn()
	expect(full.length).toBeLessThan(95)
	expect(JSON.stringify(full)).toContain("more on the Memory page")
})

test("the Home tab shows proactive work with a way to pause, change and stop each part", async () => {
	const { backgroundSection, proactiveSection } = await import("./home")
	const { switchBackground, startWatch, turnOnInbox } =
		await import("./proactive")
	const { listJobs } = await import("../scheduler")
	const person = {
		teamId: `T_${crypto.randomUUID().slice(0, 8)}`,
		userId: "U_ANA",
	}
	const config = { proactiveDailyRuns: 48 } as BotConfig
	const client = {
		users: { info: async () => ({ user: { tz: "UTC" } }) },
	} as never
	const place = { channel: "D_ANA", threadTs: "1.2" }
	const page = async () =>
		JSON.stringify([
			...(await backgroundSection(config, client, person)),
			...(await proactiveSection(config, person)),
		])
	expect(await page()).toContain("home_inbox_on")
	expect(await page()).toContain("No watches")

	await turnOnInbox(client, config, person, place, "UTC")
	await startWatch(config, person, place, {
		task: "Tell me when it's live",
		name: "Deploy <41>",
		timezone: "UTC",
		watch: {},
	})
	const jobs = await listJobs(person.teamId, person.userId)
	const shown = await page()
	for (const job of jobs) expect(shown).toContain(`pause|${job.id}`)
	expect(shown).toContain("Deploy &lt;41&gt;")
	expect(shown).toContain("Stop watching")
	expect(shown).toContain("Edit what matters")
	expect(shown).toContain("Pause everything")
	expect(shown).toContain("home_quiet")
	await switchBackground(person, "paused")
	expect(await page()).toContain("Turn everything back on")
	await switchBackground(person, new Date(Date.now() + 3600_000))
	expect(await page()).toContain("Everything is snoozed until")
	await switchBackground(person, null)
	expect(await page()).toContain("Pause everything")
	expect(
		await proactiveSection({ proactiveDailyRuns: 0 } as BotConfig, person),
	).toEqual([])
})
