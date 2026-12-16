import { describe, it, expect } from "vitest"
import { FolderId, SplitId, TabId } from "@bark/protocol"
import { makeBrowserStore, type ChangeSet, shownIdsOf } from "./store.ts"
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
	store.dispatch({ _tag: "Select", id: first })
	return { store, changes }
}
describe("Profile browser state", () => {
	it("ignores stale selections and split sizes without changing the revision", () => {
		const { store, changes } = seeded()
		const initial = store.state
		expect(store.dispatch({ _tag: "Select", id: TabId.make("unknown") })).toBe(false)
		expect(store.dispatch({ _tag: "Resize", id: splitId, sizes: [1] })).toBe(false)
		expect(store.state).toBe(initial)
		store.dispatch({ _tag: "Select", id: third })
		expect(initial.activeTabId).toBe(first)
		expect(changes.at(-1)).toEqual({ revision: 5, selection: true, tabs: true, closed: false })
	})
	it("moves a whole split into a folder, then focuses the adjacent pane on close", () => {
		const { store, changes } = seeded()
		store.dispatch({ _tag: "Split", id: third, side: "Right", splitId })
		const before = store.state
		expect(shownIdsOf(before)).toEqual([first, third])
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
		expect(store.state.activeTabId).toBe(third)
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
		store.dispatch({ _tag: "Split", id: third, side: "Right", splitId })
		expect(changes.at(-1)?.pinsBefore).toBe(before)
		expect(tabsOf(store.state.pinnedTree)).toEqual([])
	})
	it("preserves the pinned row when closing only its page", () => {
		const { store } = seeded()
		store.dispatch({ _tag: "Move", ids: [first], zone: "Pinned", index: 0 })
		store.dispatch({ _tag: "Close", id: first, keep: true })
		expect(tabsOf(store.state.pinnedTree)).toEqual([first])
		expect(store.state.activeTabId).toBe(second)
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
		store.dispatch({ _tag: "Join", split: { id: splitId, tabs: [second, third], sizes: [0.38, 0.62] } })
		expect(store.state.splits).toEqual([{ id: splitId, tabs: [second, third], sizes: [0.38, 0.62] }])
		expect(store.state.pinnedTree).toEqual([folderNode(docs, "Docs", [tabNode(second), tabNode(third)])])
		expect(store.state.activeTabId).toBe(first)
	})
	it("makes no split of Favorites, of one tab, of tabs in two zones or of a tab in a split already", () => {
		const { store } = seeded()
		store.dispatch({ _tag: "Move", ids: [second], zone: "Favorite", index: 0 })
		const join = (tabs: ReadonlyArray<TabId>, id = splitId) =>
			store.dispatch({ _tag: "Join", split: { id, tabs, sizes: tabs.map(() => 1) } })
		expect(join([first, second])).toBe(false)
		expect(join([first])).toBe(false)
		store.dispatch({ _tag: "Move", ids: [second], zone: "Today", index: Infinity })
		expect(join([first, third])).toBe(true)
		expect(join([second, third], SplitId.make("other"))).toBe(false)
		expect(store.state.splits).toEqual([{ id: splitId, tabs: [first, third], sizes: [0.5, 0.5] }])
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
		expect(store.state.activeTabId).toBe(third)
		store.dispatch({ _tag: "Close", id: third, keep: false, next: null })
		expect(store.state.activeTabId).toBeNull()
		store.dispatch({ _tag: "Select", id: first })
		store.dispatch({ _tag: "Split", id: second, side: "Right", splitId })
		store.dispatch({ _tag: "Close", id: first, keep: true, next: null })
		expect(store.state.activeTabId).toBe(second)
	})
	it("moves several picked tabs next to each other, each with its split", () => {
		const { store } = seeded()
		const fourth = TabId.make("d")
		store.dispatch({ _tag: "Insert", id: fourth, zone: "Today", index: Infinity })
		store.dispatch({ _tag: "Split", id: second, side: "Right", splitId })
		const order = () => store.state.order.map((row) => `${row.zone}:${row.id}`)
		expect(order()).toEqual(["Today:a", "Today:b", "Today:c", "Today:d"])
		store.dispatch({ _tag: "Move", ids: [fourth, first], zone: "Pinned", index: 0 })
		expect(order()).toEqual(["Pinned:d", "Pinned:a", "Pinned:b", "Today:c"])
		expect(store.state.splits[0]?.tabs).toEqual([first, second])
		expect(tabsOf(store.state.pinnedTree)).toEqual([fourth, first, second])
	})
})
