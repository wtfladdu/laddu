/**
 * The image people's containers run: `desktop`, or `light` without the computer. Its tag names what's
 * in it (Codex's version and a hash of the Dockerfile), so a published image either is exactly what
 * this version of the bot would build, or isn't found and is built here instead.
 */
const appRoot = Bun.fileURLToPath(new URL("../../", import.meta.url))
const dirname = (path: string) => path.slice(0, path.lastIndexOf("/"))

/** Where CI publishes them (.github/workflows/runtime.yml). */
const REGISTRY = "ghcr.io/wtfladdu/laddu-runtime"

export type Flavor = "desktop" | "light"

/** The platform folder (bin/codex, its helper binaries and resources) of the @openai/codex package the SDK uses. */
async function codexDistribution() {
	const sdkDir = dirname(Bun.resolveSync("@openai/codex-sdk", appRoot))
	const codexPackageJson = Bun.resolveSync(
		"@openai/codex/package.json",
		sdkDir,
	)
	const { version } = (await Bun.file(codexPackageJson).json()) as {
		version: string
	}

	for (const platform of [
		"@openai/codex-linux-x64",
		"@openai/codex-linux-arm64",
	]) {
		let packageDir: string
		try {
			packageDir = dirname(
				Bun.resolveSync(
					`${platform}/package.json`,
					dirname(codexPackageJson),
				),
			)
		} catch {
			continue
		}
		const [codex] = await Array.fromAsync(
			new Bun.Glob("vendor/*/bin/codex").scan({
				cwd: packageDir,
				absolute: true,
			}),
		)
		if (codex) return { version, dir: dirname(dirname(codex)) }
	}
	throw new Error(
		"Could not find the Linux codex binary in node_modules (@openai/codex-linux-*)",
	)
}

const dockerfile = () => Bun.file(`${appRoot}docker/Dockerfile`).text()

/** `0.177.4-9174b59b`, with `-light` for the one without the computer. */
export async function runtimeTag(flavor: Flavor): Promise<string> {
	const { version } = await codexDistribution()
	const hash = Bun.hash(await dockerfile())
		.toString(16)
		.slice(0, 8)
	return `${version}-${hash}${flavor === "light" ? "-light" : ""}`
}

/** Fills a folder to build from: the Dockerfile and the codex folder (symlinks resolved). */
export async function writeBuildContext(dir: string): Promise<void> {
	const { dir: codex } = await codexDistribution()
	await Bun.write(`${dir}/Dockerfile`, await dockerfile(), {
		createPath: true,
	})
	await Bun.$`rm -rf ${dir}/codex`.quiet()
	await Bun.$`cp -RL ${codex} ${dir}/codex`.quiet()
}

const present = async (image: string) =>
	(await Bun.$`docker image inspect ${image}`.quiet().nothrow()).exitCode ===
	0

/** Makes sure the image is on this machine, downloaded or built; returns its name. */
export async function ensureRuntimeImage(
	flavor: Flavor,
	/** For the throwaway build folder. */
	workDir: string,
): Promise<string> {
	const tag = await runtimeTag(flavor)
	const image = `laddu-runtime:${tag}`
	if (await present(image)) return image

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
