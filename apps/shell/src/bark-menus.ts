/**
 * The browser's own menus as the UI draws them (`@bark/protocol`'s `menu.ts`): the shell builds a menu as
 * `MenuItem`s, as for a system menu, and this splits it into the rows the UI is sent and what each row
 * runs, which the shell keeps until the menu closes. Only the rows are ever sent, never what they do.
 */
import type { MenuEntry } from "@bark/protocol"
import { Match } from "effect"
import type { MenuItem } from "@bark/engine/desktop"

export interface BuiltMenu {
	readonly entries: ReadonlyArray<MenuEntry>
	/** What each `Action` row runs, by its `id`. */
	readonly runs: ReadonlyMap<number, () => void>
}

/**
 * The rows of `items`, each `Action` numbered in order, depth first, from 0. Icons are left out, and so
 * are the system's editing items, which act on a page's selection and are not in the browser's menus.
 */
export const buildMenu = (items: ReadonlyArray<MenuItem>): BuiltMenu => {
	const runs = new Map<number, () => void>()
	const entriesOf = (each: ReadonlyArray<MenuItem>): ReadonlyArray<MenuEntry> =>
		each.flatMap((item): ReadonlyArray<MenuEntry> =>
			Match.value(item).pipe(
				Match.tagsExhaustive({
					Action: ({ label, run, enabled, checked }): ReadonlyArray<MenuEntry> => {
						const id = runs.size
						runs.set(id, run)
						return [
							{ _tag: "Action", id, label, enabled: enabled ?? true, checked: checked ?? null },
						]
					},
					Header: ({ label }): ReadonlyArray<MenuEntry> => [{ _tag: "Header", label }],
					Submenu: ({ label, items: inner, enabled }): ReadonlyArray<MenuEntry> => [
						{ _tag: "Submenu", label, enabled: enabled ?? true, items: entriesOf(inner) },
					],
					Edit: (): ReadonlyArray<MenuEntry> => [],
					Separator: (): ReadonlyArray<MenuEntry> => [{ _tag: "Separator" }],
				}),
			),
		)
	return { entries: entriesOf(items), runs }
}
