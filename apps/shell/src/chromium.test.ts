import { describe, expect, it } from "vitest"
import { FolderId, TabId } from "@bark/protocol"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import {
	bookmarksOfFiles,
	bookmarksPlan,
	faviconsOf,
	historyOf,
	parseBookmarks,
	placeBookmarks,
	profilesOf,
} from "./chromium.ts"
import { folderNode, type PinnedTree, tabNode } from "@bark/browser-state/pinned"

const FIXTURES = join(import.meta.dirname, "fixtures")
const fixture = (name: string) => readFileSync(join(FIXTURES, name), "utf8")

describe("profilesOf", () => {
	it("lists Local State's profiles, the default first, named as the browser names them", () => {
		expect(profilesOf(fixture("LocalState.json"))).toEqual([
			{ dir: "Default", name: "Person 1" },
			{ dir: "Profile 1", name: "Work" },
			{ dir: "Profile 3", name: "Profile 3" },
		])
	})

	it("has the one default profile without a Local State Bark can read", () => {
		expect(profilesOf(null)).toEqual([{ dir: "Default", name: "Default" }])
		expect(profilesOf("{ not json")).toEqual([{ dir: "Default", name: "Default" }])
	})
})

describe("parseBookmarks", () => {
	const bookmarks = parseBookmarks(fixture("Bookmarks.json"), "Chrome") ?? []
	const pathOf = (url: string) =>
		bookmarks.find((bookmark) => bookmark.url === url)?.folders.map((folder) => folder.name)

	it("puts the bar at the top of the browser's folder, and Other Bookmarks in a folder of its own", () => {
		expect(bookmarks.map((bookmark) => bookmark.url)).toEqual([
			"https://mail.example.com/",
			"https://docs.example.com/",
			"https://design.example.com/",
			"https://recipes.example.com/",
			"https://mail.example.com/",
		])
		expect(pathOf("https://mail.example.com/")).toEqual(["Imported from Chrome"])
		expect(pathOf("https://design.example.com/")).toEqual(["Imported from Chrome", "Work", "Design"])
		expect(pathOf("https://recipes.example.com/")).toEqual(["Imported from Chrome", "Other bookmarks"])
	})

	it("names an untitled bookmark by its address, and leaves bookmarklets out", () => {
		expect(bookmarks.find((bookmark) => bookmark.url === "https://design.example.com/")?.title).toBe(
			"https://design.example.com/",
		)
		expect(bookmarks.some((bookmark) => bookmark.url.startsWith("javascript:"))).toBe(false)
	})

	it("is null for a file that is not bookmarks", () => {
		expect(parseBookmarks("[]", "Chrome")).toBeNull()
		expect(parseBookmarks("nope", "Chrome")).toBeNull()
	})
})

describe("bookmarksOfFiles", () => {
	// promise: feedback#2
	it("brings the account's bookmarks into the same folders as the local ones", () => {
		const { bookmarks, unreadable } = bookmarksOfFiles(
			[fixture("Bookmarks.linux.json"), fixture("AccountBookmarks.json")],
			"Chrome",
		)
		expect(unreadable).toBe(false)
		expect(bookmarks.map(({ url, folders }) => [url, folders.map(({ name }) => name)])).toEqual([
			["https://wiki.archlinux.org/", ["Imported from Chrome"]],
			["https://github.com/", ["Imported from Chrome", "Dev"]],
			["https://mail.example.com/inbox", ["Imported from Chrome"]],
			["https://news.example.com/", ["Imported from Chrome", "Reading"]],
			["https://recipes.example.com/", ["Imported from Chrome", "Other bookmarks"]],
		])
	})

	it("keeps what one file has when another cannot be read, and says one could not", () => {
		const { bookmarks, unreadable } = bookmarksOfFiles([null, fixture("AccountBookmarks.json")], "Chrome")
		expect(unreadable).toBe(true)
		expect(bookmarks).toHaveLength(3)
		expect(bookmarksOfFiles(["nope"], "Chrome")).toEqual({ bookmarks: [], unreadable: true })
		expect(bookmarksOfFiles([], "Chrome")).toEqual({ bookmarks: [], unreadable: false })
	})
})

describe("bookmarksPlan", () => {
	const bookmarks = parseBookmarks(fixture("Bookmarks.json"), "Edge") ?? []

	it("adds each address once and skips what the profile has a tab on", () => {
		const plan = bookmarksPlan(bookmarks, new Set(["https://docs.example.com/"]))
		expect(plan.add.map((bookmark) => bookmark.url)).toEqual([
			"https://mail.example.com/",
			"https://design.example.com/",
			"https://recipes.example.com/",
		])
		expect(plan.skipped).toBe(1)
	})
})

describe("placeBookmarks", () => {
	const bookmarks = parseBookmarks(fixture("Bookmarks.json"), "Brave") ?? []
	const placed = bookmarksPlan(bookmarks, new Set()).add.map((bookmark, index) => ({
		tab: TabId.make(`tab-${index}`),
		folders: bookmark.folders,
	}))
	let next = 0
	const newId = () => FolderId.make(`folder-${next++}`)

	it("makes the browser's folder, collapsed, with the bookmarks' folders in it", () => {
		next = 0
		const tree = placeBookmarks([tabNode(TabId.make("mine"))], placed, newId)
		expect(tree).toEqual([
			tabNode(TabId.make("mine")),
			folderNode(
				FolderId.make("folder-0"),
				"Imported from Brave",
				[
					tabNode(TabId.make("tab-0")),
					folderNode(FolderId.make("folder-1"), "Work", [
						tabNode(TabId.make("tab-1")),
						folderNode(FolderId.make("folder-2"), "Design", [tabNode(TabId.make("tab-2"))]),
					]),
					folderNode(FolderId.make("folder-3"), "Other bookmarks", [tabNode(TabId.make("tab-3"))]),
				],
				true,
			),
		])
	})

	it("fills the folders an earlier import made rather than making them again", () => {
		const earlier: PinnedTree = [
			folderNode(FolderId.make("kept"), "Imported from Brave", [
				folderNode(FolderId.make("work"), "Work", [tabNode(TabId.make("old"))]),
			]),
		]
		next = 0
		const tree = placeBookmarks(earlier, placed.slice(1, 2), newId)
		expect(tree).toEqual([
			folderNode(FolderId.make("kept"), "Imported from Brave", [
				folderNode(FolderId.make("work"), "Work", [
					tabNode(TabId.make("old")),
					tabNode(TabId.make("tab-1")),
				]),
			]),
		])
	})
})

describe("historyOf", () => {
	it("reads Chrome's times, keeps web pages only, and puts the newest first", () => {
		// 2024-01-01T00:00:00Z in milliseconds from 1601.
		const at = 1_704_067_200_000 + 11_644_473_600_000
		const entries = historyOf([
			{ url: "https://old.example/", title: "Old", visit_count: 3, last_visit: at },
			{ url: "chrome://newtab/", title: "New Tab", visit_count: 9, last_visit: at + 5000 },
			{ url: "https://new.example/", title: "New", visit_count: 0, last_visit: at + 1000 },
		])
		expect(entries).toEqual([
			{
				url: "https://new.example/",
				title: "New",
				favicon: null,
				lastVisit: 1_704_067_201_000,
				visits: 1,
			},
			{
				url: "https://old.example/",
				title: "Old",
				favicon: null,
				lastVisit: 1_704_067_200_000,
				visits: 3,
			},
		])
	})
})

describe("faviconsOf", () => {
	it("takes each page's icon nearest the sidebar's size, as a data URL", () => {
		const icons = faviconsOf([
			{ page_url: "https://a.example/", width: 16, image_data: new Uint8Array([1]) },
			{ page_url: "https://a.example/", width: 32, image_data: new Uint8Array([2]) },
			{ page_url: "https://a.example/", width: 64, image_data: new Uint8Array([3]) },
			{ page_url: "https://b.example/", width: 16, image_data: new Uint8Array([4]) },
			{ page_url: "https://c.example/", width: 16, image_data: new Uint8Array([]) },
		])
		expect(icons.get("https://a.example/")).toBe("data:image/png;base64,Ag==")
		expect(icons.get("https://b.example/")).toBe("data:image/png;base64,BA==")
		expect(icons.has("https://c.example/")).toBe(false)
	})
})
