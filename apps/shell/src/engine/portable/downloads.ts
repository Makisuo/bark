/**
 * A portable host's downloads as the engine's (`Download` in `@bark/engine`), which the bucket tracks
 * (`../../downloads.ts`). The host says one started and waits to hear where it goes; then it says what
 * arrived, until it ends.
 *
 * A download is written beside its place as `<name>.part` and takes its name once it is whole, as
 * Chromium's `.crdownload` does. WebKit writes straight into the file it is given, so one cut off, or
 * left by a crash, would otherwise look like the whole file.
 */
import { type Download, DownloadEvent, type Page } from "@bark/engine"
import { mkdirSync, renameSync, rmSync } from "node:fs"
import { basename, dirname } from "node:path"
import { events, type Event, type PageTransportDefinition } from "./transport.ts"

type DownloadState = ReturnType<Download["state"]>
type Ended = Extract<Event, { readonly _tag: "DownloadDone" }>["state"]

const PARTIAL = ".part"

/** The name with nothing of a path in it, so the file stays in the folder it is saved to. */
const fileName = (name: string) => {
	const base = basename(name.replaceAll("\\", "/")).trim()
	return base === "" || base === "." || base === ".." ? "download" : base
}

/** Whether the whole file took its name. */
const land = (path: string) => {
	try {
		renameSync(path + PARTIAL, path)
		return true
	} catch {
		return false
	}
}

/** Takes away what arrived of a download that is not kept; there may be nothing. */
const discard = (path: string) => {
	try {
		rmSync(path + PARTIAL, { force: true })
	} catch {
		// It stays, under a name nothing opens.
	}
}

/**
 * `handlerOf` is what a profile's session does with a download that starts (`SessionHandlers.download`),
 * or none once the session is closed; `pageOf` the page with that id, while it is open.
 *
 * Files are moved with `node:fs`, at once: the bucket is told a download is whole only when its file has
 * its name.
 */
export const makeDownloads = (
	transport: PageTransportDefinition,
	handlerOf: (profile: string) => ((download: Download) => void) | undefined,
	pageOf: (id: number) => Page | undefined,
) => {
	/** The downloads the host has not said the end of, by the id it gave them. */
	const arriving = new Map<
		number,
		{
			readonly progressed: (received: number, total: number) => void
			readonly ended: (state: Ended) => void
		}
	>()

	const started = (event: Extract<Event, { readonly _tag: "Download" }>) => {
		const tell = (op: "downloadPause" | "downloadResume" | "downloadCancel") =>
			transport.send({ op, id: 0, download: event.id })
		const handler = handlerOf(event.profile)
		// Its session closed before the host said it started: nobody is there to keep it.
		if (handler === undefined) return tell("downloadCancel")
		const bus = events<DownloadEvent>()
		let state: DownloadState = "Progressing"
		let received = 0
		let total = Math.max(0, event.total ?? 0)
		/** Where its file is to be, once the session said. */
		let path: string | undefined
		/** Whether the host has heard where it goes: until then nothing of it arrives. */
		let placed = false
		const over = () => state === "Completed" || state === "Cancelled" || state === "Interrupted"
		const end = (next: Ended) => {
			if (over()) return
			state = next
			bus.end(DownloadEvent.Done({ state: next }))
		}
		const place = () => {
			if (placed || path === undefined || state !== "Progressing") return
			placed = true
			try {
				mkdirSync(dirname(path), { recursive: true })
			} catch {
				// The host cannot write there either, and says so as the download's failure.
			}
			// What a crash left under the same name would refuse the new file its place.
			discard(path)
			transport.send({ op: "downloadTo", id: 0, download: event.id, path: path + PARTIAL })
		}
		const item: Download = {
			page: event.page === undefined ? undefined : pageOf(event.page),
			url: event.url,
			originalUrl: event.original ?? event.url,
			installer: event.installer === true,
			suggestedName: fileName(event.name),
			events: bus.stream,
			saveTo: (to) => {
				path = to
			},
			state: () => state,
			receivedBytes: () => received,
			totalBytes: () => total,
			pause: () => {
				if (state !== "Progressing") return
				state = "Paused"
				// One not placed yet is held by saying nothing: the host waits to hear where it goes.
				if (placed) tell("downloadPause")
				bus.emit(DownloadEvent.Updated())
			},
			resume: () => {
				if (state !== "Paused") return
				state = "Progressing"
				if (placed) tell("downloadResume")
				else place()
				bus.emit(DownloadEvent.Updated())
			},
			// It is over at once for the bucket; its file goes when the host says it has let go of it.
			cancel: () => {
				if (over()) return
				tell("downloadCancel")
				end("Cancelled")
			},
		}
		arriving.set(event.id, {
			progressed: (now, of) => {
				if (over()) return
				received = now
				if (of > 0) total = of
				bus.emit(DownloadEvent.Updated())
			},
			ended: (next) => {
				arriving.delete(event.id)
				if (path === undefined) return end(next)
				if (next === "Completed" && !over() && land(path)) return end("Completed")
				discard(path)
				// A whole file that could not take its name is not there to open.
				end(next === "Completed" ? "Interrupted" : next)
			},
		})
		handler(item)
		// The session was to say where it goes before it returned: one it did not place, it does not want.
		if (path === undefined) return item.cancel()
		place()
	}

	return {
		started,
		progressed: (event: Extract<Event, { readonly _tag: "DownloadProgress" }>) =>
			arriving.get(event.id)?.progressed(event.received, event.total),
		ended: (event: Extract<Event, { readonly _tag: "DownloadDone" }>) =>
			arriving.get(event.id)?.ended(event.state),
	}
}
