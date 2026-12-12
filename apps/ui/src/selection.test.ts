import { evenSizes, SplitId, TabId } from "@bark/protocol"
import { describe, expect, it } from "vitest"
import { browserWithTabs, testTab } from "./test-shell.ts"
import { selectsAhead, stillSelecting, withActive } from "./selection.ts"

const shown = browserWithTabs([testTab("a"), testTab("b"), testTab("c")])
const id = (name: string) => TabId.make(name)

describe("selectsAhead", () => {
	it("draws another tab of the profile on screen selected at once", () => {
		expect(selectsAhead(shown, id("b"))).toBe(true)
	})

	it("leaves the tab already selected, and tabs the profile does not have, to the shell", () => {
		expect(selectsAhead(shown, id("a"))).toBe(false)
		expect(selectsAhead(shown, id("elsewhere"))).toBe(false)
	})

	it("leaves a split, the one clicked into or the one on screen, to the shell", () => {
		const split = { id: SplitId.make("s"), tabs: [id("b"), id("c")], sizes: evenSizes(2) }
		expect(selectsAhead({ ...shown, splits: [split] }, id("b"))).toBe(false)
		const onScreen = { ...shown, splits: [split], activeTabId: id("b") }
		expect(selectsAhead(onScreen, id("a"))).toBe(false)
	})
})

describe("withActive", () => {
	it("selects the tab for the address bar and for the profile's rows alike", () => {
		const drawn = withActive(shown, id("b"))
		expect(drawn.activeTabId).toBe(id("b"))
		expect(drawn.profiles.find((profile) => profile.id === shown.activeProfileId)?.activeTabId).toBe(
			id("b"),
		)
	})
})

describe("stillSelecting", () => {
	const clicked = { id: id("b"), from: id("a") }

	it("stays ahead while the shell's state still has the tab from before the click", () => {
		expect(stillSelecting(clicked, shown)).toBe(clicked)
	})

	it("lets go once the shell selects the tab", () => {
		expect(stillSelecting(clicked, { ...shown, activeTabId: id("b") })).toBeNull()
	})

	it("lets go once the shell has moved on to another tab, so a later Ctrl-Tab is not covered up", () => {
		expect(stillSelecting(clicked, { ...shown, activeTabId: id("c") })).toBeNull()
	})

	it("lets go once the tab is gone", () => {
		expect(stillSelecting(clicked, browserWithTabs([testTab("a"), testTab("c")]))).toBeNull()
		expect(stillSelecting(null, shown)).toBeNull()
	})
})
