/**
 * Chrome and the browsers built like it, as the import reads them (`chromium-import.ts` does the reading,
 * from where `places.ts` says each keeps its profiles): the profiles' names (`Local State`), their
 * bookmarks (`Bookmarks`, JSON), their history and icons (rows of the `History` and `Favicons` databases),
 * and where the bookmarks go in Bark's Pinned tree. Pure, so it is tested without the browsers or Electron.
 */
import {
	type ChromiumBrowser,
	type FolderId,
	type HistoryEntry,
	importFolderName,
	isRemembered,
	type TabId,
} from "@bark/protocol"
import { Option, Schema } from "effect"
import { findFolder, folderNode, insertNode, type PinnedTree, removeNode, tabNode } from "./pinned.ts"

/** A browser's `Local State`, as read from disk, which may be anything. */
const decodeLocalState = Schema.decodeUnknownOption(
	Schema.fromJsonString(
		Schema.Struct({
			profile: Schema.Struct({
				info_cache: Schema.Record(
					Schema.String,
					Schema.Struct({ name: Schema.optionalKey(Schema.String) }),
				),
			}),
		}),
	),
)

/** One of a browser's profiles: its folder in `User Data`, and its name in the browser. */
export interface ChromiumProfileDir {
	readonly dir: string
	readonly name: string
}

/**
 * The profiles `Local State` lists, the default one first. A browser that never wrote the list (or wrote
 * one Bark cannot read) has the one profile, `Default`.
 *
 * BOUNDARY: `text` is the browser's `Local State`, or `null` when it has none.
 */
export const profilesOf = (text: string | null): ReadonlyArray<ChromiumProfileDir> => {
	const state = text === null ? Option.none() : decodeLocalState(text)
	if (Option.isNone(state)) return [{ dir: "Default", name: "Default" }]
	const profiles = Object.entries(state.value.profile.info_cache)
		// A profile's folder is named by the browser; one that names a path elsewhere is not one.
		.filter(([dir]) => dir !== "" && !/[\\/]|^\.\.?$/.test(dir))
		.map(([dir, { name }]) => ({ dir, name: name === undefined || name === "" ? dir : name }))
	return profiles.toSorted((a, b) => Number(b.dir === "Default") - Number(a.dir === "Default"))
}

/** A folder a bookmark sits in. Its id is the names of the folders down to it, so one name is one folder. */
export interface BookmarkFolder {
	readonly id: string
	readonly name: string
}

export interface Bookmark {
	readonly url: string
	readonly title: string
	readonly favicon: string | null
	/** Outermost first, starting with the folder the whole import goes in (`importFolderName`). */
	readonly folders: ReadonlyArray<BookmarkFolder>
}

interface BookmarkNode {
	readonly type?: string
	readonly name?: string
	readonly url?: string
	readonly children?: ReadonlyArray<BookmarkNode>
}

const BookmarkNode: Schema.Codec<BookmarkNode> = Schema.Struct({
	type: Schema.optionalKey(Schema.String),
	name: Schema.optionalKey(Schema.String),
	url: Schema.optionalKey(Schema.String),
	children: Schema.optionalKey(Schema.Array(Schema.suspend(() => BookmarkNode))),
})

/** A profile's `Bookmarks`, as read from disk, which may be anything. */
const decodeBookmarks = Schema.decodeUnknownOption(
	Schema.fromJsonString(
		Schema.Struct({
			roots: Schema.Struct({
				bookmark_bar: Schema.optionalKey(BookmarkNode),
				other: Schema.optionalKey(BookmarkNode),
				synced: Schema.optionalKey(BookmarkNode),
			}),
		}),
	),
)

const folderOf = (path: ReadonlyArray<string>): BookmarkFolder => ({
	id: JSON.stringify(path),
	name: path.at(-1) ?? "",
})

/**
 * The browser's bookmarks, in its order, or `null` when the text is not its bookmarks. They all go in one
 * folder named after the browser: what is on the bookmarks bar at its top, as the bar shows them, and
 * Other Bookmarks and Mobile Bookmarks as folders in it, as the bookmark manager shows them. Only web
 * pages come over: a `javascript:` bookmarklet or a `chrome:` page is no tab.
 *
 * BOUNDARY: `text` is the profile's `Bookmarks` as read from disk.
 */
export const parseBookmarks = (text: string, browser: ChromiumBrowser): ReadonlyArray<Bookmark> | null => {
	const file = decodeBookmarks(text)
	if (Option.isNone(file)) return null
	const { bookmark_bar, other, synced } = file.value.roots
	const bookmarks: Array<Bookmark> = []
	const walk = (node: BookmarkNode, path: ReadonlyArray<string>) => {
		for (const child of node.children ?? []) {
			if (child.type === "folder" || child.children !== undefined) {
				walk(child, [...path, child.name === undefined || child.name === "" ? "Folder" : child.name])
				continue
			}
			const url = child.url ?? ""
			if (!isRemembered(url)) continue
			bookmarks.push({
				url,
				title: child.name === undefined || child.name === "" ? url : child.name,
				favicon: null,
				folders: path.map((_, index) => folderOf(path.slice(0, index + 1))),
			})
		}
	}
	const top = [importFolderName(browser)]
	if (bookmark_bar !== undefined) walk(bookmark_bar, top)
	if (other !== undefined) walk(other, [...top, other.name ?? "Other Bookmarks"])
	if (synced !== undefined) walk(synced, [...top, synced.name ?? "Mobile Bookmarks"])
	return bookmarks
}

/**
 * The files a profile keeps its bookmarks in: `Bookmarks` for those on this computer (or synced the old
 * way), and `AccountBookmarks` for those Chrome keeps in the Google Account the profile is signed in to,
 * which is where a signed-in profile's bookmarks are while `Bookmarks` stays empty.
 */
export const BOOKMARK_FILES = ["Bookmarks", "AccountBookmarks"] as const

/**
 * The bookmarks in a profile's bookmark files (`BOOKMARK_FILES`, those there are), in their order, and
 * whether any of them is there but could not be read: `null` for such a file.
 *
 * BOUNDARY: `texts` are the files as read from disk.
 */
export const bookmarksOfFiles = (
	texts: ReadonlyArray<string | null>,
	browser: ChromiumBrowser,
): { readonly bookmarks: ReadonlyArray<Bookmark>; readonly unreadable: boolean } => {
	const parsed = texts.map((text) => (text === null ? null : parseBookmarks(text, browser)))
	return {
		bookmarks: parsed.flatMap((bookmarks) => bookmarks ?? []),
		unreadable: parsed.includes(null),
	}
}

/**
 * The bookmarks to add: each URL once, none the profile has a tab on already (`existing`), with how many
 * were left out for being there.
 */
export const bookmarksPlan = (
	bookmarks: ReadonlyArray<Bookmark>,
	existing: ReadonlySet<string>,
): { readonly add: ReadonlyArray<Bookmark>; readonly skipped: number } => {
	const taken = new Set(existing)
	let skipped = 0
	const add = bookmarks.filter((bookmark) => {
		if (!taken.has(bookmark.url)) return taken.add(bookmark.url)
		if (existing.has(bookmark.url)) skipped += 1
		return false
	})
	return { add, skipped }
}

/** The folder down `names` from the top of the tree, taking the first of each name, if it is there. */
const folderAtNames = (tree: PinnedTree, names: ReadonlyArray<string>): FolderId | undefined => {
	let nodes = tree
	let found: FolderId | undefined
	for (const name of names) {
		const folder = nodes.find((node) => node._tag === "Folder" && node.name === name)
		if (folder === undefined || folder._tag !== "Folder") return undefined
		found = folder.id
		nodes = folder.children
	}
	return found
}

/**
 * The tree with the imported tabs (`tab`, each one bookmark's) in their folders, made where they are not
 * already: an import of the same browser again fills its folder rather than making a second. Each goes
 * last in its folder. The browser's folder, made now, starts collapsed, so a few hundred bookmarks do
 * not push the sidebar's Today tabs off the bottom.
 */
export const placeBookmarks = (
	tree: PinnedTree,
	placed: ReadonlyArray<{ readonly tab: TabId; readonly folders: ReadonlyArray<BookmarkFolder> }>,
	newId: () => FolderId,
): PinnedTree => {
	const made = new Map<string, FolderId>()
	const madeNow = new Set<FolderId>()
	let next = tree
	for (const { tab, folders } of placed) {
		next = removeNode(next, tab).tree
		let parent: FolderId | null = null
		for (const [index, folder] of folders.entries()) {
			const known =
				made.get(folder.id) ??
				folderAtNames(
					next,
					folders.slice(0, index + 1).map(({ name }) => name),
				)
			if (known !== undefined && findFolder(next, known) !== undefined) {
				made.set(folder.id, known)
				parent = known
				continue
			}
			const created = newId()
			made.set(folder.id, created)
			madeNow.add(created)
			next = insertNode(next, parent, Infinity, folderNode(created, folder.name, [], index === 0))
			parent = created
		}
		next = insertNode(next, parent, Infinity, tabNode(tab))
	}
	return next
}

/** Milliseconds between Chrome's epoch (1601, Windows') and Unix's. */
const CHROME_EPOCH_OFFSET_MS = 11_644_473_600_000

/**
 * A row of the `urls` table. Chrome keeps the time in microseconds from 1601, more than a JavaScript
 * number holds exactly, so the query reads it in milliseconds (`last_visit`).
 */
export const HistoryRow = Schema.Struct({
	url: Schema.String,
	title: Schema.String,
	visit_count: Schema.Finite,
	last_visit: Schema.Finite,
})
export type HistoryRow = typeof HistoryRow.Type

/** The browser's `urls` rows as Bark's history, newest first: web pages only, with a visit at all. */
export const historyOf = (rows: ReadonlyArray<HistoryRow>): ReadonlyArray<HistoryEntry> =>
	rows
		.filter((row) => isRemembered(row.url) && row.last_visit > 0)
		.map((row) => ({
			url: row.url,
			title: row.title,
			favicon: null,
			lastVisit: row.last_visit - CHROME_EPOCH_OFFSET_MS,
			visits: Math.max(1, Math.round(row.visit_count)),
		}))
		.toSorted((a, b) => b.lastVisit - a.lastVisit)

export const FaviconRow = Schema.Struct({
	page_url: Schema.String,
	width: Schema.Finite,
	image_data: Schema.Uint8Array,
})
export type FaviconRow = typeof FaviconRow.Type

/** The size of icon the sidebar draws best: it shows them at 16 points, on a Retina screen 32 pixels. */
const ICON_SIZE = 32

/**
 * Each page's icon from the `Favicons` rows, as a `data:` URL: of the sizes the browser keeps, the one
 * nearest the sidebar's, the larger when two are as near.
 */
export const faviconsOf = (rows: ReadonlyArray<FaviconRow>): ReadonlyMap<string, string> => {
	const best = new Map<string, FaviconRow>()
	const distance = (row: FaviconRow) => Math.abs(row.width - ICON_SIZE) - row.width / 1000
	for (const row of rows) {
		if (row.image_data.length === 0) continue
		const before = best.get(row.page_url)
		if (before === undefined || distance(row) < distance(before)) best.set(row.page_url, row)
	}
	return new Map(
		[...best].map(([url, row]) => [
			url,
			`data:image/png;base64,${Buffer.from(row.image_data).toString("base64")}`,
		]),
	)
}
