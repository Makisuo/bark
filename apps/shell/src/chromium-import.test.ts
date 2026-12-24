import { describe, expect, it } from "vitest"
import { Effect, FileSystem, Option } from "effect"
import * as NodeServices from "@effect/platform-node/NodeServices"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { faviconRowsIn, historyRowsIn, keywordRowsIn, scanHomes, withAppIcons } from "./chromium-import.ts"
import { type ChromiumProfile, siteSearchesFromChromium } from "@bark/protocol"
import { historyOf } from "./chromium.ts"
import { chromiumHomesOf } from "./places.ts"

const FIXTURES = join(import.meta.dirname, "fixtures")
const fixture = (name: string) => readFileSync(join(FIXTURES, name), "utf8")

/**
 * Scans a fake Linux home, `~/.config/google-chrome` holding `files` (paths from `User Data`), as the
 * import does on a Linux computer.
 */
const scanLinuxHome = (files: Readonly<Record<string, string>>) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const home = yield* fs.makeTempDirectoryScoped({ prefix: "bark-linux-home-" })
		const userData = join(home, ".config", "google-chrome")
		for (const [path, text] of Object.entries(files)) {
			yield* fs.makeDirectory(join(userData, path, ".."), { recursive: true })
			yield* fs.writeFileString(join(userData, path), text)
		}
		const homes = chromiumHomesOf("linux", { home, localAppData: "", configHome: join(home, ".config") })
		return (yield* scanHomes(homes)).profiles.map(({ name, bookmarks, bookmarksProblem, history }) => ({
			name,
			bookmarks,
			bookmarksProblem,
			history,
		}))
	}).pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.runPromise)

const LINUX_LOCAL_STATE = JSON.stringify({
	profile: {
		info_cache: { Default: { name: "Person 1" }, "Profile 1": { name: "Work" } },
		last_used: "Profile 1",
	},
})

describe("scanHomes", () => {
	it("counts the bookmarks of a Linux Chrome profile, in the shape Chrome writes them", async () => {
		const profiles = await scanLinuxHome({
			"Local State": LINUX_LOCAL_STATE,
			"Default/Bookmarks": fixture("Bookmarks.linux.json"),
			"Default/History": "",
		})
		expect(profiles).toEqual([{ name: "Person 1", bookmarks: 2, bookmarksProblem: null, history: true }])
	})

	// promise: feedback#2
	it("counts the bookmarks Chrome keeps in the signed-in account (AccountBookmarks), not only the local ones", async () => {
		const profiles = await scanLinuxHome({
			"Local State": LINUX_LOCAL_STATE,
			"Profile 1/Bookmarks": fixture("BookmarksEmpty.json"),
			"Profile 1/AccountBookmarks": fixture("AccountBookmarks.json"),
			"Profile 1/History": "",
		})
		expect(profiles).toEqual([{ name: "Work", bookmarks: 3, bookmarksProblem: null, history: true }])
	})

	it("counts the local and the account bookmarks of a profile that has both", async () => {
		const profiles = await scanLinuxHome({
			"Local State": LINUX_LOCAL_STATE,
			"Default/Bookmarks": fixture("Bookmarks.linux.json"),
			"Default/AccountBookmarks": fixture("AccountBookmarks.json"),
		})
		expect(profiles).toEqual([{ name: "Person 1", bookmarks: 5, bookmarksProblem: null, history: false }])
	})

	it("says so when a profile's bookmarks are there but cannot be read, rather than counting none", async () => {
		const profiles = await scanLinuxHome({
			"Local State": LINUX_LOCAL_STATE,
			"Default/Bookmarks": '{ "roots": { "bookmark_bar": { "children": [ { "name": "Cut sh',
			"Default/History": "",
		})
		expect(profiles).toEqual([
			{
				name: "Person 1",
				bookmarks: 0,
				bookmarksProblem: "Couldn't read Chrome's bookmarks file.",
				history: true,
			},
		])
	})

	it("passes over a profile with nothing at all, and needs no AccountBookmarks", async () => {
		const profiles = await scanLinuxHome({
			"Local State": LINUX_LOCAL_STATE,
			"Default/Bookmarks": fixture("BookmarksEmpty.json"),
			"Profile 1/Bookmarks": fixture("Bookmarks.linux.json"),
		})
		expect(profiles).toEqual([{ name: "Work", bookmarks: 2, bookmarksProblem: null, history: false }])
	})
})

/** Chrome's `History` and `Favicons` tables, as much of them as the import reads. */
const database = () => {
	const opened = new DatabaseSync(":memory:")
	opened.exec(`
		CREATE TABLE urls (id INTEGER PRIMARY KEY, url LONGVARCHAR, title LONGVARCHAR,
			visit_count INTEGER DEFAULT 0 NOT NULL, typed_count INTEGER DEFAULT 0 NOT NULL,
			last_visit_time INTEGER NOT NULL, hidden INTEGER DEFAULT 0 NOT NULL);
		CREATE TABLE icon_mapping (id INTEGER PRIMARY KEY, page_url LONGVARCHAR NOT NULL, icon_id INTEGER);
		CREATE TABLE favicon_bitmaps (id INTEGER PRIMARY KEY, icon_id INTEGER NOT NULL,
			last_updated INTEGER DEFAULT 0, image_data BLOB, width INTEGER DEFAULT 0, height INTEGER DEFAULT 0);
	`)
	return opened
}

describe("historyRowsIn", () => {
	it("reads Chrome's microseconds from 1601, which no JavaScript number holds exactly, as milliseconds", () => {
		const history = database()
		// 2024-01-01T00:00:00Z.
		const at = (1_704_067_200_000n + 11_644_473_600_000n) * 1000n
		const insert = history.prepare(
			"INSERT INTO urls (url, title, visit_count, last_visit_time, hidden) VALUES (?, ?, ?, ?, ?)",
		)
		insert.run("https://a.example/", "A", 4, at, 0)
		insert.run("https://hidden.example/", "Hidden", 1, at, 1)
		insert.run("https://b.example/", "B", 1, at + 2_000_000n, 0)
		expect(historyOf(historyRowsIn(history))).toEqual([
			{ url: "https://b.example/", title: "B", favicon: null, lastVisit: 1_704_067_202_000, visits: 1 },
			{ url: "https://a.example/", title: "A", favicon: null, lastVisit: 1_704_067_200_000, visits: 4 },
		])
	})
})

describe("keywordRowsIn", () => {
	it("reads the keyword engines turned on, most used first, as site searches", () => {
		const webData = new DatabaseSync(":memory:")
		webData.exec(`CREATE TABLE keywords (id INTEGER PRIMARY KEY, short_name VARCHAR NOT NULL,
			keyword VARCHAR NOT NULL, url VARCHAR NOT NULL, usage_count INTEGER DEFAULT 0 NOT NULL,
			is_active INTEGER DEFAULT 0)`)
		const insert = webData.prepare(
			"INSERT INTO keywords (short_name, keyword, url, usage_count, is_active) VALUES (?, ?, ?, ?, ?)",
		)
		insert.run("Google", "google.com", "{google:baseURL}search?q={searchTerms}&{google:RLZ}", 3, 1)
		insert.run("Docs", "rd", "https://docs.example/search?q={searchTerms}", 9, 1)
		insert.run("Found on a visit", "found.example", "https://found.example/?q={searchTerms}", 0, 0)
		insert.run("Turned off", "off", "https://off.example/?q={searchTerms}", 0, 2)
		insert.run("Tabs", "@tabs", "chrome://tabs/?q={searchTerms}", 0, 1)
		expect(siteSearchesFromChromium(keywordRowsIn(webData))).toEqual([
			{ name: "Docs", keyword: "rd", template: "https://docs.example/search?q=%s", color: null },
			{
				name: "Google",
				keyword: "google.com",
				template: "https://www.google.com/search?q=%s",
				color: null,
			},
		])
	})
})

describe("withAppIcons", () => {
	it("gives every profile its browser's own icon, asked for once, and none to one whose app is gone", async () => {
		const profile = (browser: ChromiumProfile["browser"], name: string): ChromiumProfile => ({
			id: `${browser}:${name}`,
			browser,
			icon: null,
			name,
			bookmarks: 1,
			bookmarksProblem: null,
			history: true,
		})
		const asked: Array<string> = []
		const { profiles, own } = await Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem
			const home = yield* fs.makeTempDirectoryScoped({ prefix: "bark-apps-" })
			const own = join(home, "own", "Dia.app")
			for (const app of [own, join(home, "all", "Edge.app")])
				yield* fs.makeDirectory(app, { recursive: true })
			return {
				own,
				profiles: yield* withAppIcons(
					[
						profile("Dia", "Work"),
						profile("Dia", "Home"),
						profile("Edge", "Work"),
						profile("Firefox", "Work"),
					],
					(browser) => ["all", "own"].map((folder) => join(home, folder, `${browser}.app`)),
					(path) =>
						Effect.sync(() => {
							asked.push(path)
							// Edge is here, but its icon cannot be read.
							return path === own ? Option.some(new Uint8Array([1, 2, 3])) : Option.none()
						}),
				),
			}
		}).pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.runPromise)
		expect(profiles.map(({ id, icon }) => [id, icon])).toEqual([
			["Dia:Work", "data:image/png;base64,AQID"],
			["Dia:Home", "data:image/png;base64,AQID"],
			["Edge:Work", null],
			["Firefox:Work", null],
		])
		expect(asked.filter((path) => path === own)).toHaveLength(1)
	})
})

describe("faviconRowsIn", () => {
	it("reads the icons of the pages asked for alone", () => {
		const favicons = database()
		favicons.exec(`
			INSERT INTO icon_mapping (page_url, icon_id) VALUES ('https://a.example/', 1), ('https://b.example/', 2);
			INSERT INTO favicon_bitmaps (icon_id, image_data, width) VALUES (1, x'01', 16), (2, x'02', 16);
		`)
		expect(faviconRowsIn(favicons, ["https://a.example/"])).toEqual([
			{ page_url: "https://a.example/", width: 16, image_data: new Uint8Array([1]) },
		])
	})
})
