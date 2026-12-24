/**
 * Firefox, as the import reads it (`chromium-import.ts` copies its databases and closes them): its profiles
 * (`profiles.ini`), its bookmarks and visits (`places.sqlite`) and its icons (`favicons.sqlite`). What is read
 * takes the shapes Chrome's does, so the rest of the import is the same for both.
 */
import { importFolderName, isRemembered } from "@bark/protocol"
import { Option, Schema } from "effect"
import type { DatabaseSync } from "node:sqlite"
import { importedVisits } from "./chromium-visits.ts"
import type { Bookmark, BookmarkFolder } from "./chromium.ts"
import type { IncomingVisit } from "./visit-store.ts"

/** One of Firefox's profiles: its folder, from the one `profiles.ini` is in unless `relative` is false. */
export interface FirefoxProfileDir {
	readonly path: string
	readonly relative: boolean
	readonly name: string
}

/**
 * The profiles `profiles.ini` lists, those an installed Firefox opens with first: a new Firefox makes a
 * `default` profile it never uses beside the `default-release` it does.
 *
 * BOUNDARY: `text` is `profiles.ini` as read from disk.
 */
export const firefoxProfilesOf = (text: string): ReadonlyArray<FirefoxProfileDir> => {
	const sections: Array<{ readonly name: string; readonly values: Map<string, string> }> = []
	for (const line of text.split(/\r?\n/)) {
		const header = /^\[(.+)\]\s*$/.exec(line)?.[1]
		if (header !== undefined) sections.push({ name: header, values: new Map() })
		const [, key, value] = /^([^=;#[]+)=(.*)$/.exec(line) ?? []
		if (key !== undefined && value !== undefined) sections.at(-1)?.values.set(key.trim(), value.trim())
	}
	const opened = new Set(
		sections.flatMap(({ name, values }) => (name.startsWith("Install") ? [values.get("Default")] : [])),
	)
	return sections
		.flatMap(({ name, values }) => {
			const path = values.get("Path")
			if (!/^Profile\d+$/.test(name) || path === undefined || path === "") return []
			return [{ path, relative: values.get("IsRelative") !== "0", name: values.get("Name") ?? path }]
		})
		.toSorted((a, b) => Number(opened.has(b.path)) - Number(opened.has(a.path)))
}

/** The bookmark roots Firefox makes, by their fixed ids, and the folder each becomes: the toolbar's, none. */
const ROOTS: ReadonlyArray<readonly [guid: string, name: string | null]> = [
	["toolbar_____", null],
	["menu________", "Bookmarks Menu"],
	["unfiled_____", "Other Bookmarks"],
	["mobile______", "Mobile Bookmarks"],
]

const BookmarkRow = Schema.Struct({
	id: Schema.Int,
	/** 1 is a bookmark, 2 a folder; a separator is neither. */
	type: Schema.Int,
	parent: Schema.NullOr(Schema.Int),
	guid: Schema.NullOr(Schema.String),
	title: Schema.NullOr(Schema.String),
	url: Schema.NullOr(Schema.String),
})
const decodeBookmarkRow = Schema.decodeUnknownOption(BookmarkRow)

const BOOKMARKS_QUERY = `
	SELECT b.id, b.type, b.parent, b.guid, b.title, p.url
	FROM moz_bookmarks b LEFT JOIN moz_places p ON p.id = b.fk
	WHERE b.type IN (1, 2)
	ORDER BY b.parent, b.position`

/**
 * BOUNDARY: the bookmarks in `places.sqlite`, in the order Firefox shows them, in one folder named after it: the
 * toolbar's at its top, and the menu's, the unsorted and the phone's in a folder each. Tags, which Firefox
 * keeps as folders of their own, and its saved searches (`place:`) are no bookmarks.
 */
export const firefoxBookmarksIn = (database: DatabaseSync): ReadonlyArray<Bookmark> => {
	const within = new Map<number, Array<typeof BookmarkRow.Type>>()
	const roots = new Map<string, number>()
	for (const raw of database.prepare(BOOKMARKS_QUERY).iterate()) {
		const row = Option.getOrUndefined(decodeBookmarkRow(raw))
		if (row === undefined) continue
		if (row.guid !== null) roots.set(row.guid, row.id)
		if (row.parent === null) continue
		const siblings = within.get(row.parent)
		if (siblings === undefined) within.set(row.parent, [row])
		else siblings.push(row)
	}
	const bookmarks: Array<Bookmark> = []
	const seen = new Set<number>()
	const walk = (parent: number, path: ReadonlyArray<string>) => {
		// A damaged file may put a folder in itself.
		if (seen.has(parent)) return
		seen.add(parent)
		const folders = path.map((name, index): BookmarkFolder => ({
			id: JSON.stringify(path.slice(0, index + 1)),
			name,
		}))
		for (const row of within.get(parent) ?? []) {
			if (row.type === 2) {
				walk(row.id, [...path, row.title === null || row.title === "" ? "Folder" : row.title])
				continue
			}
			if (row.url === null || !isRemembered(row.url)) continue
			bookmarks.push({
				url: row.url,
				title: row.title === null || row.title === "" ? row.url : row.title,
				favicon: null,
				folders,
			})
		}
	}
	const top = importFolderName("Firefox")
	for (const [guid, name] of ROOTS) {
		const root = roots.get(guid)
		if (root !== undefined) walk(root, name === null ? [top] : [top, name])
	}
	return bookmarks
}

/** The last time a number holds exactly: one past it, in a damaged row, would stop the whole read. */
const MAX_US = Number.MAX_SAFE_INTEGER

/**
 * BOUNDARY: the visits in `places.sqlite`, whose times are microseconds from 1970, and the last known time of a
 * page Firefox keeps no visit of any more. A frame's pages are hidden, as Firefox hides them.
 */
export const firefoxVisits = (database: DatabaseSync, directory: string): Generator<IncomingVisit> =>
	importedVisits(
		database.prepare(`
			SELECT 'v'||v.id AS key, p.url, coalesce(p.title,'') AS title, p.hidden, v.visit_date AS us
			FROM moz_historyvisits v JOIN moz_places p ON v.place_id=p.id
			WHERE v.visit_date BETWEEN 1 AND ${MAX_US}
			UNION ALL
			SELECT 'u'||p.id AS key, p.url, coalesce(p.title,'') AS title, p.hidden, p.last_visit_date AS us
			FROM moz_places p
			WHERE p.last_visit_date BETWEEN 1 AND ${MAX_US}
			AND NOT EXISTS(SELECT 1 FROM moz_historyvisits v WHERE v.place_id=p.id AND v.visit_date BETWEEN 1 AND ${MAX_US})`),
		"Firefox",
		directory,
	)

/**
 * The icons `favicons.sqlite` keeps for the pages at the URLs given, as a JSON list, in the columns of Chrome's
 * (`FaviconRow`). Firefox gives a drawing (SVG) the width 65535; every other icon it keeps as a PNG.
 */
export const FIREFOX_FAVICONS_QUERY = `
	SELECT page.page_url AS page_url, icon.width AS width, icon.data AS image_data
	FROM moz_pages_w_icons page
	JOIN moz_icons_to_pages link ON link.page_id = page.id
	JOIN moz_icons icon ON icon.id = link.icon_id
	WHERE icon.width < 65535 AND icon.data IS NOT NULL
	AND page.page_url IN (SELECT value FROM json_each(?))`
