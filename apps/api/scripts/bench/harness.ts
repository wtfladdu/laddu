/**
 * What the real CLIs send for a laddu conversation: `bun scripts/bench/harness.ts [claude] [codex]`.
 *
 * Runs the `claude` and `codex` on this machine against a stand-in API on localhost, with an empty
 * home folder, laddu's instructions, skills and desktop tools, and a five-turn thread. It prints each
 * request's size and how much of it repeats the request before it byte for byte, from the start:
 * the part a provider's prompt cache can reuse. No account, model, Docker or Slack.
 */
import { conversation, persona, SETUPS, size } from "./prompts"

const api = Bun.fileURLToPath(new URL("../../", import.meta.url))
const only = Bun.argv.slice(2)
const home = (await Bun.$`mktemp -d`.text()).trim()
const bodies: Record<string, unknown>[] = []

const sse = (events: Record<string, unknown>[]) =>
	new Response(
		events
			.map(
				event =>
					`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`,
			)
			.join(""),
		{ headers: { "content-type": "text/event-stream" } },
	)
const REPLY = "Here's the note."
const server = Bun.serve({
	port: 0,
	hostname: "127.0.0.1",
	async fetch(request) {
		const path = new URL(request.url).pathname
		if (request.method !== "POST") return Response.json({ data: [] })
		const body = (await request.json().catch(() => ({}))) as Record<
			string,
			unknown
		>
		if (path.endsWith("/count_tokens"))
			return Response.json({ input_tokens: 1 })
		if (path.endsWith("/messages")) {
			// Claude Code's own side requests (a title, say) come without tools.
			if (Array.isArray(body.tools) && body.tools.length)
				bodies.push(body)
			const usage = { input_tokens: 1, output_tokens: 1 }
			return sse([
				{
					type: "message_start",
					message: {
						id: `msg_${crypto.randomUUID()}`,
						type: "message",
						role: "assistant",
						model: body.model,
						content: [],
						stop_reason: null,
						stop_sequence: null,
						usage,
					},
				},
				{
					type: "content_block_start",
					index: 0,
					content_block: { type: "text", text: "" },
				},
				{
					type: "content_block_delta",
					index: 0,
					delta: { type: "text_delta", text: REPLY },
				},
				{ type: "content_block_stop", index: 0 },
				{
					type: "message_delta",
					delta: { stop_reason: "end_turn", stop_sequence: null },
					usage,
				},
				{ type: "message_stop" },
			])
		}
		if (path.endsWith("/responses")) {
			bodies.push(body)
			const id = crypto.randomUUID()
			const item = {
				type: "message",
				role: "assistant",
				id: `msg_${id}`,
				content: [{ type: "output_text", text: REPLY }],
			}
			return sse([
				{ type: "response.created", response: { id } },
				{ type: "response.output_item.done", item },
				{
					type: "response.completed",
					response: {
						id,
						output: [item],
						usage: {
							input_tokens: 1,
							output_tokens: 1,
							total_tokens: 2,
						},
					},
				},
			])
		}
		return Response.json({})
	},
})

const text = await persona(SETUPS.default!)
const turns = await conversation("thread", 5)
const desktop = `${api}runtime/desktop`
const env = { HOME: home, PATH: Bun.env.PATH!, TERM: "dumb", LANG: "C.UTF-8" }
await Bun.$`mkdir -p ${home}/workspace ${home}/.claude ${home}/.codex ${home}/.agents/skills`
await Bun.$`cp -R ${api}agent-home/skills ${home}/.agents/skills/laddu`
await Bun.$`cp -R ${api}agent-home/skills ${home}/.claude/skills`

const run: Record<string, () => Promise<void>> = {
	async claude() {
		await Bun.write(`${home}/.claude/CLAUDE.md`, text)
		const mcp = JSON.stringify({
			mcpServers: { desktop: { command: desktop, args: ["mcp"] } },
		})
		let session: string | undefined
		for (const turn of turns) {
			const answer =
				await Bun.$`claude -p --output-format json --mcp-config ${mcp} ${session ? ["--resume", session] : []} < ${new Blob([turn])}`
					.cwd(`${home}/workspace`)
					.env({
						...env,
						ANTHROPIC_API_KEY: "sk-stand-in",
						ANTHROPIC_BASE_URL: server.url.origin,
						CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
						CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
						DISABLE_AUTOUPDATER: "1",
					})
					.quiet()
					.json()
			session = answer.session_id
		}
	},
	async codex() {
		await Bun.write(`${home}/.codex/AGENTS.md`, text)
		await Bun.write(
			`${home}/.codex/config.toml`,
			`model_provider = "standin"
model = "gpt-6.2-sol"
[model_providers.standin]
name = "standin"
base_url = "${server.url.origin}/v1"
wire_api = "responses"
[mcp_servers.desktop]
command = "${desktop}"
args = ["mcp"]
`,
		)
		for (const [index, turn] of turns.entries())
			await Bun.$`codex exec ${index ? ["resume", "--last"] : []} --skip-git-repo-check - < ${new Blob([turn])}`
				.cwd(`${home}/workspace`)
				.env({ ...env, CODEX_HOME: `${home}/.codex` })
				.quiet()
	},
}

/** In the order a provider reads (and caches) them. */
const read = (body: Record<string, unknown>) => {
	const strip = (value: unknown): unknown =>
		// Where Claude Code puts its cache marks moves with each turn; the text under them doesn't.
		JSON.parse(
			JSON.stringify(value ?? null, (key, inner) =>
				key === "cache_control" ? undefined : inner,
			),
		)
	// Compared item by item, so a string content and its one-block form read the same.
	const messages = (
		(body.messages ?? body.input) as { content?: unknown }[]
	).map(message =>
		typeof message.content === "string"
			? {
					...message,
					content: [{ type: "text", text: message.content }],
				}
			: message,
	)
	return [body.tools, body.system ?? body.instructions, ...messages].map(
		part => JSON.stringify(strip(part)),
	)
}
const shared = (a: string[], b: string[]) => {
	const left = a.join("\n")
	const right = b.join("\n")
	let end = 0
	while (end < left.length && left[end] === right[end]) end++
	return right.slice(0, end)
}

try {
	for (const [name, start] of Object.entries(run)) {
		if (only.length && !only.includes(name)) continue
		bodies.length = 0
		await start()
		const requests = bodies.map(read)
		if (Bun.env.KEEP)
			await Bun.write(
				`${Bun.env.KEEP}/${name}.json`,
				JSON.stringify(bodies, null, 1),
			)
		console.log(
			`\n### ${name}\n\n| Request | Tokens | Tools | System | Repeats the one before | New |\n| --- | ---: | ---: | ---: | ---: | ---: |`,
		)
		for (const [index, request] of requests.entries()) {
			const whole = size(request.join("\n")).tokens
			const same = index
				? size(shared(requests[index - 1]!, request)).tokens
				: 0
			console.log(
				`| Turn ${index + 1} | ${whole} | ${size(request[0]!).tokens} | ${size(request[1]!).tokens} | ${index ? `${same} (${((same / whole) * 100).toFixed(1)}%)` : "–"} | ${whole - same} |`,
			)
		}
	}
} finally {
	server.stop(true)
	await Bun.$`rm -rf ${home}`.quiet()
}
