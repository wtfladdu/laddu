/**
 * The base image people's containers run: `desktop`, or `light` without the computer. Its tag is a
 * hash of the Dockerfile, so a published image either is exactly what this version of the bot would
 * build, or isn't found and is built here instead. Agent providers and specialist tool bundles live
 * outside the image in host-managed read-only caches (providers.ts, tool-bundles.ts).
 */
const appRoot = Bun.fileURLToPath(new URL("../../", import.meta.url))

/** Where CI publishes them (.github/workflows/runtime.yml). */
const REGISTRY = "ghcr.io/wtfladdu/laddu-runtime"

export type Flavor = "desktop" | "light"
export type RuntimeArch = "amd64" | "arm64"

const dockerfile = () => Bun.file(`${appRoot}docker/Dockerfile`).text()

/** `base-9174b59b`, with `-light` for the one without the computer. */
export async function runtimeTag(flavor: Flavor): Promise<string> {
	const hash = Bun.hash(await dockerfile())
		.toString(16)
		.slice(0, 8)
	return `base-${hash}${flavor === "light" ? "-light" : ""}`
}

/** Fills a folder to build from: just the Dockerfile (no provider binaries baked in). */
export async function writeBuildContext(dir: string): Promise<void> {
	await Bun.write(`${dir}/Dockerfile`, await dockerfile(), {
		createPath: true,
	})
}

const present = async (image: string) =>
	(await Bun.$`docker image inspect ${image}`.quiet().nothrow()).exitCode ===
	0

/** The Linux architecture (`amd64` or `arm64`) of an image, falling back to this host's arch. */
export async function imageArch(image: string): Promise<RuntimeArch> {
	const found = (
		await Bun.$`docker image inspect --format ${"{{.Architecture}}"} ${image}`
			.quiet()
			.nothrow()
			.text()
	).trim()
	if (found === "arm64" || found === "aarch64") return "arm64"
	if (found === "amd64" || found === "x86_64") return "amd64"
	const host = (await Bun.$`uname -m`.quiet().nothrow().text()).trim()
	return host === "aarch64" || host === "arm64" ? "arm64" : "amd64"
}

/** Makes sure the image is on this machine, downloaded or built; returns its name. */
export async function ensureRuntimeImage(
	flavor: Flavor,
	/** For the throwaway build folder. */
	workDir: string,
	{ offline = false }: { offline?: boolean } = {},
): Promise<string> {
	const tag = await runtimeTag(flavor)
	const image = `laddu-runtime:${tag}`
	if (await present(image)) return image
	if (offline)
		throw new Error(
			`Runtime image ${image} is not present locally and offline mode is enabled. Preinstall or pull it before starting.`,
		)

	const published = `${REGISTRY}:${tag}`
	console.log(`[containers] downloading ${published}…`)
	const pulled = await Bun.$`docker pull --quiet ${published}`
		.quiet()
		.nothrow()
	if (pulled.exitCode === 0) {
		// Under the local name, so everything after this is the same either way.
		await Bun.$`docker tag ${published} ${image}`.quiet()
		await Bun.$`docker rmi ${published}`.quiet().nothrow()
		return image
	}
	console.log(
		`[containers] not published for this version; building ${image} (a few minutes)…`,
	)
	const context = `${workDir}/build-${tag.replace(/[^a-z0-9.-]/g, "-")}`
	try {
		await writeBuildContext(context)
		await Bun.$`docker build --quiet --target ${flavor} --tag ${image} ${context}`.quiet()
	} finally {
		await Bun.$`rm -rf ${context}`.quiet().nothrow()
	}
	console.log(`[containers] built ${image}`)
	return image
}
