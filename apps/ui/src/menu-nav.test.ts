import { type MenuEntry, MenuId, type OpenMenu } from "@bark/protocol"
import { describe, expect, it } from "vitest"
import {
	columnHeight,
	columnsOf,
	hover,
	isHighlighted,
	isMenuKey,
	MENU_MARGIN,
	MENU_ROW_HEIGHT,
	MENU_SEPARATOR_HEIGHT,
	MENU_WIDTH,
	type MenuCursor,
	NO_CURSOR,
	pressKey,
	SUBMENU_OVERLAP,
} from "./menu-nav.ts"

const action = (id: number, label: string, enabled = true, checked: boolean | null = null): MenuEntry => ({
	_tag: "Action",
	id,
	label,
	enabled,
	checked,
})
const separator: MenuEntry = { _tag: "Separator" }

/** A tab's menu, as the shell sends it: a disabled row, a rule and a submenu with a check mark. */
const ITEMS: ReadonlyArray<MenuEntry> = [
	action(0, "Add to Favorites"),
	action(1, "Rename Tab…", false),
	separator,
	{
		_tag: "Submenu",
		label: "Move to Folder",
		enabled: true,
		items: [action(2, "Work", true, true), action(3, "Play", true, false)],
	},
	{ _tag: "Header", label: "Danger" },
	action(4, "Close Tab"),
]

const moved = (cursor: MenuCursor, key: Parameters<typeof pressKey>[2]) => {
	const outcome = pressKey(ITEMS, cursor, key)
	if (outcome._tag !== "Move") throw new Error(`expected a move, got ${outcome._tag}`)
	return outcome.cursor
}

describe("pressKey", () => {
	it("steps down and up through the rows that can be chosen, round the menu", () => {
		const first = moved(NO_CURSOR, "ArrowDown")
		expect(first).toEqual({ trail: [], highlighted: 0 })
		// The disabled row, the rule and the header are skipped.
		expect(moved(first, "ArrowDown").highlighted).toBe(3)
		expect(moved({ trail: [], highlighted: 3 }, "ArrowDown").highlighted).toBe(5)
		expect(moved({ trail: [], highlighted: 5 }, "ArrowDown").highlighted).toBe(0)
		expect(moved(NO_CURSOR, "ArrowUp").highlighted).toBe(5)
		expect(moved(first, "ArrowUp").highlighted).toBe(5)
	})

	it("goes to the first and last rows with Home and End", () => {
		expect(moved({ trail: [], highlighted: 3 }, "Home").highlighted).toBe(0)
		expect(moved({ trail: [], highlighted: 0 }, "End").highlighted).toBe(5)
	})

	it("chooses a highlighted action with Enter or Space, and nothing with none highlighted", () => {
		expect(pressKey(ITEMS, { trail: [], highlighted: 5 }, "Enter")).toEqual({ _tag: "Choose", id: 4 })
		expect(pressKey(ITEMS, { trail: [], highlighted: 0 }, " ")).toEqual({ _tag: "Choose", id: 0 })
		expect(pressKey(ITEMS, NO_CURSOR, "Enter")).toEqual({ _tag: "Move", cursor: NO_CURSOR })
	})

	it("never chooses a disabled action", () => {
		expect(pressKey(ITEMS, { trail: [], highlighted: 1 }, "Enter")._tag).toBe("Move")
	})

	it("opens a submenu with Right or Enter on its first row, and closes it with Left or Escape", () => {
		const open = moved({ trail: [], highlighted: 3 }, "ArrowRight")
		expect(open).toEqual({ trail: [3], highlighted: 0 })
		expect(moved({ trail: [], highlighted: 3 }, "Enter")).toEqual(open)
		expect(moved(open, "ArrowDown")).toEqual({ trail: [3], highlighted: 1 })
		expect(pressKey(ITEMS, { trail: [3], highlighted: 0 }, "Enter")).toEqual({ _tag: "Choose", id: 2 })
		expect(moved(open, "ArrowLeft")).toEqual({ trail: [], highlighted: 3 })
		expect(moved(open, "Escape")).toEqual({ trail: [], highlighted: 3 })
	})

	it("dismisses the menu with Escape when no submenu is open", () => {
		expect(pressKey(ITEMS, { trail: [], highlighted: 0 }, "Escape")).toEqual({ _tag: "Dismiss" })
	})

	it("does nothing with Right on an action, or Left in the menu itself", () => {
		const cursor = { trail: [], highlighted: 0 }
		expect(moved(cursor, "ArrowRight")).toEqual(cursor)
		expect(moved(cursor, "ArrowLeft")).toEqual(cursor)
	})
})

describe("isMenuKey", () => {
	it("takes the menu's keys and leaves the rest to the page", () => {
		expect(isMenuKey("ArrowDown")).toBe(true)
		expect(isMenuKey("Escape")).toBe(true)
		expect(isMenuKey("a")).toBe(false)
		expect(isMenuKey("Tab")).toBe(false)
	})
})

describe("hover", () => {
	it("highlights an action and closes any submenu deeper than its column", () => {
		expect(hover(ITEMS, { trail: [3], highlighted: 1 }, 0, 0)).toEqual({ trail: [], highlighted: 0 })
	})

	it("opens a submenu without highlighting inside it", () => {
		const open = hover(ITEMS, NO_CURSOR, 0, 3)
		expect(open).toEqual({ trail: [3], highlighted: null })
		expect(isHighlighted(open, 0, 3)).toBe(true)
		expect(hover(ITEMS, open, 1, 1)).toEqual({ trail: [3], highlighted: 1 })
	})

	it("highlights nothing over a disabled row, a rule or a header", () => {
		expect(hover(ITEMS, NO_CURSOR, 0, 1).highlighted).toBeNull()
		expect(hover(ITEMS, NO_CURSOR, 0, 2).highlighted).toBeNull()
		expect(hover(ITEMS, NO_CURSOR, 0, 4).highlighted).toBeNull()
	})
})

const menuAt = (x: number, y: number, width = 1440, height = 900): OpenMenu => ({
	id: MenuId.make(1),
	label: "Tab",
	x,
	y,
	viewport: { width, height },
	items: ITEMS,
})

describe("columnsOf", () => {
	it("opens the menu with its top left at the point when it fits", () => {
		expect(columnsOf(menuAt(100, 200), [])).toEqual([{ level: 0, rows: ITEMS, left: 100, top: 200 }])
	})

	it("opens to the point's left when there is no room on the right", () => {
		const [column] = columnsOf(menuAt(1400, 200), [])
		expect(column?.left).toBe(1400 - MENU_WIDTH)
	})

	it("moves up so that it ends above the window's foot", () => {
		const [column] = columnsOf(menuAt(100, 880), [])
		expect(column?.top).toBe(900 - MENU_MARGIN - columnHeight(ITEMS))
	})

	it("never goes past the window's top or left margin", () => {
		const [column] = columnsOf(menuAt(100, 10, 150, 60), [])
		expect(column?.left).toBe(MENU_MARGIN)
		expect(column?.top).toBe(MENU_MARGIN)
	})

	it("opens a submenu beside its row, on the right, or on the left without room", () => {
		const [, right] = columnsOf(menuAt(100, 200), [3])
		expect(right?.left).toBe(100 + MENU_WIDTH - SUBMENU_OVERLAP)
		// Its first row lines up with the row it comes from: two rows and a rule down.
		expect(right?.top).toBe(200 + 2 * MENU_ROW_HEIGHT + MENU_SEPARATOR_HEIGHT)
		const [parent, left] = columnsOf(menuAt(1100, 200), [3])
		expect(left?.left).toBe((parent?.left ?? 0) - MENU_WIDTH + SUBMENU_OVERLAP)
	})

	it("ignores a trail through a row that is not a submenu", () => {
		expect(columnsOf(menuAt(100, 200), [0])).toHaveLength(1)
	})
})
