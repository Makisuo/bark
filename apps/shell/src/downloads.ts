/**
 * The downloads, as Arc keeps them: straight to Downloads with no save dialog, remembered across launches
 * in `downloads.json`, and shown in the bucket at the sidebar's foot. Pictures of the files are served to
 * the UI over `bark-file://thumbnail/<id>`: the macOS Quick Look thumbnail, or the file's icon when it
 * has none.
 *
 * As in Chrome, a finished file is marked as from the internet (`quarantine.ts`), and a kind of file that
 * runs code (`isRisky`) waits, paused, until the user keeps or discards it, and asks again before Bark
 * opens it.
 *
 * The Private profile's downloads are in the bucket while it is open, but never in `downloads.json`, and
 * leave the list when it closes; their files stay in Downloads, as Chrome's do.
 */
import { canRetry, type Download, type DownloadId, type ProfileId, THUMBNAIL_SCHEME } from "@bark/protocol"
import { Effect, Fiber, FileSystem, Option, Schema } from "effect"
import { ChildProcessSpawner } from "effect/process"
import { existsSync } from "node:fs"
import { basename, join } from "node:path"
import {
	freeName,
	isRisky,
	keptDownloads,
	newDownloadId,
	restoredDownloads,
	revealLabel,
	SavedDownload,
	thumbnailIdOf,
	withDownload,
} from "./download-files.ts"
import { Desktop, MenuItem } from "@bark/engine/desktop"
import {
	type Download as EngineDownload,
	DownloadEvent,
	UiHost,
	forEachEvent,
	type HostWindow,
	type Page,
	type Session,
} from "@bark/engine"
import { listOf } from "./recovery.ts"
import { markDownloaded } from "./quarantine.ts"
import { Storage } from "./storage.ts"
import { makeTimer } from "./timers.ts"

/** Read entry by entry, so one download this build cannot read costs that one alone. */
const savedDownloads = listOf(Schema.decodeUnknownOption(SavedDownload))
const encodeSavedDownloads = Schema.encodeSync(Schema.fromJsonString(Schema.Array(SavedDownload)))

/** Progress arrives many times a second; the UI hears of it at most this often. */
const PROGRESS_INTERVAL_MS = 100
/** The list is written once it has rested this long. */
const SAVE_DELAY_MS = 500
const THUMBNAIL_MIN = 16
const THUMBNAIL_MAX = 1024

const publicOf = ({
	path: _path,
	partition: _partition,
	profile: _profile,
	...download
}: SavedDownload): Download => download

/** A finished file's name and where it is, once it has taken its own name. */
interface KeptFile {
	readonly name: string
	readonly path: string
}

/** The site a download came from, as the questions about it name it. */
const siteOf = (url: string) => {
	const host = URL.parse(url)?.host ?? ""
	return host === "" ? "a page" : host
}

export interface DownloadsOptions {
	/** The window whose app icon shows the downloads' progress, and over which the menu opens. */
	readonly window: HostWindow
	/** Called when what `list` returns changed. */
	readonly onChange: () => void
	/** Called before a menu item acts, which then has the window to itself. */
	readonly beforeMenuAction: () => void
	/**
	 * Whether a download the page started may go ahead, when the user has to be asked: a tab an agent
	 * drives asks first. None for one that goes ahead without asking.
	 */
	readonly admission: (page: Page | undefined) => Option.Option<Effect.Effect<boolean>>
	/** The session a retry downloads in: the one with the partition, or the profile on screen's. */
	readonly sessionOf: (profile: ProfileId | undefined) => Session | undefined
}

/**
 * The bucket. Whether a file is there is asked with `existsSync`, not through `FileSystem`: the engine
 * wants a download's path set before its handler returns, and a menu built before it pops up.
 */
export const makeDownloads = Effect.fn("Downloads.make")(function* (options: DownloadsOptions) {
	const storage = yield* Storage
	const fs = yield* FileSystem.FileSystem
	const engine = yield* UiHost
	const desktop = yield* Desktop
	const context = yield* Effect.context<never>()
	const runFork = Effect.runForkWith(context)
	/** What marking a finished file takes: a process on macOS, a file on Windows. */
	const marking = yield* Effect.context<ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem>()
	const savedFile = join(desktop.path("userData"), "downloads.json")
	let downloads: Array<SavedDownload> = restoredDownloads(
		savedDownloads.read(yield* storage.load(savedFile, savedDownloads.readable)),
		existsSync,
	)
	/** The downloads still arriving, which can be cancelled. */
	const items = new Map<DownloadId, EngineDownload>()
	/** Pictures (PNGs) already made, by id and size; a drag out takes the first one there is. */
	const pictures = new Map<string, Uint8Array>()
	/** The downloads the Private profile started, by that profile: listed, and never written. */
	const unsaved = new Map<DownloadId, ProfileId>()
	const progress = yield* makeTimer
	const saving = yield* makeTimer
	const heard = Effect.sync(options.onChange)

	const save = () =>
		saving.restart(
			SAVE_DELAY_MS,
			Effect.suspend(() =>
				storage.save(savedFile, encodeSavedDownloads(keptDownloads(downloads, unsaved))),
			),
		)

	/** The Dock icon's progress bar: the share of every download still arriving that has arrived. */
	const showProgress = () => {
		// Quitting cancels what is still arriving, and that is heard after the window is gone.
		if (options.window.isDestroyed()) return
		const active = downloads.filter((each) => items.has(each.id))
		const total = active.reduce((sum, each) => sum + each.totalBytes, 0)
		const received = active.reduce((sum, each) => sum + each.receivedBytes, 0)
		options.window.setProgress(
			active.length === 0 ? null : total > 0 ? received / total : "Indeterminate",
		)
	}

	const changed = (immediately: boolean) => {
		save()
		showProgress()
		if (immediately) {
			progress.cancel()
			options.onChange()
		} else progress.startIfIdle(PROGRESS_INTERVAL_MS, heard)
	}

	const update = (id: DownloadId, change: (download: SavedDownload) => SavedDownload) => {
		downloads = downloads.map((each) => (each.id === id ? change(each) : each))
	}

	/** Lets go of what is kept about a download beside the list: whose it is, and its pictures. */
	const forget = (id: DownloadId) => {
		unsaved.delete(id)
		for (const key of pictures.keys()) if (key.startsWith(`${id}:`)) pictures.delete(key)
	}

	/** Lists the download; one of the Private profile's (`privateTo`) is never written. */
	const add = (download: SavedDownload, privateTo: ProfileId | null) => {
		if (privateTo !== null) unsaved.set(download.id, privateTo)
		const next = withDownload(downloads, download)
		downloads = next.downloads
		for (const id of next.dropped) forget(id)
		changed(true)
	}

	const find = (id: DownloadId) => downloads.find((each) => each.id === id)

	/** Whether to keep a file that runs code, asked before any of it is kept; Discard is the default. */
	const askToKeep = (name: string, url: string) =>
		desktop
			.ask(options.window, {
				kind: "Warning",
				message: `Keep “${name}”?`,
				detail: `This kind of file can run programs on your computer. Keep it only if you trust ${siteOf(url)}.`,
				buttons: ["Keep", "Discard"],
				defaultButton: 1,
				cancelButton: 1,
			})
			.pipe(Effect.map((button) => button === 0))

	/** Opens a finished download in its app, asking first for a file that runs code. */
	const openFile = Effect.fn("Downloads.open")(function* (download: SavedDownload) {
		if (isRisky(download.name)) {
			const button = yield* desktop.ask(options.window, {
				kind: "Warning",
				message: `Open “${download.name}”?`,
				detail:
					download.url === ""
						? "This kind of file can run programs on your computer."
						: `This kind of file can run programs on your computer. It came from ${siteOf(download.url)}.`,
				buttons: ["Open", "Cancel"],
				defaultButton: 1,
				cancelButton: 1,
			})
			if (button !== 0) return
		}
		desktop.openPath(download.path)
	})

	/** Whether `candidate` is taken in `folder`: by a file, or by a download still arriving. */
	const takenIn = (folder: string) => {
		const arriving = new Set(downloads.filter((each) => items.has(each.id)).map((each) => each.path))
		return (candidate: string) => {
			const path = join(folder, candidate)
			return existsSync(path) || arriving.has(path)
		}
	}

	/**
	 * Takes a download a profile's session started into the bucket (`SessionHandlers.download`); `partition`
	 * is the session's, and `privateTo` the Private profile it is from, or `null` for any other.
	 *
	 * One that has to be answered first (a tab an agent drives asks whether it may download at all, and a
	 * file that runs code whether to keep it) waits, paused, and arrives as `Unconfirmed <id>.crdownload`,
	 * as Chrome's does: a small file can arrive whole before anyone answers, and nothing opens it under that
	 * name. Kept, it takes its own name; discarded, it is deleted.
	 */
	const track = (item: EngineDownload, profile: ProfileId, privateTo: ProfileId | null) => {
		const folder = desktop.path("downloads")
		const name = freeName(item.suggestedName, takenIn(folder))
		const path = join(folder, name)
		const id = newDownloadId(Date.now())
		const questions = [
			...Option.toArray(options.admission(item.page)),
			...(isRisky(name) ? [askToKeep(name, item.url)] : []),
		]
		const arrivingAt = questions.length === 0 ? path : join(folder, `Unconfirmed ${id}.crdownload`)
		item.saveTo(arrivingAt)
		// A Private profile's file is marked as from the internet, but says nothing of where it came from.
		const source =
			privateTo === null
				? { url: item.url, referrer: item.page?.url() }
				: { url: "", referrer: undefined }
		items.set(id, item)
		add(
			{
				id,
				name,
				url: item.url,
				state: "Progressing",
				receivedBytes: item.receivedBytes(),
				totalBytes: item.totalBytes(),
				startedAt: Date.now(),
				path,
				profile,
			},
			privateTo,
		)
		const progressed = () => ({
			receivedBytes: item.receivedBytes(),
			totalBytes: item.totalBytes(),
		})

		/** Whether to keep it: yes once every question says so. An answer that never comes is a no. */
		const deciding = runFork(
			Effect.gen(function* () {
				for (const question of questions) if (!(yield* question)) return false
				return true
			}).pipe(Effect.catchCause(() => Effect.succeed(false))),
		)
		const decided = Fiber.join(deciding).pipe(Effect.catchCause(() => Effect.succeed(false)))

		/** The file under its own name, in a place still free, or where it arrived if it cannot be moved. */
		const keep = Effect.gen(function* () {
			if (arrivingAt === path) return { name, path }
			const kept = existsSync(path) ? freeName(name, takenIn(folder)) : name
			const keptAt = join(folder, kept)
			return yield* fs.rename(arrivingAt, keptAt).pipe(
				Effect.as({ name: kept, path: keptAt }),
				Effect.catch((error) =>
					Effect.logWarning("Could not give a download its name", error).pipe(
						Effect.as({ name: basename(arrivingAt), path: arrivingAt }),
					),
				),
			)
		})

		const ended = (state: "Completed" | "Cancelled" | "Interrupted", kept?: KeptFile) =>
			Effect.sync(() => {
				items.delete(id)
				update(id, (each) => ({ ...each, ...progressed(), ...kept, state }))
				// The Downloads stack in the Dock bounces, as it does for Safari's.
				if (kept !== undefined) desktop.downloadFinished(kept.path)
				changed(true)
			})

		const done = Effect.fnUntraced(function* (state: "Completed" | "Cancelled" | "Interrupted") {
			if (state !== "Completed") {
				// The question about a download that ended goes.
				deciding.interruptUnsafe()
				return yield* ended(state)
			}
			if (!(yield* decided)) {
				yield* fs
					.remove(arrivingAt)
					.pipe(
						Effect.catch((error) =>
							Effect.logWarning("Could not delete a discarded download", error),
						),
					)
				return yield* ended("Cancelled")
			}
			const kept = yield* keep
			// A finished file is marked before the bucket says it is there to open.
			yield* markDownloaded(kept.path, source).pipe(
				Effect.provideContext(marking),
				Effect.catch((error) =>
					Effect.logWarning("Could not mark a download as from the internet", error),
				),
			)
			yield* ended("Completed", kept)
		})

		runFork(
			forEachEvent(
				item.events,
				(event) =>
					DownloadEvent.$match(event, {
						Updated: () =>
							Effect.sync(() => {
								const state = item.state()
								const before = find(id)?.state
								update(id, (each) => ({ ...each, ...progressed(), state }))
								changed(before !== state)
							}),
						Done: ({ state }) => done(state),
					}),
				"A download's event",
			),
		)
		if (questions.length > 0) {
			item.pause()
			runFork(Effect.map(decided, (kept) => (kept ? item.resume() : item.cancel())))
		}
	}

	const thumbnail = Effect.fn("Downloads.thumbnail")(function* (request: Request) {
		const url = new URL(request.url)
		const id = thumbnailIdOf(url.pathname)
		const download = id === undefined ? undefined : downloads.find((each) => each.id === id)
		if (url.host !== "thumbnail" || download === undefined || download.state !== "Completed") {
			return new Response(null, { status: 404 })
		}
		const asked = Number(url.searchParams.get("size"))
		const size = Math.min(THUMBNAIL_MAX, Math.max(THUMBNAIL_MIN, Number.isFinite(asked) ? asked : 128))
		const key = `${id}:${size}`
		const known = pictures.get(key)
		const picture =
			known === undefined ? yield* desktop.thumbnail(download.path, size) : Option.some(known)
		if (Option.isNone(picture)) return new Response(null, { status: 404 })
		pictures.set(key, picture.value)
		return new Response(new Uint8Array(picture.value), {
			headers: { "content-type": "image/png", "cache-control": "max-age=3600" },
		})
	})
	engine.serveUi(THUMBNAIL_SCHEME, thumbnail)

	/** A picture of the file already made, or none for the app's icon. */
	const dragIcon = (id: DownloadId) => [...pictures].find(([key]) => key.startsWith(`${id}:`))?.[1]

	const completed = (id: DownloadId) => {
		const download = find(id)
		return download?.state === "Completed" && existsSync(download.path) ? download : undefined
	}

	/**
	 * Downloads a cancelled or interrupted download again, in the session it came in. The new one takes its
	 * place at the top of the bucket, and is asked about as any download is.
	 */
	const retry = (id: DownloadId) => {
		const download = find(id)
		if (download === undefined || !canRetry(download)) return
		const session = options.sessionOf(download.profile)
		if (!session) return
		downloads = downloads.filter((each) => each.id !== id)
		changed(true)
		session.download(download.url)
	}

	/** Forgets the download, keeping its file. */
	const remove = (id: DownloadId) => {
		items.get(id)?.cancel()
		downloads = downloads.filter((each) => each.id !== id)
		forget(id)
		changed(true)
	}

	return {
		track,
		list: (): Array<Download> => downloads.map(publicOf),
		/** Forgets the downloads that started at or after `since` and are over, keeping their files. */
		forgetSince: (since: number) => {
			const forgotten = downloads.filter((each) => each.startedAt >= since && !items.has(each.id))
			for (const { id } of forgotten) remove(id)
		},

		/** How many are still arriving, which quitting would cancel. */
		arriving: () => items.size,
		/** The downloads agents are not shown: the Private profile's (`private.ts`). */
		privateIds: (): ReadonlySet<DownloadId> => new Set(unsaved.keys()),
		/**
		 * Lets go of the closed Private profile's downloads: those still arriving are cancelled, and the
		 * list forgets them all. The files that arrived stay in Downloads.
		 */
		forgetPrivate: (profile: ProfileId) => {
			for (const [id, owner] of Array.from(unsaved)) if (owner === profile) remove(id)
		},
		/** Puts a file Bark wrote itself into Downloads (a screenshot) in the bucket too. */
		addFile: (path: string, privateTo: ProfileId | null) =>
			add(
				{
					id: newDownloadId(Date.now()),
					name: basename(path),
					url: "",
					state: "Completed",
					receivedBytes: 0,
					totalBytes: 0,
					startedAt: Date.now(),
					path,
				},
				privateTo,
			),
		open: (id: DownloadId) => {
			const download = completed(id)
			if (download !== undefined) void runFork(openFile(download))
		},
		reveal: (id: DownloadId) => {
			const download = find(id)
			if (download === undefined) return
			if (existsSync(download.path)) desktop.reveal(download.path)
			else desktop.openPath(desktop.path("downloads"))
		},
		cancel: (id: DownloadId) => items.get(id)?.cancel(),
		retry,
		openFolder: () => desktop.openPath(desktop.path("downloads")),
		/** Drags the file out of the window from `page`, where the drag began. */
		startDrag: (id: DownloadId, page: Page) => {
			const download = completed(id)
			if (download !== undefined) page.startDrag(download.path, dragIcon(id))
		},
		menu: (id: DownloadId) => {
			const download = find(id)
			if (download === undefined) return
			const done = completed(id) !== undefined
			const act = (action: () => void) => () => {
				options.beforeMenuAction()
				action()
			}
			desktop.popup(
				[
					MenuItem.Action({
						label: "Open",
						enabled: done,
						run: act(() => void runFork(openFile(download))),
					}),
					MenuItem.Action({
						label: revealLabel(process.platform),
						run: act(() => desktop.reveal(download.path)),
					}),
					...(canRetry(download)
						? [MenuItem.Action({ label: "Retry Download", run: () => retry(id) })]
						: []),
					MenuItem.Separator(),
					MenuItem.Action({
						label: "Copy Download Link",
						enabled: download.url !== "",
						run: () => desktop.writeText(download.url),
					}),
					MenuItem.Separator(),
					MenuItem.Action({ label: "Remove from List", run: () => remove(id) }),
					MenuItem.Action({
						label: "Move to Trash",
						enabled: done,
						run: () =>
							void runFork(
								desktop.trash(download.path).pipe(
									Effect.andThen(Effect.sync(() => remove(id))),
									Effect.catch((error) =>
										Effect.logWarning(`Could not trash ${download.path}`, error),
									),
								),
							),
					}),
				],
				options.window,
			)
		},
	}
})
