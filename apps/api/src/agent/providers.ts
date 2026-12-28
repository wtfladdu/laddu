/**
 * Host-managed, verified agent provider cache (Codex, Claude Code, OpenCode, Antigravity).
 *
 * Provider binaries live outside the Docker image in `<cacheDir>/providers/<provider>/<arch>/<version>`
 * and are bind-mounted read-only into every user container at `/opt/laddu/providers`. Adding or
 * updating a provider never rebuilds the base image or recreates user containers, and user
 * credentials/sessions stay isolated in each person's own home volume.
 */
import type { AgentId } from "./agents"
import type { RuntimeArch } from "./runtime-image"
import manifestData from "./provider-manifest.json"

const appRoot = Bun.fileURLToPath(new URL("../../", import.meta.url))
const dirname = (path: string) => path.slice(0, path.lastIndexOf("/"))

export const CONTAINER_PROVIDERS_DIR = "/opt/laddu/providers"
export const ALL_PROVIDERS: readonly AgentId[] = [
	"codex",
	"claude",
	"agy",
	"opencode",
]

export type ArtifactSpec = {
	url: string
	integrity?: string
	sha256?: string
}

export type ProviderManifest = {
	codex: { version: string; amd64: ArtifactSpec; arm64: ArtifactSpec }
	claude: { version: string; amd64: ArtifactSpec; arm64: ArtifactSpec }
	opencode: {
		version: string
		amd64: ArtifactSpec
		arm64: ArtifactSpec
		plugin: ArtifactSpec & { package: string; version: string }
	}
	agy: { version: string; amd64: ArtifactSpec; arm64: ArtifactSpec }
}

export const PROVIDER_MANIFEST: ProviderManifest =
	manifestData as ProviderManifest

export type ReadyMarker = {
	provider: AgentId
	arch: RuntimeArch
	version: string
	integrity: string
	installedAt: string
}

export type InstalledProvider = {
	provider: AgentId
	arch: RuntimeArch
	version: string
	hostDir: string
	containerDir: string
	binary: string
	cached: boolean
	bytes: number
	ms: number
}

export type ProviderOptions = {
	cacheDir?: string
	arch?: RuntimeArch
	offline?: boolean
	manifest?: ProviderManifest
	/** When false, skips local node_modules copy for codex (useful for testing remote download). */
	allowLocalCodex?: boolean
	fetchImpl?: typeof fetch
}

type ActiveConfig = {
	cacheDir: string
	arch: RuntimeArch
	offline: boolean
}

let activeConfig: ActiveConfig | null = null
const activeContainerDirs = new Map<AgentId, string>()
const inflight = new Map<string, Promise<InstalledProvider>>()

export const providerCacheDir = (cacheDir: string) => `${cacheDir}/providers`

export function configureProviders(config: ActiveConfig): void {
	activeConfig = config
	activeContainerDirs.clear()
}

export function resetProviders(): void {
	activeConfig = null
	activeContainerDirs.clear()
}

export const isProvidersConfigured = (): boolean => activeConfig !== null

export const currentProvidersConfig = (): ActiveConfig | null => activeConfig

/** Container path (`/opt/laddu/providers/<provider>/<arch>/<version>`) if installed, else null. */
export function activeProviderContainerDir(agent: AgentId): string | null {
	return activeContainerDirs.get(agent) ?? null
}

/** Verifies downloaded bytes against a pinned SRI `sha512-...` or hex `sha256` digest. */
export function verifyArtifactBytes(
	bytes: Uint8Array,
	expected: { integrity?: string; sha256?: string },
	label: string,
): string {
	if (expected.integrity) {
		const [algo, digest] = expected.integrity.split("-", 2)
		if (algo !== "sha512" || !digest)
			throw new Error(
				`${label}: unsupported integrity format "${expected.integrity}"`,
			)
		const actual = new Bun.CryptoHasher("sha512")
			.update(bytes)
			.digest("base64")
		if (actual !== digest)
			throw new Error(
				`${label}: integrity mismatch (expected ${expected.integrity}, got sha512-${actual})`,
			)
		return expected.integrity
	}
	if (expected.sha256) {
		const actual = new Bun.CryptoHasher("sha256")
			.update(bytes)
			.digest("hex")
		if (actual !== expected.sha256.toLowerCase())
			throw new Error(
				`${label}: sha256 mismatch (expected ${expected.sha256}, got ${actual})`,
			)
		return `sha256:${actual}`
	}
	throw new Error(`${label}: missing pinned integrity or sha256 checksum`)
}

/** Resolves the local `@openai/codex` package version expected by `@openai/codex-sdk`. */
export async function resolvedCodexSdkVersion(): Promise<string> {
	const sdkDir = dirname(Bun.resolveSync("@openai/codex-sdk", appRoot))
	const codexPackageJson = Bun.resolveSync(
		"@openai/codex/package.json",
		sdkDir,
	)
	const { version } = (await Bun.file(codexPackageJson).json()) as {
		version: string
	}
	return version
}

/** Local Linux codex vendor folder from node_modules when matching arch and version, else null. */
async function localCodexDir(
	arch: RuntimeArch,
	expectedVersion: string,
): Promise<string | null> {
	try {
		const sdkDir = dirname(Bun.resolveSync("@openai/codex-sdk", appRoot))
		const codexPackageJson = Bun.resolveSync(
			"@openai/codex/package.json",
			sdkDir,
		)
		const { version } = (await Bun.file(codexPackageJson).json()) as {
			version: string
		}
		if (version !== expectedVersion) return null
		const pkg =
			arch === "arm64"
				? "@openai/codex-linux-arm64"
				: "@openai/codex-linux-x64"
		const packageDir = dirname(
			Bun.resolveSync(`${pkg}/package.json`, dirname(codexPackageJson)),
		)
		const [codex] = await Array.fromAsync(
			new Bun.Glob("vendor/*/bin/codex").scan({
				cwd: packageDir,
				absolute: true,
			}),
		)
		return codex ? dirname(dirname(codex)) : null
	} catch {
		return null
	}
}

/** POSIX atomic directory lock so concurrent processes sharing a cache never collide. */
export async function withFileLock<T>(
	lockDir: string,
	fn: () => Promise<T>,
	{ timeoutMs = 10 * 60_000, staleMs = 15 * 60_000 } = {},
): Promise<T> {
	const parent = dirname(lockDir)
	await Bun.$`mkdir -p ${parent}`.quiet()
	const deadline = Date.now() + timeoutMs
	while (true) {
		const acquired = await Bun.$`mkdir ${lockDir}`.quiet().nothrow()
		if (acquired.exitCode === 0) {
			await Bun.write(
				`${lockDir}/owner.json`,
				JSON.stringify({ at: Date.now() }),
			)
			try {
				return await fn()
			} finally {
				await Bun.$`rm -rf ${lockDir}`.quiet().nothrow()
			}
		}
		// Break stale lock left behind by a crashed process.
		const owner = (await Bun.file(`${lockDir}/owner.json`)
			.json()
			.catch(() => null)) as { at?: number } | null
		if (owner?.at && Date.now() - owner.at > staleMs) {
			await Bun.$`rm -rf ${lockDir}`.quiet().nothrow()
			continue
		}
		if (Date.now() > deadline)
			throw new Error(`Timed out waiting for cache lock ${lockDir}`)
		await Bun.sleep(100)
	}
}

async function downloadVerified(
	spec: ArtifactSpec,
	label: string,
	fetchImpl: typeof fetch,
): Promise<{ bytes: Uint8Array; integrity: string }> {
	let lastError: unknown
	for (let attempt = 1; attempt <= 3; attempt++) {
		try {
			const response = await fetchImpl(spec.url, {
				signal: AbortSignal.timeout(180_000),
			})
			if (!response.ok)
				throw new Error(
					`${label}: download failed (HTTP ${response.status}) from ${spec.url}`,
				)
			const bytes = new Uint8Array(await response.arrayBuffer())
			const integrity = verifyArtifactBytes(bytes, spec, label)
			return { bytes, integrity }
		} catch (error) {
			lastError = error
			// Checksum mismatch or 4xx won't heal on retry.
			const message = String(error)
			if (
				message.includes("mismatch") ||
				/HTTP 4\d\d/.test(message) ||
				attempt === 3
			)
				throw error
			await Bun.sleep(attempt * 1000)
		}
	}
	throw lastError
}

async function readReady(dir: string): Promise<ReadyMarker | null> {
	const file = Bun.file(`${dir}/.laddu-ready.json`)
	if (!(await file.exists())) return null
	try {
		const data = (await file.json()) as ReadyMarker
		if (!data?.version || !data?.provider) return null
		return data
	} catch {
		return null
	}
}

async function readSymlinkTarget(path: string): Promise<string | null> {
	const result = await Bun.$`readlink ${path}`.quiet().nothrow()
	if (result.exitCode !== 0) return null
	return result.text().trim() || null
}

async function swapSymlink(linkPath: string, target: string): Promise<void> {
	const tmp = `${linkPath}.${crypto.randomUUID().slice(0, 8)}.tmp`
	await Bun.$`ln -sfn ${target} ${tmp} && /usr/bin/env mv -Tf ${tmp} ${linkPath}`.quiet()
}

/** Checks whether a provider is currently installed in the cache (does not download). */
export async function isProviderInstalled(
	provider: AgentId,
	options: { cacheDir?: string; arch?: RuntimeArch } = {},
): Promise<boolean> {
	const cacheDir = options.cacheDir ?? activeConfig?.cacheDir
	const arch = options.arch ?? activeConfig?.arch
	if (!cacheDir || !arch) return false
	const archDir = `${providerCacheDir(cacheDir)}/${provider}/${arch}`
	const active = await readSymlinkTarget(`${archDir}/active`)
	if (!active) return false
	const dir = `${archDir}/${active}`
	const marker = await readReady(dir)
	if (!marker) return false
	const ok = await Bun.file(`${dir}/bin/${provider}`).exists()
	if (
		ok &&
		cacheDir === activeConfig?.cacheDir &&
		arch === activeConfig?.arch
	)
		activeContainerDirs.set(
			provider,
			`${CONTAINER_PROVIDERS_DIR}/${provider}/${arch}/${marker.version}`,
		)
	return ok
}

/** Lists installed versions, active and previous rollback target for each provider. */
export async function listInstalledProviders(
	options: {
		cacheDir?: string
		arch?: RuntimeArch
	} = {},
): Promise<
	Record<
		AgentId,
		{
			pinned: string
			active: string | null
			previous: string | null
			versions: string[]
		}
	>
> {
	const cacheDir = options.cacheDir ?? activeConfig?.cacheDir
	const arch = options.arch ?? activeConfig?.arch ?? "amd64"
	const result = {} as Record<
		AgentId,
		{
			pinned: string
			active: string | null
			previous: string | null
			versions: string[]
		}
	>
	for (const provider of ALL_PROVIDERS) {
		const pinned = PROVIDER_MANIFEST[provider].version
		if (!cacheDir) {
			result[provider] = {
				pinned,
				active: null,
				previous: null,
				versions: [],
			}
			continue
		}
		const archDir = `${providerCacheDir(cacheDir)}/${provider}/${arch}`
		const active = await readSymlinkTarget(`${archDir}/active`)
		const previous = await readSymlinkTarget(`${archDir}/previous`)
		const versions: string[] = []
		const listing =
			await Bun.$`find ${archDir} -mindepth 2 -maxdepth 2 -name .laddu-ready.json 2>/dev/null`
				.quiet()
				.nothrow()
				.text()
		for (const line of listing.split("\n").filter(Boolean)) {
			const parts = line.split("/")
			const ver = parts.at(-2)
			if (ver && ver !== "active" && ver !== "previous")
				versions.push(ver)
		}
		result[provider] = {
			pinned,
			active,
			previous,
			versions: versions.sort(),
		}
	}
	return result
}

/**
 * Rolls a provider back to its previous installed version (or a named installed version).
 * Marks the rollback so subsequent turns keep using it until upgraded or cleared.
 */
export async function rollbackProvider(
	provider: AgentId,
	options: {
		cacheDir?: string
		arch?: RuntimeArch
		toVersion?: string
	} = {},
): Promise<InstalledProvider> {
	const cacheDir = options.cacheDir ?? activeConfig?.cacheDir
	const arch = options.arch ?? activeConfig?.arch
	if (!cacheDir || !arch)
		throw new Error("Providers cache is not configured.")
	const archDir = `${providerCacheDir(cacheDir)}/${provider}/${arch}`
	const current = await readSymlinkTarget(`${archDir}/active`)
	const target =
		options.toVersion ?? (await readSymlinkTarget(`${archDir}/previous`))
	if (!target)
		throw new Error(
			`No previous installed version of "${provider}" (${arch}) to roll back to.`,
		)
	const dir = `${archDir}/${target}`
	const marker = await readReady(dir)
	if (!marker || !(await Bun.file(`${dir}/bin/${provider}`).exists()))
		throw new Error(
			`Rollback target "${provider}" ${target} (${arch}) is missing or incomplete.`,
		)
	if (current && current !== target)
		await swapSymlink(`${archDir}/previous`, current)
	await swapSymlink(`${archDir}/active`, target)
	await Bun.write(
		`${archDir}/.rollback.json`,
		JSON.stringify({ version: target, at: new Date().toISOString() }),
	)
	const containerDir = `${CONTAINER_PROVIDERS_DIR}/${provider}/${arch}/${target}`
	if (cacheDir === activeConfig?.cacheDir && arch === activeConfig?.arch)
		activeContainerDirs.set(provider, containerDir)
	return {
		provider,
		arch,
		version: target,
		hostDir: dir,
		containerDir,
		binary: `${containerDir}/bin/${provider}`,
		cached: true,
		bytes: 0,
		ms: 0,
	}
}

async function installOpenCodePlugin(
	stagingPluginDir: string,
	pluginSpec: ProviderManifest["opencode"]["plugin"],
	fetchImpl: typeof fetch,
): Promise<number> {
	const { bytes } = await downloadVerified(
		pluginSpec,
		`${pluginSpec.package}@${pluginSpec.version}`,
		fetchImpl,
	)
	await Bun.$`mkdir -p ${stagingPluginDir}`.quiet()
	const tgzPath = `${stagingPluginDir}/plugin.tgz`
	await Bun.write(tgzPath, bytes)
	await Bun.write(
		`${stagingPluginDir}/package.json`,
		JSON.stringify(
			{
				private: true,
				dependencies: {
					[pluginSpec.package]: "file:./plugin.tgz",
				},
			},
			null,
			2,
		),
	)
	const bunBin = Bun.which("bun") ?? Bun.argv[0]!
	const install = Bun.spawn(
		[bunBin, "install", "--production", "--no-save"],
		{
			cwd: stagingPluginDir,
			env: { ...Bun.env },
			stdout: "pipe",
			stderr: "pipe",
		},
	)
	const [exitCode, stderr] = await Promise.all([
		install.exited,
		new Response(install.stderr).text(),
	])
	if (exitCode !== 0)
		throw new Error(
			`Failed to install ${pluginSpec.package}@${pluginSpec.version}: ${stderr.trim().slice(-400)}`,
		)
	const installedPkg = (await Bun.file(
		`${stagingPluginDir}/node_modules/${pluginSpec.package}/package.json`,
	)
		.json()
		.catch(() => null)) as { version?: string } | null
	if (installedPkg?.version !== pluginSpec.version)
		throw new Error(
			`${pluginSpec.package} version mismatch: expected ${pluginSpec.version}, got ${installedPkg?.version ?? "missing"}`,
		)
	// Record the exact pinned version for launch.py's link_opencode_plugin() check and drop the tgz.
	await Bun.write(
		`${stagingPluginDir}/package.json`,
		JSON.stringify(
			{
				private: true,
				dependencies: {
					[pluginSpec.package]: pluginSpec.version,
				},
			},
			null,
			2,
		),
	)
	await Bun.$`rm -f ${tgzPath}`.quiet()
	return bytes.length
}

/**
 * Ensures `provider` is installed and verified in the read-only host cache, downloading on first
 * use (unless `offline` is set). Concurrent callers share a single installation.
 */
export function ensureProvider(
	provider: AgentId,
	options: ProviderOptions = {},
): Promise<InstalledProvider> {
	const cacheDir = options.cacheDir ?? activeConfig?.cacheDir
	const arch = options.arch ?? activeConfig?.arch
	const offline = options.offline ?? activeConfig?.offline ?? false
	const manifest = options.manifest ?? PROVIDER_MANIFEST
	if (!cacheDir || !arch)
		throw new Error(
			"Providers cache is not configured; call prepareDocker() or pass cacheDir and arch.",
		)
	const entry = manifest[provider]
	const key = `${cacheDir}:${provider}:${arch}:${entry.version}:${offline ? "off" : "on"}`
	const existing = inflight.get(key)
	if (existing) return existing

	const task = installOrReuse(provider, {
		cacheDir,
		arch,
		offline,
		manifest,
		allowLocalCodex: options.allowLocalCodex ?? true,
		fetchImpl: options.fetchImpl ?? fetch,
	})
	inflight.set(key, task)
	task.finally(() => inflight.delete(key)).catch(() => {})
	return task
}

async function installOrReuse(
	provider: AgentId,
	opts: {
		cacheDir: string
		arch: RuntimeArch
		offline: boolean
		manifest: ProviderManifest
		allowLocalCodex: boolean
		fetchImpl: typeof fetch
	},
): Promise<InstalledProvider> {
	const started = Date.now()
	const { cacheDir, arch, offline, manifest, fetchImpl } = opts
	const root = providerCacheDir(cacheDir)
	const archDir = `${root}/${provider}/${arch}`
	const pinnedVersion = manifest[provider].version

	const remember = (
		version: string,
		hostDir: string,
		cached: boolean,
		bytes: number,
	): InstalledProvider => {
		const containerDir = `${CONTAINER_PROVIDERS_DIR}/${provider}/${arch}/${version}`
		if (cacheDir === activeConfig?.cacheDir && arch === activeConfig?.arch)
			activeContainerDirs.set(provider, containerDir)
		return {
			provider,
			arch,
			version,
			hostDir,
			containerDir,
			binary: `${containerDir}/bin/${provider}`,
			cached,
			bytes,
			ms: Date.now() - started,
		}
	}

	// Honor an intentional rollback if its version is still present and ready.
	const rollback = (await Bun.file(`${archDir}/.rollback.json`)
		.json()
		.catch(() => null)) as { version?: string } | null
	const desiredVersion = rollback?.version || pinnedVersion
	const targetDir = `${archDir}/${desiredVersion}`

	const checkCached = async (
		dir: string,
		version: string,
	): Promise<InstalledProvider | null> => {
		const marker = await readReady(dir)
		if (!marker || marker.version !== version) return null
		if (!(await Bun.file(`${dir}/bin/${provider}`).exists())) return null
		if (
			provider === "opencode" &&
			!(await Bun.file(
				`${dir}/plugin/node_modules/@opencode-ai/plugin/package.json`,
			).exists())
		)
			return null
		const active = await readSymlinkTarget(`${archDir}/active`)
		if (active !== version) await swapSymlink(`${archDir}/active`, version)
		return remember(version, dir, true, 0)
	}

	const fastHit = await checkCached(targetDir, desiredVersion)
	if (fastHit) return fastHit

	// In offline mode, fall back to any verified active installation, or fail clearly.
	if (offline) {
		const activeVer = await readSymlinkTarget(`${archDir}/active`)
		if (activeVer) {
			const activeHit = await checkCached(
				`${archDir}/${activeVer}`,
				activeVer,
			)
			if (activeHit) return activeHit
		}
		// Local node_modules codex works offline without any network call!
		if (provider !== "codex" || !opts.allowLocalCodex)
			throw new Error(
				`Provider "${provider}" (${arch} ${desiredVersion}) is not preinstalled and offline mode is enabled. Preinstall it before running offline.`,
			)
	}

	const lockDir = `${root}/.locks/${provider}-${arch}-${desiredVersion}.lock`
	return withFileLock(lockDir, async () => {
		const hit = await checkCached(targetDir, desiredVersion)
		if (hit) return hit

		const staging = `${root}/.staging/${provider}-${arch}-${desiredVersion}-${crypto.randomUUID().slice(0, 8)}`
		await Bun.$`mkdir -p ${staging}/bin ${archDir}`.quiet()
		let bytes = 0
		let integrity = ""
		try {
			if (provider === "codex") {
				const local = opts.allowLocalCodex
					? await localCodexDir(arch, manifest.codex.version)
					: null
				if (local) {
					await Bun.$`cp -RL ${local}/. ${staging}/`.quiet()
					await Bun.$`rm -rf ${staging}/codex-resources/voice`.quiet()
					integrity = `local-sdk:${manifest.codex.version}`
				} else {
					if (offline)
						throw new Error(
							`Provider "codex" (${arch} ${desiredVersion}) is not preinstalled and offline mode is enabled.`,
						)
					const spec = manifest.codex[arch]
					const dl = await downloadVerified(
						spec,
						`codex@${manifest.codex.version} (${arch})`,
						fetchImpl,
					)
					bytes += dl.bytes.length
					integrity = dl.integrity
					const tgz = `${staging}/archive.tgz`
					const unpacked = `${staging}/unpacked`
					await Bun.write(tgz, dl.bytes)
					await Bun.$`mkdir -p ${unpacked} && tar -xzf ${tgz} -C ${unpacked}`.quiet()
					const [codexBin] = await Array.fromAsync(
						new Bun.Glob("package/vendor/*/bin/codex").scan({
							cwd: unpacked,
							absolute: true,
						}),
					)
					if (!codexBin)
						throw new Error(
							"Codex archive missing vendor/*/bin/codex",
						)
					const vendorRoot = dirname(dirname(codexBin))
					await Bun.$`cp -RL ${vendorRoot}/. ${staging}/ && rm -rf ${tgz} ${unpacked} ${staging}/codex-resources/voice`.quiet()
				}
				await Bun.$`chmod 755 ${staging}/bin/codex`.quiet()
			} else if (provider === "claude") {
				const spec = manifest.claude[arch]
				const dl = await downloadVerified(
					spec,
					`claude@${manifest.claude.version} (${arch})`,
					fetchImpl,
				)
				bytes += dl.bytes.length
				integrity = dl.integrity
				const tgz = `${staging}/archive.tgz`
				const unpacked = `${staging}/unpacked`
				await Bun.write(tgz, dl.bytes)
				await Bun.$`mkdir -p ${unpacked} && tar -xzf ${tgz} -C ${unpacked}`.quiet()
				await Bun.$`install -m 755 ${unpacked}/package/claude ${staging}/bin/claude && rm -rf ${tgz} ${unpacked}`.quiet()
			} else if (provider === "opencode") {
				const spec = manifest.opencode[arch]
				const dl = await downloadVerified(
					spec,
					`opencode@${manifest.opencode.version} (${arch})`,
					fetchImpl,
				)
				bytes += dl.bytes.length
				integrity = dl.integrity
				const tgz = `${staging}/archive.tgz`
				const unpacked = `${staging}/unpacked`
				await Bun.write(tgz, dl.bytes)
				await Bun.$`mkdir -p ${unpacked} && tar -xzf ${tgz} -C ${unpacked}`.quiet()
				await Bun.$`install -m 755 ${unpacked}/package/bin/opencode ${staging}/bin/opencode && rm -rf ${tgz} ${unpacked}`.quiet()
				bytes += await installOpenCodePlugin(
					`${staging}/plugin`,
					manifest.opencode.plugin,
					fetchImpl,
				)
			} else if (provider === "agy") {
				const spec = manifest.agy[arch]
				const dl = await downloadVerified(
					spec,
					`agy@${manifest.agy.version} (${arch})`,
					fetchImpl,
				)
				bytes += dl.bytes.length
				integrity = dl.integrity
				const tgz = `${staging}/archive.tgz`
				const unpacked = `${staging}/unpacked`
				await Bun.write(tgz, dl.bytes)
				await Bun.$`mkdir -p ${unpacked} && tar -xzf ${tgz} -C ${unpacked}`.quiet()
				await Bun.$`install -m 755 ${unpacked}/antigravity ${staging}/bin/agy && rm -rf ${tgz} ${unpacked}`.quiet()
			}

			if (!(await Bun.file(`${staging}/bin/${provider}`).exists()))
				throw new Error(
					`Installed ${provider} archive did not produce bin/${provider}`,
				)

			const marker: ReadyMarker = {
				provider,
				arch,
				version: desiredVersion,
				integrity,
				installedAt: new Date().toISOString(),
			}
			await Bun.write(
				`${staging}/.laddu-ready.json`,
				`${JSON.stringify(marker, null, "\t")}\n`,
			)
			// Readable and executable by uid 1000 (`laddu`) inside every container.
			await Bun.$`chmod -R a+rX ${staging}`.quiet()

			const prevActive = await readSymlinkTarget(`${archDir}/active`)
			await Bun.$`rm -rf ${targetDir} && /usr/bin/env mv -T ${staging} ${targetDir}`.quiet()
			if (prevActive && prevActive !== desiredVersion)
				await swapSymlink(`${archDir}/previous`, prevActive)
			await swapSymlink(`${archDir}/active`, desiredVersion)
			console.log(
				`[providers] installed ${provider} ${desiredVersion} (${arch}, ${(bytes / 1024 / 1024).toFixed(1)} MB in ${Date.now() - started} ms)`,
			)
			return remember(desiredVersion, targetDir, false, bytes)
		} catch (error) {
			await Bun.$`rm -rf ${staging}`.quiet().nothrow()
			throw error
		}
	})
}

/** Installs multiple providers in parallel. */
export async function ensureProviders(
	providers: Iterable<AgentId>,
	options: ProviderOptions = {},
): Promise<InstalledProvider[]> {
	const unique = [...new Set(providers)]
	return Promise.all(
		unique.map(provider => ensureProvider(provider, options)),
	)
}

/**
 * Ensures `agent` is ready in the host cache when provider management is active (after
 * `prepareDocker()`). No-op in unit tests that stub `docker` without calling `prepareDocker()`.
 */
export async function ensureAgentReady(
	agent: AgentId,
): Promise<InstalledProvider | null> {
	if (!activeConfig) return null
	return ensureProvider(agent)
}
