/**
 * The downloads, as Arc keeps them: straight to Downloads with no save dialog, remembered across launches
 * in `downloads.json`, and shown in the bucket at the sidebar's foot. Pictures of the files are served to
 * the UI over `bark-file://thumbnail/<id>`: the macOS Quick Look thumbnail, or the file's icon when it
 * has none.
 */
import { type Download, type DownloadId, THUMBNAIL_SCHEME } from "@bark/protocol"
import { Effect, Option, Schema } from "effect"
import {
	app,
	type BaseWindow,
	clipboard,
	type DownloadItem,
	Menu,
	type NativeImage,
	nativeImage,
	type Session,
	shell,
} from "electron"
import { existsSync } from "node:fs"
import { basename, join } from "node:path"
import { freeName, MAX_DOWNLOADS, newDownloadId, restoredDownloads, SavedDownload } from "./download-files.ts"
import { Storage } from "./storage.ts"
import { makeTimer } from "./timers.ts"

const SavedDownloadsJson = Schema.fromJsonString(Schema.Array(SavedDownload))
const decodeSavedDownloads = Schema.decodeUnknownOption(SavedDownloadsJson)
const encodeSavedDownloads = Schema.encodeSync(SavedDownloadsJson)

/** Progress arrives many times a second; the UI hears of it at most this often. */
const PROGRESS_INTERVAL_MS = 100
/** The list is written once it has rested this long. */
const SAVE_DELAY_MS = 500
const THUMBNAIL_MIN = 16
const THUMBNAIL_MAX = 1024
/** What a drag out of the window carries under the pointer when the file has no picture yet. */
const DRAG_ICON_SIZE = 64
const APP_ICON = join(import.meta.dirname, "../../../assets/brand/app-icon.png")

const stateOf = (item: DownloadItem, done: "completed" | "cancelled" | "interrupted" | null) =>
	done === "completed"
		? "Completed"
		: done === "cancelled"
			? "Cancelled"
			: done === "interrupted" || item.getState() === "interrupted"
				? "Interrupted"
				: item.isPaused()
					? "Paused"
					: "Progressing"

const publicOf = ({ path: _path, ...download }: SavedDownload): Download => download

/** The Quick Look thumbnail of the file, or its icon in the Finder when Quick Look has none. */
const pictureOf = (path: string, size: number): Effect.Effect<NativeImage> =>
	Effect.tryPromise(() => nativeImage.createThumbnailFromPath(path, { width: size, height: size })).pipe(
		Effect.filterOrFail((thumbnail) => !thumbnail.isEmpty()),
		// Not every file has a thumbnail; its icon stands in.
		Effect.catch(() => Effect.promise(() => app.getFileIcon(path, { size: "large" }))),
	)

export interface DownloadsOptions {
	/** The session the UI's views load in, which gets the thumbnails' scheme. */
	readonly uiSession: Session
	readonly window: BaseWindow
	/** Called when what `list` returns changed. */
	readonly onChange: () => void
	/** Called before a menu item acts, which then has the window to itself. */
	readonly beforeMenuAction: () => void
	/**
	 * Whether a download the page started may go ahead. It waits, paused, for the answer, and is
	 * cancelled on a no: a tab an agent drives asks the user first.
	 */
	readonly admit: (contents: Electron.WebContents) => Effect.Effect<boolean>
}

/**
 * The bucket. Whether a file is there is asked with `existsSync`, not through `FileSystem`: Electron
 * wants a download's path set before `will-download` returns, and a menu built before it pops up.
 */
export const makeDownloads = Effect.fn("Downloads.make")(function* (options: DownloadsOptions) {
	const storage = yield* Storage
	const context = yield* Effect.context<never>()
	const runFork = Effect.runForkWith(context)
	const savedFile = join(app.getPath("userData"), "downloads.json")
	let downloads: Array<SavedDownload> = Option.match(decodeSavedDownloads(yield* storage.read(savedFile)), {
		onNone: () => [],
		onSome: (saved) => restoredDownloads(saved, existsSync),
	})
	/** The downloads still arriving, which can be cancelled. */
	const items = new Map<DownloadId, DownloadItem>()
	/** Pictures already made, by id and size; a drag out takes the smallest one there is. */
	const pictures = new Map<string, NativeImage>()
	const progress = yield* makeTimer
	const saving = yield* makeTimer
	const heard = Effect.sync(options.onChange)

	const save = () =>
		saving.restart(
			SAVE_DELAY_MS,
			Effect.suspend(() => storage.write(savedFile, encodeSavedDownloads(downloads))),
		)

	/** The Dock icon's progress bar: the share of every download still arriving that has arrived. */
	const showProgress = () => {
		// Quitting cancels what is still arriving, and that is heard after the window is gone.
		if (options.window.isDestroyed()) return
		const active = downloads.filter((each) => items.has(each.id))
		const total = active.reduce((sum, each) => sum + each.totalBytes, 0)
		const received = active.reduce((sum, each) => sum + each.receivedBytes, 0)
		options.window.setProgressBar(active.length === 0 ? -1 : total > 0 ? received / total : 2)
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

	const add = (download: SavedDownload) => {
		downloads = [download, ...downloads.filter((each) => each.id !== download.id)].slice(0, MAX_DOWNLOADS)
		changed(true)
	}

	const find = (id: DownloadId) => downloads.find((each) => each.id === id)

	/** Takes the downloads of a profile's session into the bucket. */
	const track = (profileSession: Session) =>
		profileSession.on("will-download", (_event, item, contents) => {
			const folder = app.getPath("downloads")
			const arriving = new Set(downloads.filter((each) => items.has(each.id)).map((each) => each.path))
			const name = freeName(item.getFilename(), (candidate) => {
				const path = join(folder, candidate)
				return existsSync(path) || arriving.has(path)
			})
			const path = join(folder, name)
			item.setSavePath(path)
			const id = newDownloadId(Date.now())
			items.set(id, item)
			add({
				id,
				name,
				url: item.getURL(),
				state: "Progressing",
				receivedBytes: item.getReceivedBytes(),
				totalBytes: item.getTotalBytes(),
				startedAt: Date.now(),
				path,
			})
			item.on("updated", () => {
				const state = stateOf(item, null)
				const before = find(id)?.state
				update(id, (each) => ({
					...each,
					state,
					receivedBytes: item.getReceivedBytes(),
					totalBytes: item.getTotalBytes(),
				}))
				changed(before !== state)
			})
			item.pause()
			runFork(
				options.admit(contents).pipe(
					// An answer that never comes is a no.
					Effect.catchCause(() => Effect.succeed(false)),
					Effect.map((allowed) => (allowed ? item.resume() : item.cancel())),
				),
			)
			item.once("done", (_done, state) => {
				items.delete(id)
				update(id, (each) => ({
					...each,
					state: stateOf(item, state),
					receivedBytes: item.getReceivedBytes(),
					totalBytes: item.getTotalBytes(),
				}))
				// The Downloads stack in the Dock bounces, as it does for Safari's.
				if (state === "completed") app.dock?.downloadFinished(path)
				changed(true)
			})
		})

	const thumbnail = Effect.fn("Downloads.thumbnail")(function* (request: Request) {
		const url = new URL(request.url)
		const id = decodeURIComponent(url.pathname.slice(1))
		const download = downloads.find((each) => each.id === id)
		if (url.host !== "thumbnail" || download === undefined || download.state !== "Completed") {
			return new Response(null, { status: 404 })
		}
		const asked = Number(url.searchParams.get("size"))
		const size = Math.min(THUMBNAIL_MAX, Math.max(THUMBNAIL_MIN, Number.isFinite(asked) ? asked : 128))
		const key = `${id}:${size}`
		const picture = pictures.get(key) ?? (yield* pictureOf(download.path, size))
		if (picture.isEmpty()) return new Response(null, { status: 404 })
		pictures.set(key, picture)
		return new Response(new Uint8Array(picture.toPNG()), {
			headers: { "content-type": "image/png", "cache-control": "max-age=3600" },
		})
	})
	options.uiSession.protocol.handle(THUMBNAIL_SCHEME, (request) =>
		Effect.runPromiseWith(context)(thumbnail(request)),
	)

	const dragIcon = (id: DownloadId): NativeImage => {
		const made = [...pictures].filter(([key]) => key.startsWith(`${id}:`)).map(([, picture]) => picture)
		const picture = made[0] ?? nativeImage.createFromPath(APP_ICON)
		const { width, height } = picture.getSize()
		const scale = DRAG_ICON_SIZE / Math.max(width, height, 1)
		return picture.resize({ width: Math.round(width * scale), height: Math.round(height * scale) })
	}

	const completed = (id: DownloadId) => {
		const download = find(id)
		return download?.state === "Completed" && existsSync(download.path) ? download : undefined
	}

	/** Forgets the download, keeping its file. */
	const remove = (id: DownloadId) => {
		items.get(id)?.cancel()
		downloads = downloads.filter((each) => each.id !== id)
		for (const key of pictures.keys()) if (key.startsWith(`${id}:`)) pictures.delete(key)
		changed(true)
	}

	return {
		track,
		list: (): Array<Download> => downloads.map(publicOf),
		/** Puts a file Bark wrote itself into Downloads (a screenshot) in the bucket too. */
		addFile: (path: string) =>
			add({
				id: newDownloadId(Date.now()),
				name: basename(path),
				url: "",
				state: "Completed",
				receivedBytes: 0,
				totalBytes: 0,
				startedAt: Date.now(),
				path,
			}),
		open: (id: DownloadId) => {
			const download = completed(id)
			if (download !== undefined) void shell.openPath(download.path)
		},
		reveal: (id: DownloadId) => {
			const download = find(id)
			if (download === undefined) return
			if (existsSync(download.path)) shell.showItemInFolder(download.path)
			else void shell.openPath(app.getPath("downloads"))
		},
		cancel: (id: DownloadId) => items.get(id)?.cancel(),
		openFolder: () => void shell.openPath(app.getPath("downloads")),
		/** Drags the file out of the window from `contents`, where the drag began. */
		startDrag: (id: DownloadId, contents: Electron.WebContents) => {
			const download = completed(id)
			if (download !== undefined) contents.startDrag({ file: download.path, icon: dragIcon(id) })
		},
		menu: (id: DownloadId) => {
			const download = find(id)
			if (download === undefined) return
			const done = completed(id) !== undefined
			const act = (action: () => void) => () => {
				options.beforeMenuAction()
				action()
			}
			Menu.buildFromTemplate([
				{
					label: "Open",
					enabled: done,
					click: act(() => void shell.openPath(download.path)),
				},
				{ label: "Show in Finder", click: act(() => shell.showItemInFolder(download.path)) },
				{ type: "separator" },
				{
					label: "Copy Download Link",
					enabled: download.url !== "",
					click: () => clipboard.writeText(download.url),
				},
				{ type: "separator" },
				{ label: "Remove from List", click: () => remove(id) },
				{
					label: "Move to Trash",
					enabled: done,
					click: () =>
						void runFork(
							Effect.tryPromise(() => shell.trashItem(download.path)).pipe(
								Effect.andThen(Effect.sync(() => remove(id))),
								Effect.catch((error) =>
									Effect.logWarning(`Could not trash ${download.path}`, error),
								),
							),
						),
				},
			]).popup({ window: options.window })
		},
	}
})
