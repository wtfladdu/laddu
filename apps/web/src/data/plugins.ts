/** The catalog on /plugins: the plugins that ship with laddu, from their own files. */
import { parseManifest, type Manifest } from "../../../api/src/plugins/manifest"

const folder = "../../../api/plugins/"
const manifests = import.meta.glob<unknown>(
	"../../../api/plugins/*/plugin.json",
	{ eager: true, import: "default" },
)
const icons = import.meta.glob<string>("../../../api/plugins/*/icon*.svg", {
	eager: true,
	query: "?url",
	import: "default",
})

export type Listed = Manifest & {
	/** One for both themes, or one for each. */
	icons: { src: string; show: "" | "on-light" | "on-dark" }[]
}

export const plugins: Listed[] = Object.values(manifests)
	.map(value => {
		const manifest = parseManifest(value)
		const dark = icons[`${folder}${manifest.id}/icon.svg`]
		const light = icons[`${folder}${manifest.id}/icon-light.svg`]
		if (!dark) throw new Error(`${manifest.id} has no icon.svg`)
		return {
			...manifest,
			icons: light
				? [
						{ src: light, show: "on-light" as const },
						{ src: dark, show: "on-dark" as const },
					]
				: [{ src: dark, show: "" as const }],
		}
	})
	.sort((a, b) => a.name.localeCompare(b.name))

/** What a plugin someone makes can look like; docs/PLUGINS.md explains each part. */
export const example = `{
  "name": "Linear",
  "summary": "Reads and creates our Linear issues",
  "instructions": "Use the team ENG.",
  "keys": [
    {
      "name": "LINEAR_API_KEY",
      "about": "Reading and creating issues"
    }
  ],
  "mcp": [
    {
      "name": "linear",
      "url": "https://mcp.linear.app/mcp",
      "bearer": "LINEAR_API_KEY"
    }
  ]
}`
