import { describe, it, expect } from "vitest"
import { FolderId, SplitId, TabId, type TabZone } from "@bark/protocol"
import {
	MAIN_WINDOW,
	makeBrowserStore,
	type ChangeSet,
	selectedIn,
	shownAnywhereOf,
	shownIdsOf,
	WindowId,
} from "./store.ts"
import { folderNode, tabNode, tabsOf } from "./pinned.ts"

const first = TabId.make("a")
const second = TabId.make("b")
const third = TabId.make("c")
const splitId = SplitId.make("split")
const seeded = () => {
	const changes: ChangeSet[] = []
	const store = makeBrowserStore((change) => changes.push(change))
	for (const id of [first, second, third])
		store.dispatch({ _tag: "Insert", id, zone: "Today", index: Infinity })
	store.dispatch({ _tag: "Select", window: MAIN_WINDOW, id: first })
	return { store, changes }
}
describe("Profile browser state", () => {
	it("opens a tab at its place in its zone, past the zone's end or before its start alike", () => {
		const { store } = seeded()
		const open = (id: string, zone: TabZone, index: number) =>
			store.dispatch({ _tag: "Insert", id: TabId.make(id), zone, index })
		open("p1", "Pinned", 4)
		open("f1", "Favorite", Infinity)
		open("p2", "Pinned", Infinity)
		open("p0", "Pinned", -1)
		open("t1", "Today", 1)
		expect(store.state.order.map(({ id }) => id)).toEqual(["f1", "p0", "p1", "p2", "a", "t1", "b", "c"])
		expect(tabsOf(store.state.pinnedTree)).toEqual(["p0", "p1", "p2"])
	})

	it("puts the first Pinned tab before empty folders, and the next one after them", () => {
		const { store } = seeded()
		const folder = folderNode(FolderId.make("empty"), "Empty")
		store.dispatch({ _tag: "SetPinned", tree: [folder] })
		const [p1, p2] = [TabId.make("p1"), TabId.make("p2")]
		store.dispatch({ _tag: "Insert", id: p1, zone: "Pinned", index: Infinity })
		store.dispatch({ _tag: "Insert", id: p2, zone: "Pinned", index: Infinity })
		expect(store.state.pinnedTree).toEqual([tabNode(p1), folder, tabNode(p2)])
	})

	it("brings a split a tab opened into together again when a Pinned tab opens", () => {
		const { store } = seeded()
		store.dispatch({ _tag: "Split", window: MAIN_WINDOW, id: second, side: "Right", splitId })
		store.dispatch({ _tag: "Insert", id: TabId.make("between"), zone: "Today", index: 1 })
		for (const id of ["p1", "p2"])
			store.dispatch({ _tag: "Insert", id: TabId.make(id), zone: "Pinned", index: Infinity })
		expect(store.state.order.map(({ id }) => id)).toEqual(["p1", "p2", "a", "b", "between", "c"])
	})

	it("splits a lone page the way its drop edge says, and inserts or replaces panes by place", () => {
		const { store } = seeded()
		const fourth = TabId.make("d")
		store.dispatch({ _tag: "Insert", id: fourth, zone: "Today", index: Infinity })
		// A drop on a lone page's top stacks the new pane above it.
		store.dispatch({
			_tag: "SplitAt",
			window: MAIN_WINDOW,
			id: second,
			index: 0,
			orientation: "Vertical",
			splitId,
		})
		expect(store.state.splits[0]).toMatchObject({ tabs: [second, first], orientation: "Vertical" })
		// A split keeps its direction, and a drop between two panes lands between them.
		store.dispatch({
			_tag: "SplitAt",
			window: MAIN_WINDOW,
			id: third,
			index: 1,
			orientation: "Horizontal",
			splitId,
		})
		expect(store.state.splits[0]).toMatchObject({ tabs: [second, third, first], orientation: "Vertical" })
		// A pane moved further along lands where it was dropped.
		store.dispatch({
			_tag: "SplitAt",
			window: MAIN_WINDOW,
			id: second,
			index: 3,
			orientation: "Vertical",
			splitId,
		})
		expect(store.state.splits[0]?.tabs).toEqual([third, first, second])
		store.dispatch({ _tag: "Resize", id: splitId, sizes: [0.5, 0.3, 0.2] })
		// A tab dropped on a pane's middle takes its place and share; that pane is a tab of its own again.
		expect(store.dispatch({ _tag: "Replace", window: MAIN_WINDOW, id: fourth, index: 1 })).toBe(true)
		expect(store.state.splits[0]).toMatchObject({ tabs: [third, fourth, second], sizes: [0.5, 0.3, 0.2] })
		expect(store.state.order.map((placed) => placed.id)).toEqual([third, fourth, second, first])
		// The shell focuses the tab dropped in; a pane dropped on another's middle trades places with it.
		store.dispatch({ _tag: "Select", window: MAIN_WINDOW, id: fourth })
		store.dispatch({ _tag: "Replace", window: MAIN_WINDOW, id: second, index: 0 })
		expect(store.state.splits[0]?.tabs).toEqual([second, fourth, third])
		expect(store.dispatch({ _tag: "Replace", window: MAIN_WINDOW, id: second, index: 9 })).toBe(false)
	})

	it("flips a split's orientation and keeps it as tabs join, leave and swap", () => {
		const { store } = seeded()
		store.dispatch({ _tag: "Split", window: MAIN_WINDOW, id: second, side: "Right", splitId })
		expect(store.state.splits[0]?.orientation).toBe("Horizontal")
		expect(store.dispatch({ _tag: "Orient", id: splitId, orientation: "Vertical" })).toBe(true)
		expect(store.dispatch({ _tag: "Orient", id: splitId, orientation: "Vertical" })).toBe(false)
		store.dispatch({
			_tag: "Split",
			window: MAIN_WINDOW,
			id: third,
			side: "Right",
			splitId: SplitId.make("other"),
		})
		expect(store.state.splits).toEqual([
			{
				id: splitId,
				tabs: [first, second, third],
				sizes: [1 / 3, 1 / 3, 1 / 3],
				orientation: "Vertical",
			},
		])
		store.dispatch({ _tag: "Resize", id: splitId, sizes: [0.5, 0.3, 0.2] })
		expect(store.dispatch({ _tag: "Swap", a: first, b: third })).toBe(true)
		// The places keep their shares; the pages trade them.
		expect(store.state.splits[0]).toMatchObject({
			tabs: [third, second, first],
			sizes: [0.5, 0.3, 0.2],
			orientation: "Vertical",
		})
		expect(store.state.order.map((placed) => placed.id)).toEqual([third, second, first])
		expect(store.dispatch({ _tag: "Swap", a: first, b: TabId.make("elsewhere") })).toBe(false)
		store.dispatch({ _tag: "Select", window: MAIN_WINDOW, id: second })
		store.dispatch({ _tag: "Leave", id: second })
		expect(store.state.splits[0]).toMatchObject({ tabs: [third, first], orientation: "Vertical" })
		// The focused pane left, so its neighbour has the focus and the split stays on screen.
		expect(selectedIn(store.state, MAIN_WINDOW)).toBe(first)
		store.dispatch({ _tag: "Leave", id: first })
		expect(store.state.splits).toEqual([])
	})

	it("ignores stale selections and split sizes without changing the revision", () => {
		const { store, changes } = seeded()
		const initial = store.state
		expect(store.dispatch({ _tag: "Select", window: MAIN_WINDOW, id: TabId.make("unknown") })).toBe(false)
		expect(store.dispatch({ _tag: "Resize", id: splitId, sizes: [1] })).toBe(false)
		expect(store.state).toBe(initial)
		store.dispatch({ _tag: "Select", window: MAIN_WINDOW, id: third })
		expect(selectedIn(initial, MAIN_WINDOW)).toBe(first)
		expect(changes.at(-1)).toEqual({ revision: 5, selection: true, tabs: true, closed: false })
	})
	it("moves a whole split into a folder, then focuses the adjacent pane on close", () => {
		const { store, changes } = seeded()
		store.dispatch({ _tag: "Split", window: MAIN_WINDOW, id: third, side: "Right", splitId })
		const before = store.state
		expect(shownIdsOf(before, MAIN_WINDOW)).toEqual([first, third])
		store.dispatch({
			_tag: "SetPinned",
			tree: [folderNode(FolderId.make("docs"), "Docs", [tabNode(first)])],
			pin: [first],
		})
		expect(tabsOf(store.state.pinnedTree)).toEqual([first, third])
		expect(before.pinnedTree).toEqual([])
		store.dispatch({
			_tag: "Close",
			id: first,
			keep: false,
			closed: { index: 0, url: "https://first.example", zone: "Pinned", history: null },
		})
		expect(selectedIn(store.state, MAIN_WINDOW)).toBe(third)
		expect(store.state.splits).toEqual([])
		expect(changes.at(-1)).toMatchObject({ tabs: true, closed: true, selection: true })
		store.dispatch({ _tag: "Insert", id: first, zone: "Pinned", index: Infinity })
		store.dispatch({ _tag: "Reopen", id: first })
		expect(store.state.closed).toEqual([])
		expect(store.state.order.map((row) => row.id)).toEqual([first, third, second])
	})
	it("preserves a pin moved into a Today split", () => {
		const { store, changes } = seeded()
		store.dispatch({ _tag: "Move", ids: [third], zone: "Pinned", index: 0 })
		const before = store.state
		store.dispatch({ _tag: "Split", window: MAIN_WINDOW, id: third, side: "Right", splitId })
		expect(changes.at(-1)?.pinsBefore).toBe(before)
		expect(tabsOf(store.state.pinnedTree)).toEqual([])
	})
	it("preserves the pinned row when closing only its page", () => {
		const { store } = seeded()
		store.dispatch({ _tag: "Move", ids: [first], zone: "Pinned", index: 0 })
		store.dispatch({ _tag: "Close", id: first, keep: true })
		expect(tabsOf(store.state.pinnedTree)).toEqual([first])
		expect(selectedIn(store.state, MAIN_WINDOW)).toBe(second)
		expect(store.state.closed).toHaveLength(0)
	})
	it("joins pinned tabs in a folder into a split at their shares, without changing the selection", () => {
		const { store } = seeded()
		const docs = FolderId.make("docs")
		store.dispatch({
			_tag: "SetPinned",
			tree: [folderNode(docs, "Docs", [tabNode(second), tabNode(third)])],
			pin: [second, third],
		})
		store.dispatch({
			_tag: "Join",
			split: {
				id: splitId,
				tabs: [second, third],
				sizes: [0.38, 0.62],
				orientation: "Vertical",
			},
		})
		// A stacked split comes over stacked.
		expect(store.state.splits).toEqual([
			{ id: splitId, tabs: [second, third], sizes: [0.38, 0.62], orientation: "Vertical" },
		])
		expect(store.state.pinnedTree).toEqual([folderNode(docs, "Docs", [tabNode(second), tabNode(third)])])
		expect(selectedIn(store.state, MAIN_WINDOW)).toBe(first)
	})
	it("makes no split of Favorites, of one tab, of tabs in two zones or of a tab in a split already", () => {
		const { store } = seeded()
		store.dispatch({ _tag: "Move", ids: [second], zone: "Favorite", index: 0 })
		const join = (tabs: ReadonlyArray<TabId>, id = splitId) =>
			store.dispatch({
				_tag: "Join",
				split: { id, tabs, sizes: tabs.map(() => 1), orientation: "Horizontal" },
			})
		expect(join([first, second])).toBe(false)
		expect(join([first])).toBe(false)
		store.dispatch({ _tag: "Move", ids: [second], zone: "Today", index: Infinity })
		expect(join([first, third])).toBe(true)
		expect(join([second, third], SplitId.make("other"))).toBe(false)
		expect(store.state.splits).toEqual([
			{ id: splitId, tabs: [first, third], sizes: [0.5, 0.5], orientation: "Horizontal" },
		])
		const more = ["d", "e"].map((id) => TabId.make(id))
		for (const id of more) store.dispatch({ _tag: "Insert", id, zone: "Today", index: Infinity })
		expect(join(more)).toBe(false)
		store.dispatch({ _tag: "Separate", id: splitId })
		expect(join([first, first])).toBe(false)
		expect(join([first, second, third, ...more])).toBe(false)
		expect(store.state.splits).toEqual([])
	})
	it("shows the tab it is told to in place of a closing one, or none, but keeps a split's other pane", () => {
		const { store } = seeded()
		store.dispatch({ _tag: "Move", ids: [first], zone: "Pinned", index: 0 })
		store.dispatch({ _tag: "Close", id: first, keep: true, next: third })
		expect(selectedIn(store.state, MAIN_WINDOW)).toBe(third)
		store.dispatch({ _tag: "Close", id: third, keep: false, next: null })
		expect(selectedIn(store.state, MAIN_WINDOW)).toBeNull()
		store.dispatch({ _tag: "Select", window: MAIN_WINDOW, id: first })
		store.dispatch({ _tag: "Split", window: MAIN_WINDOW, id: second, side: "Right", splitId })
		store.dispatch({ _tag: "Close", id: first, keep: true, next: null })
		expect(selectedIn(store.state, MAIN_WINDOW)).toBe(second)
	})
	it("moves several picked tabs next to each other, each with its split", () => {
		const { store } = seeded()
		const fourth = TabId.make("d")
		store.dispatch({ _tag: "Insert", id: fourth, zone: "Today", index: Infinity })
		store.dispatch({ _tag: "Split", window: MAIN_WINDOW, id: second, side: "Right", splitId })
		const order = () => store.state.order.map((row) => `${row.zone}:${row.id}`)
		expect(order()).toEqual(["Today:a", "Today:b", "Today:c", "Today:d"])
		store.dispatch({ _tag: "Move", ids: [fourth, first], zone: "Pinned", index: 0 })
		expect(order()).toEqual(["Pinned:d", "Pinned:a", "Pinned:b", "Today:c"])
		expect(store.state.splits[0]?.tabs).toEqual([first, second])
		expect(tabsOf(store.state.pinnedTree)).toEqual([fourth, first, second])
	})
})

describe("Selection in two windows", () => {
	const other = WindowId.make("other")
	/** `first` selected in the main window, `inOther` in the other. */
	const twoWindows = (inOther: TabId) => {
		const { store, changes } = seeded()
		store.dispatch({ _tag: "Select", window: other, id: inOther })
		const selected = () => [selectedIn(store.state, MAIN_WINDOW), selectedIn(store.state, other)]
		return { store, changes, selected }
	}

	it("selects a tab in one window without changing the other", () => {
		const { store, changes, selected } = twoWindows(second)
		expect(selected()).toEqual([first, second])
		expect(changes.at(-1)).toMatchObject({ selection: true, tabs: true })
		store.dispatch({ _tag: "Select", window: MAIN_WINDOW, id: third })
		expect(selected()).toEqual([third, second])
		expect(store.dispatch({ _tag: "Select", window: other, id: second })).toBe(false)
		expect(selectedIn(store.state, WindowId.make("unknown"))).toBeNull()
	})

	it("replaces a closing tab in every window that had it selected, and in no other", () => {
		const both = twoWindows(first)
		both.store.dispatch({ _tag: "Close", id: first, keep: false, next: third })
		expect(both.selected()).toEqual([third, third])
		const one = twoWindows(second)
		one.store.dispatch({ _tag: "Close", id: second, keep: false })
		expect(one.selected()).toEqual([first, third])
		one.store.dispatch({ _tag: "Close", id: third, keep: false, next: null })
		expect(one.selected()).toEqual([first, null])
	})

	it("splits with the tab its window has selected, and hands both windows a leaving pane's neighbour", () => {
		const { store, selected } = twoWindows(second)
		store.dispatch({ _tag: "Split", window: other, id: third, side: "Right", splitId })
		expect(store.state.splits[0]?.tabs).toEqual([second, third])
		expect(selected()).toEqual([first, second])
		expect(shownIdsOf(store.state, MAIN_WINDOW)).toEqual([first])
		expect(shownIdsOf(store.state, other)).toEqual([second, third])
		expect(shownAnywhereOf(store.state)).toEqual([first, second, third])
		// The main window shows no split, so there is no pane in it to replace.
		expect(store.dispatch({ _tag: "Replace", window: MAIN_WINDOW, id: first, index: 0 })).toBe(false)
		store.dispatch({ _tag: "Select", window: MAIN_WINDOW, id: second })
		store.dispatch({ _tag: "Leave", id: second })
		expect(selected()).toEqual([third, third])
	})

	it("restores and syncs into one window, leaving the other's tab selected", () => {
		const { store, selected } = twoWindows(second)
		const { pinnedTree, splits, closed } = store.state
		store.dispatch({
			_tag: "Restore",
			window: MAIN_WINDOW,
			id: third,
			state: { pinnedTree, splits, closed },
		})
		expect(selected()).toEqual([third, second])
		store.dispatch({ _tag: "Close", id: third, keep: false, next: null })
		store.dispatch({ _tag: "SyncPins", window: MAIN_WINDOW, tree: [], removed: new Set() })
		expect(selected()).toEqual([first, second])
	})
})
