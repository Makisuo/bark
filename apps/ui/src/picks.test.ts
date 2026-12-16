import { TabId } from "@bark/protocol"
import { describe, expect, it } from "vitest"
import { inOrder, keptPicks, NO_PICKS, pick, pickedWith } from "./picks.ts"

const a = TabId.make("a")
const b = TabId.make("b")
const c = TabId.make("c")
const d = TabId.make("d")
const e = TabId.make("e")
const order = [a, b, c, d, e]

describe("picks", () => {
	it("picks the open tab along with the first ⌘-clicked one, and toggles after that", () => {
		const first = pick(NO_PICKS, order, b, d, "Toggle")
		expect(first).toEqual({ ids: [b, d], anchor: d })
		const second = pick(first, order, b, a, "Toggle")
		expect(inOrder(second, order)).toEqual([a, b, d])
		expect(pick(second, order, b, b, "Toggle").ids).toEqual([d, a])
	})

	it("extends with ⇧-click from the anchor, or from the open tab", () => {
		expect(pick(NO_PICKS, order, b, d, "Range").ids).toEqual([b, c, d])
		const toggled = pick(NO_PICKS, order, a, e, "Toggle")
		expect(inOrder(pick(toggled, order, a, c, "Range"), order)).toEqual([a, c, d, e])
	})

	it("ends the picks when the last is ⌘-clicked away, so the next ⇧-click starts from the open tab", () => {
		const one = { ids: [b], anchor: b }
		expect(pick(one, order, b, b, "Toggle")).toEqual(NO_PICKS)
		expect(pick(NO_PICKS, order, d, c, "Range").ids).toEqual([d, c])
	})

	it("ranges from the first ⇧-clicked row when the open tab cannot be picked", () => {
		const favorite = TabId.make("favorite")
		const first = pick(NO_PICKS, order, favorite, b, "Range")
		expect(first).toEqual({ ids: [b], anchor: b })
		expect(inOrder(pick(first, order, favorite, d, "Range"), order)).toEqual([b, c, d])
	})

	it("leaves rows it cannot pick, such as a Favorite, alone", () => {
		expect(pick(NO_PICKS, order, a, TabId.make("favorite"), "Toggle")).toBe(NO_PICKS)
	})

	it("lets go of tabs that left the list", () => {
		const picks = { ids: [a, c, e], anchor: e }
		expect(keptPicks(picks, order)).toBe(picks)
		expect(keptPicks(picks, [a, b, c, d])).toEqual({ ids: [a, c], anchor: null })
		expect(keptPicks(picks, [b, d])).toEqual(NO_PICKS)
	})

	it("drags and opens the menu on every pick only from a picked row", () => {
		const picks = { ids: [d, a], anchor: a }
		expect(pickedWith(picks, order, a)).toEqual([a, d])
		expect(pickedWith(picks, order, b)).toBeUndefined()
		expect(pickedWith({ ids: [a], anchor: a }, order, a)).toBeUndefined()
	})
})
