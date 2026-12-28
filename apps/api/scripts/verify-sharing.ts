/**
 * Run with bun apps/api/scripts/verify-sharing.ts. Requires the deployed runtime
 * image locally. Uses no credentials, host home mount, Slack client or network.
 */
import type { AgentId } from "../src/agent/agents"
import { runtimeImage } from "../src/agent/containers"
import { reachContainer } from "../src/agent/exec"
import { startAgent } from "../src/agent/launch"

const api = Bun.fileURLToPath(new URL("../", import.meta.url))
const image = await runtimeImage()
const root = (await Bun.$`mktemp -d`.text()).trim()
const container = "laddu-qa-" + crypto.randomUUID()
const skill = (description: string) =>
	`---\nname: example\ndescription: ${description}\n---\nRun the example.\n`
const source = "/opt/laddu/shared/skills/channel-ctest-upublisher/example"
const index = (preferred: boolean) =>
	Bun.write(
		root + "/shared/index.json",
		JSON.stringify({
			items: [
				{
					kind: "skill",
					name: "example",
					channel: "CTEST",
					path: source,
					preferred,
				},
			],
		}),
	)
const check = (ok: boolean, step: string) => {
	if (!ok) throw Error("Failed: " + step)
	console.log("PASS", step)
}
const env = {
	LADDU_CALLER: "T.U.CTEST.1.0.0.sig",
	LADDU_TURN: "isolated",
	LADDU_API: "",
	OPENCODE_CONFIG_CONTENT: "{}",
}
/** Runs an agent with nothing on stdin, ending it after a while. */
async function launch(
	agent: AgentId,
	args: string[],
	more: Record<string, string> = {},
) {
	const child = startAgent(container, agent, args, { ...env, ...more })
	child.stdin.end()
	const timer = setTimeout(() => child.kill(), 60_000)
	const [exitCode, , stderr] = await Promise.all([
		child.exited,
		new Response(child.stdout).text(),
		new Response(child.stderr).text(),
	])
	clearTimeout(timer)
	return { exitCode, stderr }
}
async function codexSkills() {
	const child = startAgent(container, "codex", ["app-server"], env)
	const timer = setTimeout(() => child.kill(), 15000)
	try {
		for (const msg of [
			{
				id: 1,
				method: "initialize",
				params: { clientInfo: { name: "qa", version: "1" } },
			},
			{ method: "initialized", params: {} },
			{ id: 2, method: "skills/list", params: { forceReload: true } },
		])
			child.stdin.write(JSON.stringify(msg) + "\n")
		await child.stdin.flush()
		let buffer = ""
		const decoder = new TextDecoder()
		for await (const chunk of child.stdout) {
			buffer += decoder.decode(chunk, { stream: true })
			const lines = buffer.split("\n")
			buffer = lines.pop()!
			for (const line of lines) {
				const event = JSON.parse(line)
				if (event.id === 2)
					return (
						event.result.data[0].skills as {
							name: string
							description: string
							enabled: boolean
						}[]
					)
						.filter(
							skill => skill.name === "example" && skill.enabled,
						)
						.map(skill => skill.description)
			}
		}
		throw Error("Codex did not list skills")
	} finally {
		clearTimeout(timer)
		child.stdin.end()
		child.kill()
	}
}
try {
	await Bun.write(
		root + "/shared/skills/channel-ctest-upublisher/example/SKILL.md",
		skill("Shared"),
		{ createPath: true },
	)
	await Bun.write(root + "/config.toml", "")
	await Bun.write(root + "/persona.md", "Isolated skill check.")
	await Bun.write(root + "/persona/AGENTS.md", "Isolated skill check.", {
		createPath: true,
	})
	await index(false)
	await Bun.$`docker run --rm -d --network=none --name ${container} -v ${api + "runtime:/opt/laddu/runtime/bin:ro"} -v ${api + "runtime/inside:/opt/laddu/runtime/inside:ro"} -v ${root + "/persona.md:/opt/laddu/runtime/persona.md:ro"} -v ${root + "/persona:/opt/laddu/persona:ro"} -v ${root + "/config.toml:/opt/laddu/runtime/config.toml:ro"} -v ${root + "/shared:/opt/laddu/shared:ro"} ${image} sleep 180`.quiet()
	// As ensureContainer() does: agents are then started the way a turn's are.
	await reachContainer(
		container,
		(
			await Bun.$`docker inspect --format ${"{{.Id}}"} ${container}`.text()
		).trim(),
	)
	const personal = "/home/laddu/.codex/skills/example/SKILL.md"
	await Bun.$`docker exec -i ${container} bash -c ${'mkdir -p "$CODEX_HOME/skills/example"; cat > "$CODEX_HOME/skills/example/SKILL.md"'} < ${new TextEncoder().encode(skill("Personal"))}`.quiet()
	check(
		(
			await Bun.$`docker exec ${container} touch ${source + "/SKILL.md"}`
				.quiet()
				.nothrow()
		).exitCode !== 0,
		"shared files are read-only",
	)
	check(
		(await codexSkills()).join() === "Personal",
		"Codex defaults to the personal skill",
	)
	for (const dir of ["skills", "skills.local"]) {
		await Bun.write(
			root + "/persona/" + dir + "/example/SKILL.md",
			skill(dir === "skills" ? "Built-in" : "Team"),
			{ createPath: true },
		)
	}
	const originals = await codexSkills()
	check(
		["Personal", "Built-in", "Team"].every(name =>
			originals.includes(name),
		),
		"Codex sees collisions in all three skill roots",
	)
	await index(true)
	check(
		(await codexSkills()).join() === "Shared",
		"Codex enables only the selected share",
	)
	for (const [engine, dir] of [
		["claude", ".claude/skills"],
		["agy", ".gemini/config/skills"],
		["opencode", ".config/opencode/skills"],
	] as const) {
		const args = engine === "opencode" ? ["acp"] : ["--version"]
		check((await launch(engine, args)).exitCode === 0, engine + " starts")
		check(
			(
				await Bun.$`docker exec ${container} readlink -f ${"/home/laddu/" + dir + "/example"}`.text()
			).trim() === source,
			engine + " loads the selected share",
		)
		const starts = await Promise.all(
			Array.from({ length: 8 }, () => launch(engine, args)),
		)
		check(
			starts.every(
				start =>
					start.exitCode === 0 &&
					!/cannot delete|set up skills/.test(start.stderr),
			),
			engine + " starts eight turns at once",
		)
	}
	const listed =
		await Bun.$`docker exec -e OPENCODE_DISABLE_AUTOUPDATE=1 ${container} opencode debug skill`
			.quiet()
			.json()
	check(
		listed.some(
			(s: { name: string; description: string }) =>
				s.name === "example" && s.description === "Shared",
		),
		"OpenCode discovers the selected skill",
	)
	await index(false)
	check(
		(await codexSkills()).sort().join() === originals.sort().join(),
		"Use default restores built-in and team skills",
	)
	await Bun.$`rm -rf ${root + "/persona/skills"} ${root + "/persona/skills.local"}`.quiet()
	check(
		(await codexSkills()).join() === "Personal",
		"Use default restores the personal skill",
	)
	check(
		(await Bun.$`docker exec ${container} cat ${personal}`.text()) ===
			skill("Personal"),
		"all four agents left the personal file intact",
	)
	await Bun.$`docker exec ${container} bash -c ${'mkdir -p "$HOME/.laddu/keys" && echo personal > "$HOME/.laddu/keys/QA_KEY"'}`.quiet()
	for (const engine of ["codex", "claude", "agy", "opencode"] as const) {
		const result = await launch(engine, ["--version"], {
			LADDU_KEY_CHOICE: JSON.stringify({
				name: "QA_KEY",
				id: "revoked",
				version: 1,
			}),
		})
		check(
			result.exitCode === 1 &&
				result.stderr.includes("selected shared key is unavailable"),
			engine +
				" refuses a revoked selection even with a personal fallback",
		)
	}
} finally {
	await Bun.$`docker rm -f ${container}`.quiet().nothrow()
	await Bun.$`rm -rf ${root}`.quiet()
}
