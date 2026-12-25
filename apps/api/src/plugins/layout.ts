/**
 * What someone's plugins put in their container: files in the folder that's mounted there read-only
 * (agent/shared.ts), so turning one on or off needs no restart.
 *
 *   /opt/laddu/shared/plugins/instructions.md   added to the persona by scripts/*-docker.sh
 *   /opt/laddu/shared/plugins/bin/<command>     linked onto PATH by `plugins link`
 *   /opt/laddu/shared/plugins/mcp.json          MCP servers, which `connections sync` adds to theirs
 *   /opt/laddu/shared/plugins/index.json        what's on and what there is, for `plugins`
 */
import { ensurePersonDir } from "../agent/shared"
import type { Person } from "./contract"
import { withSettings, type McpServer } from "./manifest"
import { available, pluginsFor, values, workspaceOn } from "./registry"

const contents = async (path: string) => (await Bun.file(path).text()).trim()
const inside = (dir: string, path: string) =>
	Bun.fileURLToPath(new URL(path, `file://${dir}/`))

/** The files, by path under plugins/. */
export async function layoutFor(person: Person): Promise<Map<string, string>> {
	const files = new Map<string, string>()
	const on = pluginsFor(person)
	/** By path: two plugins can share a guide (coding tasks), which is said once. */
	const guides = new Map<string, string>()
	const servers: Record<string, Omit<McpServer, "name">> = {}
	for (const plugin of on) {
		const { manifest, dir } = plugin
		for (const path of manifest.guides) {
			const full = inside(dir!, path)
			if (!guides.has(full)) guides.set(full, await contents(full))
		}
		if (manifest.instructions)
			guides.set(
				manifest.id,
				`## ${manifest.name}\n\n${manifest.instructions}`,
			)
		for (const { name, file } of manifest.commands)
			files.set(
				`bin/${name}`,
				await Bun.file(inside(dir!, file ?? name)).text(),
			)
		const settings = values(plugin, person)
		for (const entry of manifest.mcp) {
			const filled = withSettings(entry, settings)
			if (!filled) continue
			const { name, ...server } = filled
			let free = name
			for (let n = 2; servers[free]; n++)
				free = `${name.slice(0, 28)}-${n}`
			servers[free] = server
		}
	}
	files.set("instructions.md", [...guides.values()].join("\n\n"))
	files.set("mcp.json", JSON.stringify(servers, null, 2))
	files.set(
		"index.json",
		JSON.stringify(
			available(person).map(plugin => {
				const { manifest } = plugin
				return {
					id: manifest.id,
					name: manifest.name,
					summary: manifest.summary,
					on: on.some(plugin => plugin.manifest.id === manifest.id),
					who: workspaceOn(plugin) ? "them" : "admin",
					commands: manifest.commands.map(({ name, about }) => ({
						name,
						about,
					})),
					keys: manifest.keys.map(({ name }) => name),
				}
			}),
			null,
			2,
		),
	)
	return files
}

const written = new Map<string, string>()
const chains = new Map<string, Promise<void>>()

/**
 * Brings their folder in line, before each turn (agent/containers.ts). Each file is swapped in
 * whole: another turn of theirs may be reading it.
 */
export function layOut(person: Person): Promise<void> {
	const key = `${person.teamId}-${person.userId}`
	const run = (chains.get(key) ?? Promise.resolve())
		.catch(() => {})
		.then(async () => {
			const files = await layoutFor(person)
			const dir = `${await ensurePersonDir(person.teamId, person.userId)}/plugins`
			const now = Bun.hash(JSON.stringify([dir, ...files])).toString(36)
			if (
				written.get(key) === now &&
				(await Bun.file(`${dir}/index.json`).exists())
			)
				return
			written.delete(key)
			await Bun.$`mkdir -p ${dir}/bin && chmod 755 ${dir} ${dir}/bin`.quiet()
			for (const [path, text] of files) {
				const temp = `${dir}/.${crypto.randomUUID()}`
				await Bun.write(temp, text)
				await Bun.$`chmod ${path.startsWith("bin/") ? "755" : "644"} ${temp} && mv -f ${temp} ${dir}/${path}`.quiet()
			}
			for await (const name of new Bun.Glob("*").scan({
				cwd: `${dir}/bin`,
				dot: true,
			}))
				if (!files.has(`bin/${name}`))
					await Bun.$`rm -f ${dir}/bin/${name}`.quiet()
			written.set(key, now)
		})
	chains.set(key, run)
	return run
}
