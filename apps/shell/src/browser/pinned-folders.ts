/**
 * Pinned tabs and their folders as the browser has them: tabs pinned into a folder or moved there, folders
 * made, moved, named, folded and taken away, and the folder whose name the sidebar is editing, which is
 * in a cell, so starting and ending an edit sends the UI the state. What the tree is, is the profile's
 * (`@bark/browser-state/pinned`, `profile.dispatch`).
 */
import {
	dissolveFolder,
	findFolder,
	folderNode,
	insertNode,
	mapFolder,
	moveNode,
	parentOf,
	type PinnedTree,
	removeNode,
	tabNode,
	tabsOf as pinnedTabsOf,
} from "@bark/browser-state/pinned"
import {
	FOLDER_NAME_MAX,
	FolderId,
	NEW_FOLDER_NAME,
	type Split,
	type TabId,
	type TabZone,
} from "@bark/protocol"
import { randomUUID } from "node:crypto"
import type { OpenTab, Profile } from "../browser-model.ts"
import type { Cell } from "./cell.ts"
import type { CommandHandlers } from "./commands.ts"
import type { TrackMove } from "./sidebar-undo.ts"

export interface PinnedFoldersOptions {
	readonly cell: <A>(initial: A) => Cell<A>
	/** The profile on screen. */
	readonly profile: () => Profile
	readonly profiles: ReadonlyArray<Profile>
	readonly trackMove: TrackMove
	readonly tabs: ReadonlyMap<TabId, OpenTab>
	readonly placeOf: (id: TabId) => { readonly zone: TabZone } | undefined
	readonly splitWith: (id: TabId) => Split | undefined
	/** Moves the tabs to `target`, another profile, once the person says so, then `land`s them there. */
	readonly moveAcross: (
		ids: ReadonlyArray<TabId>,
		target: Profile,
		land: (moved: ReadonlyArray<TabId>) => void,
		placed: boolean,
	) => void
	readonly saveProfiles: () => void
	readonly close: (id: TabId, reopenable: boolean) => void
	/** Gives the sidebar the keyboard, for a name to be typed. */
	readonly focusSidebar: () => void
	readonly publish: () => void
}

export const makePinnedFolders = (options: PinnedFoldersOptions) => {
	const { profiles, tabs, publish } = options
	/** The Pinned folder whose name the sidebar is editing. */
	const renaming = options.cell<FolderId | null>(null)

	/** The profile a Pinned folder is in. */
	const ownerOf = (id: FolderId) => profiles.find((each) => findFolder(each.pinnedTree, id) !== undefined)

	/** Changes the profile's Pinned tree, and the order with it. */
	const change = (owner: Profile, next: (tree: PinnedTree) => PinnedTree, pin?: ReadonlyArray<TabId>) => {
		owner.dispatch({ _tag: "SetPinned", tree: next(owner.pinnedTree), pin })
		publish()
	}

	/** Pins `chosen`, `owner`'s, into `folder` before the child at `index`, each with its split. */
	const pinInto = (
		owner: Profile,
		chosen: ReadonlyArray<TabId>,
		folder: FolderId | null,
		index: number,
	) => {
		if (folder !== null && findFolder(owner.pinnedTree, folder) === undefined) return
		// Each tab takes its split, as one, its tabs one after another; picked tabs go in their order.
		const together = [...new Set(chosen.flatMap((each) => options.splitWith(each)?.tabs ?? [each]))]
		change(
			owner,
			(tree) =>
				together.reduce(
					(next, each, at) => insertNode(next, folder, index + at, tabNode(each)),
					together.reduce((next, each) => removeNode(next, each).tree, tree),
				),
			together,
		)
	}

	/**
	 * Pins the tab into `folder` (the top for `null`) before the child at `index` there, counted without
	 * the tab itself; a tab already Pinned moves there. A folder of another profile leaves it be.
	 */
	const moveTab = (
		id: TabId,
		folder: FolderId | null,
		index: number,
		picks: ReadonlyArray<TabId> = [id],
	) => {
		const owner = tabs.get(id)?.profile
		if (owner === undefined) return
		const chosen = picks.includes(id) ? picks.filter((each) => tabs.get(each)?.profile === owner) : [id]
		// Dropped in Pinned of the profile on screen after the drag went over to it: there once it has moved,
		// in that profile even if another is on screen by the time the question is answered.
		const target = options.profile()
		if (owner !== target) {
			if (folder !== null && findFolder(target.pinnedTree, folder) === undefined) return
			return options.moveAcross(chosen, target, (moved) => pinInto(target, moved, folder, index), true)
		}
		options.trackMove(owner, chosen, "Pinned", () => pinInto(owner, chosen, folder, index))
	}

	/** Starts editing the folder's name in the sidebar, which takes the keyboard for it. */
	const renameLater = (id: FolderId | null) => {
		renaming.set(id)
		if (id !== null) options.focusSidebar()
		publish()
	}

	/**
	 * Makes an empty folder in `parent` (the top for `null`) before the child at `index`, holding
	 * `tabs` (Pinned there, in order), and edits its name.
	 */
	const create = (owner: Profile, parent: FolderId | null, index: number, add: ReadonlyArray<TabId>) => {
		const id = FolderId.make(randomUUID())
		const mine = add.filter((tab) => tabs.get(tab)?.profile === owner)
		// A new folder is named where it shows, so collapsed Pinned opens for it.
		if (owner.pinnedCollapsed) {
			owner.pinnedCollapsed = false
			options.saveProfiles()
		}
		change(
			owner,
			(tree) => {
				const rest = mine.reduce((each, tab) => removeNode(each, tab).tree, tree)
				return insertNode(rest, parent, index, folderNode(id, NEW_FOLDER_NAME, mine.map(tabNode)))
			},
			mine,
		)
		renameLater(id)
		return id
	}

	/** Folds the Pinned tab `at` and `add` into a new folder where `at` is, as a drop of one on the other does. */
	const createAt = (at: TabId, add: TabId) => {
		const owner = tabs.get(at)?.profile
		if (owner === undefined || at === add || tabs.get(add)?.profile !== owner) return
		if (options.placeOf(at)?.zone !== "Pinned") return
		const tree = removeNode(owner.pinnedTree, add).tree
		const parent = parentOf(tree, at) ?? null
		const siblings = parent === null ? tree : (findFolder(tree, parent)?.children ?? [])
		create(
			owner,
			parent,
			siblings.findIndex((node) => node.id === at),
			[at, add],
		)
	}

	const toggleCollapsed = (id: FolderId) => {
		const owner = ownerOf(id)
		if (owner === undefined) return
		change(owner, (tree) =>
			mapFolder(tree, id, (folder) => ({ ...folder, collapsed: !folder.collapsed })),
		)
	}

	/** Takes the folder away; what it held stays Pinned where it was, or is closed with it. */
	const remove = (id: FolderId, closeTabs: boolean) => {
		const owner = ownerOf(id)
		const folder = owner === undefined ? undefined : findFolder(owner.pinnedTree, id)
		if (owner === undefined || folder === undefined) return
		// Closed first, so they never show outside the folder on the way.
		if (closeTabs) for (const tab of pinnedTabsOf(folder.children)) options.close(tab, true)
		change(owner, (tree) => (closeTabs ? removeNode(tree, id).tree : dissolveFolder(tree, id)))
		// The folder being named may have been this one or inside it.
		const named = renaming.get()
		if (named !== null && ownerOf(named) === undefined) renaming.set(null)
	}

	const commands: CommandHandlers<
		| "MovePinnedTab"
		| "MoveFolder"
		| "CreateFolder"
		| "ToggleFolderCollapsed"
		| "RenameFolder"
		| "EditFolderName"
	> = {
		MovePinnedTab: ({ id, folder, index, picks }) => moveTab(id, folder, index, picks),
		MoveFolder: ({ id, parent, index }) => {
			const owner = ownerOf(id)
			if (owner !== undefined) change(owner, (tree) => moveNode(tree, id, parent, index))
		},
		CreateFolder: ({ at, add }) => createAt(at, add),
		ToggleFolderCollapsed: ({ id }) => toggleCollapsed(id),
		RenameFolder: ({ id, name }) => {
			if (renaming.get() === id) renaming.set(null)
			const owner = ownerOf(id)
			const trimmed = name.trim().slice(0, FOLDER_NAME_MAX)
			if (owner === undefined || trimmed === "") return publish()
			change(owner, (tree) => mapFolder(tree, id, (folder) => ({ ...folder, name: trimmed })))
		},
		EditFolderName: ({ id }) => {
			if (ownerOf(id) !== undefined) renameLater(id)
		},
	}

	return {
		/** The folder whose name the sidebar is editing, if any. */
		renaming: renaming.get,
		ownerOf,
		moveTab,
		pinInto,
		renameLater,
		create,
		/** A new empty folder at the top of the profile on screen's Pinned tabs. */
		createNew: () => create(options.profile(), null, 0, []),
		toggleCollapsed,
		remove,
		commands,
	}
}
