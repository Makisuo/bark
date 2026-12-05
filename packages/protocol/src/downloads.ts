/**
 * The downloads, as Arc's bucket at the sidebar's foot shows them: newest first, each with a picture of
 * the file that the shell serves over `bark-file:` (`thumbnailUrl`), since the files themselves stay in
 * the main process.
 */
import { Schema } from "effect"

export const DownloadId = Schema.String.pipe(Schema.brand("DownloadId"))
export type DownloadId = typeof DownloadId.Type

/** `Progressing` is still arriving; the rest are over. A `Completed` download's file is in Downloads. */
export const DownloadState = Schema.Literals([
	"Progressing",
	"Paused",
	"Completed",
	"Cancelled",
	"Interrupted",
])
export type DownloadState = typeof DownloadState.Type

export const Download = Schema.Struct({
	id: DownloadId,
	/** The file's name in Downloads, which may differ from the server's when that one was taken. */
	name: Schema.String,
	/** Where it came from, or `""` for a file Bark wrote itself (a screenshot). */
	url: Schema.String,
	state: DownloadState,
	receivedBytes: Schema.Finite,
	/** `0` while the server has not said how big it is. */
	totalBytes: Schema.Finite,
	/** When it started, in milliseconds since the epoch. */
	startedAt: Schema.Finite,
})
export type Download = typeof Download.Type

/** The scheme the shell serves file thumbnails on, to the UI's own session. */
export const THUMBNAIL_SCHEME = "bark-file"

/** A picture of the download's file, `size` device pixels on its longer side. */
export const thumbnailUrl = (id: DownloadId, size: number) =>
	`${THUMBNAIL_SCHEME}://thumbnail/${encodeURIComponent(id)}?size=${Math.round(size)}`

/** How far along a download is, from 0 to 1, or `null` when its size is unknown. */
export const downloadProgress = (download: Download): number | null =>
	download.state === "Completed"
		? 1
		: download.totalBytes > 0
			? Math.min(1, download.receivedBytes / download.totalBytes)
			: null

/** Whether it ended without its file, and can be downloaded again from where it came. */
export const canRetry = (download: Download) =>
	(download.state === "Cancelled" || download.state === "Interrupted") && download.url !== ""

/** Whether it is still arriving (or paused on the way). */
export const isActive = (download: Download) =>
	download.state === "Progressing" || download.state === "Paused"
