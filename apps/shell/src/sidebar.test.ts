import type { SidebarSide } from "@bark/protocol"
import { Effect } from "effect"
import { TestClock } from "effect/testing"
import { expect, it } from "vitest"
import { savedLayout } from "./saved.ts"
import { makeSidebar } from "./sidebar.ts"

const width = 900
const setup = Effect.fnUntraced(function* (sidebarSide: SidebarSide, sidebarDelay = 0) {
	const prefs = {
		...savedLayout.read(undefined),
		addressBar: "Sidebar" as const,
		sidebarSide,
		sidebarVisible: false,
		sidebarAutoHide: true,
		sidebarDelay,
	}
	const pointer = { menu: false, overButtons: false }
	let offset: number | null = null
	const panel = { setBounds: () => {} }
	const sidebar = yield* makeSidebar({
		window: {
			contentSize: () => ({ width, height: 600 }),
			pointerInside: () => pointer.overButtons,
			setWindowButtons: (visible, x) => {
				offset = visible ? x : null
			},
		},
		drawnButtons: false,
		prefs: () => prefs,
		panel: () => panel,
		heldOpen: () => pointer.menu,
		tearingDown: () => false,
		publish: () => {},
		placeTabs: () => {
			throw new Error("Hover resized the page")
		},
	})
	return { sidebar, pointer, buttonOffset: () => offset, edge: prefs.sidebarWidth }
})

it("cancels a delayed reveal and tolerates a brief exit", () =>
	Effect.gen(function* () {
		const { sidebar } = yield* setup("Left", 500)
		sidebar.hover(true)
		yield* TestClock.adjust(300)
		sidebar.hover(false)
		sidebar.hover(true)
		yield* TestClock.adjust(499)
		expect(sidebar.floating()).toBe(false)
		yield* TestClock.adjust(1)
		expect(sidebar.floating()).toBe(true)
		sidebar.hover(false)
		yield* TestClock.adjust(100)
		sidebar.hover(true)
		yield* TestClock.adjust(100)
		expect(sidebar.floating()).toBe(true)
	}).pipe(Effect.scoped, Effect.provide(TestClock.layer()), Effect.runPromise))

it("waits for the menu and native controls to release the sidebar", () =>
	Effect.gen(function* () {
		const { sidebar, pointer } = yield* setup("Left")
		sidebar.hover(true)
		pointer.menu = true
		sidebar.blur()
		yield* TestClock.adjust(300)
		expect(sidebar.floating()).toBe(true)
		pointer.menu = false
		pointer.overButtons = true
		sidebar.dismiss()
		yield* TestClock.adjust(120)
		expect(sidebar.floating()).toBe(true)
		pointer.overButtons = false
		yield* TestClock.adjust(120)
		expect(sidebar.floating()).toBe(false)
	}).pipe(Effect.scoped, Effect.provide(TestClock.layer()), Effect.runPromise))

it.each(["Left", "Right"] as const)("keeps the native controls inside a sliding %s sidebar", (side) =>
	Effect.gen(function* () {
		const { sidebar, buttonOffset, edge } = yield* setup(side)
		const sign = side === "Left" ? -1 : 1
		sidebar.hover(true)
		expect(buttonOffset()).toBeNull()
		sidebar.slide(sign * 20, false)
		expect(buttonOffset()).toBe(side === "Left" ? 0 : width - edge + 20)
		sidebar.slide(0, true)
		expect(buttonOffset()).toBe(side === "Left" ? 0 : width - edge)
		sidebar.blur()
		// With just 60 points left, the sharing indicator cannot fit on either side.
		sidebar.slide(sign * (edge - 60), false)
		expect(buttonOffset()).toBeNull()
	}).pipe(Effect.scoped, Effect.runPromise),
)
