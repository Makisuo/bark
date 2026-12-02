import { TabId, type TabZone } from "@bark/protocol"
import { describe, expect, it } from "vitest"
import { moveTab, type Placed, sidebarOrder } from "./tabs.ts"

const tab = (id: string, zone: TabZone): Placed => ({ id: TabId.make(id), zone })
const withZone = (placed: Placed, zone: TabZone): Placed => ({ ...placed, zone })
const ids = (tabs: ReadonlyArray<Placed>) => tabs.map((placed) => `${placed.zone[0]}:${placed.id}`)

const start = [tab("a", "Today"), tab("f", "Favorite"), tab("b", "Today"), tab("p", "Pinned")]

describe("sidebarOrder", () => {
	it("groups by zone and keeps the order within each", () => {
		expect(ids(sidebarOrder(start))).toEqual(["F:f", "P:p", "T:a", "T:b"])
	})
})

describe("moveTab", () => {
	it("reorders within a zone", () => {
		expect(ids(moveTab(start, TabId.make("b"), "Today", 0, withZone))).toEqual([
			"F:f",
			"P:p",
			"T:b",
			"T:a",
		])
	})

	it("pins a Today tab at the end of Pinned", () => {
		expect(ids(moveTab(start, TabId.make("a"), "Pinned", 9, withZone))).toEqual([
			"F:f",
			"P:p",
			"P:a",
			"T:b",
		])
	})

	it("moves a tab into an empty zone ahead of the zones after it", () => {
		const noPinned = [tab("a", "Today"), tab("f", "Favorite")]
		expect(ids(moveTab(noPinned, TabId.make("a"), "Pinned", 0, withZone))).toEqual(["F:f", "P:a"])
		expect(ids(moveTab([tab("a", "Today")], TabId.make("a"), "Favorite", 0, withZone))).toEqual(["F:a"])
	})

	it("leaves the order alone for an unknown tab", () => {
		expect(ids(moveTab(start, TabId.make("z"), "Today", 0, withZone))).toEqual([
			"F:f",
			"P:p",
			"T:a",
			"T:b",
		])
	})
})
