/// <reference types="bun" />
import { GlobalRegistrator } from "@happy-dom/global-registrator"
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	expect,
	test,
} from "bun:test"
import type { ReactNode } from "react"

// The page itself, in a made-up browser: what people see and press, and what that asks the bot.
// Put back afterwards, as other tests share these globals.
const nativeFetch = globalThis.fetch
let render: (page: ReactNode) => Promise<void>
let unmount = async () => {}
let act: typeof import("react").act
let Plugins: typeof import("./plugins").Plugins
let TooltipProvider: typeof import("./ui/tooltip").TooltipProvider
let forget: typeof import("./lib").forget

beforeAll(async () => {
	GlobalRegistrator.register({ url: "http://laddu.test/plugins" })
	Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
	;({ act } = await import("react"))
	const { createRoot } = await import("react-dom/client")
	;({ Plugins } = await import("./plugins"))
	;({ TooltipProvider } = await import("./ui/tooltip"))
	;({ forget } = await import("./lib"))
	render = async page => {
		const box = document.body.appendChild(document.createElement("div"))
		const root = createRoot(box)
		await act(async () => root.render(page))
		unmount = async () => {
			await act(async () => root.unmount())
			document.body.replaceChildren()
		}
	}
})
afterAll(async () => {
	delete (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean })
		.IS_REACT_ACT_ENVIRONMENT
	await GlobalRegistrator.unregister()
	globalThis.fetch = nativeFetch
})

const plugin = (more: object) => ({
	id: "x",
	name: "X",
	summary: "",
	about: "",
	category: "Work",
	site: "",
	docs: "",
	icon: false,
	from: "laddu",
	scope: "workspace",
	mine: false,
	by: "",
	everyone: false,
	on: false,
	forAll: false,
	changed: false,
	problem: null,
	needs: [],
	settings: [],
	keys: [],
	commands: [],
	servers: [],
	setup: [],
	instructions: "",
	accounts: [],
	manifest: null,
	...more,
})
let state: { admin: boolean; broken: object[]; plugins: any[] }
let sent: { path: string; body: any }[]
beforeEach(() => {
	sent = []
	globalThis.fetch = (async (path: string, init?: RequestInit) => {
		if (init?.method === "POST") {
			sent.push({ path, body: JSON.parse(String(init.body)) })
			return Response.json({ id: "custom-new" })
		}
		return Response.json(path === "/api/keys" ? { own: [] } : state)
	}) as unknown as typeof fetch
})
afterEach(async () => {
	await unmount()
	forget("/api/plugins")
	forget("/api/keys")
})

const show = (id = "") =>
	render(
		<TooltipProvider>
			<Plugins bot="laddu" id={id} />
		</TooltipProvider>,
	)
const find = (selector: string, text = "") => {
	const found = [...document.querySelectorAll<HTMLElement>(selector)].find(
		node =>
			(node.getAttribute("aria-label") ?? node.textContent ?? "")
				.trim()
				.startsWith(text),
	)
	if (!found) throw new Error(`no ${selector} “${text}”`)
	return found
}
const press = (selector: string, text = "") =>
	act(async () => find(selector, text).click())
const type = (selector: string, value: string) =>
	act(async () => {
		const field = find(selector) as HTMLInputElement
		Object.getOwnPropertyDescriptor(
			Object.getPrototypeOf(field),
			"value",
		)!.set!.call(field, value)
		field.dispatchEvent(new Event("input", { bubbles: true }))
	})
const text = () => document.body.textContent ?? ""

test("people switch theirs, and wait for an admin where it's off for everyone", async () => {
	state = {
		admin: false,
		broken: [],
		plugins: [
			plugin({ id: "mail", name: "Mail", forAll: true, on: true }),
			plugin({ id: "code", name: "Code" }),
		],
	}
	await show()
	expect(document.querySelectorAll('[role="switch"]')).toHaveLength(1)
	expect(text()).not.toContain("Turn on")
	state.plugins[0].on = false
	await press('[role="switch"]', "Mail")
	expect(sent).toEqual([
		{ path: "/api/plugins/turn", body: { id: "mail", on: false } },
	])
	expect(find('[role="switch"]').getAttribute("aria-checked")).toBe("false")
})

test("an admin turns one on for everyone, and confirms turning it off", async () => {
	state = {
		admin: true,
		broken: [{ id: "crm", from: "local", problem: "name is missing." }],
		plugins: [plugin({ id: "mail", name: "Mail" })],
	}
	await show()
	expect(text()).toContain("crm isn’t loaded. name is missing.")
	Object.assign(state.plugins[0], { on: true, forAll: true })
	await press("button", "Turn on")
	expect(sent).toEqual([
		{ path: "/api/plugins/install", body: { id: "mail", on: true } },
	])
	await unmount()
	await show("mail")
	const [, everyone] = document.querySelectorAll<HTMLElement>(
		'[role="dialog"] [role="switch"]',
	)
	await act(async () => everyone!.click())
	expect(text()).toContain("Turn off Mail for everyone?")
	expect(sent).toHaveLength(1)
	await press('[role="alertdialog"] button', "Turn off")
	expect(sent[1]).toEqual({
		path: "/api/plugins/install",
		body: { id: "mail", on: false },
	})
})

test("one someone else made shows what it does before it's on", async () => {
	state = {
		admin: false,
		broken: [],
		plugins: [
			plugin({
				id: "custom-crm",
				name: "CRM",
				from: "custom",
				scope: "person",
				forAll: true,
				everyone: true,
				by: "Ada",
				instructions: "Be brief.",
				servers: [
					{
						name: "crm",
						target: "https://crm.example.com",
						keys: ["CRM_KEY"],
					},
				],
			}),
		],
	}
	await show()
	await press('[role="switch"]', "CRM")
	expect(sent).toEqual([])
	for (const said of [
		"Ada made it",
		"https://crm.example.com with your CRM_KEY",
		"Be brief.",
	])
		expect(text()).toContain(said)
	await press('[role="alertdialog"] button', "Turn on")
	expect(sent).toEqual([
		{ path: "/api/plugins/turn", body: { id: "custom-crm", on: true } },
	])
})

test("a mistyped setting is named by its field and never sent", async () => {
	state = {
		admin: false,
		broken: [],
		plugins: [
			plugin({
				id: "kde",
				name: "KDE",
				scope: "person",
				forAll: true,
				needs: ["KDE_HOST"],
				settings: [
					{
						name: "KDE_HOST",
						label: "Computer",
						about: "",
						for: "person",
						required: true,
						pattern: "^[a-z]+$",
						invalid: "Use the SSH name.",
						placeholder: "",
						value: "",
						fixed: "",
					},
				],
			}),
		],
	}
	await show("kde")
	const field = '[role="dialog"] form input'
	await type(field, "-oProxy")
	await press('[role="dialog"] form button', "Save")
	expect(text()).toContain("Use the SSH name.")
	expect(find(field).getAttribute("aria-invalid")).toBe("true")
	expect(sent).toEqual([])
	await type(field, "workstation")
	await press('[role="dialog"] form button', "Save")
	expect(sent).toEqual([
		{
			path: "/api/plugins/configure",
			body: {
				id: "kde",
				for: "person",
				values: { KDE_HOST: "workstation" },
			},
		},
	])
})

test("someone makes a plugin with instructions", async () => {
	state = { admin: false, broken: [], plugins: [] }
	await show()
	await press("button", "Create plugin")
	// Offering one to everyone is an admin's to do.
	expect(text()).not.toContain("Who can turn it on")
	await type("#plugin-name", "House style")
	await type("#plugin-summary", "How we write")
	expect((find("button", "Create") as HTMLButtonElement).isConnected).toBe(
		true,
	)
	await type('[role="dialog"] textarea', "Short sentences.")
	await press('[role="dialog"] button[type="submit"]', "Create")
	expect(sent).toEqual([
		{
			path: "/api/plugins/save",
			body: {
				manifest: {
					name: "House style",
					summary: "How we write",
					instructions: "Short sentences.",
					keys: [],
					mcp: [],
				},
				everyone: false,
			},
		},
	])
})
