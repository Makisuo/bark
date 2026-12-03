/**
 * A profile's Pinned section as a tree, as Arc's: tabs and folders in any order, folders inside folders.
 * The sidebar's flat order (`tabs.ts`) still lists every tab; its Pinned stretch is this tree's tabs,
 * depth first, and `settle` keeps the two in step after the order changes. Pure, so it is tested without
 * Electron.
 */
import { FolderId, type PinnedFolder, type ProfileId, type TabId, type TabZone } from "@bark/protocol"
import { Schema } from "effect"
import type { Placed } from "./tabs.ts"

export interface TabNode {
	readonly _tag: "Tab"
	readonly id: TabId
}

export interface FolderNode {
	readonly _tag: "Folder"
	readonly id: FolderId
	readonly name: string
	readonly collapsed: boolean
	readonly children: ReadonlyArray<PinnedNode>
}

export type PinnedNode = TabNode | FolderNode
export type PinnedTree = ReadonlyArray<PinnedNode>

export const tabNode = (id: TabId): TabNode => ({ _tag: "Tab", id })

export const folderNode = (
	id: FolderId,
	name: string,
	children: ReadonlyArray<PinnedNode> = [],
	collapsed = false,
): FolderNode => ({ _tag: "Folder", id, name, collapsed, children })

/** The tree's tabs, depth first: the order the sidebar lists them in. */
export const tabsOf = (tree: PinnedTree): Array<TabId> =>
	tree.flatMap((node) => (node._tag === "Tab" ? [node.id] : tabsOf(node.children)))

/** Every folder in the tree, depth first. */
export const foldersOf = (tree: PinnedTree): Array<FolderNode> =>
	tree.flatMap((node) => (node._tag === "Folder" ? [node, ...foldersOf(node.children)] : []))

export const findFolder = (tree: PinnedTree, id: FolderId): FolderNode | undefined =>
	foldersOf(tree).find((folder) => folder.id === id)

/** The folder the node sits in, `null` at the top, or `undefined` when it is not in the tree. */
export const parentOf = (tree: PinnedTree, id: string): FolderId | null | undefined => {
	const search = (nodes: PinnedTree, parent: FolderId | null): FolderId | null | undefined => {
		for (const node of nodes) {
			if (node.id === id) return parent
			if (node._tag === "Folder") {
				const found = search(node.children, node.id)
				if (found !== undefined) return found
			}
		}
		return undefined
	}
	return search(tree, null)
}

/** The children of `parent`, or the top of the tree for `null`; `undefined` for a folder not in it. */
const childrenOf = (tree: PinnedTree, parent: FolderId | null): PinnedTree | undefined =>
	parent === null ? tree : findFolder(tree, parent)?.children

/** Changes the folder `id` wherever it is. */
export const mapFolder = (
	tree: PinnedTree,
	id: FolderId,
	change: (folder: FolderNode) => FolderNode,
): PinnedTree =>
	tree.map((node) =>
		node._tag === "Tab"
			? node
			: node.id === id
				? change(node)
				: { ...node, children: mapFolder(node.children, id, change) },
	)

/** Takes the node out of the tree, with all it holds. */
export const removeNode = (
	tree: PinnedTree,
	id: string,
): { tree: PinnedTree; node: PinnedNode | undefined } => {
	let taken: PinnedNode | undefined
	const walk = (nodes: PinnedTree): PinnedTree =>
		nodes.flatMap((node): Array<PinnedNode> => {
			if (node.id === id) {
				taken = node
				return []
			}
			return node._tag === "Tab" ? [node] : [{ ...node, children: walk(node.children) }]
		})
	const rest = walk(tree)
	return { tree: rest, node: taken }
}

/**
 * Puts `node` in `parent` (the top for `null`) before its child at `index`, or last when `index` is past
 * them. A parent not in the tree means the top.
 */
export const insertNode = (
	tree: PinnedTree,
	parent: FolderId | null,
	index: number,
	node: PinnedNode,
): PinnedTree => {
	const into = (children: PinnedTree) => {
		const at = Math.min(Math.max(0, index), children.length)
		return [...children.slice(0, at), node, ...children.slice(at)]
	}
	if (parent === null || findFolder(tree, parent) === undefined) return into(tree)
	return mapFolder(tree, parent, (folder) => ({ ...folder, children: into(folder.children) }))
}

/** Whether `inside` is `folder` or somewhere within it. */
const holds = (tree: PinnedTree, folder: FolderId, inside: string): boolean => {
	const found = findFolder(tree, folder)
	return found !== undefined && (folder === inside || removeNode(found.children, inside).node !== undefined)
}

/**
 * Moves the tab or folder `id` into `parent` before its child at `index`, counted among the parent's other
 * children. A folder is not moved into itself or one of its own, and an id not in the tree changes nothing.
 */
export const moveNode = (
	tree: PinnedTree,
	id: string,
	parent: FolderId | null,
	index: number,
): PinnedTree => {
	if (parent !== null && holds(tree, FolderId.make(id), parent)) return tree
	const { tree: rest, node } = removeNode(tree, id)
	return node === undefined ? tree : insertNode(rest, parent, index, node)
}

/** Takes the folder away and puts what it held where it was. */
export const dissolveFolder = (tree: PinnedTree, id: FolderId): PinnedTree => {
	const walk = (nodes: PinnedTree): PinnedTree =>
		nodes.flatMap((node): Array<PinnedNode> =>
			node._tag === "Tab"
				? [node]
				: node.id === id
					? [...walk(node.children)]
					: [{ ...node, children: walk(node.children) }],
		)
	return walk(tree)
}

/**
 * Brings the tree and the sidebar's order into step after the order changed: tabs no longer Pinned leave
 * the tree, and newly Pinned ones join it beside the Pinned tab before them in the order (in its folder),
 * or at the top's end when they are the last Pinned tab, or at its start when they are the first. The
 * order's Pinned stretch then follows the tree. Folders stay, empty or not.
 */
export const settle = <T extends Placed>(
	tree: PinnedTree,
	order: ReadonlyArray<T>,
): { readonly tree: PinnedTree; readonly order: Array<T> } => {
	const pinned = order.filter((placed) => placed.zone === "Pinned")
	const wanted = new Set(pinned.map(({ id }) => id))
	const prune = (nodes: PinnedTree): PinnedTree =>
		nodes.flatMap((node): Array<PinnedNode> =>
			node._tag === "Tab"
				? wanted.has(node.id)
					? [node]
					: []
				: [{ ...node, children: prune(node.children) }],
		)
	let next = prune(tree)
	const present = new Set(tabsOf(next))
	pinned.forEach(({ id }, position) => {
		if (present.has(id)) return
		present.add(id)
		const before = pinned[position - 1]
		if (position === pinned.length - 1 || before === undefined) {
			next = insertNode(next, null, before === undefined ? 0 : next.length, tabNode(id))
			return
		}
		// Beside the tab before it, unless that is hidden in a collapsed folder: then after the
		// outermost collapsed one, so the tab stays in sight.
		let anchor: string = before.id
		for (let up = parentOf(next, anchor) ?? null; up !== null; up = parentOf(next, up) ?? null)
			if (findFolder(next, up)?.collapsed === true) anchor = up
		const parent = parentOf(next, anchor) ?? null
		const siblings = childrenOf(next, parent) ?? []
		next = insertNode(next, parent, siblings.findIndex((node) => node.id === anchor) + 1, tabNode(id))
	})
	const byId = new Map(pinned.map((placed) => [placed.id, placed]))
	const sorted = tabsOf(next).flatMap((id) => {
		const placed = byId.get(id)
		return placed === undefined ? [] : [placed]
	})
	// Pinned comes after the Favorites and before Today.
	const rest = order.filter((placed) => placed.zone !== "Pinned")
	const today = rest.findIndex((placed) => placed.zone === "Today")
	const at = today === -1 ? rest.length : today
	return { tree: next, order: [...rest.slice(0, at), ...sorted, ...rest.slice(at)] }
}

/**
 * The folders as the UI gets them: each with its parent and its place among the parent's children. Also
 * the folder each tab is in.
 */
export const describe = (
	tree: PinnedTree,
	profile: ProfileId,
): { readonly folders: Array<PinnedFolder>; readonly folderOf: Map<TabId, FolderId> } => {
	const folders: Array<PinnedFolder> = []
	const folderOf = new Map<TabId, FolderId>()
	const walk = (nodes: PinnedTree, parent: FolderId | null) =>
		nodes.forEach((node, at) => {
			if (node._tag === "Tab") {
				if (parent !== null) folderOf.set(node.id, parent)
				return
			}
			folders.push({ id: node.id, profile, name: node.name, collapsed: node.collapsed, parent, at })
			walk(node.children, node.id)
		})
	walk(tree, null)
	return { folders, folderOf }
}

/**
 * What `sidebar.json` keeps of a folder. It sits in the file's list where it is in the sidebar's order,
 * before what it holds, and each tab and folder names the folder it is in (`folder`), so the tree is
 * read back from the list.
 */
export const SavedFolder = Schema.Struct({
	kind: Schema.Literal("Folder"),
	id: Schema.String,
	name: Schema.String,
	collapsed: Schema.Boolean,
	folder: Schema.optionalKey(Schema.String),
})
export type SavedFolder = typeof SavedFolder.Type

/** An entry of the saved list as the tree reads it back: a tab by its place in the list, or a folder. */
export type SavedEntry =
	| {
			readonly kind: "Tab"
			readonly tab: TabId
			readonly zone: TabZone
			readonly folder: string | undefined
	  }
	| SavedFolder

/**
 * The Pinned tree read back from the saved list. A folder or tab whose folder is not before it in the list
 * goes at the top.
 */
export const treeOfSaved = (entries: ReadonlyArray<SavedEntry>): PinnedTree => {
	let tree: PinnedTree = []
	const known = new Set<string>()
	for (const entry of entries) {
		const parent =
			entry.folder !== undefined && known.has(entry.folder) ? FolderId.make(entry.folder) : null
		const siblings = childrenOf(tree, parent)?.length ?? 0
		if (entry.kind === "Folder") {
			if (known.has(entry.id)) continue
			known.add(entry.id)
			tree = insertNode(
				tree,
				parent,
				siblings,
				folderNode(FolderId.make(entry.id), entry.name, [], entry.collapsed),
			)
		} else if (entry.zone === "Pinned") tree = insertNode(tree, parent, siblings, tabNode(entry.tab))
	}
	return tree
}

/**
 * The tree as `sidebar.json` lists it: each folder, then what it holds, depth first. `tab` gives what is
 * kept of each tab, or nothing for one that is gone.
 */
export const savedOfTree = <S>(
	tree: PinnedTree,
	tab: (id: TabId, folder: FolderId | undefined) => S | undefined,
): Array<S | SavedFolder> => {
	const walk = (nodes: PinnedTree, parent: FolderId | undefined): Array<S | SavedFolder> =>
		nodes.flatMap((node): Array<S | SavedFolder> => {
			if (node._tag === "Tab") {
				const saved = tab(node.id, parent)
				return saved === undefined ? [] : [saved]
			}
			const folder: SavedFolder = {
				kind: "Folder",
				id: node.id,
				name: node.name,
				collapsed: node.collapsed,
			}
			return [
				parent === undefined ? folder : { ...folder, folder: parent },
				...walk(node.children, node.id),
			]
		})
	return walk(tree, undefined)
}

/**
 * Puts the Pinned tab `id` last in the innermost of `path`'s folders, as an import from Arc does: each
 * folder of the path is made, last in its parent, the first time a tab in it comes. `made` maps the
 * path's ids (Arc's) to the folders made for them, and is added to.
 */
export const placeInPath = (
	tree: PinnedTree,
	id: TabId,
	path: ReadonlyArray<{ readonly id: string; readonly name: string }>,
	made: Map<string, FolderId>,
	newId: () => FolderId,
): PinnedTree => {
	let next = removeNode(tree, id).tree
	let parent: FolderId | null = null
	for (const folder of path) {
		const known = made.get(folder.id)
		if (known !== undefined && findFolder(next, known) !== undefined) {
			parent = known
			continue
		}
		const created = newId()
		made.set(folder.id, created)
		next = insertNode(next, parent, Infinity, folderNode(created, folder.name))
		parent = created
	}
	return insertNode(next, parent, Infinity, tabNode(id))
}
