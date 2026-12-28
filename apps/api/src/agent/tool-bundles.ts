/**
 * On-demand specialist tool bundles (charts, data, documents, PDF, media, local audio transcription,
 * web helpers) managed on the host and mounted read-only into every user container at `/opt/laddu/tools`.
 *
 * Bundles are built inside a short-lived throwaway container from the bot's own `laddu-runtime`
 * image (so glibc, Python and architecture always match the user's container) with no access to any
 * user volume or secrets. User containers never receive root or `apt`, and concurrent first uses
 * share a single verified installation.
 */
import type { RuntimeArch } from "./runtime-image"
import { withFileLock } from "./providers"
import toolManifestData from "./tool-manifest.json"

export const CONTAINER_TOOLS_CACHE_DIR = "/opt/laddu/tools"

export type ToolBundleId =
	"charts" | "data" | "documents" | "pdf" | "media" | "audio" | "web"

export const ALL_TOOL_BUNDLES: readonly ToolBundleId[] = [
	"charts",
	"data",
	"documents",
	"pdf",
	"media",
	"audio",
	"web",
]

export type ToolBundleSpec = {
	version: string
	description: string
	kind: "python" | "apt" | "hybrid" | "audio"
	pip?: string[]
	apt?: string[]
	stripLibs?: string[]
	commands?: string[]
	whisper?: { model: string; revision: string }
	verify?: string
}

export const TOOL_MANIFEST: Record<ToolBundleId, ToolBundleSpec> =
	toolManifestData as Record<ToolBundleId, ToolBundleSpec>

/** CLI shims installed in `/opt/laddu/runtime/bin` that trigger their bundle on first use. */
export const COMMAND_BUNDLES: Record<string, ToolBundleId> = {
	pandoc: "documents",
	pdftotext: "pdf",
	pdftoppm: "pdf",
	pdfinfo: "pdf",
	qpdf: "pdf",
	gs: "pdf",
	ffmpeg: "media",
	ffprobe: "media",
	magick: "media",
	convert: "media",
}

export const isToolBundle = (value: string): value is ToolBundleId =>
	Object.hasOwn(TOOL_MANIFEST, value)

export type InstalledBundle = {
	bundle: ToolBundleId
	arch: RuntimeArch
	version: string
	hostDir: string
	containerDir: string
	cached: boolean
	ms: number
}

export type ToolBundleOptions = {
	cacheDir?: string
	arch?: RuntimeArch
	image?: string
	offline?: boolean
	/** Custom installer hook for unit tests without Docker/network. */
	builder?: (ctx: {
		bundle: ToolBundleId
		spec: ToolBundleSpec
		arch: RuntimeArch
		stagingDir: string
		containerDir: string
	}) => Promise<void>
}

type ActiveToolConfig = {
	cacheDir: string
	arch: RuntimeArch
	image: string
	offline: boolean
}

let activeToolConfig: ActiveToolConfig | null = null
const inflight = new Map<string, Promise<InstalledBundle>>()

export const toolCacheDir = (cacheDir: string) => `${cacheDir}/tools`

export function configureToolBundles(config: ActiveToolConfig): void {
	activeToolConfig = config
}

export function resetToolBundles(): void {
	activeToolConfig = null
}

export const isToolBundlesConfigured = (): boolean => activeToolConfig !== null

async function readReady(dir: string): Promise<{ version: string } | null> {
	const file = Bun.file(`${dir}/.laddu-ready.json`)
	if (!(await file.exists())) return null
	try {
		const data = (await file.json()) as { version?: string }
		return data?.version ? { version: data.version } : null
	} catch {
		return null
	}
}

async function swapSymlink(linkPath: string, target: string): Promise<void> {
	const tmp = `${linkPath}.${crypto.randomUUID().slice(0, 8)}.tmp`
	await Bun.$`ln -sfn ${target} ${tmp} && /usr/bin/env mv -Tf ${tmp} ${linkPath}`.quiet()
}

async function hostUidGid(): Promise<{ uid: string; gid: string }> {
	const [uid, gid] = await Promise.all([
		Bun.$`id -u`.quiet().text(),
		Bun.$`id -g`.quiet().text(),
	])
	return { uid: uid.trim(), gid: gid.trim() }
}

/** Lists every specialist bundle and whether it is cached for the active arch. */
export async function listToolBundles(
	options: { cacheDir?: string; arch?: RuntimeArch } = {},
): Promise<
	{
		id: ToolBundleId
		version: string
		description: string
		installed: boolean
		containerDir: string
		commands: string[]
	}[]
> {
	const cacheDir = options.cacheDir ?? activeToolConfig?.cacheDir
	const arch = options.arch ?? activeToolConfig?.arch ?? "amd64"
	return Promise.all(
		ALL_TOOL_BUNDLES.map(async id => {
			const spec = TOOL_MANIFEST[id]
			const dir = cacheDir
				? `${toolCacheDir(cacheDir)}/${id}/${arch}/${spec.version}`
				: ""
			const installed = dir
				? (await readReady(dir))?.version === spec.version
				: false
			return {
				id,
				version: spec.version,
				description: spec.description,
				installed,
				containerDir: `${CONTAINER_TOOLS_CACHE_DIR}/${id}/${arch}/${spec.version}`,
				commands:
					spec.commands ?? (id === "audio" ? ["transcribe"] : []),
			}
		}),
	)
}

/** Shell script run inside a throwaway `laddu-runtime` container to install apt packages into a sysroot. */
function aptInstallScript(
	spec: ToolBundleSpec,
	containerDir: string,
	uid: string,
	gid: string,
): string {
	const aptPkgs = (spec.apt ?? []).join(" ")
	const stripLines = (spec.stripLibs ?? [])
		.map(
			glob =>
				`find "${containerDir}/sysroot" -name '${glob}' -delete 2>/dev/null || true`,
		)
		.join("\n")
	const cmds = (spec.commands ?? []).join(" ")
	return `set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq --download-only --no-install-recommends ${aptPkgs} >/dev/null
mkdir -p "${containerDir}/sysroot" "${containerDir}/bin"
for deb in /var/cache/apt/archives/*.deb; do
  [ -f "$deb" ] && dpkg-deb -x "$deb" "${containerDir}/sysroot"
done
${stripLines}
rm -rf "${containerDir}/sysroot/usr/share/doc" "${containerDir}/sysroot/usr/share/man" "${containerDir}/sysroot/usr/share/locale"

# Discover every directory containing shared libraries inside the extracted sysroot.
LIB_DIRS=""
for libroot in "${containerDir}/sysroot/usr/lib" "${containerDir}/sysroot/lib"; do
  [ -d "$libroot" ] || continue
  found="$(find "$libroot" \\( -type f -o -type l \\) -name '*.so*' 2>/dev/null | grep -v '/modules-' | xargs -r -n1 dirname | sort -u | paste -sd: - || true)"
  if [ -n "$found" ]; then
    LIB_DIRS="\${LIB_DIRS:+\${LIB_DIRS}:}$found"
  fi
done

GS_LIB_DIRS=""
if [ -d "${containerDir}/sysroot/usr/share/ghostscript" ]; then
  GS_VER="$(ls "${containerDir}/sysroot/usr/share/ghostscript" | head -n1 || true)"
  if [ -n "$GS_VER" ]; then
    GS_LIB_DIRS="${containerDir}/sysroot/usr/share/ghostscript/$GS_VER/Resource/Init:${containerDir}/sysroot/usr/share/ghostscript/$GS_VER/lib:${containerDir}/sysroot/usr/share/ghostscript/$GS_VER/Resource/Font:${containerDir}/sysroot/usr/share/fonts:/usr/share/fonts"
  fi
fi

MAGICK_CFG="$(find "${containerDir}/sysroot/etc" "${containerDir}/sysroot/usr/share" -maxdepth 2 -name 'ImageMagick-*' -type d 2>/dev/null | paste -sd: - || true)"
MAGICK_CODERS="$(find "${containerDir}/sysroot/usr/lib" -path '*ImageMagick*/modules-*/coders' -type d 2>/dev/null | head -n1 || true)"
MAGICK_FILTERS="$(find "${containerDir}/sysroot/usr/lib" -path '*ImageMagick*/modules-*/filters' -type d 2>/dev/null | head -n1 || true)"
POPPLER_DATA="$(find "${containerDir}/sysroot/usr/share" -maxdepth 2 -name 'poppler' -type d 2>/dev/null | head -n1 || true)"
PANDOC_DATA=""
[ -d "${containerDir}/sysroot/usr/share/pandoc" ] && PANDOC_DATA="${containerDir}/sysroot/usr/share/pandoc"

for cmd in ${cmds}; do
  real=""
  for candidate in "${containerDir}/sysroot/usr/bin/$cmd" "${containerDir}/sysroot/bin/$cmd" "${containerDir}/sysroot/usr/bin/$cmd"-im*; do
    if [ -x "$candidate" ]; then real="$candidate"; break; fi
  done
  if [ -z "$real" ]; then
    echo "missing command $cmd in extracted sysroot" >&2
    exit 1
  fi
  printf '#!/bin/sh\n' > "${containerDir}/bin/$cmd"
  if [ -n "$LIB_DIRS" ]; then
    printf 'export LD_LIBRARY_PATH="%s\${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"\n' "$LIB_DIRS" >> "${containerDir}/bin/$cmd"
  fi
  printf 'export PATH="%s:%s:%s:$PATH"\n' "${containerDir}/bin" "${containerDir}/sysroot/usr/bin" "${containerDir}/sysroot/bin" >> "${containerDir}/bin/$cmd"
  if [ -n "$GS_LIB_DIRS" ]; then printf 'export GS_LIB="%s"\n' "$GS_LIB_DIRS" >> "${containerDir}/bin/$cmd"; fi
  if [ -n "$MAGICK_CFG" ]; then printf 'export MAGICK_CONFIGURE_PATH="%s"\n' "$MAGICK_CFG" >> "${containerDir}/bin/$cmd"; fi
  if [ -n "$MAGICK_CODERS" ]; then printf 'export MAGICK_CODER_MODULE_PATH="%s"\n' "$MAGICK_CODERS" >> "${containerDir}/bin/$cmd"; fi
  if [ -n "$MAGICK_FILTERS" ]; then printf 'export MAGICK_FILTER_MODULE_PATH="%s"\n' "$MAGICK_FILTERS" >> "${containerDir}/bin/$cmd"; fi
  if [ -n "$POPPLER_DATA" ]; then printf 'export POPPLER_DATADIR="%s"\n' "$POPPLER_DATA" >> "${containerDir}/bin/$cmd"; fi
  if [ -n "$PANDOC_DATA" ]; then printf 'export pandoc_datadir="%s"\n' "$PANDOC_DATA" >> "${containerDir}/bin/$cmd"; fi
  printf 'exec "%s" "$@"\n' "$real" >> "${containerDir}/bin/$cmd"
  chmod 755 "${containerDir}/bin/$cmd"
done
chown -R ${uid}:${gid} "${containerDir}"
chmod -R a+rX "${containerDir}"
`
}

/** Shell script run inside a throwaway unprivileged container to build a pinned Python venv bundle. */
function pythonInstallScript(
	spec: ToolBundleSpec,
	containerDir: string,
): string {
	const pipPkgs = (spec.pip ?? []).join(" ")
	const whisperStep = spec.whisper
		? `
"${containerDir}/venv/bin/python" -c 'from faster_whisper.utils import download_model; download_model("${spec.whisper.model}", output_dir="${containerDir}/model", revision="${spec.whisper.revision}")'
`
		: ""
	const trimStep = spec.whisper
		? `rm -rf "${containerDir}/venv/lib/python3"*/site-packages/hf_xet*`
		: ""
	const verifyStep = spec.verify
		? `"${containerDir}/venv/bin/python" -c ${JSON.stringify(spec.verify)}`
		: ""
	return `set -euo pipefail
export HOME=/tmp
export MPLBACKEND=Agg
python3 -m venv "${containerDir}/venv"
"${containerDir}/venv/bin/pip" install --no-cache-dir ${pipPkgs} >/dev/null
"${containerDir}/venv/bin/pip" check >/dev/null
${whisperStep}
${trimStep}
${verifyStep}
rm -rf "${containerDir}/venv/lib/python3"*/site-packages/pip
chmod -R a+rX "${containerDir}"
`
}

async function buildBundleInDocker(ctx: {
	bundle: ToolBundleId
	spec: ToolBundleSpec
	arch: RuntimeArch
	image: string
	stagingDir: string
	containerDir: string
}): Promise<void> {
	const { bundle, spec, arch, image, stagingDir, containerDir } = ctx
	const { uid, gid } = await hostUidGid()

	const runContainer = async (args: string[], label: string) => {
		const proc = Bun.spawn(["docker", "run", ...args], {
			env: { ...Bun.env },
			stdout: "pipe",
			stderr: "pipe",
		})
		const [code, stdout, stderr] = await Promise.all([
			proc.exited,
			new Response(proc.stdout).text(),
			new Response(proc.stderr).text(),
		])
		if (code !== 0) {
			const detail = [stderr.trim(), stdout.trim()]
				.filter(Boolean)
				.join("\n")
				.slice(-800)
			throw new Error(`${label} failed (exit ${code}): ${detail}`)
		}
	}

	if (spec.apt?.length) {
		await runContainer(
			[
				"--rm",
				"--init",
				"--user",
				"root",
				"--memory",
				"2g",
				"--volume",
				`${stagingDir}:${containerDir}`,
				image,
				"bash",
				"-c",
				aptInstallScript(spec, containerDir, uid, gid),
			],
			`Installing ${bundle} system tools`,
		)
	}

	if (spec.pip?.length) {
		await runContainer(
			[
				"--rm",
				"--init",
				"--user",
				`${uid}:${gid}`,
				"--cap-drop",
				"ALL",
				"--security-opt",
				"no-new-privileges",
				"--memory",
				"2g",
				"-e",
				`LADDU_BUILD_ARCH=${arch}`,
				"--volume",
				`${stagingDir}:${containerDir}`,
				image,
				"bash",
				"-c",
				pythonInstallScript(spec, containerDir),
			],
			`Installing ${bundle} Python packages`,
		)
	}

	// Verify extracted native commands work as an unprivileged user without network.
	if (spec.commands?.length) {
		const checks = spec.commands
			.map(cmd => {
				if (cmd === "gs")
					return `"${containerDir}/bin/gs" --version >/dev/null`
				if (cmd === "ffmpeg" || cmd === "ffprobe")
					return `"${containerDir}/bin/${cmd}" -version >/dev/null`
				if (
					cmd === "pdftotext" ||
					cmd === "pdftoppm" ||
					cmd === "pdfinfo"
				)
					return `"${containerDir}/bin/${cmd}" -v >/dev/null 2>&1`
				return `"${containerDir}/bin/${cmd}" --version >/dev/null`
			})
			.join(" && ")
		await runContainer(
			[
				"--rm",
				"--init",
				"--network",
				"none",
				"--cap-drop",
				"ALL",
				"--security-opt",
				"no-new-privileges",
				"--memory",
				"600m",
				"--volume",
				`${stagingDir}:${containerDir}:ro`,
				image,
				"bash",
				"-euo",
				"pipefail",
				"-c",
				checks,
			],
			`Verifying ${bundle} commands`,
		)
	}
}

/**
 * Ensures a specialist tool bundle is installed and verified in the shared read-only cache.
 * Safe under concurrent first use and interrupted installs.
 */
export function ensureToolBundle(
	bundle: ToolBundleId,
	options: ToolBundleOptions = {},
): Promise<InstalledBundle> {
	const cacheDir = options.cacheDir ?? activeToolConfig?.cacheDir
	const arch = options.arch ?? activeToolConfig?.arch
	const image = options.image ?? activeToolConfig?.image
	const offline = options.offline ?? activeToolConfig?.offline ?? false
	if (!cacheDir || !arch)
		throw new Error(
			"Tool bundle cache is not configured; call prepareDocker() or pass cacheDir and arch.",
		)
	const spec = TOOL_MANIFEST[bundle]
	const key = `${cacheDir}:${bundle}:${arch}:${spec.version}:${offline ? "off" : "on"}`
	const existing = inflight.get(key)
	if (existing) return existing

	const task = installOrReuseBundle(bundle, {
		cacheDir,
		arch,
		image,
		offline,
		builder: options.builder,
	})
	inflight.set(key, task)
	task.finally(() => inflight.delete(key)).catch(() => {})
	return task
}

async function installOrReuseBundle(
	bundle: ToolBundleId,
	opts: {
		cacheDir: string
		arch: RuntimeArch
		image?: string
		offline: boolean
		builder?: ToolBundleOptions["builder"]
	},
): Promise<InstalledBundle> {
	const started = Date.now()
	const { cacheDir, arch, offline } = opts
	const spec = TOOL_MANIFEST[bundle]
	const root = toolCacheDir(cacheDir)
	const archDir = `${root}/${bundle}/${arch}`
	const targetDir = `${archDir}/${spec.version}`
	const containerDir = `${CONTAINER_TOOLS_CACHE_DIR}/${bundle}/${arch}/${spec.version}`

	const checkCached = async (): Promise<InstalledBundle | null> => {
		const marker = await readReady(targetDir)
		if (marker?.version !== spec.version) return null
		await swapSymlink(`${archDir}/active`, spec.version)
		return {
			bundle,
			arch,
			version: spec.version,
			hostDir: targetDir,
			containerDir,
			cached: true,
			ms: Date.now() - started,
		}
	}

	const fastHit = await checkCached()
	if (fastHit) return fastHit

	if (offline)
		throw new Error(
			`Tool bundle "${bundle}" (${arch} v${spec.version}) is not preinstalled and offline mode is enabled. Preinstall it before running offline.`,
		)
	if (!opts.builder && !opts.image)
		throw new Error(
			`Runtime image is required to build tool bundle "${bundle}".`,
		)

	const lockDir = `${root}/.locks/${bundle}-${arch}-${spec.version}.lock`
	return withFileLock(lockDir, async () => {
		const hit = await checkCached()
		if (hit) return hit

		const stagingDir = `${root}/.staging/${bundle}-${arch}-${spec.version}-${crypto.randomUUID().slice(0, 8)}`
		await Bun.$`mkdir -p ${stagingDir} ${archDir}`.quiet()
		try {
			if (opts.builder) {
				await opts.builder({
					bundle,
					spec,
					arch,
					stagingDir,
					containerDir,
				})
			} else {
				await buildBundleInDocker({
					bundle,
					spec,
					arch,
					image: opts.image!,
					stagingDir,
					containerDir,
				})
			}
			await Bun.write(
				`${stagingDir}/.laddu-ready.json`,
				`${JSON.stringify(
					{
						bundle,
						arch,
						version: spec.version,
						installedAt: new Date().toISOString(),
					},
					null,
					"\t",
				)}\n`,
			)
			await Bun.$`chmod -R a+rX ${stagingDir}`.quiet()
			await Bun.$`rm -rf ${targetDir} && /usr/bin/env mv -T ${stagingDir} ${targetDir}`.quiet()
			await swapSymlink(`${archDir}/active`, spec.version)
			console.log(
				`[tools] installed ${bundle} v${spec.version} (${arch}) in ${Date.now() - started} ms`,
			)
			return {
				bundle,
				arch,
				version: spec.version,
				hostDir: targetDir,
				containerDir,
				cached: false,
				ms: Date.now() - started,
			}
		} catch (error) {
			await Bun.$`rm -rf ${stagingDir}`.quiet().nothrow()
			throw error
		}
	})
}

/** Installs multiple tool bundles in parallel. */
export async function ensureToolBundles(
	bundles: Iterable<ToolBundleId>,
	options: ToolBundleOptions = {},
): Promise<InstalledBundle[]> {
	const unique = [...new Set(bundles)]
	return Promise.all(unique.map(bundle => ensureToolBundle(bundle, options)))
}
