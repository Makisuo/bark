import { describe, expect, it } from "vitest"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { FolderId, TabId } from "@bark/protocol"
import {
	archiveHomes,
	archiveLanding,
	importPlan,
	latestArchived,
	MAX_IMPORTED_TITLE,
	MAX_IMPORTED_URL,
	keepsImportedAddress,
	parseArcArchive,
	parseArcSidebar,
	spaceHomes,
	splitSizes,
} from "./arc.ts"
import { type PinnedTree, placeInPath } from "@bark/browser-state/pinned"

const tab = (id: string, url: string, title: string | null = null) => [
	id,
	{ id, title, childrenIds: [], data: { tab: { savedURL: url, savedTitle: `Saved ${id}` } } },
]
const list = (id: string, title: string, childrenIds: ReadonlyArray<string>) => [
	id,
	{ id, title, childrenIds, data: { list: {} } },
]
const liveFolder = (id: string, title: string, childrenIds: ReadonlyArray<string>) => [
	id,
	{ id, title, childrenIds, data: { list: { automaticLiveFolderData: { dataSource: { github: {} } } } } },
]
const container = (id: string, childrenIds: ReadonlyArray<string>) => [
	id,
	{ id, title: null, childrenIds, data: { itemContainer: {} } },
]

const red = { red: 1, green: 0, blue: 0, alpha: 1, colorSpace: "sRGB" }
const blue = { red: 0, green: 0, blue: 1, alpha: 1, colorSpace: "sRGB" }

const file = JSON.stringify({
	sidebar: {
		containers: [
			{ global: {} },
			{
				topAppsContainerIDs: [{ default: true }, "top"],
				spaces: [
					"work",
					{
						id: "work",
						title: "Work",
						containerIDs: ["unpinned", "work-today", "pinned", "work-pinned"],
						customInfo: {
							iconType: { emoji_v2: "🛠️" },
							windowTheme: {
								background: { single: { _0: { style: { baseColors: [red, blue] } } } },
							},
						},
					},
					"home",
					{ id: "home", containerIDs: ["pinned", "home-pinned"] },
				],
				items: [
					...container("top", ["fav"]),
					...tab("fav", "https://mail.example"),
					...container("work-pinned", ["docs", "note", "loose", "prs"]),
					...liveFolder("prs", "My PRs", ["pr"]),
					...tab("pr", "https://github.com/acme/app/pull/1"),
					...list("docs", "Docs", ["spec", "inner"]),
					...tab("spec", "https://spec.example", "The spec"),
					...list("inner", "Drafts", ["draft"]),
					...tab("draft", "https://draft.example"),
					...tab("note", "about:blank"),
					...tab("loose", "https://mail.example"),
					...container("home-pinned", []),
				],
			},
		],
	},
})

const library = parseArcSidebar(file, (id) => (id === "fav" ? "data:image/png;base64,AA==" : null))

describe("parseArcSidebar", () => {
	it("reads the Favorites with their cached icons", () => {
		expect(library?.favorites).toEqual([
			{
				id: "fav",
				url: "https://mail.example",
				title: "Saved fav",
				pinnedTitle: "Saved fav",
				favicon: "data:image/png;base64,AA==",
				folders: [],
			},
		])
	})

	it("gives each tab the folders it is in, keeps renamed titles, and drops live folders and blank pages", () => {
		const work = library?.spaces[0]
		expect(work?.pinned.map(({ url, title, folders }) => ({ url, title, folders }))).toEqual([
			{ url: "https://spec.example", title: "The spec", folders: [{ id: "docs", name: "Docs" }] },
			{
				url: "https://draft.example",
				title: "Saved draft",
				folders: [
					{ id: "docs", name: "Docs" },
					{ id: "inner", name: "Drafts" },
				],
			},
			{ url: "https://mail.example", title: "Saved loose", folders: [] },
		])
	})

	it("keeps Arc's pinned page for each tab: its saved URL, and its saved title under a renamed one", () => {
		const spec = library?.spaces[0]?.pinned[0]
		expect(spec).toMatchObject({
			url: "https://spec.example",
			title: "The spec",
			pinnedTitle: "Saved spec",
		})
	})

	it("reads a space's name, emoji and gradient, and names an unnamed one", () => {
		expect(library?.spaces.map(({ title, icon, colors }) => ({ title, icon, colors }))).toEqual([
			{ title: "Work", icon: "🛠️", colors: ["#ff0000", "#0000ff"] },
			{ title: "Space", icon: null, colors: [] },
		])
	})

	it.each([
		["text that is not JSON", "{"],
		["JSON with no sidebar", JSON.stringify({ version: 1 })],
		["a sidebar with no spaces", JSON.stringify({ sidebar: { containers: [{ global: {} }] } })],
	])("reads %s as no library", (_name, text) => {
		expect(parseArcSidebar(text, () => null)).toBeNull()
	})
})

describe("importPlan", () => {
	it("opens each URL once, skipping what Bark has and the spaces not chosen", () => {
		if (library === null) throw new Error("the fixture did not parse")
		const taken = new Set(["https://draft.example"])
		const plan = importPlan(
			library,
			{ favorites: true, spaceIds: ["work"], archive: false, cookies: false, extensionIds: [] },
			() => taken,
		)
		expect({
			favorites: plan.favorites.map(({ url, title }) => ({ url, title })),
			spaces: plan.spaces.map(({ space, pinned }) => [space.id, pinned.map(({ url }) => url)]),
			skipped: plan.skipped,
		}).toEqual({
			favorites: [{ url: "https://mail.example", title: "Saved fav" }],
			spaces: [["work", ["https://spec.example"]]],
			skipped: 2,
		})
	})

	it("keeps each space's tabs apart, bringing a URL once to each profile", () => {
		if (library === null) throw new Error("the fixture did not parse")
		const perSpace = new Map<string | null, Set<string>>()
		const plan = importPlan(
			library,
			{
				favorites: false,
				spaceIds: ["work", "home"],
				archive: false,
				cookies: false,
				extensionIds: [],
			},
			(spaceId) => {
				const known = perSpace.get(spaceId) ?? new Set<string>()
				perSpace.set(spaceId, known)
				return known
			},
		)
		expect(plan.spaces.map(({ space, pinned }) => [space.id, pinned.length > 0])).toEqual([
			["work", true],
			["home", false],
		])
		expect(plan.skipped).toBe(0)
	})

	it("brings nothing when nothing is chosen", () => {
		if (library === null) throw new Error("the fixture did not parse")
		expect(
			importPlan(
				library,
				{ favorites: false, spaceIds: [], archive: false, cookies: false, extensionIds: [] },
				() => new Set(),
			),
		).toEqual({
			favorites: [],
			spaces: [],
			skipped: 0,
		})
	})
})

describe("spaceHomes", () => {
	const space = (id: string, title: string) => ({
		id,
		title,
		icon: null,
		colors: [],
		pinned: [],
		today: [],
	})
	const main = { name: "Main" }
	const work = { name: "work" }

	it("sends a space to the profile of its name, the first other one to the profile on screen, the rest to new ones", () => {
		const homes = spaceHomes(
			[space("a", "Personal"), space("b", "Work"), space("c", "Side")],
			[main, work],
			main,
		)
		expect([...homes]).toEqual([
			["a", main],
			["b", work],
			["c", null],
		])
	})

	it("makes a new profile for each when the profile on screen is one a space is named after", () => {
		const homes = spaceHomes([space("a", "Personal"), space("b", "Main")], [main], main)
		expect([...homes]).toEqual([
			["a", null],
			["b", main],
		])
	})
})

describe("importing Arc's folders", () => {
	it("rebuilds the chosen space's folders around the tabs that come over", () => {
		if (library === null) throw new Error("the fixture did not parse")
		const plan = importPlan(
			library,
			{ favorites: false, spaceIds: ["work"], archive: false, cookies: false, extensionIds: [] },
			() => new Set(),
		)
		const made = new Map<string, FolderId>()
		const tree = (plan.spaces[0]?.pinned ?? []).reduce<PinnedTree>(
			(each, item, index) =>
				placeInPath(each, TabId.make(String(index)), item.folders, made, () =>
					FolderId.make(`folder-${made.size}`),
				),
			[],
		)
		const outline = (nodes: PinnedTree): Array<unknown> =>
			nodes.map((node) => (node._tag === "Tab" ? node.id : { [node.name]: outline(node.children) }))
		expect(outline(tree)).toEqual([{ Docs: ["0", { Drafts: ["1"] }] }, "2"])
	})
})

describe("Arc for Windows' sidebar", () => {
	it("reads the library from the container that has it, past an empty one", () => {
		const text = readFileSync(
			join(import.meta.dirname, "fixtures", "StorableSidebar.windows.json"),
			"utf8",
		)
		const sidebar = parseArcSidebar(text, () => null)
		expect(sidebar?.favorites.map((item) => item.url)).toEqual(["https://mail.example"])
		expect(sidebar?.spaces.map((space) => [space.title, space.colors])).toEqual([["Home", ["#ff0000"]]])
		expect(
			sidebar?.spaces[0]?.pinned.map((item) => [item.title, item.folders.map((folder) => folder.name)]),
		).toEqual([
			["Blog", ["Reading"]],
			["Saved news", []],
		])
	})
})

describe("Arc's split views", () => {
	const text = readFileSync(join(import.meta.dirname, "fixtures", "StorableSidebar.splits.json"), "utf8")
	const pinned = parseArcSidebar(text, () => null)?.spaces[0]?.pinned ?? []

	it("come over as their panes in Arc's order, each marked with its split and its share", () => {
		expect(
			pinned.map(({ url, split, folders }) => [url, split, folders.map(({ name }) => name)]),
		).toEqual([
			["https://example.com/docs", { id: "work-split", share: 0.3835 }, []],
			["https://example.com/tracker", { id: "work-split", share: 0.6165 }, []],
			["https://example.com/board", { id: "work-vsplit", share: 0.5 }, ["Projects"]],
			["https://example.com/specs", { id: "work-vsplit", share: null }, ["Projects"]],
			["https://example.com/chat", { id: "work-vsplit", share: null }, ["Projects"]],
			["https://example.com/alone", undefined, []],
			["file:///Users/fixture/notes.html", undefined, []],
			["chrome-extension://abcdefghijklmnopabcdefghijklmnop/options.html", undefined, []],
		])
	})

	it("give the panes Arc kept no share for what the others leave, evenly", () => {
		expect(splitSizes([0.3835, 0.6165])).toEqual([0.3835, 0.6165])
		expect(splitSizes([0.5, null, null])).toEqual([0.5, 0.25, 0.25])
		expect(splitSizes([null, null])).toEqual([0.5, 0.5])
		expect(splitSizes([1.2, null])).toEqual([0.5, 0.5])
		expect(splitSizes([2, 6])).toEqual([0.25, 0.75])
		expect(splitSizes([0, 0.5])).toEqual([0.5, 0.5])
		expect(splitSizes([-0.5, 1.5])).toEqual([0.5, 0.5])
	})

	it("give no pane less than a tenth of the width, the others making room in proportion", () => {
		const rounded = (sizes: ReadonlyArray<number>) => sizes.map((size) => Number(size.toFixed(4)))
		expect(rounded(splitSizes([0.999, null]))).toEqual([0.9, 0.1])
		expect(rounded(splitSizes([0.02, 0.18, 0.8]))).toEqual([0.1, 0.1653, 0.7347])
		expect(rounded(splitSizes([0.01, 0.01, 0.98]))).toEqual([0.1, 0.1, 0.8])
		expect(splitSizes([1e308, 1e308])).toEqual([0.5, 0.5])
	})

	it("bring a URL open in two panes of one split twice, and still once elsewhere", () => {
		const pane = (id: string, url: string) => ({
			id,
			url,
			title: url,
			favicon: null,
			folders: [],
			split: { id: "split", share: null },
		})
		const plan = importPlan(
			{
				favorites: [],
				spaces: [
					{
						id: "work",
						title: "Work",
						icon: null,
						colors: [],
						pinned: [
							pane("a", "https://same.example"),
							pane("b", "https://same.example"),
							{ id: "c", url: "https://same.example", title: "", favicon: null, folders: [] },
						],
						today: [],
					},
				],
			},
			{ favorites: false, spaceIds: ["work"], archive: false, cookies: false, extensionIds: [] },
			() => new Set(),
		)
		expect(plan.spaces[0]?.pinned.map(({ id }) => id)).toEqual(["a", "b"])
		expect(plan.skipped).toBe(1)
	})

	it("read a split Arc kept no widths for at even widths, and flatten a tab group into its tabs", () => {
		const sidebar = (data: Readonly<Record<string, unknown>>) =>
			JSON.stringify({
				sidebar: {
					containers: [
						{
							spaces: ["s", { id: "s", containerIDs: ["pinned", "p"] }],
							items: [
								...container("p", ["group"]),
								"group",
								{ id: "group", title: null, childrenIds: ["a", "b"], data },
								...tab("a", "https://a.example"),
								...tab("b", "https://b.example"),
							],
						},
					],
				},
			})
		const panes = (data: Readonly<Record<string, unknown>>) =>
			parseArcSidebar(sidebar(data), () => null)?.spaces[0]?.pinned.map(({ url, split }) => [
				url,
				split,
			])
		expect(panes({ splitView: { itemWidthFactors: null, focusItemID: null } })).toEqual([
			["https://a.example", { id: "group", share: null }],
			["https://b.example", { id: "group", share: null }],
		])
		for (const splitView of [{ itemWidthFactors: {} }, { itemWidthFactors: "0.5" }, "kept oddly"])
			expect(panes({ splitView })).toEqual([
				["https://a.example", { id: "group", share: null }],
				["https://b.example", { id: "group", share: null }],
			])
		expect(panes({ tabGroup: {} })).toEqual([
			["https://a.example", undefined],
			["https://b.example", undefined],
		])
	})
})

describe("keepsImportedAddress", () => {
	it.each([
		"https://example.com/",
		"file:///Users/fixture/notes.html",
		"chrome-extension://abcdefghijklmnopabcdefghijklmnop/options.html",
		"HTTPS://EXAMPLE.COM/",
		"http://newtab/",
	])("keeps %s", (url) => expect(keepsImportedAddress(url)).toBe(true))

	it.each([
		"",
		" about:blank ",
		"about:newtab",
		"chrome://newtab/",
		"blob:https://example.com/5b1e",
		"arc://boosts",
		"javascript:alert(1)",
		"bark://settings",
		"bark-widget://runtime/",
		"bark-mod-ui://panel/",
		"\u0001bark://settings",
		"java\nscript:alert(1)",
		"chrome://new-tab-page/",
		"about:blank#top",
		"data:text/html,<script>alert(1)</script>",
		"DATA:text/html;base64,PHNjcmlwdD4=",
		"vbscript:msgbox(1)",
		"filesystem:https://example.com/temporary/a",
		"view-source:https://example.com/",
		"chrome://crash",
		"chrome://gpucrash",
		"devtools://devtools/bundled/inspector.html",
		"mailto:someone@example.com",
		"foo",
	])("leaves out %j", (url) => expect(keepsImportedAddress(url)).toBe(false))
})

describe("Arc's Today tabs and Archive", () => {
	const folder = join(import.meta.dirname, "fixtures", "arc-today")
	const sidebar = parseArcSidebar(readFileSync(join(folder, "StorableSidebar.json"), "utf8"), () => null)
	const now = Date.UTC(2026, 11, 16)
	const archive = parseArcArchive(readFileSync(join(folder, "StorableArchiveItems.json"), "utf8"), now)

	it("reads each space's Today tabs in Arc's order, a split among them, and leaves out what can't open", () => {
		expect(
			sidebar?.spaces.map(({ title, today }) => [
				title,
				today.map(({ url, split }) => [url, split?.id]),
			]),
		).toEqual([
			[
				"Work",
				[
					["https://example.com/standup", undefined],
					["https://example.com/review/42", undefined],
					["https://example.com/design", "work-tsplit"],
					["https://example.com/spec", "work-tsplit"],
					["https://example.com/board", undefined],
				],
			],
			["Home", [["https://example.com/recipes", undefined]]],
		])
	})

	it("brings a folder of Today's tabs as the tabs in it, Today having no folders", () => {
		const text = readFileSync(join(folder, "StorableSidebar.json"), "utf8")
		const record = (id: string, parentID: string, childrenIds: Array<string>, data: unknown) => ({
			id,
			title: id === "home-tf" ? "Reading" : null,
			parentID,
			childrenIds,
			data,
		})
		// BOUNDARY: the fixture is Arc's own JSON, given one more record the way Arc writes a folder.
		const json: { sidebar: { containers: Array<{ items?: Array<unknown> }> } } = JSON.parse(text)
		const items = json.sidebar.containers[1]?.items ?? []
		const homeToday = items.find(
			(each): each is { id: string; childrenIds: Array<string> } =>
				typeof each === "object" && each !== null && "id" in each && each.id === "home-today",
		)
		homeToday?.childrenIds.push("home-tf")
		items.push(
			"home-tf",
			record("home-tf", "home-today", ["home-tf1"], { list: {} }),
			"home-tf1",
			record("home-tf1", "home-tf", [], {
				tab: { savedURL: "https://example.com/article", savedTitle: "Article" },
			}),
		)
		const home = parseArcSidebar(JSON.stringify(json), () => null)?.spaces.find(({ id }) => id === "home")
		expect(home?.today.map(({ url, folders }) => [url, folders])).toEqual([
			["https://example.com/recipes", []],
			["https://example.com/article", []],
		])
	})

	it("skips a Today tab whose address the profile has, its own pinned tabs included", () => {
		if (sidebar === null) throw new Error("the fixture did not parse")
		const taken = new Set<string>()
		const plan = importPlan(
			sidebar,
			{ favorites: false, spaceIds: ["work"], archive: false, cookies: false, extensionIds: [] },
			() => taken,
		)
		expect(plan.spaces[0]?.today.map(({ url }) => url)).not.toContain("https://example.com/board")
		expect(plan.skipped).toBe(1)
	})

	it("leaves out a Today tab the profile has archived since, but not a pinned tab", () => {
		if (sidebar === null) throw new Error("the fixture did not parse")
		const archived = new Set(["https://example.com/standup", "https://example.com/board"])
		const plan = importPlan(
			sidebar,
			{ favorites: false, spaceIds: ["work"], archive: false, cookies: false, extensionIds: [] },
			() => new Set(),
			() => archived,
		)
		expect(plan.spaces[0]?.pinned.map(({ url }) => url)).toEqual(["https://example.com/board"])
		expect(plan.spaces[0]?.today.map(({ url }) => url)).not.toContain("https://example.com/standup")
		expect(plan.skipped).toBe(2)
	})

	it("reads the Archive newest first, with when, why and from which space, leaving out what can't open", () => {
		expect(archive).toEqual([
			{
				id: "a2",
				url: "https://example.com/old/home",
				title: "Old home page",
				archivedAt: Date.UTC(2001, 0, 1) + 799995000 * 1000,
				// Archived by hand, not swept away by Clear.
				reason: "Archived",
				spaceId: "home",
			},
			{
				id: "a1",
				url: "https://example.com/old/work",
				title: "Old work page",
				archivedAt: Date.UTC(2001, 0, 1) + 799990000 * 1000,
				reason: "Archived",
				spaceId: "work",
			},
			expect.objectContaining({ id: "a3", spaceId: "gone" }),
			expect.objectContaining({ id: "a4", spaceId: null }),
			// Arc's Clear button swept it from a Little Arc window, which is no space.
			expect.objectContaining({ id: "a7", reason: "Cleared", spaceId: null }),
			expect.objectContaining({ id: "a8", reason: "Archived", spaceId: null }),
		])
	})

	it("reads the newest 10,000 of a bigger Archive", () => {
		const items = Array.from({ length: 10_050 }, (_, at) => ({
			sidebarItem: { id: `i${at}`, data: { tab: { savedURL: `https://example.com/${at}` } } },
			reason: "auto",
			archivedAt: at,
		}))
		const read = parseArcArchive(JSON.stringify({ items }), now) ?? []
		expect(read).toHaveLength(10_000)
		expect(read[0]?.id).toBe("i10049")
		expect(read.at(-1)?.id).toBe("i50")
	})

	it("leaves out an archived tab from before Arc or after now, and one whose address is too long", () => {
		const entry = (id: string, archivedAt: number, url = `https://example.com/${id}`) => ({
			sidebarItem: { id, data: { tab: { savedURL: url } } },
			reason: "auto",
			archivedAt,
		})
		const nowInArc = (now - Date.UTC(2001, 0, 1)) / 1000
		const read = parseArcArchive(
			JSON.stringify({
				items: [
					entry("ok", 1),
					entry("skewed", nowInArc + 60 * 60),
					entry("far", 1e20),
					entry("huge", 1e308),
					entry("before", -1),
					entry("tomorrow+", nowInArc + 2 * 24 * 60 * 60),
					entry("long", 2, `https://example.com/${"a".repeat(MAX_IMPORTED_URL)}`),
				],
			}),
			now,
		)
		expect(read?.map(({ id }) => id)).toEqual(["skewed", "ok"])
	})

	it("cuts a title past the longest an import keeps", () => {
		const read = parseArcArchive(
			JSON.stringify({
				items: [
					{
						sidebarItem: {
							id: "t",
							title: "x".repeat(MAX_IMPORTED_TITLE * 2),
							data: { tab: { savedURL: "https://example.com/t" } },
						},
						reason: "auto",
						archivedAt: 1,
					},
				],
			}),
			now,
		)
		expect(read?.[0]?.title).toHaveLength(MAX_IMPORTED_TITLE)
	})

	it("reads text that is not Arc's Archive as none", () => {
		expect(parseArcArchive("{", now)).toBeNull()
		expect(parseArcArchive(JSON.stringify({ version: 1 }), now)).toBeNull()
	})

	it("sends each archived tab where its space goes, one of no known space to the profile on screen", () => {
		if (sidebar === null || archive === null) throw new Error("the fixtures did not parse")
		const homes = archiveHomes(archive, sidebar.spaces, ["work"])
		expect([...homes].map(([home, tabs]) => [home, tabs.map(({ id }) => id)])).toEqual([
			["work", ["a1"]],
			[null, ["a3", "a4", "a7", "a8"]],
		])
	})

	it("sends the archived tabs of a space the sheet could not offer, having no tabs left, to the profile on screen", () => {
		if (sidebar === null || archive === null) throw new Error("the fixtures did not parse")
		const spaces = sidebar.spaces.map((space) => (space.id === "home" ? { ...space, today: [] } : space))
		const homes = archiveHomes(archive, spaces, ["work"])
		expect([...homes].map(([home, tabs]) => [home, tabs.map(({ id }) => id)])).toEqual([
			[null, ["a2", "a3", "a4", "a7", "a8"]],
			["work", ["a1"]],
		])
	})

	it("keeps the newest of each address, up to the limit, newest first", () => {
		const tab = (id: string, url: string, archivedAt: number) => ({
			id,
			url,
			title: id,
			archivedAt,
			reason: "Archived" as const,
			spaceId: null,
		})
		const kept = latestArchived(
			[
				tab("old", "https://a.example/", 1),
				tab("b", "https://b.example/", 2),
				tab("new", "https://a.example/", 3),
				tab("c", "https://c.example/", 0),
			],
			2,
		)
		expect(kept.map(({ id }) => id)).toEqual(["new", "b"])
	})

	describe("archiveLanding", () => {
		const personal = { name: "Personal", private: false }
		const own = (count: number) =>
			Array.from({ length: count }, (_, n) => ({ url: `https://own${n}.example/` }))
		const landing = (
			current: { readonly name: string; readonly private: boolean },
			archiveOf: (profile: { readonly name: string }) => ReadonlyArray<{ readonly url: string }>,
			profiles = [current],
		) => {
			if (sidebar === null || archive === null) throw new Error("the fixtures did not parse")
			return archiveLanding(sidebar.spaces, archive, profiles, current, archiveOf)
		}

		it("counts each archived tab that would land: Work's and no space's on screen, Home's in a new profile", () => {
			expect(landing(personal, () => [])).toBe(6)
		})

		it("counts only the room a profile near its 500 has left, and none in a full one", () => {
			expect(landing(personal, () => own(498))).toBe(2 + 1)
			expect(landing(personal, () => own(500))).toBe(0 + 1)
			// An address the profile has archived itself is not counted again.
			expect(landing(personal, () => [{ url: "https://example.com/old/work" }])).toBe(5)
		})

		it("counts against the Archive of the profile each space goes to, and an address once in it", () => {
			const home = { name: "Home", private: false }
			// Home's 1 goes to the Home profile, whose Archive is full.
			expect(landing(personal, (profile) => (profile === home ? own(500) : []), [personal, home])).toBe(
				5,
			)
			// One address archived from Work and again from no space lands once on screen.
			const work = archive?.find(({ id }) => id === "a1")
			if (sidebar === null || archive === null || work === undefined)
				throw new Error("the fixtures did not parse")
			const twice = [
				...archive,
				{ ...work, id: "again", spaceId: null, archivedAt: work.archivedAt - 1 },
			]
			expect(archiveLanding(sidebar.spaces, twice, [personal], personal, () => [])).toBe(6)
		})

		it("counts none with the Private profile on screen, and never sends a space to it", () => {
			const privateOne = { name: "Private", private: true }
			expect(landing(privateOne, () => [])).toBe(0)
			const homeIsPrivate = { name: "Home", private: true }
			// Home goes to a new profile, not the private one named after it, whose Archive is full.
			expect(
				landing(personal, (profile) => (profile === homeIsPrivate ? own(500) : []), [
					personal,
					homeIsPrivate,
				]),
			).toBe(6)
		})
	})
})
