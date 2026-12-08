/**
 * How one of the browser's own menus (`Menu.ts`) is moved through and where it sits, kept apart from its
 * drawing so it can be tested. A menu is a column of rows; a `Submenu` row opens another column beside
 * it. The cursor is which submenus are open (`trail`, a row's place at each level down) and which row of
 * the deepest open column is highlighted.
 */
import type { MenuEntry, OpenMenu } from "@bark/protocol"
import { Match, Schema } from "effect"

export interface MenuCursor {
	/** The `Submenu` row opened at each level, from the menu itself down. */
	readonly trail: ReadonlyArray<number>
	/** The highlighted row of the deepest open column, or `null` for none. */
	readonly highlighted: number | null
}

export const NO_CURSOR: MenuCursor = { trail: [], highlighted: null }

/** The rows of the column `trail` opens: the menu's own for none, or nothing where a step is not a submenu. */
export const columnOf = (items: ReadonlyArray<MenuEntry>, trail: ReadonlyArray<number>) =>
	trail.reduce<ReadonlyArray<MenuEntry>>((rows, index) => {
		const row = rows[index]
		return row?._tag === "Submenu" ? row.items : []
	}, items)

/** Whether a row can be highlighted and chosen: an enabled action or submenu. */
const choosable = (row: MenuEntry | undefined) =>
	(row?._tag === "Action" || row?._tag === "Submenu") && row.enabled

/** The next choosable row of `rows` from `from`, round the column; from none, the first or the last. */
const stepIn = (rows: ReadonlyArray<MenuEntry>, from: number | null, by: 1 | -1): number | null => {
	const places = rows.flatMap((row, index) => (choosable(row) ? [index] : []))
	if (places.length === 0) return null
	const at = from === null ? -1 : places.indexOf(from)
	const next = at === -1 ? (by === 1 ? 0 : places.length - 1) : (at + by + places.length) % places.length
	return places[next] ?? null
}

/** Opens the submenu at `index` of the deepest column, with its first row highlighted when `highlight`. */
const open = (items: ReadonlyArray<MenuEntry>, cursor: MenuCursor, index: number, highlight: boolean) => {
	const trail = [...cursor.trail, index]
	return { trail, highlighted: highlight ? stepIn(columnOf(items, trail), null, 1) : null }
}

/** What a key does in the menu. */
export type MenuKeyOutcome =
	| { readonly _tag: "Move"; readonly cursor: MenuCursor }
	| { readonly _tag: "Choose"; readonly id: number }
	| { readonly _tag: "Dismiss" }

/** The keys a menu takes while it is open; every other key is left to the page. */
export const MenuKey = Schema.Literals([
	"ArrowUp",
	"ArrowDown",
	"ArrowLeft",
	"ArrowRight",
	"Enter",
	" ",
	"Escape",
	"Home",
	"End",
])
export type MenuKey = typeof MenuKey.Type
export const isMenuKey = Schema.is(MenuKey)

/**
 * The arrows move up and down a column, round it, skipping what cannot be chosen; Home and End go to its
 * first and last. Right, Enter or Space opens a highlighted submenu; Enter or Space chooses a highlighted
 * action. Left and Escape close the deepest submenu, and Escape with none open closes the menu.
 */
export const pressKey = (
	items: ReadonlyArray<MenuEntry>,
	cursor: MenuCursor,
	key: MenuKey,
): MenuKeyOutcome => {
	const rows = columnOf(items, cursor.trail)
	const row = cursor.highlighted === null ? undefined : rows[cursor.highlighted]
	const move = (next: MenuCursor): MenuKeyOutcome => ({ _tag: "Move", cursor: next })
	const back = (): MenuKeyOutcome =>
		cursor.trail.length === 0
			? move(cursor)
			: move({ trail: cursor.trail.slice(0, -1), highlighted: cursor.trail.at(-1) ?? null })
	const enter = (choose: boolean): MenuKeyOutcome => {
		if (cursor.highlighted === null || !choosable(row)) return move(cursor)
		if (row?._tag === "Submenu") return move(open(items, cursor, cursor.highlighted, true))
		return choose && row?._tag === "Action" ? { _tag: "Choose", id: row.id } : move(cursor)
	}
	return Match.value(key).pipe(
		Match.when("ArrowDown", () => move({ ...cursor, highlighted: stepIn(rows, cursor.highlighted, 1) })),
		Match.when("ArrowUp", () => move({ ...cursor, highlighted: stepIn(rows, cursor.highlighted, -1) })),
		Match.when("Home", () => move({ ...cursor, highlighted: stepIn(rows, null, 1) })),
		Match.when("End", () => move({ ...cursor, highlighted: stepIn(rows, null, -1) })),
		Match.when("ArrowRight", () => enter(false)),
		Match.when("Enter", () => enter(true)),
		Match.when(" ", () => enter(true)),
		Match.when("ArrowLeft", back),
		Match.when("Escape", (): MenuKeyOutcome =>
			cursor.trail.length === 0 ? { _tag: "Dismiss" } : back(),
		),
		Match.exhaustive,
	)
}

/**
 * The pointer over the row at `index` of the column at `level`: it closes the submenus deeper than that
 * column, highlights the row, and opens it when it is a submenu. A row that cannot be chosen highlights
 * nothing.
 */
export const hover = (
	items: ReadonlyArray<MenuEntry>,
	cursor: MenuCursor,
	level: number,
	index: number,
): MenuCursor => {
	const trail = cursor.trail.slice(0, level)
	const row = columnOf(items, trail)[index]
	if (!choosable(row)) return { trail, highlighted: null }
	return row?._tag === "Submenu"
		? open(items, { trail, highlighted: null }, index, false)
		: { trail, highlighted: index }
}

/** Whether the row at `index` of the column at `level` is highlighted: the row, or the submenu open from it. */
export const isHighlighted = (cursor: MenuCursor, level: number, index: number) =>
	level < cursor.trail.length
		? cursor.trail[level] === index
		: level === cursor.trail.length && cursor.highlighted === index

/*
 * The menu's measures, which `.bark-menu` in `styles.css` draws at: a column's padding, each kind of row's
 * height, the column's width, how far it stays from the window's edges and how much a submenu overlaps
 * the column it opens from.
 */
const MENU_PADDING = 5
export const MENU_ROW_HEIGHT = 28
const MENU_HEADER_HEIGHT = 26
export const MENU_SEPARATOR_HEIGHT = 9
export const MENU_WIDTH = 248
export const MENU_MARGIN = 8
export const SUBMENU_OVERLAP = 4

const rowHeight = (row: MenuEntry) =>
	Match.value(row).pipe(
		Match.tagsExhaustive({
			Action: () => MENU_ROW_HEIGHT,
			Submenu: () => MENU_ROW_HEIGHT,
			Header: () => MENU_HEADER_HEIGHT,
			Separator: () => MENU_SEPARATOR_HEIGHT,
		}),
	)

/** How tall a column of `rows` is drawn. */
export const columnHeight = (rows: ReadonlyArray<MenuEntry>) =>
	rows.reduce((sum, row) => sum + rowHeight(row), MENU_PADDING * 2)

/** Where a column's row starts, down from the column's top. */
const rowTop = (rows: ReadonlyArray<MenuEntry>, index: number) =>
	rows.slice(0, index).reduce((sum, row) => sum + rowHeight(row), MENU_PADDING)

/** A column as drawn: which level it is, its rows, and its top left corner in the window. */
export interface MenuColumn {
	readonly level: number
	readonly rows: ReadonlyArray<MenuEntry>
	readonly left: number
	readonly top: number
}

/** `start` moved back so that `size` from it ends inside `limit`, but never before the margin. */
const fit = (start: number, size: number, limit: number) =>
	Math.max(MENU_MARGIN, Math.min(start, limit - MENU_MARGIN - size))

/**
 * Where each open column goes. The menu opens with its top left at its point, or to the point's left
 * when there is no room on the right, and moves up as far as it must to end above the window's foot. A
 * submenu opens beside the row it comes from, on the right, or on the left without room there.
 */
export const columnsOf = (menu: OpenMenu, trail: ReadonlyArray<number>): ReadonlyArray<MenuColumn> => {
	const { width, height } = menu.viewport
	const firstLeft =
		menu.x + MENU_WIDTH <= width - MENU_MARGIN ? menu.x : Math.max(MENU_MARGIN, menu.x - MENU_WIDTH)
	const first: MenuColumn = {
		level: 0,
		rows: menu.items,
		left: firstLeft,
		top: fit(menu.y, columnHeight(menu.items), height),
	}
	return trail.reduce<ReadonlyArray<MenuColumn>>(
		(columns, index, level) => {
			const parent = columns.at(-1)
			const row = parent?.rows[index]
			if (parent === undefined || row?._tag !== "Submenu") return columns
			const right = parent.left + MENU_WIDTH - SUBMENU_OVERLAP
			const left =
				right + MENU_WIDTH <= width - MENU_MARGIN
					? right
					: Math.max(MENU_MARGIN, parent.left - MENU_WIDTH + SUBMENU_OVERLAP)
			const top = fit(
				parent.top + rowTop(parent.rows, index) - MENU_PADDING,
				columnHeight(row.items),
				height,
			)
			return [...columns, { level: level + 1, rows: row.items, left, top }]
		},
		[first],
	)
}
