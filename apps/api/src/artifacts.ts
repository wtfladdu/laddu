/**
 * Pages people's agents publish (`laddu-artifact`): an HTML file, or a folder with one, at a link
 * anyone can open and nobody can guess, until it expires or its owner removes it.
 *
 * The files live in a store: this machine (`.data/artifacts/`), or an S3-compatible bucket. The
 * gateway serves both (web/artifact-pages.ts), so the bucket can stay private; with a public address
 * for the bucket (ARTIFACTS_S3_PUBLIC_URL) links go straight there instead. Whose each page is and
 * when it ends is in `.data/artifacts.json`.
 */
import { type ArtifactSettings, paths } from "./config"
import { readJson, writeJsonPrivate } from "./files"
import { withPolicy } from "./web/artifact-policy"

type Person = { teamId: string; userId: string }
type StoreName = "local" | "s3"
export type ArtifactFile = { path: string; bytes: Uint8Array<ArrayBuffer> }

export type Artifact = Person & {
	id: string
	title: string
	/** The conversation it was published from. */
	channel: string
	store: StoreName
	/** Where its files are in the store; changes with each update, unless links go straight there. */
	root: string
	files: string[]
	size: number
	createdAt: number
	updatedAt: number
	/** How long it stays up after it was last published; null: until it's removed. */
	days: number | null
	expiresAt: number | null
}
type Index = {
	artifacts: Record<string, Artifact>
	/** Files whose link is already dead, still to be deleted. */
	trash: { store: StoreName; root: string; files: string[] }[]
}

export const MAX_FILES = 200
export const MAX_BYTES = 20 * 1024 * 1024
export const MAX_EACH = 200
export const MAX_EACH_BYTES = 500 * 1024 * 1024
export const MAX_DAYS = 3650
const DAY = 24 * 3600_000
const INDEX = "index.html"

/** Something the person or their agent can fix. */
export class ArtifactError extends Error {
	constructor(
		message: string,
		readonly status = 400,
	) {
		super(message)
	}
}

// ---- stores --------------------------------------------------------------------------------

type Store = {
	write: (root: string, file: ArtifactFile) => Promise<unknown>
	/** Null when it isn't there. */
	read: (root: string, path: string) => Promise<Blob | null>
	remove: (root: string, files: string[]) => Promise<unknown>
}

export const typeOf = (path: string) => Bun.file(path).type

const local: Store = {
	write: (root, { path, bytes }) =>
		Bun.write(`${paths.dataDir}/artifacts/${root}/${path}`, bytes, {
			createPath: true,
		}),
	async read(root, path) {
		const file = Bun.file(`${paths.dataDir}/artifacts/${root}/${path}`)
		return (await file.exists()) ? file : null
	},
	// Only ever a whole page's folder: every update here gets a new one.
	remove: root =>
		Bun.$`rm -rf ${`${paths.dataDir}/artifacts/${root}`}`.quiet(),
}

function bucket(settings: NonNullable<ArtifactSettings["s3"]>): Store {
	const { publicUrl: _, ...options } = settings
	const client = new Bun.S3Client(options)
	const key = (root: string, path: string) => `a/${root}/${path}`
	return {
		write: (root, { path, bytes }) =>
			client.write(key(root, path), bytes, { type: typeOf(path) }),
		async read(root, path) {
			try {
				return new Blob([await client.file(key(root, path)).bytes()])
			} catch (error) {
				if ((error as { code?: string }).code === "NoSuchKey")
					return null
				throw error
			}
		},
		remove: (root, files) =>
			Promise.all(files.map(path => client.delete(key(root, path)))),
	}
}

function storeOf(settings: ArtifactSettings, name: StoreName): Store {
	if (name === "local") return local
	if (!settings.s3)
		throw new ArtifactError(
			"That page is in a bucket this bot isn’t connected to any more.",
			409,
		)
	return bucket(settings.s3)
}

// ---- index ---------------------------------------------------------------------------------

const file = () => `${paths.dataDir}/artifacts.json`
let loaded: { from: string; index: Promise<Index> } | null = null
function load(): Promise<Index> {
	if (loaded?.from !== file())
		loaded = {
			from: file(),
			index: readJson<Index>(file()).then(
				saved => saved ?? { artifacts: {}, trash: [] },
			),
		}
	return loaded.index
}

/** For tests: read the file again, like a restarted bot would. */
export function forgetLoadedArtifacts() {
	loaded = null
}

let writing: Promise<unknown> = Promise.resolve()
/** One write at a time, each with everything known when it starts. */
function save(): Promise<void> {
	const next = writing
		.catch(() => {})
		.then(async () => writeJsonPrivate(file(), await load()))
	writing = next
	return next
}

const turns = new Map<string, Promise<unknown>>()
/** Changes to one page wait for each other. */
function inTurn<T>(id: string, change: () => Promise<T>): Promise<T> {
	const next = (turns.get(id) ?? Promise.resolve())
		.catch(() => {})
		.then(change)
	turns.set(id, next)
	const done = () => {
		if (turns.get(id) === next) turns.delete(id)
	}
	next.then(done, done)
	return next
}

const over = (artifact: Artifact) =>
	artifact.expiresAt !== null && artifact.expiresAt <= Date.now()

async function owned(person: Person, id: string): Promise<Artifact> {
	const found = (await load()).artifacts[id]
	if (
		!found ||
		over(found) ||
		found.teamId !== person.teamId ||
		found.userId !== person.userId
	)
		throw new ArtifactError(
			"They have no published page with that ID.",
			404,
		)
	return found
}

/** Theirs that are still up, newest first. */
export async function listArtifacts(person: Person): Promise<Artifact[]> {
	return Object.values((await load()).artifacts)
		.filter(
			artifact =>
				artifact.teamId === person.teamId &&
				artifact.userId === person.userId &&
				!over(artifact),
		)
		.sort((a, b) => b.updatedAt - a.updatedAt)
}

/** Whether links go to the bucket's own address rather than through the gateway. */
const direct = (settings: ArtifactSettings, store: StoreName) =>
	store === "s3" && !!settings.s3?.publicUrl

export const artifactUrl = (settings: ArtifactSettings, artifact: Artifact) =>
	direct(settings, artifact.store)
		? `${settings.s3!.publicUrl}/a/${artifact.root}/${INDEX}`
		: `${settings.publicUrl}/a/${artifact.id}/`

// ---- publishing ----------------------------------------------------------------------------

const ID_LENGTH = 26
/** 130 random bits, in letters and digits only: Slack's formatting can't break the link. */
const newId = () =>
	Array.from(
		crypto.getRandomValues(new Uint8Array(ID_LENGTH)),
		byte => "abcdefghijklmnopqrstuvwxyz234567"[byte & 31],
	).join("")

/** Files are served by exact name, so this only has to keep them inside their own folder. */
const goodPath = (path: string) =>
	path.length <= 200 &&
	path
		.split("/")
		.every(part => /^[^.\\\0-\x1f\x7f][^\\\0-\x1f\x7f]*$/.test(part))

function check(files: ArtifactFile[]) {
	if (!files.length) throw new ArtifactError("Give an HTML file to publish.")
	if (files.length > MAX_FILES)
		throw new ArtifactError(`Publish up to ${MAX_FILES} files at a time.`)
	const names = new Set(files.map(({ path }) => path))
	for (const { path } of files) {
		if (!goodPath(path))
			throw new ArtifactError(
				`Can’t publish a file called ${JSON.stringify(path.slice(0, 200))}: use plain relative paths, with no hidden files.`,
			)
		const parts = path.split("/")
		if (
			parts.some(
				(_, end) => end && names.has(parts.slice(0, end).join("/")),
			)
		)
			throw new ArtifactError(
				`${path} is inside something that’s a file.`,
			)
	}
	if (names.size !== files.length)
		throw new ArtifactError("Two of the files have the same name.")
}

/**
 * With an index.html, which every link opens: the only page at the top becomes it too. Always the
 * same name, as a bucket's links end in it and an update has to keep them.
 */
function withIndex(files: ArtifactFile[]): ArtifactFile[] {
	const top = files.filter(({ path }) => /^[^/]+\.html?$/i.test(path))
	if (top.some(({ path }) => path === INDEX)) return files
	if (top.length === 1)
		return [...files, { path: INDEX, bytes: top[0]!.bytes }]
	throw new ArtifactError(
		top.length
			? "Which page opens first? Call it index.html."
			: "There’s no HTML page at the top of that. Publish an .html file, or a folder with an index.html.",
	)
}

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim().slice(0, 100)

/** The page's own <title>; the first, as drawings in it can have theirs. */
async function titleOf(page: Uint8Array<ArrayBuffer>): Promise<string> {
	let title = ""
	let seen = 0
	await new HTMLRewriter()
		.on("title", {
			element: () => void seen++,
			text(chunk) {
				if (seen === 1) title += chunk.text
			},
		})
		.transform(new Response(page))
		.arrayBuffer()
	const named = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'" }
	return oneLine(
		title.replace(
			/&(amp|lt|gt|quot|#39);/g,
			(_, name: keyof typeof named) => named[name],
		),
	)
}

export type Publishing = {
	files: ArtifactFile[]
	title?: string
	channel: string
	/** Null: until it's removed. Not given: as before, or this bot's default. */
	days?: number | null
	/** Replaces this page of theirs, at the same link. */
	update?: string
}

export async function publishArtifact(
	settings: ArtifactSettings,
	person: Person,
	input: Publishing,
): Promise<Artifact> {
	check(input.files)
	const files = withIndex(input.files)
	const { update } = input
	const size = files.reduce((sum, { bytes }) => sum + bytes.length, 0)
	if (size > MAX_BYTES)
		throw new ArtifactError(
			`That’s over ${MAX_BYTES / 1024 / 1024} MB. Make its pictures or data smaller.`,
			413,
		)
	if (
		input.days != null &&
		(!Number.isInteger(input.days) ||
			input.days < 1 ||
			input.days > MAX_DAYS)
	)
		throw new ArtifactError(
			`Keep it up for 1 to ${MAX_DAYS} days, or never.`,
		)

	const id = update ?? newId()
	return inTurn(id, async () => {
		const index = await load()
		const before = update ? await owned(person, update) : undefined
		const others = (await listArtifacts(person)).filter(
			other => other.id !== id,
		)
		if (others.length >= MAX_EACH)
			throw new ArtifactError(
				`They have ${MAX_EACH} published pages, the most one person can. Remove some first.`,
				409,
			)
		if (
			others.reduce((sum, other) => sum + other.size, size) >
			MAX_EACH_BYTES
		)
			throw new ArtifactError(
				"Their published pages are out of room. Remove some first.",
				409,
			)

		const store: StoreName = settings.s3 ? "s3" : "local"
		const linked = direct(settings, store)
		// Its own folder each time, so nobody sees half an update; straight from a bucket, the
		// address is the folder, so it has to stay.
		const root = linked ? id : `${id}-${newId().slice(0, 8)}`
		const paths = files.map(({ path }) => path)
		const kept = before?.store === store && before.root === root
		// Files this brings back mustn't be deleted by an earlier update's cleanup.
		for (const each of index.trash)
			if (each.root === root)
				each.files = each.files.filter(path => !paths.includes(path))
		const to = storeOf(settings, store)
		// All of them, even past a failure, so what's cleaned up is everything that was written.
		const writes = await Promise.allSettled(
			files.map(({ path, bytes }) =>
				to.write(root, {
					path,
					// The bucket can't send our headers, so its pages carry what they can of them.
					bytes:
						linked && /\.html?$/i.test(path)
							? withPolicy(bytes)
							: bytes,
				}),
			),
		)
		const failure = writes.find(({ status }) => status === "rejected")
		if (failure) {
			const { reason } = failure as PromiseRejectedResult
			console.warn(
				"[artifacts] couldn't store a page:",
				reason instanceof Error ? reason.message : reason,
			)
			index.trash.push({
				store,
				root,
				files: kept
					? paths.filter(path => !before.files.includes(path))
					: paths,
			})
			await save()
			throw new ArtifactError(
				"Couldn’t store the page. Try again in a moment.",
				502,
			)
		}

		const now = Date.now()
		const days =
			input.days !== undefined
				? input.days
				: before
					? before.days
					: settings.days || null
		const artifact: Artifact = {
			id,
			teamId: person.teamId,
			userId: person.userId,
			title:
				oneLine(input.title ?? "") ||
				(await titleOf(
					files.find(({ path }) => path === INDEX)!.bytes,
				)) ||
				before?.title ||
				"Untitled page",
			channel: before?.channel ?? input.channel,
			store,
			root,
			files: paths,
			size,
			createdAt: before?.createdAt ?? now,
			updatedAt: now,
			days,
			expiresAt: days === null ? null : now + days * DAY,
		}
		index.artifacts[id] = artifact
		if (before)
			index.trash.push({
				store: before.store,
				root: before.root,
				files: kept
					? before.files.filter(path => !paths.includes(path))
					: before.files,
			})
		await save()
		return artifact
	}).finally(() => void emptyTrash(settings))
}

/** Ends its link, then deletes its files. */
async function end(settings: ArtifactSettings, artifact: Artifact) {
	const { id, store, root, files } = artifact
	const index = await load()
	// The link is the file itself: it's only gone once that is.
	if (direct(settings, store))
		await storeOf(settings, store).remove(root, files)
	else index.trash.push({ store, root, files })
	delete index.artifacts[id]
	await save()
}

export const removeArtifact = (
	settings: ArtifactSettings,
	person: Person,
	id: string,
): Promise<Artifact> =>
	inTurn(id, async () => {
		const artifact = await owned(person, id)
		await end(settings, artifact)
		return artifact
	}).finally(() => void emptyTrash(settings))

/**
 * Deletes what's left of removed and replaced pages; what can't be deleted now is tried again later.
 * Takes each page's turn, so never wait for it during one.
 */
async function emptyTrash(settings: ArtifactSettings) {
	const index = await load()
	for (const each of [...index.trash])
		await inTurn(each.root.slice(0, ID_LENGTH), async () => {
			if (!index.trash.includes(each)) return
			if (each.files.length)
				await storeOf(settings, each.store).remove(
					each.root,
					each.files,
				)
			index.trash = index.trash.filter(other => other !== each)
			await save()
		}).catch(error =>
			console.warn(
				"[artifacts] couldn't delete old files yet:",
				error instanceof Error ? error.message : error,
			),
		)
}

/** Removes the pages whose time is up. */
export async function sweepArtifacts(settings: ArtifactSettings) {
	for (const { id } of Object.values((await load()).artifacts).filter(over))
		await inTurn(id, async () => {
			const artifact = (await load()).artifacts[id]
			if (artifact && over(artifact)) await end(settings, artifact)
		}).catch(error =>
			console.warn(
				`[artifacts] couldn't remove an expired page yet:`,
				error instanceof Error ? error.message : error,
			),
		)
	await emptyTrash(settings)
}

export function startArtifactSweep(settings: ArtifactSettings) {
	const sweep = () =>
		void sweepArtifacts(settings).catch(error =>
			console.warn("[artifacts] sweep failed", error),
		)
	sweep()
	setInterval(sweep, 3600_000)
}

/** One of a published page's files, for the gateway; null when there's no such page (any more). */
export async function openArtifact(
	settings: ArtifactSettings,
	id: string,
	path: string,
): Promise<{ body: Blob; type: string } | null> {
	const artifact = (await load()).artifacts[id]
	if (!artifact || over(artifact)) return null
	const name = path === "" || path.endsWith("/") ? path + INDEX : path
	if (!artifact.files.includes(name)) return null
	const body = await storeOf(settings, artifact.store).read(
		artifact.root,
		name,
	)
	return body && { body, type: typeOf(name) }
}
