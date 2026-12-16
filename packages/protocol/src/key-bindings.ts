/**
 * The user's changes to Bark's shortcuts (Settings ▸ Shortcuts), as `BrowserState` carries them and
 * `keybindings.json` keeps them. What they mean is `shortcuts.ts`'s.
 */
import { Schema } from "effect"

/** Arc's three choices, as its Settings ▸ Shortcuts names them (`overrideWebView`, `promptAfterConsumedByWebView`, `low`). */
export const ShortcutPriority = Schema.Literals(["PreferBark", "UseBoth", "PreferWebsites"])
export type ShortcutPriority = typeof ShortcutPriority.Type

/**
 * What the user changed, by action id: an action missing from `keys` has Bark's keys, and one there with
 * `null` has none. One missing from `priorities` has its default priority.
 */
export const KeyBindings = Schema.Struct({
	keys: Schema.Record(Schema.String, Schema.NullOr(Schema.String)),
	priorities: Schema.Record(Schema.String, ShortcutPriority),
})
export type KeyBindings = typeof KeyBindings.Type

export const NO_KEY_BINDINGS: KeyBindings = { keys: {}, priorities: {} }
