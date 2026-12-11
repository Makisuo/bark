/**
 * The pure half of the downloads: what a download is saved as, which saved records come back on the next
 * launch, and how many are kept. `downloads.ts` does the Electron half.
 */
import { Download, DownloadId, ProfileId, DEFAULT_PROFILE_ID } from "@bark/protocol"
import { Schema } from "effect"
import { extname } from "node:path"

/** How many downloads the bucket remembers; older ones fall off the end. */
export const MAX_DOWNLOADS = 100

/**
 * A download with where its file is, which only the shell knows, and the profile of the
 * session it came in, which a retry downloads in again (none for one saved before retries, or a file Bark
 * wrote itself).
 */
export const SavedDownload = Schema.Struct({
	...Download.fields,
	path: Schema.String,
	profile: Schema.optionalKey(ProfileId),
	/** Read legacy records written before profile IDs replaced Electron partitions. */
	partition: Schema.optionalKey(Schema.String),
})
export type SavedDownload = typeof SavedDownload.Type

const restoreProfile = ({ partition, ...each }: SavedDownload): SavedDownload => {
	if (each.profile !== undefined || !partition) return each
	return {
		...each,
		profile:
			partition === "persist:bark"
				? DEFAULT_PROFILE_ID
				: ProfileId.make(partition.replace(/^persist:bark-/, "")),
	}
}

/**
 * The name a download is saved as when `name` is taken (in Downloads, or by another download still
 * arriving), as the Finder numbers copies: `report.pdf`, `report (1).pdf`, `report (2).pdf`.
 */
export const freeName = (name: string, taken: (candidate: string) => boolean): string => {
	if (!taken(name)) return name
	const extension = name.startsWith(".") ? "" : extname(name)
	const stem = name.slice(0, name.length - extension.length)
	for (let copy = 1; ; copy++) {
		const candidate = `${stem} (${copy})${extension}`
		if (!taken(candidate)) return candidate
	}
}

/**
 * The saved downloads as the next launch shows them: one that was still arriving was cut off by the quit,
 * a finished one whose file is gone is forgotten, and only the newest `MAX_DOWNLOADS` stay.
 */
export const restoredDownloads = (
	saved: ReadonlyArray<SavedDownload>,
	exists: (path: string) => boolean,
): Array<SavedDownload> =>
	saved
		.map(restoreProfile)
		.map((each): SavedDownload =>
			each.state === "Progressing" || each.state === "Paused"
				? { ...each, state: "Interrupted" }
				: each,
		)
		.filter((each) => each.state !== "Completed" || exists(each.path))
		.toSorted((a, b) => b.startedAt - a.startedAt)
		.slice(0, MAX_DOWNLOADS)

/**
 * The kinds of file that run code when opened: installers, apps, scripts and shortcuts, on macOS, Windows
 * and Linux. A download of one is asked about before it is kept, and again before Bark opens it, as
 * Chrome asks. Archives are left out: they are common, and macOS passes the quarantine on to what they
 * hold.
 */
const RISKY_EXTENSIONS: ReadonlySet<string> = new Set([
	".dmg",
	".pkg",
	".mpkg",
	".app",
	".command",
	".sh",
	".zsh",
	".bash",
	".scpt",
	".applescript",
	".terminal",
	".workflow",
	".exe",
	".msi",
	".msix",
	".bat",
	".cmd",
	".ps1",
	".vbs",
	".js",
	".jse",
	".jar",
	".com",
	".scr",
	".lnk",
	".reg",
	".deb",
	".rpm",
	".appimage",
	".run",
])

/**
 * Whether a file named `name` runs code when opened. Trailing dots and spaces, which Windows drops, do not
 * hide its kind.
 */
export const isRisky = (name: string) =>
	RISKY_EXTENSIONS.has(extname(name.replace(/[. ]+$/, "")).toLowerCase())

let counter = 0
/** A new download's id: unique within a profile, across launches. */
export const newDownloadId = (now: number): DownloadId =>
	DownloadId.make(`${now.toString(36)}-${(counter++).toString(36)}`)

/** What `downloads.json` keeps: every download but the Private profile's (`unsaved`), which are never written. */
export const keptDownloads = (
	downloads: ReadonlyArray<SavedDownload>,
	unsaved: { readonly has: (id: DownloadId) => boolean },
): Array<SavedDownload> => downloads.filter((each) => !unsaved.has(each.id))

/**
 * The list with `download` on top, at most `MAX_DOWNLOADS` long, and the ids of those that fell off its
 * end, whose pictures and other records go with them.
 */
export const withDownload = (
	downloads: ReadonlyArray<SavedDownload>,
	download: SavedDownload,
): { readonly downloads: Array<SavedDownload>; readonly dropped: Array<DownloadId> } => {
	const all = [download, ...downloads.filter((each) => each.id !== download.id)]
	return {
		downloads: all.slice(0, MAX_DOWNLOADS),
		dropped: all.slice(MAX_DOWNLOADS).map((each) => each.id),
	}
}

/** The id a thumbnail URL's path names, or `undefined` for a path that is not one. */
export const thumbnailIdOf = (pathname: string): string | undefined => {
	try {
		return decodeURIComponent(pathname.slice(1))
	} catch {
		return undefined
	}
}

/** What the menu item that shows a file in its folder is called on `platform`, as Chrome calls it. */
export const revealLabel = (platform: NodeJS.Platform): string =>
	platform === "darwin" ? "Show in Finder" : "Show in Folder"
