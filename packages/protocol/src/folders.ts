/**
 * Folders in the Pinned section, as Arc's: named, nestable, collapsible, holding Pinned tabs and other
 * folders in any order. The shell keeps each profile's Pinned tabs as a tree; the UI gets the tabs in its
 * depth-first order (`Tab.folder` says which folder each is in) and the folders here, each with its place
 * among its parent's children, and builds the tree back from the two.
 */
import { Schema } from "effect"
import { ProfileId } from "./profile.ts"

export const FolderId = Schema.String.pipe(Schema.brand("FolderId"))
export type FolderId = typeof FolderId.Type

/** The name a folder gets when it is made, before the user names it. */
export const NEW_FOLDER_NAME = "New Folder"

/** The longest name a folder takes; the shell cuts a longer one there. */
export const FOLDER_NAME_MAX = 60

export const PinnedFolder = Schema.Struct({
	id: FolderId,
	profile: ProfileId,
	name: Schema.String,
	/** Whether only its header shows. */
	collapsed: Schema.Boolean,
	/** The folder it sits in, or `null` at the top of Pinned. */
	parent: Schema.NullOr(FolderId),
	/** Its place among its parent's children, tabs and folders together, counting from 0. */
	at: Schema.Int,
})
export type PinnedFolder = typeof PinnedFolder.Type
