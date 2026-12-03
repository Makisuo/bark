import { DEFAULT_PROFILE_ID, FolderId, TabId, type TabZone } from "@bark/protocol"
import { describe, expect, it } from "vitest"
import {
	describe as describePinned,
	dissolveFolder,
	folderNode,
	moveNode,
	type PinnedTree,
	placeInPath,
	removeNode,
	savedOfTree,
	settle,
	tabNode,
	tabsOf,
	treeOfSaved,
} from "./pinned.ts"
import { moveTab, type Placed } from "./tabs.ts"

const t = (id: string) => TabId.make(id)
const f = (id: string) => FolderId.make(id)
const placed = (id: string, zone: TabZone): Placed => ({ id: t(id), zone })
const withZone = (each: Placed, zone: TabZone): Placed => ({ ...each, zone })

/** Work holds a, then Docs (holding b), then c; d is at the top after it. */
const tree: PinnedTree = [
	folderNode(f("work"), "Work", [
		tabNode(t("a")),
		folderNode(f("docs"), "Docs", [tabNode(t("b"))]),
		tabNode(t("c")),
	]),
	tabNode(t("d")),
]

/** The tree as names, to compare. */
const outline = (nodes: PinnedTree): Array<unknown> =>
	nodes.map((node) => (node._tag === "Tab" ? node.id : { [node.name]: outline(node.children) }))

describe("moveNode", () => {
	it("moves a tab into a folder at a place among its children", () => {
		expect(outline(moveNode(tree, "d", f("docs"), 0))).toEqual([
			{ Work: ["a", { Docs: ["d", "b"] }, "c"] },
		])
	})

	it("moves a folder with what it holds", () => {
		expect(outline(moveNode(tree, "docs", null, 2))).toEqual([{ Work: ["a", "c"] }, "d", { Docs: ["b"] }])
	})

	it("does not move a folder into itself or one of its own", () => {
		expect(moveNode(tree, "work", f("docs"), 0)).toBe(tree)
		expect(moveNode(tree, "work", f("work"), 0)).toBe(tree)
	})
})

describe("dissolveFolder", () => {
	it("puts what the folder held where it was", () => {
		expect(outline(dissolveFolder(tree, f("work")))).toEqual(["a", { Docs: ["b"] }, "c", "d"])
	})
})

describe("settle", () => {
	const order = [
		placed("fav", "Favorite"),
		...["a", "b", "c", "d"].map((id) => placed(id, "Pinned")),
		placed("x", "Today"),
	]

	it("drops tabs that are no longer Pinned, keeping the folders", () => {
		const unpinned = order.map((each) => (each.id === "b" ? withZone(each, "Today") : each))
		expect(outline(settle(tree, unpinned).tree)).toEqual([{ Work: ["a", { Docs: [] }, "c"] }, "d"])
	})

	it("puts a tab pinned at the end at the top's end, and one pinned in the middle beside the tab before it", () => {
		const atEnd = moveTab(order, t("x"), "Pinned", Infinity, withZone)
		expect(outline(settle(tree, atEnd).tree)).toEqual([{ Work: ["a", { Docs: ["b"] }, "c"] }, "d", "x"])
		const afterB = moveTab(order, t("x"), "Pinned", 2, withZone)
		expect(outline(settle(tree, afterB).tree)).toEqual([{ Work: ["a", { Docs: ["b", "x"] }, "c"] }, "d"])
	})

	it("orders the Pinned stretch of the order as the tree has it, between Favorites and Today", () => {
		const shuffled = [
			placed("fav", "Favorite"),
			...["d", "c", "b", "a"].map((id) => placed(id, "Pinned")),
			placed("x", "Today"),
		]
		const settled = settle(moveNode(tree, "d", f("work"), 0), shuffled)
		expect(settled.order.map(({ id }) => id)).toEqual(["fav", "d", "a", "b", "c", "x"])
	})
})

describe("describe", () => {
	it("gives each folder its parent and place, and each tab its folder", () => {
		const { folders, folderOf } = describePinned(tree, DEFAULT_PROFILE_ID)
		expect(folders.map(({ id, parent, at }) => ({ id, parent, at }))).toEqual([
			{ id: "work", parent: null, at: 0 },
			{ id: "docs", parent: "work", at: 1 },
		])
		expect(Object.fromEntries(folderOf)).toEqual({ a: "work", b: "docs", c: "work" })
	})
})

describe("saving", () => {
	it("reads back the tree it writes", () => {
		const saved = savedOfTree(tree, (id, folder) => ({
			kind: "Tab" as const,
			tab: id,
			zone: "Pinned" as const,
			folder,
		}))
		expect(outline(treeOfSaved(saved))).toEqual(outline(tree))
	})

	it("reads a tab whose folder is not before it at the top", () => {
		const read = treeOfSaved([{ kind: "Tab", tab: t("a"), zone: "Pinned", folder: "gone" }])
		expect(outline(read)).toEqual(["a"])
	})

	it("leaves Favorites out of the tree", () => {
		const read = treeOfSaved([{ kind: "Tab", tab: t("a"), zone: "Favorite", folder: undefined }])
		expect(read).toEqual([])
	})
})

describe("placeInPath", () => {
	it("makes each folder of the path once, and keeps two folders of one name apart", () => {
		const made = new Map<string, FolderId>()
		let next = 0
		const newId = () => f(`new${(next += 1)}`)
		let placedTree: PinnedTree = [tabNode(t("a")), tabNode(t("b")), tabNode(t("c")), tabNode(t("d"))]
		const docs = { id: "arc-docs", name: "Docs" }
		placedTree = placeInPath(placedTree, t("a"), [docs], made, newId)
		placedTree = placeInPath(
			placedTree,
			t("b"),
			[docs, { id: "arc-drafts", name: "Drafts" }],
			made,
			newId,
		)
		placedTree = placeInPath(placedTree, t("c"), [{ id: "arc-other-docs", name: "Docs" }], made, newId)
		placedTree = placeInPath(placedTree, t("d"), [], made, newId)
		expect(outline(placedTree)).toEqual([{ Docs: ["a", { Drafts: ["b"] }] }, { Docs: ["c"] }, "d"])
		expect(tabsOf(placedTree)).toEqual(["a", "b", "c", "d"])
	})
})

describe("removeNode", () => {
	it("gives back what it took", () => {
		const { tree: rest, node } = removeNode(tree, "docs")
		expect(node?._tag).toBe("Folder")
		expect(outline(rest)).toEqual([{ Work: ["a", "c"] }, "d"])
	})
})

describe("settle beside a collapsed folder", () => {
	it("puts a tab pinned after one hidden in a collapsed folder after that folder", () => {
		const collapsed: PinnedTree = [
			folderNode(f("work"), "Work", [tabNode(t("a"))], true),
			tabNode(t("d")),
		]
		const order = [placed("a", "Pinned"), placed("x", "Pinned"), placed("d", "Pinned")]
		expect(outline(settle(collapsed, order).tree)).toEqual([{ Work: ["a"] }, "x", "d"])
	})
})
