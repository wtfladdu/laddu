/**
 * Connecting and using Antigravity end to end, from Slack Home, the web app and turns: the real
 * code and container commands (`connections`, `share`), against a stand-in for `docker` that runs
 * them in a folder, and one for `agy` that answers as 1.5.15 was seen to with fake keys and logins.
 */
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	expect,
	spyOn,
	test,
} from "bun:test"
import type { App } from "@slack/bolt"
import * as codex from "../agent/account"
import { agyAccount, forgetAgy, runAgyTurn, signInAgy } from "../agent/agy"
import * as claude from "../agent/claude"
import * as containers from "../agent/containers"
import { classify } from "../agent/errors"
import * as opencode from "../agent/opencode"
import type { BotConfig } from "../config"
import { keysApi } from "../web/keys"
import { settingsApi } from "../web/settings"
import { engineAvailable } from "./engine-retry"
import { registerHome } from "./home"

const FAKE_DOCKER = `#!/bin/bash
box=$(dirname "$(dirname "$0")")
export HOME="$box/home" LADDU_SHARED_DIR="$box/shared"
[ "$1" = exec ] || exit 1
shift
while [ "\${1#-}" != "$1" ]; do [ "$1" = -e ] && shift; shift; done
shift
[ -e "$box/down" ] && { echo "Error: box is not running" >&2; exit 1; }
[ "$1" = pkill ] && exit 0
[ "$1" = /opt/laddu/runtime/bin/confine ] && shift
if [[ "$*" == *launch.py ]]; then
  export CODEX_HOME="$HOME/.codex"
  exec python3 -I "$box/launch.py"
fi
if [ "$1" = bash ]; then
  agent=$4
  shift 4
  for key in "$HOME"/.laddu/keys/*; do [ -f "$key" ] && export "\${key##*/}=$(cat "$key")"; done
  for pair in $("$box/tools/share" key-env); do export "\${pair%%=*}=$(cat "\${pair#*=}")"; done
  exec "$box/bin/$agent" "$@"
fi
mkdir -p "$box/conversations"
args=()
for arg in "$@"; do
  arg="\${arg//\\/laddu\\/.conversations/$box/conversations}"
  arg="\${arg//\\/opt\\/laddu\\/runtime\\/bin/$box/tools}"
  args+=("\${arg//\\/home\\/laddu/$HOME}")
done
exec "\${args[@]}"
`

/** The refused-key text is exactly what 1.5.15 sent, as a reply, ending the turn normally. */
const REFUSED =
	"\n⚠ agent executor error: generating and executing: Error 400, Message: API key not valid. Please pass a valid API key., Status: INVALID_ARGUMENT, Details: [map[@type:type.googleapis.com/google.rpc.ErrorInfo domain:googleapis.com metadata:map[service:generativelanguage.googleapis.com] reason:API_KEY_INVALID]]\n"
const FAKE_AGY = `#!/usr/bin/env python3
import json, os, sys, time
from pathlib import Path
home = Path(os.environ["HOME"]); box = home.parent
token = home / ".gemini/antigravity-cli/antigravity-oauth-token"
if "--login" in sys.argv:
    print("Open this link:\\n\\n  https://accounts.google.com/o/oauth2/auth?state=xyz\\n", flush=True)
    if sys.stdin.readline().strip() != "good-code": sys.exit(1)
    token.parent.mkdir(parents=True, exist_ok=True)
    token.write_text(json.dumps({"id_token_email": "agy@example.org", "login": "good"}))
    sys.exit(0)
key = None
def send(message): print(json.dumps({"jsonrpc": "2.0", **message}), flush=True)
for line in sys.stdin:
    request = json.loads(line); method = request.get("method")
    if "id" not in request: continue
    def ok(result): send({"id": request["id"], "result": result})
    login = json.loads(token.read_text())["login"] if token.exists() else None
    if method == "initialize": ok({"protocolVersion": 1, "agentCapabilities": {"loadSession": True}})
    elif method == "authenticate": key = os.environ.get("GEMINI_API_KEY"); ok({})
    elif method == "logout": token.unlink(missing_ok=True); ok({})
    elif method == "session/new":
        if not key and login in (None, "expired"): send({"id": request["id"], "error": {"code": -32000, "message": "Authentication required"}})
        else: ok({"sessionId": "s1"})
    elif method == "session/prompt":
        script = box / "replies"
        replies = json.loads(script.read_text()) if script.exists() else []
        text = replies.pop(0) if replies else None
        script.write_text(json.dumps(replies))
        if text is None:
            text = f"Answered with {key}" if key and key.startswith("good") else ${JSON.stringify(REFUSED)} if key else f"Answered with login {login}"
        for part in text if isinstance(text, list) else [text]:
            send({"method": "session/update", "params": {"sessionId": "s1", "update": {"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": part}}}})
        ok({"stopReason": "end_turn"})
`

const config = {
	agent: "agy",
	allowedUsers: "*",
	adminUserIds: new Set(),
	model: "",
	claudeModel: "",
	agyModel: "",
	opencodeModel: "",
	reasoningEffort: "",
	desktopViewer: { publicUrl: "" },
} as unknown as BotConfig
const NAME = "GEMINI_API_KEY"

let box: string
let person: { teamId: string; userId: string }
let count = 0
const spies: { mockRestore: () => void }[] = []
const path = Bun.env.PATH
const realFetch = globalThis.fetch
/** What Google says about a key when asked directly. */
let google: (key: string) => Response | Promise<Response>

type View = { blocks: unknown[]; callback_id?: string }
let page: View | null
let modal: View | null
let ephemeral: { channel: string; text: string }[]
let notices: { text?: string; blocks?: unknown }[]
let publish: (view: View) => Promise<void>
let update: () => Promise<void>
const client = {
	views: {
		publish: ({ view }: { view: View }) => publish(view),
		open: async ({ view }: { view: View }) => {
			modal = view
			return { view: { id: "V1" } }
		},
		update: async ({ view }: { view: View }) => {
			await update()
			modal = view
		},
	},
	users: { info: async () => ({ user: { profile: { first_name: "Sam" } } }) },
	chat: {
		postEphemeral: async (message: (typeof ephemeral)[number]) => {
			ephemeral.push(message)
			return { message_ts: "1" }
		},
		postMessage: async (message: (typeof notices)[number]) => {
			notices.push(message)
			return { ts: "1", channel: "D1" }
		},
	},
	conversations: { open: async () => ({ channel: { id: "D1" } }) },
} as unknown as App["client"]

type Handler = (args: never) => Promise<unknown>
const actions: [string | RegExp, Handler][] = []
const views = new Map<string, Handler>()
registerHome(
	{
		client,
		event: () => {},
		action: (id: string | RegExp, handler: Handler) =>
			void actions.push([id, handler]),
		view: (id: string, handler: Handler) => void views.set(id, handler),
	} as unknown as App,
	{
		config,
		agentSessions: { running: () => [] } as never,
		isAllowed: () => true,
	},
)

const who = () => ({
	team: { id: person.teamId },
	user: { id: person.userId, team_id: person.teamId },
})
/** Presses a Home control; `channel`: on a message there instead of on Home. */
const press = async (id: string, value: string, channel?: string) => {
	const [, handler] = actions.find(([known]) =>
		typeof known === "string" ? known === id : known.test(id),
	)!
	await handler({
		ack: async () => {},
		client,
		action: { action_id: id, value },
		body: {
			type: "block_actions",
			trigger_id: "T",
			...who(),
			...(channel
				? { channel: { id: channel }, message: { ts: "1.1" } }
				: { view: { id: "H", type: "home" } }),
		},
	} as never)
}
/** Submits a form; what Slack was told in its acknowledgement. */
const submit = async (id: string, values: Record<string, string>) => {
	let answer: { errors?: Record<string, string> } | undefined
	await views.get(id)!({
		ack: async (given?: typeof answer) => void (answer = given),
		client,
		body: who(),
		view: {
			id: "V1",
			state: {
				values: Object.fromEntries(
					Object.entries(values).map(([block, value]) => [
						block,
						{ value: { value } },
					]),
				),
			},
		},
	} as never)
	return answer
}
/** One account's row on the Settings tab, and what can be pressed for it. */
const row = (name: string) => {
	const blocks = (page?.blocks ?? []) as {
		text?: { text?: string }
		accessory?: { text: { text: string } }
		elements?: { text: { text: string } }[]
		type: string
	}[]
	const at = blocks.findIndex(block =>
		block.text?.text?.startsWith(`*${name}*\n`),
	)
	const next = blocks[at + 1]
	return {
		status: blocks[at]?.text?.text?.split("\n")[1],
		buttons: [
			blocks[at]?.accessory?.text.text,
			...(next?.type === "actions"
				? (next.elements ?? []).map(button => button.text.text)
				: []),
		].filter(Boolean),
	}
}
type Answer = {
	connections: { id: string; connected: string | null; problem?: string }[]
}
const web = async (
	api: typeof settingsApi,
	name: string,
	input?: Record<string, unknown>,
) => {
	const url = new URL(`https://laddu.example.com/api/${name}`)
	const response = (await api(
		new Request(url.href, {
			method: input ? "POST" : "GET",
			headers: { "content-type": "application/json" },
			...(input ? { body: JSON.stringify(input) } : {}),
		}),
		url.pathname,
		person,
		{ config, client } as never,
	))!
	return { status: response.status, body: (await response.json()) as Answer }
}

const keyFile = () => Bun.file(`${box}/home/.laddu/keys/${NAME}`)
const saved = async () => ((await keyFile().exists()) ? keyFile().text() : null)
const loginFile = () =>
	Bun.file(`${box}/home/.gemini/antigravity-cli/antigravity-oauth-token`)
const storeLogin = (login: string) =>
	Bun.write(
		loginFile(),
		JSON.stringify({ id_token_email: "agy@example.org", login }),
	)
const nextReplies = (...replies: (string | string[])[]) =>
	Bun.write(`${box}/replies`, JSON.stringify(replies))
const turn = async (streamed: string[] = []) =>
	runAgyTurn({
		config,
		user: person,
		input: "hi",
		audience: "person",
		onText: (delta: string) => streamed.push(delta),
	} as never)
const failure = async (streamed?: string[]) => {
	try {
		const { text } = await turn(streamed)
		return { kind: "answered", message: text } as const
	} catch (error) {
		return classify(error)
	}
}

beforeAll(async () => {
	box = (await Bun.$`mktemp -d`.text()).trim()
	const runtime = `${import.meta.dir}/../../runtime`
	await Bun.$`mkdir -p ${box}/bin ${box}/tools`
	await Bun.write(
		`${box}/launch.py`,
		(await Bun.file(`${runtime}/inside/launch.py`).text())
			.replaceAll("/opt/laddu/runtime", box)
			.replaceAll('RUNTIME / "bin"', 'RUNTIME / "tools"'),
	)
	await Bun.write(`${box}/tools/confine`, "def confine(): pass\n")
	await Bun.write(`${box}/persona.md`, "persona")
	await Bun.write(`${box}/bin/docker`, FAKE_DOCKER)
	await Bun.write(`${box}/bin/agy`, FAKE_AGY)
	await Bun.write(
		`${box}/bin/claude`,
		`#!/bin/bash
echo "visit: https://claude.com/cai/oauth/authorize?code=true&state=x"
read -r code
echo "Invalid code. Please make sure the full code was copied." >&2
exec sleep 20
`,
	)
	await Bun.$`chmod +x ${box}/bin/docker ${box}/bin/agy ${box}/bin/claude`
	for (const tool of ["connections", "share", "memory", "plugins"])
		await Bun.$`ln -s ${runtime}/${tool} ${box}/tools/${tool}`
	Bun.env.PATH = `${box}/bin:${path}`
	Bun.$.env({ ...Bun.env })
})
afterAll(async () => {
	Bun.env.PATH = path
	Bun.$.env({ ...Bun.env })
	await Bun.$`rm -rf ${box}`
})
beforeEach(async () => {
	await Bun.$`rm -rf ${box}/home ${box}/shared ${box}/replies ${box}/down`
	// A spare launcher can start during cleanup. Only setup may create the test home.
	await Bun.$`mkdir -p ${box}/home/.codex ${box}/home/workspace ${box}/shared`
	person = { teamId: "TAGY", userId: `UAGY${++count}` }
	forgetAgy(person)
	page = modal = null
	ephemeral = []
	notices = []
	publish = async view => void (page = view)
	update = async () => {}
	google = key =>
		key.startsWith("good")
			? Response.json({ models: [] })
			: Response.json(
					{
						error: {
							code: 400,
							message:
								"API key not valid. Please pass a valid API key.",
							status: "INVALID_ARGUMENT",
						},
					},
					{ status: 400 },
				)
	globalThis.fetch = (async (_url: string, init: RequestInit) =>
		google(
			new Headers(init.headers).get("x-goog-api-key") ?? "",
		)) as unknown as typeof fetch
	spies.push(
		spyOn(containers, "ensureContainer").mockResolvedValue(box),
		spyOn(codex, "codexAccount").mockResolvedValue(null),
		spyOn(claude, "claudeAccount").mockResolvedValue(null),
		spyOn(opencode, "openCodeAccount").mockResolvedValue(null),
		spyOn(console, "warn").mockImplementation(() => {}),
	)
})
afterEach(() => {
	globalThis.fetch = realFetch
	for (const spy of spies.splice(0)) spy.mockRestore()
})

test("a working Gemini key connects from Home and answers", async () => {
	await submit("home_agy_key", { secret: "good-key" })
	expect(JSON.stringify(modal)).toContain("Antigravity connected")
	await press("home_tab_settings", "settings")
	expect(row("Antigravity").status).toContain("Connected  ·  API key")
	expect((await turn()).text).toBe("Answered with good-key")
})

test("a key Google refuses isn't saved, on Home or in the web app", async () => {
	await press("home_tab_settings", "settings")
	await submit("home_agy_key", { secret: "bad-key" })
	expect(await saved()).toBeNull()
	// Said in the form, which stays open for another try.
	expect(JSON.stringify(modal)).toContain("Google didn't accept that key")
	expect(modal?.callback_id).toBe("home_agy_key")
	await press("home_refresh", "refresh")
	expect(row("Antigravity").status).toContain("Not connected")

	const refused = await web(settingsApi, "settings/key", {
		id: "agy",
		value: "bad-key",
	})
	expect(refused.status).toBe(400)
	expect(JSON.stringify(refused.body)).toContain("didn't accept that key")
	expect(await saved()).toBeNull()

	google = () => Response.json({ error: {} }, { status: 403 })
	await submit("home_agy_key", { secret: "restricted" })
	expect(JSON.stringify(modal)).toContain("can't use the Gemini API")
	expect(await saved()).toBeNull()
})

test("a key is still saved when Google can't say, or says to slow down", async () => {
	google = () => Promise.reject(new Error("offline"))
	await submit("home_agy_key", { secret: "good-offline" })
	expect(await saved()).toBe("good-offline")
	google = () => Response.json({ error: {} }, { status: 429 })
	await submit("home_agy_key", { secret: "good-busy" })
	expect(await saved()).toBe("good-busy")
})

test("a refused key asks for a new one instead of posting Google's error as the answer", async () => {
	await Bun.write(keyFile(), "revoked-key")
	const streamed: string[] = []
	expect((await failure(streamed)).kind).toBe("agy_auth")
	expect(streamed.join("")).toBe("")

	await signInAgy(client, person, { channel: "C1", threadTs: "1.1" })
	expect(JSON.stringify([...ephemeral, ...notices])).toContain(
		"Google didn't accept the Gemini API key",
	)
	// Home and the web app say so too, with a way to fix it.
	await press("home_tab_settings", "settings")
	expect(row("Antigravity").status).toContain("Google didn't accept")
	expect(row("Antigravity").buttons).toEqual([
		"Disconnect",
		"Sign in with Google",
		"Use an API key",
	])
	const { body } = await web(settingsApi, "settings/connections")
	expect(body.connections.find(one => one.id === "agy")?.problem).toContain(
		"didn’t accept",
	)
	// It's no use for retrying another agent's failed turn.
	const signal = AbortSignal.timeout(5_000)
	expect(await engineAvailable(config, person, "agy", signal)).toBe(false)

	await submit("home_agy_key", { secret: "good-key" })
	expect(row("Antigravity").status).toContain("Connected  ·  API key")
	expect(await engineAvailable(config, person, "agy", signal)).toBe(true)
	expect((await turn()).text).toBe("Answered with good-key")
})

test("other errors Antigravity gives as text are retried or explained, never posted", async () => {
	await Bun.write(keyFile(), "good-key")
	const error = (code: number, message: string, status: string) =>
		`\n⚠ agent executor error: generating and executing: Error ${code}, Message: ${message}, Status: ${status}, Details: []\n`
	const quota = "You exceeded your current quota, please check your plan."
	for (const [reply, expected] of [
		[
			error(503, "The model is overloaded.", "UNAVAILABLE"),
			{ kind: "overloaded", retry: true },
		],
		[
			error(500, "An internal error has occurred.", "INTERNAL"),
			{ kind: "transient", retry: true },
		],
		[
			error(
				429,
				`${quota}\nPlease retry in 23.4s.`,
				"RESOURCE_EXHAUSTED",
			),
			{ kind: "rate_limit", retry: true, retryAfterMs: 24_000 },
		],
		[
			error(
				429,
				`${quota}\n* limit: GenerateRequestsPerDay\nPlease retry in 23s.`,
				"RESOURCE_EXHAUSTED",
			),
			{ kind: "usage_limit", retry: false },
		],
		[
			error(400, "Image is too large.", "INVALID_ARGUMENT"),
			{
				kind: "unknown",
				message: "Something went wrong: Image is too large. (400)",
			},
		],
		[
			`Here's the first half.\n${error(503, "The model is overloaded.", "UNAVAILABLE")}`,
			{ kind: "overloaded" },
		],
		[
			"⚠️ Individual quota reached. Resets in 45m.",
			{ kind: "usage_limit" },
		],
	] as const) {
		await nextReplies(reply)
		const streamed: string[] = []
		expect(await failure(streamed)).toMatchObject(expected)
		if (!reply.startsWith("Here's")) expect(streamed).toEqual([])
	}
})

test("an answer that starts with a warning sign still streams and arrives whole", async () => {
	await Bun.write(keyFile(), "good-key")
	await nextReplies(["⚠", " Back up", " the database first."])
	const streamed: string[] = []
	expect((await turn(streamed)).text).toBe("⚠ Back up the database first.")
	expect(streamed).toEqual(["⚠ Back up", " the database first."])
})

test("an expired Google login asks for Antigravity, not ChatGPT", async () => {
	await storeLogin("expired")
	expect((await failure()).kind).toBe("agy_auth")
})

test("a Google login revoked since it was checked asks for Antigravity, not ChatGPT", async () => {
	await storeLogin("good")
	await nextReplies(
		'⚠ agent executor error: oauth2: "invalid_grant" "Token has been expired or revoked."',
	)
	expect((await failure()).kind).toBe("agy_auth")
})

test("choosing an API key replaces a Google login that no longer works", async () => {
	// It opens sessions but Google refuses its prompts.
	await storeLogin("good")
	await nextReplies(
		"⚠ agent executor error: Error 401, Message: Request had invalid authentication credentials., Status: UNAUTHENTICATED, Details: []",
	)
	expect((await failure()).kind).toBe("agy_auth")
	await submit("home_agy_key", { secret: "good-key" })
	expect((await turn()).text).toBe("Answered with good-key")
})

test("a stored key doesn't take over from a working Google login by itself", async () => {
	await storeLogin("good")
	await submit("home_key_save", { name: NAME, secret: "good-key" })
	expect((await turn()).text).toBe("Answered with login good")
})

test("adding or removing the key anywhere shows on Home at once", async () => {
	await press("home_tab_settings", "settings")
	expect(row("Antigravity").status).toContain("Not connected")
	await submit("home_key_save", { name: NAME, secret: "good-key" })
	expect(row("Antigravity").status).toContain("Connected")
	await press("home_connection_remove", `key|${NAME}`)
	expect(row("Antigravity").status).toContain("Not connected")

	await submit("home_key_save", { name: NAME, secret: "good-key" })
	expect(await agyAccount(config, person)).toMatchObject({ method: "key" })
	expect((await web(keysApi, "keys/remove", { name: NAME })).status).toBe(200)
	expect(await agyAccount(config, person)).toBeNull()
	// Even one the bot had no part in saving.
	await Bun.write(keyFile(), "good-key")
	expect(await agyAccount(config, person)).toMatchObject({ method: "key" })
})

test("a Gemini key a teammate shared works, and isn't theirs to disconnect", async () => {
	const shared = `${box}/shared/${NAME}`
	await Bun.write(shared, "good-shared")
	await Bun.write(
		`${box}/shared/index.json`,
		JSON.stringify({
			items: [{ kind: "key", name: NAME, path: shared, id: "1" }],
		}),
	)
	expect((await turn()).text).toBe("Answered with good-shared")
	await press("home_tab_settings", "settings")
	expect(row("Antigravity")).toEqual({
		status: ":large_green_circle:  Connected  ·  API key shared with you",
		buttons: ["Sign in with Google", "Use an API key"],
	})
})

test("Disconnect says when the key couldn't be removed", async () => {
	await Bun.write(keyFile(), "good-key")
	await press("home_tab_settings", "settings")
	await Bun.$`chmod 500 ${box}/home/.laddu ${box}/home/.laddu/keys`
	await press("home_agy", "signout")
	await Bun.$`chmod 700 ${box}/home/.laddu ${box}/home/.laddu/keys`
	expect(JSON.stringify(page)).toContain("That didn't work")
	await press("home_agy", "signout")
	expect(await saved()).toBeNull()
	expect(row("Antigravity").status).toContain("Not connected")
	// Without a key there's nothing to complain about.
	await storeLogin("good")
	forgetAgy(person)
	await press("home_agy", "signout")
	expect(JSON.stringify(page)).not.toContain("That didn't work")
	expect(await loginFile().exists()).toBe(false)
})

test("a Google sign-in that worked counts even if the check after it fails", async () => {
	await press("home_agy", "signin")
	// The box stops answering once the code is taken.
	const real = Bun.spawn
	const spawn = spyOn(Bun, "spawn").mockImplementation(((
		command: string[],
		options: never,
	) => {
		if (command.includes("sh")) throw new Error("docker is busy")
		return real(command, options)
	}) as never)
	try {
		await submit("home_agy_code", { code: "good-code" })
	} finally {
		spawn.mockRestore()
	}
	expect(JSON.stringify(modal)).toContain("Antigravity connected")
	await press("home_agy", "signin")
	await submit("home_agy_code", { code: "wrong-code" })
	expect(JSON.stringify(modal)).toContain("That code didn't work")
})

test("a status that can't be read isn't shown as not connected", async () => {
	await Bun.write(`${box}/down`, "")
	spies.push(
		spyOn(claude, "claudeAccount").mockRejectedValue(new Error("slow")),
	)
	await press("home_tab_settings", "settings")
	for (const name of ["Antigravity", "Claude"])
		expect(row(name)).toEqual({
			status: expect.stringContaining("Couldn't check this right now"),
			buttons: [],
		})
	const { body } = await web(settingsApi, "settings/connections")
	expect(body.connections.find(one => one.id === "agy")).toMatchObject({
		connected: null,
		problem: expect.any(String),
	})
})

test("part of Claude's code is caught in the form, keeping the sign-in", async () => {
	const signIn = spyOn(claude, "claudeSignIn")
	spies.push(signIn)
	const answer = await submit("home_claude_code", { code: "first-part" })
	expect(answer?.errors?.code).toContain("only part of the code")
	const pasted = await web(settingsApi, "settings/paste", {
		id: "claude",
		code: "first-part",
	})
	expect(pasted.status).toBe(400)
	expect(signIn).not.toHaveBeenCalled()
})

test("a code Claude can't read ends the sign-in at once instead of hanging", async () => {
	// Claude Code 2.1.x asks again after such a code, and doesn't end when its input does.
	const signIn = await claude.claudeSignIn(config, person)
	const started = Date.now()
	expect(await signIn.paste("not-the-code")).toBe(false)
	expect(Date.now() - started).toBeLessThan(5_000)
})

test("closing the sign-in form early isn't reported as a failure", async () => {
	await press("home_tab_settings", "settings")
	update = () => Promise.reject(new Error("not_found"))
	await press("home_agy", "signin")
	expect(JSON.stringify(page)).not.toContain("That didn't work")
})

test("a button that fails on a message says so there, not on Home later", async () => {
	spies.push(
		spyOn(client.views, "open").mockRejectedValueOnce(
			new Error("expired_trigger_id"),
		),
	)
	await press("home_agy_connect", "connect", "C1")
	expect(ephemeral).toEqual([
		expect.objectContaining({
			channel: "C1",
			text: expect.stringContaining("That didn't work"),
		}),
	])
	await press("home_refresh", "refresh")
	expect(JSON.stringify(page)).not.toContain("That didn't work")
})

test("the tab they switched to last stays on Home, however slow Slack is", async () => {
	const settings = (view: View | null) =>
		JSON.stringify(view).includes("Connections")
	let slow = true
	publish = async view => {
		// The first page is slow to land.
		if (slow) {
			slow = false
			await Bun.sleep(150)
		}
		page = view
	}
	const first = press("home_refresh", "refresh")
	await Bun.sleep(50)
	const second = press("home_tab_settings", "settings")
	await Promise.all([first, second])
	expect(settings(page)).toBe(true)
})

test("a slow older redraw doesn't bring back what a newer one replaced", async () => {
	await press("home_tab_settings", "settings")
	await press("home_tab_overview", "overview")
	await press("home_tab_settings", "settings")
	const account = spyOn(codex, "codexAccount")
	spies.push(account)
	const slow = Promise.withResolvers<null>()
	account.mockImplementationOnce(() => slow.promise)
	const older = press("home_refresh", "refresh")
	await Bun.sleep(50)
	account.mockResolvedValue({
		email: "new@example.org",
		plan: "plus",
	} as never)
	await press("home_refresh", "refresh")
	expect(row("ChatGPT").status).toContain("new@example.org")
	slow.resolve(null)
	await older
	// Switching away and back draws the tab as last built, before it's rebuilt.
	const pages: View[] = []
	publish = async view => void pages.push((page = view))
	await press("home_tab_overview", "overview")
	pages.length = 0
	await press("home_tab_settings", "settings")
	page = pages[0]!
	expect(row("ChatGPT").status).toContain("new@example.org")
})
