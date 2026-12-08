/**
 * The browser's own menus (a tab's, a folder's, the site controls' "…"), drawn by the UI in the overlay's
 * view in Bark's look instead of as the system's menus. The shell keeps what each item does and sends
 * only what to draw; a choice comes back as `ShellCommand.ChooseMenuItem` with the menu's and the item's
 * ids, and Escape, a press outside or the window losing focus as `ShellCommand.DismissMenu`.
 */
import { Schema } from "effect"

/** One opening of a menu: a choice sent for a menu that has since closed or been replaced is dropped. */
export const MenuId = Schema.Int.pipe(Schema.brand("MenuId"))
export type MenuId = typeof MenuId.Type

/** A row of a menu. Each `Action`'s `id` is unique in its menu, its submenus' rows included. */
export type MenuEntry =
	| {
			readonly _tag: "Action"
			readonly id: number
			readonly label: string
			readonly enabled: boolean
			/** Drawn with a check mark when `true`, as the current choice among several; `null` for neither. */
			readonly checked: boolean | null
	  }
	/** A label that cannot be chosen, naming what follows. */
	| { readonly _tag: "Header"; readonly label: string }
	| {
			readonly _tag: "Submenu"
			readonly label: string
			readonly enabled: boolean
			readonly items: ReadonlyArray<MenuEntry>
	  }
	| { readonly _tag: "Separator" }

export const MenuEntry: Schema.Codec<MenuEntry> = Schema.Union([
	Schema.TaggedStruct("Action", {
		id: Schema.Int,
		label: Schema.String,
		enabled: Schema.Boolean,
		checked: Schema.NullOr(Schema.Boolean),
	}),
	Schema.TaggedStruct("Header", { label: Schema.String }),
	Schema.TaggedStruct("Submenu", {
		label: Schema.String,
		enabled: Schema.Boolean,
		items: Schema.Array(Schema.suspend((): Schema.Codec<MenuEntry> => MenuEntry)),
	}),
	Schema.TaggedStruct("Separator", {}),
])

/**
 * An open menu: its rows, the point in the window it opens from (its top left, unless that would put it
 * off the window), and the window's size then, which it is kept inside.
 */
export const OpenMenu = Schema.Struct({
	id: MenuId,
	/** What the menu is, for assistive technology: "Tab", "Folder", "Site". */
	label: Schema.String,
	x: Schema.Finite,
	y: Schema.Finite,
	viewport: Schema.Struct({ width: Schema.Finite, height: Schema.Finite }),
	items: Schema.Array(MenuEntry),
})
export type OpenMenu = typeof OpenMenu.Type
