import { DEFAULT_PROFILE_ID, FolderId, type PinnedFolder, type Tab, TabId } from "@bark/protocol"
import { describe, expect, it } from "vitest"
import {
	activeWithin,
	Dragged,
	DropSlot,
	pinnedIndex,
	type PinnedRow,
	pinnedTree,
	shownTabs,
	slotOnFolder,
	slotOnPinnedTab,
} from "./pinned.ts"

const tab = (id: string, folder: string | null = null): Tab => ({
	id: TabId.make(id),
	url: `https://${id}.example`,
	title: id,
	zone: "Pinned",
	folder: folder === null ? null : FolderId.make(folder),
	favicon: null,
	tint: null,
	color: null,
	loading: false,
	canGoBack: false,
	canGoForward: false,
	audible: false,
	muted: false,
	problem: null,
	waking: false,
	asleep: false,
	snapshot: null,
	certificateError: false,
	name: null,
	pin: null,
	away: false,
})

const folder = (id: string, parent: string | null, at: number, collapsed = false): PinnedFolder => ({
	id: FolderId.make(id),
	profile: DEFAULT_PROFILE_ID,
	name: id,
	collapsed,
	parent: parent === null ? null : FolderId.make(parent),
	at,
})

const outline = (rows: ReadonlyArray<PinnedRow>): Array<unknown> =>
	rows.map((row) => (row._tag === "Tab" ? row.tab.id : { [row.folder.name]: outline(row.children) }))

// The shell's order: Work holds a, then Docs (holding b), then c; d is at the top after it.
const tabs = [tab("a", "Work"), tab("b", "Docs"), tab("c", "Work"), tab("d")]
const folders = [folder("Work", null, 0), folder("Docs", "Work", 1)]

describe("pinnedTree", () => {
	it("puts the folders among the tabs at their places", () => {
		expect(outline(pinnedTree(tabs, folders))).toEqual([{ Work: ["a", { Docs: ["b"] }, "c"] }, "d"])
	})

	it("draws an empty folder, and a tab of a folder it does not know at the top", () => {
		expect(outline(pinnedTree([tab("a", "Gone"), tab("b")], [folder("Empty", null, 1)]))).toEqual([
			"a",
			{ Empty: [] },
			"b",
		])
	})

	it("leaves out what collapsed folders hold from the tabs shown", () => {
		const rows = pinnedTree(tabs, [folder("Work", null, 0), folder("Docs", "Work", 1, true)])
		expect(shownTabs(rows).map(({ id }) => id)).toEqual(["a", "c", "d"])
	})
})

describe("dropping", () => {
	const rows = pinnedTree(tabs, folders)
	const dragging = Dragged.cases.Tab.make({ id: TabId.make("d") })

	it("folds a tab dropped on the middle of another into a folder, and lands before or after at the edges", () => {
		const target = tab("a", "Work")
		const work = FolderId.make("Work")
		expect(slotOnPinnedTab(target, work, 0, 0.1, dragging)).toEqual(
			DropSlot.cases.Pinned.make({ folder: work, index: 0 }),
		)
		expect(slotOnPinnedTab(target, work, 0, 0.5, dragging)).toEqual(
			DropSlot.cases.Onto.make({ tab: target.id }),
		)
		expect(slotOnPinnedTab(target, work, 0, 0.9, dragging)).toEqual(
			DropSlot.cases.Pinned.make({ folder: work, index: 1 }),
		)
	})

	it("never folds a drag that can't fold, such as several picked tabs, onto a tab", () => {
		const target = tab("a", "Work")
		const work = FolderId.make("Work")
		expect(slotOnPinnedTab(target, work, 0, 0.4, dragging, false)).toEqual(
			DropSlot.cases.Pinned.make({ folder: work, index: 0 }),
		)
		expect(slotOnPinnedTab(target, work, 0, 0.6, dragging, false)).toEqual(
			DropSlot.cases.Pinned.make({ folder: work, index: 1 }),
		)
	})

	it("never folds a folder onto a tab", () => {
		const moving = Dragged.cases.Folder.make({ id: FolderId.make("Docs") })
		expect(slotOnPinnedTab(tab("d"), null, 1, 0.5, moving)._tag).toBe("Pinned")
	})

	it("goes into a folder from below the top of its header", () => {
		expect(slotOnFolder(folders[1]!, 1, 0.8)).toEqual(
			DropSlot.cases.Into.make({ folder: FolderId.make("Docs") }),
		)
		expect(slotOnFolder(folders[1]!, 1, 0.1)).toEqual(
			DropSlot.cases.Pinned.make({ folder: FolderId.make("Work"), index: 1 }),
		)
	})

	it("gives the top half of a first folder's header to the place before it", () => {
		const first = folder("Top", null, 0)
		expect(slotOnFolder(first, 0, 0.45)).toEqual(DropSlot.cases.Pinned.make({ folder: null, index: 0 }))
		expect(slotOnFolder(first, 0, 0.6)).toEqual(
			DropSlot.cases.Into.make({ folder: FolderId.make("Top") }),
		)
		expect(slotOnFolder(first, 1, 0.45)).toEqual(
			DropSlot.cases.Into.make({ folder: FolderId.make("Top") }),
		)
	})

	it("counts the place without the moved row, and gives nothing for a drop where it already is", () => {
		const work = FolderId.make("Work")
		expect(pinnedIndex(rows, work, 3, ["a"])).toBe(2)
		expect(pinnedIndex(rows, work, 0, ["a"])).toBeNull()
		expect(pinnedIndex(rows, work, 1, ["a"])).toBeNull()
		expect(pinnedIndex(rows, work, 0, ["d"])).toBe(0)
	})

	it("counts the place without every tab of a split, which moves as one", () => {
		// Pinned is A B X Y, with A and B a split.
		const flat = pinnedTree([tab("A"), tab("B"), tab("X"), tab("Y")], [])
		expect(pinnedIndex(flat, null, 3, ["A", "B"])).toBe(1)
		expect(pinnedIndex(flat, null, 2, ["A", "B"])).toBeNull()
		expect(pinnedIndex(flat, null, 0, ["A", "B"])).toBeNull()
	})
})

describe("activeWithin", () => {
	it("finds the active tab inside nested folders, with its folder and place", () => {
		const found = activeWithin(pinnedTree(tabs, folders), TabId.make("b"))
		expect(found && { id: found.tab.id, folder: found.folder, index: found.index }).toEqual({
			id: "b",
			folder: "Docs",
			index: 0,
		})
		expect(activeWithin(pinnedTree(tabs, folders), null)).toBeUndefined()
	})

	it("puts a drop on the bottom of a collapsed folder after it", () => {
		expect(slotOnFolder(folder("Work", null, 0, true), 0, 0.9)).toEqual(
			DropSlot.cases.Pinned.make({ folder: null, index: 1 }),
		)
	})
})
