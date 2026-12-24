/**
 * Importing from Firefox, and from Chrome and the browsers built like it (Brave, Edge, Vivaldi, Dia, Chromium and Arc's
 * own Chromium profile): what the shell finds of each on this computer and shows in the import sheet, and how
 * far the import has come. Bookmarks come over as Pinned tabs, asleep, in one folder named after the
 * browser; the browsing history joins the profile's own, so the palette knows the sites from the start.
 */
import { Schema } from "effect"

export const ChromiumBrowser = Schema.Literals([
	"Chrome",
	"Edge",
	"Brave",
	"Vivaldi",
	"Dia",
	"Chromium",
	"Arc",
	"Firefox",
])
export type ChromiumBrowser = typeof ChromiumBrowser.Type

/** One profile of a browser, as that browser names it ("Person 1", "Work"). */
export const ChromiumProfile = Schema.Struct({
	/** The shell's name for it, which the selection sends back: never a path the UI makes up. */
	id: Schema.String,
	browser: ChromiumBrowser,
	/** The browser's own icon, from the app installed here; `null` without one, which its first letter stands for. */
	icon: Schema.NullOr(Schema.String),
	name: Schema.String,
	/** How many bookmarks it has, folders not counted. */
	bookmarks: Schema.Int,
	/** A sentence when its bookmarks are there but could not be read, which the sheet shows; else `null`. */
	bookmarksProblem: Schema.NullOr(Schema.String),
	/** Whether it keeps a browsing history the import can read. */
	history: Schema.Boolean,
})
export type ChromiumProfile = typeof ChromiumProfile.Type

export const ChromiumImportStep = Schema.Literals(["Bookmarks", "History"])
export type ChromiumImportStep = typeof ChromiumImportStep.Type

/**
 * Where the import is. `Scanning` while the shell looks for the browsers; `Ready` with every profile it
 * found, none when there is no such browser here; `Importing` while it brings one over; `Done` after.
 */
export const ChromiumImport = Schema.TaggedUnion({
	Scanning: {},
	Ready: { profiles: Schema.Array(ChromiumProfile) },
	Importing: { step: ChromiumImportStep },
	/**
	 * How many bookmarks became Pinned tabs and how many were skipped as already in Bark, how many pages
	 * of history were new to Bark, and a sentence for each part that failed.
	 */
	Done: {
		browser: ChromiumBrowser,
		pinned: Schema.Int,
		skipped: Schema.Int,
		history: Schema.Int,
		problems: Schema.Array(Schema.String),
	},
})
export type ChromiumImport = typeof ChromiumImport.Type

/** What the user chose: one profile, and its bookmarks, its history or both. */
export const ChromiumSelection = Schema.Struct({
	profileId: Schema.String,
	bookmarks: Schema.Boolean,
	history: Schema.Boolean,
})
export type ChromiumSelection = typeof ChromiumSelection.Type

/** The Pinned folder a browser's bookmarks go in, which a second import of it fills rather than repeats. */
export const importFolderName = (browser: ChromiumBrowser) => `Imported from ${browser}`
