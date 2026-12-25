/**
 * A patch from one release of Bark.app to the next, which an update downloads instead of the whole app
 * (`macos/Updater.ts`): the release made it (`makePatch`), and `applyPatch` builds the new app from it and
 * the installed one.
 *
 * The file is `MAGIC`, the length of its contents list (32 bits, little-endian), the list as JSON
 * (`Contents`), and the data the list's files need, one after the other. The list names everything in the new
 * app with its mode, and each file's SHA-256. A file with no data is the installed app's, as it is; one with
 * data is a zstd frame, compressed with the installed file as its dictionary when there is one
 * (`fromInstalled`).
 *
 * Nothing in a patch is trusted. The installed app is only read. The new one is built in a folder that must
 * not be there yet, only from names that stay in it, and is then compared with the list: every file's
 * contents, every mode and link, and nothing else. Whatever does not fit throws, and the update downloads the
 * whole app. That it is Bark's own is for the update to check, as with any download: its code signature.
 */
import { createHash } from "node:crypto"
import {
	chmodSync,
	closeSync,
	constants,
	copyFileSync,
	createReadStream,
	lstatSync,
	mkdirSync,
	openSync,
	readdirSync,
	readFileSync,
	readlinkSync,
	readSync,
	realpathSync,
	rmSync,
	statfsSync,
	symlinkSync,
	writeSync,
} from "node:fs"
import { spawnSync } from "node:child_process"
import { dirname, join, posix, sep } from "node:path"
import { Readable } from "node:stream"
import { constants as zlib, createZstdDecompress } from "node:zlib"
import { Schema } from "effect"

/** Says the file is a patch, and in which format: another format has another number. */
const MAGIC = Buffer.from("BARKPCH1")
/** Where the contents list starts: after `MAGIC` and the list's length. */
const LIST_AT = MAGIC.length + 4
/** Well over what Bark.app has (its list is some 60 kB for 290 files), and no more than is safe to read. */
const MAX_LIST = 4 * 1024 * 1024
const MAX_ENTRIES = 20_000
/** Chromium, the largest file, is 253 MB. A file is patched in up to three times its size of memory. */
const MAX_FILE = 400 * 1024 * 1024
const MAX_APP = 2 * 1024 * 1024 * 1024
/** How far back a frame may refer (2^30 bytes): over the largest file and its dictionary together. */
const WINDOW_LOG = 30
/** Disk space left free beside what a patch writes. */
const SPARE_DISK = 64 * 1024 * 1024

/** Why a patch was not applied or made. */
export class PatchInvalid extends Error {
	override readonly name = "PatchInvalid"
}

const Mode = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 0o777 }))
const FileSize = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: MAX_FILE }))

/** Everything in an app but its own folder, each folder before what is in it. Paths are from that folder. */
const Entry = Schema.Union([
	Schema.TaggedStruct("Directory", { path: Schema.String, mode: Mode }),
	Schema.TaggedStruct("Link", { path: Schema.String, target: Schema.String }),
	Schema.TaggedStruct("File", {
		path: Schema.String,
		mode: Mode,
		size: FileSize,
		sha256: Schema.String,
		/** Its frame's length in the patch. None is the installed app's file of the same path, unchanged. */
		data: Schema.optionalKey(Schema.Struct({ size: FileSize, fromInstalled: Schema.Boolean })),
	}),
])
type Entry = typeof Entry.Type

const Contents = Schema.Struct({
	/** The versions it goes from and to. */
	from: Schema.String,
	to: Schema.String,
	/** The app folder's own mode. */
	mode: Mode,
	entries: Schema.Array(Entry),
})
type Contents = typeof Contents.Type

const ContentsJson = Schema.fromJsonString(Contents)
const decodeContents = Schema.decodeUnknownSync(ContentsJson)
const encodeContents = Schema.encodeSync(ContentsJson)

const modeOf = (path: string) => lstatSync(path).mode & 0o7777

/** The file's SHA-256, read a piece at a time: Chromium need not be in memory for it. */
const sha256Of = (path: string) => {
	const hash = createHash("sha256")
	const piece = Buffer.allocUnsafe(4 * 1024 * 1024)
	const file = openSync(path, "r")
	try {
		for (let read = readSync(file, piece); read > 0; read = readSync(file, piece))
			hash.update(piece.subarray(0, read))
	} finally {
		closeSync(file)
	}
	return hash.digest("hex")
}

/** What is in the app at `root`, sorted, so a folder comes before what is in it. */
const entriesOf = (root: string): ReadonlyArray<Entry> => {
	const entries: Array<Entry> = []
	const walk = (folder: string) => {
		for (const name of readdirSync(join(root, folder)).sort()) {
			const path = posix.join(folder, name)
			const full = join(root, path)
			const stat = lstatSync(full)
			if (stat.isDirectory()) {
				entries.push({ _tag: "Directory", path, mode: modeOf(full) })
				walk(path)
			} else if (stat.isSymbolicLink()) entries.push({ _tag: "Link", path, target: readlinkSync(full) })
			else if (stat.isFile())
				entries.push({
					_tag: "File",
					path,
					mode: modeOf(full),
					size: stat.size,
					sha256: sha256Of(full),
				})
			else throw new PatchInvalid(`${path} is not a file, folder or link`)
		}
	}
	walk("")
	return entries
}

/** Fails unless every path and link stays in the app, and each is in a folder listed before it. */
const checkPaths = ({ entries, mode }: Contents) => {
	if ((mode & 0o700) !== 0o700) throw new PatchInvalid("The patch locks the app")
	if (entries.length > MAX_ENTRIES) throw new PatchInvalid("The patch lists too many files")
	const folders = new Set(["."])
	const seen = new Set<string>()
	let total = 0
	for (const entry of entries) {
		const { path } = entry
		// The folder listed before it is one `applyPatch` makes itself, so no path goes through a link either.
		if (
			path === "" ||
			path.includes("\0") ||
			path.split("/").some((name) => name === "" || name === "." || name === "..") ||
			!folders.has(posix.dirname(path)) ||
			seen.has(path)
		)
			throw new PatchInvalid(`The patch has a path it may not: ${JSON.stringify(path)}`)
		seen.add(path)
		if (entry._tag === "Directory") {
			// One its owner cannot empty would be in the way of the zip, and of every later update.
			if ((entry.mode & 0o700) !== 0o700)
				throw new PatchInvalid(`The patch locks ${JSON.stringify(path)}`)
			folders.add(path)
		}
		if (entry._tag === "File") total += entry.size
		if (entry._tag === "Link") {
			const target = posix.join(posix.dirname(path), entry.target)
			if (entry.target === "" || entry.target.startsWith("/") || /^\.\.(\/|$)/.test(target))
				throw new PatchInvalid(`The patch has a link out of the app: ${JSON.stringify(path)}`)
		}
	}
	if (total > MAX_APP) throw new PatchInvalid("The patch makes too large an app")
}

/** Reads the patch's list, and says where each file's data is. */
const readContents = (patch: string) => {
	const { size } = lstatSync(patch)
	const file = openSync(patch, "r")
	try {
		const read = (at: number, length: number) => {
			const bytes = Buffer.alloc(length)
			if (readSync(file, bytes, 0, length, at) !== length)
				throw new PatchInvalid("The patch is cut off")
			return bytes
		}
		const head = read(0, LIST_AT)
		if (!head.subarray(0, MAGIC.length).equals(MAGIC)) throw new PatchInvalid("This is no patch")
		const length = head.readUInt32LE(MAGIC.length)
		if (length > MAX_LIST) throw new PatchInvalid("The patch's list is too long")
		const contents = decodeContents(read(LIST_AT, length).toString("utf8"))
		checkPaths(contents)
		const starts = new Map<string, number>()
		let at = LIST_AT + length
		for (const entry of contents.entries) {
			if (entry._tag !== "File" || entry.data === undefined) continue
			starts.set(entry.path, at)
			at += entry.data.size
		}
		if (at !== size) throw new PatchInvalid("The patch is not as long as it says")
		return { contents, starts }
	} finally {
		closeSync(file)
	}
}

/** Fails unless the app at `root` is exactly what `contents` lists. */
const verifyApp = (root: string, contents: Contents) => {
	const found = entriesOf(root)
	if (modeOf(root) !== contents.mode || found.length !== contents.entries.length)
		throw new PatchInvalid("The patched app is not the one the patch lists")
	const wanted = new Map(contents.entries.map((entry) => [entry.path, entry]))
	for (const entry of found) {
		const want = wanted.get(entry.path)
		const same =
			entry._tag === "Directory"
				? want?._tag === "Directory" && want.mode === entry.mode
				: entry._tag === "Link"
					? want?._tag === "Link" && want.target === entry.target
					: want?._tag === "File" &&
						want.mode === entry.mode &&
						want.size === entry.size &&
						want.sha256 === entry.sha256
		if (!same) throw new PatchInvalid(`${entry.path} is not what the patch lists`)
	}
}

/**
 * Fails if a link in the app at `root` leads out of it: one through another may, though neither says so. For
 * before anything goes through the app that could follow one.
 */
const checkLinks = (root: string, { entries }: Contents) => {
	// The system's own: Node's, in place of following a link, tidies `..` out of where it points.
	const real = realpathSync.native(root) + sep
	for (const { _tag, path } of entries)
		if (_tag === "Link" && !realpathSync.native(join(root, path)).startsWith(real))
			throw new PatchInvalid(`${path} points outside the app`)
}

/** The installed app's file a patch needs, as large as a patch may make one at most. */
const installedFile = (installed: string, path: string) => {
	const file = join(installed, path)
	const stat = lstatSync(file)
	if (!stat.isFile() || stat.size > MAX_FILE) throw new PatchInvalid(`The installed ${path} is not usable`)
	return file
}

/**
 * A file's bytes. Bun, as in Bark, maps them, so they take no memory that could not be had back at once. It
 * opens what it maps for writing, and macOS ends a program that is started while its file is open so: a clone
 * at `scratch` is mapped, never the installed app's own file, which Bark may start at any moment. Read where
 * the volume has no clones, and by Node, which runs the tests.
 */
const contentsOf = (file: string, scratch: string): Uint8Array => {
	if (process.versions.bun === undefined) return readFileSync(file)
	try {
		copyFileSync(file, scratch, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE_FORCE)
	} catch {
		return readFileSync(file)
	}
	try {
		chmodSync(scratch, 0o600)
		return Bun.mmap(scratch, { shared: false })
	} finally {
		// What is mapped stays until it is let go of.
		rmSync(scratch)
	}
}

/** Writes the frame at `start` in the patch, unpacked, to `out`, which must come to `size` bytes. */
const unpackFrame = async (
	patch: string,
	start: number,
	length: number,
	dictionary: Uint8Array | undefined,
	out: string,
	size: number,
) => {
	const frame =
		length === 0 ? Readable.from([]) : createReadStream(patch, { start, end: start + length - 1 })
	const unpacked = createZstdDecompress({
		chunkSize: 1024 * 1024,
		params: { [zlib.ZSTD_d_windowLogMax]: WINDOW_LOG },
		...(dictionary && { dictionary }),
	})
	frame.on("error", (error: Error) => unpacked.destroy(error))
	const file = openSync(out, "wx", 0o600)
	try {
		let written = 0
		for await (const piece of frame.pipe(unpacked)) {
			// SAFETY: a zlib stream with no encoding set gives Buffers.
			const bytes = piece as Buffer
			written += bytes.length
			if (written > size) throw new PatchInvalid("The patch unpacks to more than it says")
			for (let at = 0; at < bytes.length;) at += writeSync(file, bytes, at)
		}
		if (written !== size) throw new PatchInvalid("The patch unpacks to less than it says")
	} finally {
		closeSync(file)
		frame.destroy()
		unpacked.destroy()
	}
}

/**
 * Fails if a file of the installed app is locked or has an access list. A clone keeps both, and could then not
 * be changed, nor removed to make way for the zip.
 */
const checkUnlocked = (installed: string) => {
	if (process.platform !== "darwin") return
	const locked = ["(", "-flags", "+uchg,uappnd", "-o", "-acl", ")"]
	const found = spawnSync("/usr/bin/find", [installed, ...locked], { encoding: "utf8" })
	if (found.status !== 0 || found.stdout !== "")
		throw new PatchInvalid("The installed app has locked files")
}

/** Takes off what a clone keeps and a download has not, above all the quarantine flag. Follows no link (`-s`). */
const clearAttributes = (app: string) => {
	if (process.platform !== "darwin") return
	if (spawnSync("/usr/bin/xattr", ["-crs", app], { stdio: "ignore" }).status !== 0)
		throw new PatchInvalid("The patched app's attributes could not be cleared")
}

export interface PatchJob {
	/** The installed app, which is only read. */
	readonly installed: string
	readonly patch: string
	/** Where the new app goes: nothing may be there yet, and its folder must be. */
	readonly app: string
	readonly from: string
	readonly to: string
}

/** Builds the new app at `app` from the installed one and the patch, or throws. */
export const applyPatch = async ({ installed, patch, app, from, to }: PatchJob) => {
	const { contents, starts } = readContents(patch)
	if (contents.from !== from || contents.to !== to)
		throw new PatchInvalid(`The patch is from ${contents.from} to ${contents.to}, not ${from} to ${to}`)
	const written = contents.entries.reduce(
		(sum, entry) => sum + (entry._tag === "File" && entry.data !== undefined ? entry.size : 0),
		0,
	)
	const disk = statfsSync(dirname(app))
	if (disk.bavail * disk.bsize < written + SPARE_DISK)
		throw new PatchInvalid("There is not enough disk space to patch")
	checkUnlocked(installed)
	mkdirSync(app, { mode: 0o700 })
	for (const entry of contents.entries) {
		const out = join(app, entry.path)
		if (entry._tag === "Directory") mkdirSync(out, { mode: 0o700 })
		else if (entry._tag === "Link") symlinkSync(entry.target, out)
		else if (entry.data === undefined) {
			// A clone where the volume can (APFS), so it takes neither time nor room.
			copyFileSync(
				installedFile(installed, entry.path),
				out,
				constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE,
			)
		} else
			await unpackFrame(
				patch,
				starts.get(entry.path) ?? 0,
				entry.data.size,
				entry.data.fromInstalled
					? contentsOf(installedFile(installed, entry.path), `${app}.installed`)
					: undefined,
				out,
				entry.size,
			)
	}
	checkLinks(app, contents)
	clearAttributes(app)
	for (const entry of contents.entries)
		if (entry._tag !== "Link") chmodSync(join(app, entry.path), entry.mode)
	chmodSync(app, contents.mode)
	verifyApp(app, contents)
}

/** The shell's argument that has it apply a patch and exit, in a process of its own (`macos/main.ts`). */
export const APPLY_PATCH = "--apply-update-patch"

/** `applyPatch`'s arguments, after `APPLY_PATCH`. */
export const patchArguments = (job: PatchJob) => [job.installed, job.patch, job.app, job.from, job.to]

/** What the shell started with `APPLY_PATCH` does: exits with 1, saying why, unless the app is built. */
export const applyPatchCommand = async (args: ReadonlyArray<string>) => {
	const [installed = "", patch = "", app = "", from = "", to = ""] = args
	try {
		await applyPatch({ installed, patch, app, from, to })
	} catch (error) {
		console.error(String(error))
		process.exitCode = 1
	}
}

/**
 * The patch from the app at `installed` to the one at `app`, for a release. `compress` gives the zstd frame of
 * a file, with the installed one as its dictionary when there is one, in a window of 2^30 bytes at most.
 */
export const makePatch = async (
	{ installed, app, from, to }: Omit<PatchJob, "patch">,
	compress: (file: string, dictionary: string | undefined) => Uint8Array | Promise<Uint8Array>,
): Promise<Uint8Array> => {
	const before = new Map(
		entriesOf(installed).flatMap((entry) =>
			entry._tag === "File" ? [[entry.path, entry] as const] : [],
		),
	)
	const frames: Array<Uint8Array> = []
	const entries: Array<Entry> = []
	for (const entry of entriesOf(app)) {
		const old = before.get(entry.path)
		if (entry._tag !== "File" || old?.sha256 === entry.sha256) {
			entries.push(entry)
			continue
		}
		const dictionary =
			old === undefined || old.size === 0 || old.size > MAX_FILE
				? undefined
				: join(installed, entry.path)
		const frame = await compress(join(app, entry.path), dictionary)
		frames.push(frame)
		entries.push({ ...entry, data: { size: frame.length, fromInstalled: dictionary !== undefined } })
	}
	const contents: Contents = { from, to, mode: modeOf(app), entries }
	checkPaths(contents)
	const list = Buffer.from(encodeContents(contents))
	const length = Buffer.alloc(4)
	length.writeUInt32LE(list.length)
	return Buffer.concat([MAGIC, length, list, ...frames])
}
