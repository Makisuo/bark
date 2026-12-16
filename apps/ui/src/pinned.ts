/**
 * The Pinned section as the sidebar draws it: a tree of tabs and folders, built from the tabs (in the
 * shell's depth-first order, each naming its folder) and the folders (each with its place among its
 * parent's children). Also where a drag over a Pinned row would land. Pure, so it is tested without a page.
 */
import { FolderId, type PinnedFolder, type Tab, TabId } from "@bark/protocol"
import { Schema } from "effect"

export type PinnedRow =
	| { readonly _tag: "Tab"; readonly tab: Tab }
	| { readonly _tag: "Folder"; readonly folder: PinnedFolder; readonly children: ReadonlyArray<PinnedRow> }

/** The Pinned tree of one profile: its Pinned tabs and its folders. */
export const pinnedTree = (
	pinned: ReadonlyArray<Tab>,
	folders: ReadonlyArray<PinnedFolder>,
): ReadonlyArray<PinnedRow> => {
	const known = new Set(folders.map(({ id }) => id))
	const parentOf = (folder: FolderId | null) => (folder !== null && known.has(folder) ? folder : null)
	const tabsIn = new Map<FolderId | null, Array<Tab>>()
	for (const tab of pinned) {
		const parent = parentOf(tab.folder)
		tabsIn.set(parent, [...(tabsIn.get(parent) ?? []), tab])
	}
	const foldersIn = new Map<FolderId | null, Array<PinnedFolder>>()
	for (const folder of folders) {
		const parent = parentOf(folder.parent)
		foldersIn.set(parent, [...(foldersIn.get(parent) ?? []), folder])
	}
	const seen = new Set<FolderId>()
	const build = (parent: FolderId | null): Array<PinnedRow> => {
		const tabs = tabsIn.get(parent) ?? []
		const subfolders = (foldersIn.get(parent) ?? []).toSorted((a, b) => a.at - b.at)
		const rows: Array<PinnedRow> = []
		let t = 0
		let f = 0
		while (t < tabs.length || f < subfolders.length) {
			const folder = subfolders[f]
			const tab = tabs[t]
			if (folder !== undefined && (tab === undefined || folder.at <= rows.length)) {
				f += 1
				// A folder named as its own ancestor would loop; it is drawn once.
				if (seen.has(folder.id)) continue
				seen.add(folder.id)
				rows.push({ _tag: "Folder", folder, children: build(folder.id) })
			} else if (tab !== undefined) {
				t += 1
				rows.push({ _tag: "Tab", tab })
			}
		}
		return rows
	}
	return build(null)
}

/** The tabs the rows show, depth first, leaving out what collapsed folders hold. */
export const shownTabs = (rows: ReadonlyArray<PinnedRow>): Array<Tab> =>
	rows.flatMap((row) =>
		row._tag === "Tab" ? [row.tab] : row.folder.collapsed ? [] : shownTabs(row.children),
	)

/**
 * Where a dragged tab or folder would land. `Zone` is a place in Favorites or Today; `Pinned` is before
 * the child at `index` of `folder` (the top for `null`); `Onto` is on a Pinned tab, which makes a folder
 * of the two; `Into` is on a folder's header, which puts it first in the folder.
 */
export const DropSlot = Schema.TaggedUnion({
	Zone: { zone: Schema.Literals(["Favorite", "Today"]), index: Schema.Int },
	Pinned: { folder: Schema.NullOr(FolderId), index: Schema.Int },
	Onto: { tab: TabId },
	Into: { folder: FolderId },
})
export type DropSlot = typeof DropSlot.Type

/** What is being dragged around the sidebar. */
export const Dragged = Schema.TaggedUnion({
	Tab: { id: TabId },
	Folder: { id: FolderId },
})
export type Dragged = typeof Dragged.Type

/**
 * Where a drag over a Pinned tab's row lands, by how far down the row the pointer is (0 to 1): its top
 * quarter is before it, its bottom quarter after it, and the middle on it, which folds the two tabs into a
 * folder as Arc does. A folder never lands on a tab, and neither does a drag that can't fold (several picked
 * tabs), so for those the row splits in half.
 */
export const slotOnPinnedTab = (
	tab: Tab,
	folder: FolderId | null,
	index: number,
	fraction: number,
	dragging: Dragged | null,
	folds = true,
): DropSlot => {
	const onto = folds && dragging?._tag === "Tab" && dragging.id !== tab.id
	if (!onto) return DropSlot.cases.Pinned.make({ folder, index: fraction < 0.5 ? index : index + 1 })
	if (fraction < 0.25) return DropSlot.cases.Pinned.make({ folder, index })
	if (fraction > 0.75) return DropSlot.cases.Pinned.make({ folder, index: index + 1 })
	return DropSlot.cases.Onto.make({ tab: tab.id })
}

/**
 * Where a drag over a folder's header lands: its top third is before the folder, the rest into it. A
 * folder first among its parent's children gives its top half to before it, since nothing above it takes
 * a drop there, and a tab carried up past it would otherwise go in. A collapsed folder's bottom quarter
 * is after it, since nothing of it shows below.
 */
export const slotOnFolder = (folder: PinnedFolder, index: number, fraction: number): DropSlot =>
	fraction < (index === 0 ? 1 / 2 : 1 / 3)
		? DropSlot.cases.Pinned.make({ folder: folder.parent, index })
		: folder.collapsed && fraction > 3 / 4
			? DropSlot.cases.Pinned.make({ folder: folder.parent, index: index + 1 })
			: DropSlot.cases.Into.make({ folder: folder.id })

export const sameSlot = (a: DropSlot | null, b: DropSlot | null): boolean =>
	a === null || b === null ? a === b : JSON.stringify(a) === JSON.stringify(b)

/** The children of `folder` in the tree, or its top for `null`. */
const childrenOf = (
	rows: ReadonlyArray<PinnedRow>,
	folder: FolderId | null,
): ReadonlyArray<PinnedRow> | undefined => {
	if (folder === null) return rows
	for (const row of rows) {
		if (row._tag !== "Folder") continue
		if (row.folder.id === folder) return row.children
		const found = childrenOf(row.children, folder)
		if (found !== undefined) return found
	}
	return undefined
}

const rowId = (row: PinnedRow): string => (row._tag === "Tab" ? row.tab.id : row.folder.id)

/**
 * The index the shell is sent for a drop at `slot` in `folder`: it counts the parent's children without
 * the moving ones (a tab, a folder, or a split's tabs, which move as one), so they moved down their own
 * folder land as many earlier. `null` when they would not move.
 */
export const pinnedIndex = (
	rows: ReadonlyArray<PinnedRow>,
	folder: FolderId | null,
	index: number,
	moving: ReadonlyArray<string>,
): number | null => {
	const children = childrenOf(rows, folder) ?? []
	const from = children.findIndex((row) => moving.includes(rowId(row)))
	const at = children.slice(0, index).filter((row) => !moving.includes(rowId(row))).length
	// They stay only when every one of them is already there, together: picks from elsewhere still move.
	const together = children.slice(from, from + moving.length).map(rowId)
	const inPlace =
		from !== -1 && together.length === moving.length && moving.every((id) => together.includes(id))
	return from === at && inPlace ? null : at
}

/** Where the Pinned tab `id` is: its folder (`null` at the top of Pinned) and its place among its siblings. */
export const pinnedPlaceOf = (
	rows: ReadonlyArray<PinnedRow>,
	id: TabId,
	folder: FolderId | null = null,
): { readonly folder: FolderId | null; readonly index: number } | undefined => {
	for (const [index, row] of rows.entries()) {
		if (row._tag === "Tab" && row.tab.id === id) return { folder, index }
		if (row._tag !== "Folder") continue
		const found = pinnedPlaceOf(row.children, id, row.folder.id)
		if (found !== undefined) return found
	}
	return undefined
}

/**
 * The active tab when it is somewhere in `rows`, with the folder it is in and its place there: a
 * collapsed folder still shows it, as Arc's do.
 */
export const activeWithin = (
	rows: ReadonlyArray<PinnedRow>,
	active: TabId | null,
	folder: FolderId | null = null,
):
	| { readonly tab: Tab; readonly folder: FolderId | null; readonly index: number; readonly count: number }
	| undefined => {
	if (active === null) return undefined
	for (const [index, row] of rows.entries()) {
		if (row._tag === "Tab") {
			if (row.tab.id === active) return { tab: row.tab, folder, index, count: rows.length }
			continue
		}
		const found = activeWithin(row.children, active, row.folder.id)
		if (found !== undefined) return found
	}
	return undefined
}
