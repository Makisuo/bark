/**
 * A profile's live folders as the shell keeps them: which there are, saved to `live-folders.json` in the
 * profile, and how often they are read. Their items are read again at every launch
 * (`github.ts`). Pure, so it is tested without Electron.
 */
import { LiveFolderId, LiveFolderSource } from "@bark/protocol"
import { type Duration, Schema } from "effect"

/** One live folder as it is saved: which it is and what it reads, not its items. */
export const SavedLiveFolder = Schema.Struct({
	id: LiveFolderId,
	source: LiveFolderSource,
	name: Schema.String,
	collapsed: Schema.Boolean,
})
export const SavedLiveFolders = Schema.Array(SavedLiveFolder)
export type SavedLiveFolders = typeof SavedLiveFolders.Type

/** How often the folders are read again while the browser runs. */
export const LIVE_FOLDER_REFRESH: Duration.Input = "3 minutes"
/** Coming back to the window reads them again when they were last read longer ago than this. */
export const LIVE_FOLDER_STALE_MS = 60 * 1000
