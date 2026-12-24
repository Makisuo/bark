/**
 * Chrome and its kind, and Firefox, as the import reads them from disk (`chromium.ts` and `firefox.ts` make
 * sense of what is read): the profiles there are, a profile's bookmarks with their icons, and its history.
 * Nothing in the browser is changed. Its databases are locked while it runs, so each is read from a copy, which goes once it is.
 * `browser.ts` shows what is found and does the importing.
 */
import {
	ChromiumImport,
	type ChromiumBrowser,
	type ChromiumKeyword,
	type ChromiumProfile,
	type SiteSearch,
	siteSearchesFromChromium,
} from "@bark/protocol"
import { Desktop } from "@bark/engine/desktop"
import { Context, Data, Effect, FileSystem, Layer, Option, Schema } from "effect"
import * as NodeServices from "@effect/platform-node/NodeServices"
import { homedir } from "node:os"
import { basename, isAbsolute, join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { chromiumVisits } from "./chromium-visits.ts"
import { Arc } from "./arc-import.ts"
import {
	type Bookmark,
	BOOKMARK_FILES,
	bookmarksOfFiles,
	FaviconRow,
	faviconsOf,
	HistoryRow,
	profilesOf,
} from "./chromium.ts"
import { FIREFOX_FAVICONS_QUERY, firefoxBookmarksIn, firefoxProfilesOf, firefoxVisits } from "./firefox.ts"
import { browserAppsOf, type ChromiumHome, chromiumHomesOf, firefoxHomesOf, placesFrom } from "./places.ts"

/** Something the import could not bring over, said as the sheet shows it. */
class ChromiumImportProblem extends Data.TaggedError("ChromiumImportProblem")<{
	readonly message: string
}> {}

/** A profile the last scan found, by the id the sheet knows it by. */
interface FoundProfile {
	readonly browser: ChromiumBrowser
	readonly dir: string
}

/** Firefox's bookmarks and visits. */
const PLACES = "places.sqlite"

const HISTORY_QUERY = `
	SELECT url, title, visit_count, last_visit_time / 1000 AS last_visit
	FROM urls
	WHERE hidden = 0 AND last_visit_time > 0
	ORDER BY last_visit_time DESC`

const FAVICONS_QUERY = `
	SELECT icon_mapping.page_url AS page_url, favicon_bitmaps.width AS width,
		favicon_bitmaps.image_data AS image_data
	FROM icon_mapping JOIN favicon_bitmaps ON favicon_bitmaps.icon_id = icon_mapping.icon_id
	WHERE icon_mapping.page_url IN (SELECT value FROM json_each(?))`

const decodeHistoryRow = Schema.decodeUnknownOption(HistoryRow)
const decodeFaviconRow = Schema.decodeUnknownOption(FaviconRow)

/** BOUNDARY: the rows of the browser's `History`, as SQLite gives them. */
export const historyRowsIn = (database: DatabaseSync): ReadonlyArray<HistoryRow> =>
	database
		.prepare(HISTORY_QUERY)
		.all()
		.flatMap((row) => Option.toArray(decodeHistoryRow(row)))

/** BOUNDARY: the rows of the browser's icons for the pages at `urls`, as SQLite gives them. */
export const faviconRowsIn = (
	database: DatabaseSync,
	urls: ReadonlyArray<string>,
	query = FAVICONS_QUERY,
): ReadonlyArray<FaviconRow> =>
	database
		.prepare(query)
		.all(JSON.stringify(urls))
		.flatMap((row) => Option.toArray(decodeFaviconRow(row)))

const KeywordRow = Schema.Struct({ name: Schema.String, keyword: Schema.String, url: Schema.String })
const decodeKeywordRow = Schema.decodeUnknownOption(KeywordRow)

/**
 * BOUNDARY: the keyword engines of the browser's `Web Data` the user turned on, most used first, as SQLite
 * gives them (after artile's Arc import, PR #57). Those it found on sites the user never chose
 * (`is_active` 0) and those turned off (2) stay behind.
 */
export const keywordRowsIn = (database: DatabaseSync): ReadonlyArray<ChromiumKeyword> => {
	const columns = new Set(
		database
			.prepare("PRAGMA table_info(keywords)")
			.all()
			.map((row) => row.name),
	)
	const active = columns.has("is_active") ? "WHERE is_active = 1" : ""
	const order = columns.has("usage_count") ? "ORDER BY usage_count DESC, id" : "ORDER BY id"
	return database
		.prepare(`SELECT short_name AS name, keyword, url FROM keywords ${active} ${order}`)
		.all()
		.flatMap((row) => Option.toArray(decodeKeywordRow(row)))
}

/**
 * The text of each of the profile's bookmark files there is (`BOOKMARK_FILES`), `null` for one that is
 * there but cannot be read. A file that is not there is no problem: a profile may keep none.
 */
const readBookmarkFilesWith = (fs: FileSystem.FileSystem) => (profileDir: string) =>
	Effect.forEach(BOOKMARK_FILES, (name) => {
		const file = join(profileDir, name)
		return fs.exists(file).pipe(
			Effect.orElseSucceed(() => false),
			Effect.flatMap((there) =>
				there
					? fs.readFileString(file).pipe(
							Effect.map((text): ReadonlyArray<string | null> => [text]),
							Effect.orElseSucceed((): ReadonlyArray<string | null> => [null]),
						)
					: Effect.succeed<ReadonlyArray<string | null>>([]),
			),
		)
	}).pipe(Effect.map((texts) => texts.flat()))

/** Reads the database at `file` from a copy of it, which goes once it is read. */
const readDatabaseWith =
	(fs: FileSystem.FileSystem) =>
	<A>(file: string, read: (database: DatabaseSync) => A) =>
		Effect.gen(function* () {
			const temporary = yield* fs.makeTempDirectoryScoped({ prefix: "bark-import-" })
			const copy = join(temporary, basename(file))
			yield* fs.copyFile(file, copy)
			for (const suffix of ["-wal", "-shm", "-journal"])
				yield* fs.copyFile(`${file}${suffix}`, `${copy}${suffix}`).pipe(Effect.ignore)
			const database = yield* Effect.acquireRelease(
				Effect.try(() => new DatabaseSync(copy, { readOnly: true })),
				(opened) => Effect.sync(() => opened.close()),
			)
			return yield* Effect.try(() => read(database))
		}).pipe(Effect.scoped)

/** What the sheet says of a profile whose bookmarks are there but could not be read. */
const unreadableBookmarks = (browser: ChromiumBrowser) => `Couldn't read ${browser}'s bookmarks file.`

/**
 * The profiles in each of `homes` that have bookmarks or a history, and where each is, by the id the
 * sheet knows it by.
 */
export const scanHomes = Effect.fn("Chromium.scanHomes")(function* (homes: ReadonlyArray<ChromiumHome>) {
	const fs = yield* FileSystem.FileSystem
	const readText = (file: string) => fs.readFileString(file).pipe(Effect.option)
	const exists = (file: string) => fs.exists(file).pipe(Effect.orElseSucceed(() => false))
	const readBookmarkFiles = readBookmarkFilesWith(fs)
	const found = new Map<string, FoundProfile>()
	const profiles: Array<ChromiumProfile> = []
	for (const home of homes) {
		if (!(yield* exists(home.userData))) continue
		const state = yield* readText(join(home.userData, "Local State"))
		for (const { dir, name } of profilesOf(Option.getOrNull(state))) {
			const profileDir = join(home.userData, dir)
			const { bookmarks, unreadable } = bookmarksOfFiles(
				yield* readBookmarkFiles(profileDir),
				home.browser,
			)
			const history = yield* exists(join(profileDir, "History"))
			if (bookmarks.length === 0 && !history && !unreadable) continue
			const id = `${home.browser}:${profileDir}`
			found.set(id, { browser: home.browser, dir: profileDir })
			profiles.push({
				id,
				browser: home.browser,
				icon: null,
				name,
				bookmarks: bookmarks.length,
				bookmarksProblem: unreadable ? unreadableBookmarks(home.browser) : null,
				history,
			})
		}
	}
	return { profiles, found: found satisfies ReadonlyMap<string, FoundProfile> }
})

/** The profiles of Firefox in each of `homes` that have bookmarks or a history, as `scanHomes` gives Chrome's. */
export const scanFirefox = Effect.fn("Chromium.scanFirefox")(function* (homes: ReadonlyArray<string>) {
	const fs = yield* FileSystem.FileSystem
	const found = new Map<string, FoundProfile>()
	const profiles: Array<ChromiumProfile> = []
	for (const home of homes) {
		const list = yield* fs.readFileString(join(home, "profiles.ini")).pipe(Effect.orElseSucceed(() => ""))
		for (const { path, relative, name } of firefoxProfilesOf(list)) {
			const dir = relative || !isAbsolute(path) ? join(home, path) : path
			const file = join(dir, PLACES)
			if (!(yield* fs.exists(file).pipe(Effect.orElseSucceed(() => false)))) continue
			const read = yield* readDatabaseWith(fs)(file, (database) => ({
				bookmarks: firefoxBookmarksIn(database).length,
				history: !firefoxVisits(database, dir).next().done,
			})).pipe(Effect.option)
			const { bookmarks, history } = Option.getOrElse(read, () => ({ bookmarks: 0, history: false }))
			if (Option.isSome(read) && bookmarks === 0 && !history) continue
			const id = `Firefox:${dir}`
			found.set(id, { browser: "Firefox", dir })
			profiles.push({
				id,
				browser: "Firefox",
				icon: null,
				name,
				bookmarks,
				bookmarksProblem: Option.isNone(read) ? unreadableBookmarks("Firefox") : null,
				history,
			})
		}
	}
	return { profiles, found: found satisfies ReadonlyMap<string, FoundProfile> }
})

/** The side the sheet draws the icons at, in points: macOS gives as many pixels as the screen has for them. */
const APP_ICON_SIDE = 48

/**
 * The profiles, each with its browser's own icon: that of the first of the browser's apps (`appsOf`) there is
 * here. A browser whose app is gone, or whose icon cannot be read, has none.
 */
export const withAppIcons = Effect.fn("Chromium.withAppIcons")(function* (
	profiles: ReadonlyArray<ChromiumProfile>,
	appsOf: (browser: ChromiumBrowser) => ReadonlyArray<string>,
	thumbnail: Desktop["Service"]["thumbnail"],
) {
	const fs = yield* FileSystem.FileSystem
	const icons = new Map<ChromiumBrowser, string>()
	yield* Effect.forEach(
		new Set(profiles.map(({ browser }) => browser)),
		(browser) =>
			Effect.gen(function* () {
				const app = yield* Effect.findFirst(appsOf(browser), (path) =>
					fs.exists(path).pipe(Effect.orElseSucceed(() => false)),
				)
				if (Option.isNone(app)) return
				const png = yield* thumbnail(app.value, APP_ICON_SIDE)
				if (Option.isSome(png))
					icons.set(browser, `data:image/png;base64,${Buffer.from(png.value).toString("base64")}`)
			}),
		{ concurrency: "unbounded", discard: true },
	)
	return profiles.map((profile): ChromiumProfile => ({
		...profile,
		icon: icons.get(profile.browser) ?? null,
	}))
})

export class Chromium extends Context.Service<Chromium>()("bark/Chromium", {
	make: Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const arc = yield* Arc
		const { thumbnail } = yield* Desktop
		const places = placesFrom(process.env, homedir())
		const found = new Map<string, FoundProfile>()

		/** Where each browser keeps its profiles here, Arc's Chromium profile among them when Arc is here. */
		const homes = Effect.gen(function* () {
			const arcDir = yield* arc.directory
			const arcHome: ReadonlyArray<ChromiumHome> = Option.isSome(arcDir)
				? [{ browser: "Arc", userData: join(arcDir.value, "User Data") }]
				: []
			return [...chromiumHomesOf(process.platform, places), ...arcHome]
		})

		const readDatabase = readDatabaseWith(fs)

		/**
		 * Every profile of every such browser here that has bookmarks or a history. What the sheet sends
		 * back names one of these, and nothing else is read.
		 */
		const scan = Effect.gen(function* () {
			const chromium = yield* scanHomes(yield* homes)
			const firefox = yield* scanFirefox(firefoxHomesOf(process.platform, places))
			found.clear()
			for (const [id, profile] of [...chromium.found, ...firefox.found]) found.set(id, profile)
			return ChromiumImport.cases.Ready.make({
				profiles: yield* withAppIcons(
					[...chromium.profiles, ...firefox.profiles],
					(browser) => browserAppsOf(process.platform, places, browser),
					thumbnail,
				),
			})
		}).pipe(Effect.provideService(FileSystem.FileSystem, fs), Effect.withSpan("Chromium.scan"))

		const profileOf = (id: string) =>
			Effect.fromNullishOr(found.get(id)).pipe(
				Effect.mapError(
					() => new ChromiumImportProblem({ message: "That profile isn't there any more." }),
				),
			)

		/**
		 * The profile's bookmarks, each with the icon the browser keeps for its page where it has one. Icons
		 * that cannot be read leave the bookmarks without them.
		 */
		const readBookmarks = Effect.fn("Chromium.readBookmarks")(function* (id: string) {
			const { browser, dir } = yield* profileOf(id)
			const firefox = browser === "Firefox"
			const { bookmarks, unreadable } = firefox
				? yield* readDatabase(join(dir, PLACES), firefoxBookmarksIn).pipe(
						Effect.map((read) => ({ bookmarks: read, unreadable: false })),
						Effect.orElseSucceed(() => ({ bookmarks: [], unreadable: true })),
					)
				: bookmarksOfFiles(yield* readBookmarkFilesWith(fs)(dir), browser)
			// One file read and another not still brings what was read; with none read it is a problem.
			if (unreadable && bookmarks.length === 0)
				return yield* new ChromiumImportProblem({ message: unreadableBookmarks(browser) })
			const icons = yield* readDatabase(
				join(dir, firefox ? "favicons.sqlite" : "Favicons"),
				(database) =>
					faviconsOf(
						faviconRowsIn(
							database,
							bookmarks.map((bookmark) => bookmark.url),
							firefox ? FIREFOX_FAVICONS_QUERY : FAVICONS_QUERY,
						),
					),
			).pipe(Effect.orElseSucceed((): ReadonlyMap<string, string> => new Map()))
			return bookmarks.map((bookmark): Bookmark => ({
				...bookmark,
				favicon: icons.get(bookmark.url) ?? null,
			}))
		})

		/** Individual visits, with a stable import key for each source record. */
		const readHistory = Effect.fn("Chromium.readHistory")(function* (id: string) {
			const { browser, dir } = yield* profileOf(id)
			const read =
				browser === "Firefox"
					? readDatabase(join(dir, PLACES), (db) => [...firefoxVisits(db, basename(dir))])
					: readDatabase(join(dir, "History"), (db) => [
							...chromiumVisits(db, browser, basename(dir)),
						])
			return yield* read.pipe(
				Effect.mapError(
					() =>
						new ChromiumImportProblem({
							message: `Couldn't read ${browser}'s history. Quitting ${browser} and importing again may help.`,
						}),
				),
			)
		})

		/**
		 * The profile's keyword engines as site searches (`siteSearchesFromChromium`); none when its
		 * `Web Data` cannot be read, which leaves the rest of the import as it is.
		 */
		const readSiteSearches = Effect.fn("Chromium.readSiteSearches")(function* (id: string) {
			// An unknown profile, as well as a missing or locked database, is no keywords: never a failed import.
			return yield* profileOf(id).pipe(
				Effect.flatMap(({ dir }) => readDatabase(join(dir, "Web Data"), keywordRowsIn)),
				Effect.map((rows): ReadonlyArray<SiteSearch> => siteSearchesFromChromium(rows)),
				Effect.orElseSucceed((): ReadonlyArray<SiteSearch> => []),
			)
		})

		return { scan, readBookmarks, readHistory, readSiteSearches }
	}),
}) {
	static readonly layer = Layer.effect(this, this.make).pipe(Layer.provide(NodeServices.layer))
}
