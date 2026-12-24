import { describe, expect, it } from "vitest"
import { Effect, FileSystem } from "effect"
import * as NodeServices from "@effect/platform-node/NodeServices"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { faviconRowsIn, scanFirefox } from "./chromium-import.ts"
import { FIREFOX_FAVICONS_QUERY, firefoxBookmarksIn, firefoxProfilesOf, firefoxVisits } from "./firefox.ts"

/** What Firefox writes on a new Mac: a `default` profile it never opens beside the one it does. */
const PROFILES_INI = `[Install2656FF1E876E9973]
Default=Profiles/x9k2lq1d.default-release
Locked=1

[Profile1]
Name=default
IsRelative=1
Path=Profiles/a1b2c3d4.default
Default=1

[Profile0]
Name=default-release
IsRelative=1
Path=Profiles/x9k2lq1d.default-release

[General]
StartWithLastProfile=1
Version=2
`

/** The tables of `places.sqlite` the import reads, with the bookmark roots every profile has. */
const SCHEMA = `
	CREATE TABLE moz_places (id INTEGER PRIMARY KEY, url LONGVARCHAR, title LONGVARCHAR, rev_host LONGVARCHAR,
		visit_count INTEGER DEFAULT 0, hidden INTEGER DEFAULT 0 NOT NULL, typed INTEGER DEFAULT 0 NOT NULL,
		frecency INTEGER DEFAULT -1 NOT NULL, last_visit_date INTEGER, guid TEXT);
	CREATE TABLE moz_historyvisits (id INTEGER PRIMARY KEY, from_visit INTEGER, place_id INTEGER,
		visit_date INTEGER, visit_type INTEGER, session INTEGER);
	CREATE TABLE moz_bookmarks (id INTEGER PRIMARY KEY, type INTEGER, fk INTEGER DEFAULT NULL, parent INTEGER,
		position INTEGER, title LONGVARCHAR, keyword_id INTEGER, folder_type TEXT, dateAdded INTEGER,
		lastModified INTEGER, guid TEXT);
	INSERT INTO moz_bookmarks (id, type, parent, position, title, guid) VALUES
		(1, 2, 0, 0, '', 'root________'), (2, 2, 1, 0, 'menu', 'menu________'),
		(3, 2, 1, 1, 'toolbar', 'toolbar_____'), (4, 2, 1, 2, 'tags', 'tags________'),
		(5, 2, 1, 3, 'unfiled', 'unfiled_____'), (6, 2, 1, 4, 'mobile', 'mobile______');`

const BOOKMARKS = `
	INSERT INTO moz_places (id, url, title) VALUES
		(1, 'https://toolbar.example/', 'Toolbar'), (2, 'https://docs.example/', 'Docs page'),
		(3, 'place:sort=8&maxResults=10', NULL), (4, 'javascript:alert(1)', NULL),
		(5, 'https://menu.example/', 'Menu'), (6, 'https://later.example/', NULL),
		(7, 'https://phone.example/', 'Phone');
	INSERT INTO moz_bookmarks (id, type, fk, parent, position, title) VALUES
		(10, 1, 3, 3, 0, 'Most Visited'), (12, 1, 1, 3, 2, 'Second'), (11, 2, NULL, 3, 1, 'Work'),
		(13, 1, 2, 11, 0, 'Docs'), (14, 3, NULL, 3, 3, NULL), (15, 1, 4, 3, 4, 'Bookmarklet'),
		(16, 1, 5, 2, 0, 'Menu page'), (17, 1, 6, 5, 0, NULL), (18, 1, 7, 6, 0, 'Phone'),
		(20, 2, NULL, 4, 0, 'recipes'), (21, 1, 5, 20, 0, NULL);`

const places = (...sql: ReadonlyArray<string>) => {
	const database = new DatabaseSync(":memory:")
	for (const each of [SCHEMA, ...sql]) database.exec(each)
	return database
}

const within = <A, E>(use: (home: string) => Effect.Effect<A, E, FileSystem.FileSystem>) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		return yield* use(yield* fs.makeTempDirectoryScoped({ prefix: "bark-firefox-" }))
	}).pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.runPromise)

describe("firefoxProfilesOf", () => {
	it("lists the profile Firefox opens with before the empty one it makes beside it", () => {
		expect(firefoxProfilesOf(PROFILES_INI)).toEqual([
			{ path: "Profiles/x9k2lq1d.default-release", relative: true, name: "default-release" },
			{ path: "Profiles/a1b2c3d4.default", relative: true, name: "default" },
		])
	})

	it("reads a profile kept outside Firefox's folder, and a file with Windows line ends", () => {
		expect(
			firefoxProfilesOf("[Profile0]\r\nName=Work\r\nIsRelative=0\r\nPath=D:\\Firefox\\Work\r\n"),
		).toEqual([{ path: "D:\\Firefox\\Work", relative: false, name: "Work" }])
	})

	it("finds none in a file that is not one", () => {
		expect(firefoxProfilesOf("")).toEqual([])
		expect(firefoxProfilesOf('{"profiles": []}')).toEqual([])
	})
})

describe("firefoxBookmarksIn", () => {
	it("brings the toolbar's first and the other roots as folders, without tags, saved searches or bookmarklets", () => {
		const found = firefoxBookmarksIn(places(BOOKMARKS))
		expect(found.map(({ title, url, folders }) => [folders.map(({ name }) => name), title, url])).toEqual(
			[
				[["Imported from Firefox", "Work"], "Docs", "https://docs.example/"],
				[["Imported from Firefox"], "Second", "https://toolbar.example/"],
				[["Imported from Firefox", "Bookmarks Menu"], "Menu page", "https://menu.example/"],
				[
					["Imported from Firefox", "Other Bookmarks"],
					"https://later.example/",
					"https://later.example/",
				],
				[["Imported from Firefox", "Mobile Bookmarks"], "Phone", "https://phone.example/"],
			],
		)
	})
})

describe("firefoxVisits", () => {
	it("reads every visit, and the last known time of a page whose visits Firefox let go", () => {
		const database = places(`
			INSERT INTO moz_places (id, url, title, hidden, last_visit_date) VALUES
				(1, 'https://twice.example/', 'Twice', 0, 1704067202000001),
				(2, 'https://frame.example/', NULL, 1, 1704067200000000),
				(3, 'https://old.example/', 'Old', 0, 1600000000000000),
				(4, 'https://bookmarked.example/', 'Never visited', 0, NULL);
			INSERT INTO moz_historyvisits (id, place_id, visit_date, visit_type) VALUES
				(1, 1, 1704067200000000, 1), (2, 1, 1704067202000001, 2), (3, 2, 1704067200000000, 4);
		`)
		const visits = [...firefoxVisits(database, "x9k2lq1d.default-release")]
		expect(
			visits.map(({ url, title, us, hidden, source }) => ({ url, title, us, hidden, source })),
		).toEqual([
			{
				url: "https://twice.example/",
				title: "Twice",
				us: 1704067200000000,
				hidden: false,
				source: "Firefox",
			},
			{
				url: "https://twice.example/",
				title: "Twice",
				us: 1704067202000001,
				hidden: false,
				source: "Firefox",
			},
			{
				url: "https://frame.example/",
				title: "",
				us: 1704067200000000,
				hidden: true,
				source: "Firefox",
			},
			{
				url: "https://old.example/",
				title: "Old",
				us: 1600000000000000,
				hidden: false,
				source: "Firefox",
			},
		])
		expect(new Set(visits.map(({ key }) => key)).size).toBe(4)
	})

	it("passes over a time too big to be one, and reads the rest", () => {
		const database = places(`
			INSERT INTO moz_places (id, url, title, hidden, last_visit_date) VALUES
				(1, 'https://damaged.example/', 'Damaged', 0, 9223372036854775807),
				(2, 'https://fine.example/', 'Fine', 0, 1704067200000000);
			INSERT INTO moz_historyvisits (id, place_id, visit_date, visit_type) VALUES
				(1, 1, 9223372036854775807, 1), (2, 2, 1704067200000000, 1);
		`)
		expect([...firefoxVisits(database, "x9k2lq1d.default-release")].map(({ url }) => url)).toEqual([
			"https://fine.example/",
		])
	})
})

describe("FIREFOX_FAVICONS_QUERY", () => {
	it("reads the pictures of the pages asked for, not the drawings", () => {
		const favicons = new DatabaseSync(":memory:")
		favicons.exec(`
			CREATE TABLE moz_icons (id INTEGER PRIMARY KEY, icon_url TEXT NOT NULL, fixed_icon_url_hash INTEGER NOT NULL,
				width INTEGER NOT NULL DEFAULT 0, root INTEGER NOT NULL DEFAULT 0, color INTEGER,
				expire_ms INTEGER NOT NULL DEFAULT 0, data BLOB);
			CREATE TABLE moz_pages_w_icons (id INTEGER PRIMARY KEY, page_url TEXT NOT NULL, page_url_hash INTEGER NOT NULL);
			CREATE TABLE moz_icons_to_pages (page_id INTEGER NOT NULL, icon_id INTEGER NOT NULL,
				expire_ms INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (page_id, icon_id)) WITHOUT ROWID;
			INSERT INTO moz_icons (id, icon_url, fixed_icon_url_hash, width, data) VALUES
				(1, 'https://a.example/i.png', 1, 32, x'01'), (2, 'https://a.example/i.svg', 2, 65535, x'02'),
				(3, 'https://b.example/i.png', 3, 16, x'03');
			INSERT INTO moz_pages_w_icons VALUES (1, 'https://a.example/', 1), (2, 'https://b.example/', 2);
			INSERT INTO moz_icons_to_pages (page_id, icon_id) VALUES (1, 1), (1, 2), (2, 3);
		`)
		expect(faviconRowsIn(favicons, ["https://a.example/"], FIREFOX_FAVICONS_QUERY)).toEqual([
			{ page_url: "https://a.example/", width: 32, image_data: new Uint8Array([1]) },
		])
	})
})

describe("scanFirefox", () => {
	it("reads the profile of a Firefox that is running, and passes over the one with no places", async () => {
		const profiles = await within((home) =>
			Effect.gen(function* () {
				const fs = yield* FileSystem.FileSystem
				const dir = join(home, "Profiles", "x9k2lq1d.default-release")
				yield* fs.makeDirectory(dir, { recursive: true })
				yield* fs.makeDirectory(join(home, "Profiles", "a1b2c3d4.default"))
				yield* fs.writeFileString(join(home, "profiles.ini"), PROFILES_INI)
				// Firefox keeps the file to itself while it runs, with the newest pages in its write-ahead log.
				const running = yield* Effect.acquireRelease(
					Effect.sync(() => new DatabaseSync(join(dir, "places.sqlite"))),
					(database) => Effect.sync(() => database.close()),
				)
				running.exec("PRAGMA journal_mode = WAL")
				running.exec(SCHEMA)
				running.exec(BOOKMARKS)
				return (yield* scanFirefox([join(home, "nowhere"), home])).profiles
			}).pipe(Effect.scoped),
		)
		expect(profiles.map(({ id: _, ...profile }) => profile)).toEqual([
			{
				browser: "Firefox",
				name: "default-release",
				bookmarks: 5,
				bookmarksProblem: null,
				icon: null,
				history: false,
			},
		])
	})

	it("says so when a profile's places cannot be read, rather than counting none", async () => {
		const profiles = await within((home) =>
			Effect.gen(function* () {
				const fs = yield* FileSystem.FileSystem
				yield* fs.writeFileString(
					join(home, "profiles.ini"),
					"[Profile0]\nName=Broken\nPath=broken\n",
				)
				yield* fs.makeDirectory(join(home, "broken"))
				yield* fs.writeFileString(
					join(home, "broken", "places.sqlite"),
					"not a database, by a long way",
				)
				return (yield* scanFirefox([home])).profiles
			}),
		)
		expect(profiles).toMatchObject([
			{ bookmarks: 0, bookmarksProblem: "Couldn't read Firefox's bookmarks file.", history: false },
		])
	})
})
