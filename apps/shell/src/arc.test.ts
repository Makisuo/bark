import { describe, expect, it } from "vitest"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { FolderId, TabId } from "@bark/protocol"
import { importPlan, parseArcSidebar } from "./arc.ts"
import { type PinnedTree, placeInPath } from "./pinned.ts"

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
					...tab("note", "arc://note/1"),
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
				favicon: "data:image/png;base64,AA==",
				folders: [],
			},
		])
	})

	it("gives each tab the folders it is in, keeps renamed titles, and drops live folders and pages not on the web", () => {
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
		const plan = importPlan(
			library,
			{ favorites: true, spaceIds: ["work"], cookies: false, extensionIds: [] },
			new Set(["https://draft.example"]),
		)
		expect({
			favorites: plan.favorites.map(({ url, title }) => ({ url, title })),
			pinned: plan.pinned.map(({ url, title }) => ({ url, title })),
			skipped: plan.skipped,
		}).toEqual({
			favorites: [{ url: "https://mail.example", title: "Saved fav" }],
			pinned: [{ url: "https://spec.example", title: "The spec" }],
			skipped: 2,
		})
	})

	it("brings nothing when nothing is chosen", () => {
		if (library === null) throw new Error("the fixture did not parse")
		expect(
			importPlan(
				library,
				{ favorites: false, spaceIds: [], cookies: false, extensionIds: [] },
				new Set(),
			),
		).toEqual({
			favorites: [],
			pinned: [],
			skipped: 0,
		})
	})
})

describe("importing Arc's folders", () => {
	it("rebuilds the chosen space's folders around the tabs that come over", () => {
		if (library === null) throw new Error("the fixture did not parse")
		const plan = importPlan(
			library,
			{ favorites: false, spaceIds: ["work"], cookies: false, extensionIds: [] },
			new Set(),
		)
		const made = new Map<string, FolderId>()
		const tree = plan.pinned.reduce<PinnedTree>(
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
