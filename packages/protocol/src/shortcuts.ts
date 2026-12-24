/**
 * Who a shortcut's keys belong to, and which keys each action has once the user has changed them (Settings ▸
 * Shortcuts), after Arc's. `ACTIONS` holds Bark's defaults; `KeyBindings` holds only what the user changed,
 * kept in `keybindings.json`.
 *
 * A key reaches Bark twice around a page that has the keyboard: before the page sees it, and again if the page
 * left it alone. Each action's priority says which of the two is Bark's: Prefer Bark takes the key first;
 * Prefer Websites only takes what the page left; Use Both gives the page the first press, and when the page
 * keeps it, offers the next press to Bark ("Press ⌘W again to Close Tab"). Keys typed in Bark's own views
 * are always Bark's.
 */
import { Match, Schema } from "effect"
import { ACTIONS, ActionId, actionOf } from "./actions.ts"
import { KeyBindings, ShortcutPriority } from "./key-bindings.ts"

export { KeyBindings, NO_KEY_BINDINGS, ShortcutPriority } from "./key-bindings.ts"

export const SHORTCUT_PRIORITIES: ReadonlyArray<ShortcutPriority> = ShortcutPriority.literals

export const shortcutPriorityLabel = Match.type<ShortcutPriority>().pipe(
	Match.when("PreferBark", () => "Prefer Bark"),
	Match.when("UseBoth", () => "Use Both"),
	Match.when("PreferWebsites", () => "Prefer Websites"),
	Match.exhaustive,
)

export const shortcutPriorityDescription = Match.type<ShortcutPriority>().pipe(
	Match.when("PreferBark", () => "When shortcuts conflict, Bark wins."),
	Match.when(
		"UseBoth",
		() => "Press once to use the website’s shortcut. Press it twice to use Bark’s shortcut.",
	),
	Match.when("PreferWebsites", () => "When shortcuts conflict, the website wins."),
	Match.exhaustive,
)

/**
 * The actions whose keys Bark takes before the page by default, as Chrome reserves its own: the ones that
 * manage tabs, windows and profiles, which a page has no business keeping. Every other shortcut (⌘F, ⌘P,
 * ⌘Z…) is the page's first, so Google Docs' find and VS Code's quick open keep working.
 */
export const PREFER_BARK_BY_DEFAULT: ReadonlySet<ActionId> = new Set<ActionId>([
	"NewTab",
	"OpenLocation",
	"CloseTab",
	"ReopenClosedTab",
	"NewLittleArc",
	"NewPrivateProfile",
	"ToggleSidebar",
	"NextTab",
	"PreviousTab",
	"RecentTab",
	"RecentTabBackward",
	"NextProfile",
	"PreviousProfile",
	"ClearToday",
	"OpenDevTools",
	"OpenUiDevTools",
	"ShowSettings",
	"SplitView",
	"CopyUrl",
	"CopyMarkdownUrl",
	"ToggleFullScreen",
])

export const defaultPriority = (id: ActionId): ShortcutPriority =>
	PREFER_BARK_BY_DEFAULT.has(id) ? "PreferBark" : "PreferWebsites"

const own = (record: Readonly<Record<string, unknown>>, key: string) => Object.hasOwn(record, key)

/** The action's keys as macOS writes them (`⇧⌘C`), or `null` when it has none. */
export const shortcutOf = (id: ActionId, bindings: KeyBindings): string | null =>
	own(bindings.keys, id) ? (bindings.keys[id] ?? null) : actionOf(id).shortcut

export const priorityOf = (id: ActionId, bindings: KeyBindings): ShortcutPriority =>
	bindings.priorities[id] ?? defaultPriority(id)

/** Whether the user changed the action's keys or its priority. */
export const shortcutChanged = (id: ActionId, bindings: KeyBindings): boolean =>
	own(bindings.keys, id) || own(bindings.priorities, id)

export interface BoundShortcut {
	readonly id: ActionId
	readonly keys: string
	readonly priority: ShortcutPriority
}

/** Every action that has keys now, with who gets them first. */
export const boundShortcuts = (bindings: KeyBindings): ReadonlyArray<BoundShortcut> =>
	ACTIONS.flatMap(({ id }) => {
		const keys = shortcutOf(id, bindings)
		return keys === null ? [] : [{ id, keys, priority: priorityOf(id, bindings) }]
	})

/** The action that has these keys now. */
export const actionOnKeys = (keys: string, bindings: KeyBindings): ActionId | undefined =>
	ACTIONS.find(({ id }) => shortcutOf(id, bindings) === keys)?.id

/** What moves the caret in a text field, or deletes, with any modifier: ⌘← goes to the line's start. */
const CARET_KEYS: ReadonlySet<string> = new Set(["←", "→", "↑", "↓", "⌫"])

/**
 * The letters macOS edits text with while ⌃ is held, in every text field (its `StandardKeyBinding.dict`): ⌃A
 * and ⌃E go to the line's ends, ⌃K deletes to its end. With ⇧ too, they select.
 */
const CONTROL_EDITING_KEYS: ReadonlySet<string> = new Set("ABDEFHKLNOPTVY")

const editsText = (keys: string): boolean => {
	const { modifiers, key } = chordOf(keys)
	if (CARET_KEYS.has(key)) return true
	return (modifiers === "⌃" || modifiers === "⌃⇧") && CONTROL_EDITING_KEYS.has(key.toUpperCase())
}

/**
 * The extensions' buttons that have keys now, by their keys. The keys are the ones an extension's manifest asks
 * for, so Bark's own actions, the keys no shortcut may take, the ones that edit text, and the extension listed
 * first come before it.
 */
export const extensionShortcuts = <Each extends { readonly shortcut?: string }>(
	extensions: ReadonlyArray<Each>,
	bindings: KeyBindings,
): ReadonlyMap<string, Each> => {
	const taken = new Map<string, Each>()
	for (const extension of extensions) {
		const keys = extension.shortcut
		if (keys === undefined || taken.has(keys) || unbindableReason(keys) !== null) continue
		if (editsText(keys)) continue
		if (actionOnKeys(keys, bindings) === undefined) taken.set(keys, extension)
	}
	return taken
}

const MODIFIERS = "⌃⌥⇧⌘"

/** Splits `⌥⇧⌘C` into its modifiers, in macOS's order, and its key. */
export const chordOf = (keys: string): { readonly modifiers: string; readonly key: string } => {
	const glyphs = Array.from(keys)
	const at = glyphs.findIndex((glyph) => !MODIFIERS.includes(glyph))
	const split = at === -1 ? glyphs.length : at
	const held = new Set(glyphs.slice(0, split))
	return {
		modifiers: Array.from(MODIFIERS)
			.filter((glyph) => held.has(glyph))
			.join(""),
		key: glyphs.slice(split).join(""),
	}
}

/**
 * Keys no action may take: what the system's own menu items keep (Quit, Hide, Minimize), the numbered keys
 * that go to a tab or a profile, and the key Bark keeps for itself (⌃⌥⌘N opens the page in a Little Arc).
 * ⌃` is not among them: it is Bark's only while the tab switcher is open, and a page's otherwise.
 */
const SYSTEM_KEYS: ReadonlySet<string> = new Set([
	"⌘Q",
	"⌘H",
	"⌥⌘H",
	"⌘M",
	"⌃⌥⌘N",
	...Array.from({ length: 9 }, (_, n) => `⌘${n + 1}`),
	...Array.from({ length: 9 }, (_, n) => `⌃${n + 1}`),
])

/**
 * The keys every text field edits with: Cut, Copy, Paste, Select All, Undo and Redo. As a shortcut they would
 * stop doing so in the address bar, the palette and Settings.
 */
const EDITING_KEYS: ReadonlySet<string> = new Set(["⌘X", "⌘C", "⌘V", "⌘A", "⌘Z", "⇧⌘Z"])

/** Keys that type nothing a shortcut could show: control characters (⌘Escape, ⌘Return) and AppKit's function keys. */
const UNPRINTABLE = /[\u0000-\u001f\u007f\uf700-\uf8ff]/

/**
 * Why these keys cannot be a shortcut, or `null` when they can: a shortcut holds ⌘ or ⌃ and one key, so typing
 * stays typing, and leaves the system's keys alone.
 */
export const unbindableReason = (keys: string, id?: ActionId): string | null => {
	const { modifiers, key: written } = chordOf(keys)
	// `⌘q` is ⌘Q, as `withShortcut` keeps it.
	const key = written.toUpperCase()
	if (key === "" || Array.from(key).length !== 1 || UNPRINTABLE.test(key)) return "Press a key with ⌘ or ⌃."
	if (!modifiers.includes("⌘") && !modifiers.includes("⌃")) return "Shortcuts need ⌘ or ⌃."
	if (SYSTEM_KEYS.has(modifiers + key)) return `${modifiers + key} is reserved by the system.`
	// Only sidebar Undo defers to text fields on its default editing chord.
	if (id === "UndoSidebar" && modifiers + key === "⌘Z") return null
	if (EDITING_KEYS.has(modifiers + key)) return `${modifiers + key} is for editing text.`
	return null
}

/** The keys as the native side names them: modifiers in macOS's order, then the key, a letter in capitals. */
const canonicalKeys = (keys: string) => {
	const { modifiers, key } = chordOf(keys)
	return modifiers + key.toUpperCase()
}

/**
 * The bindings with `keys` on `id`, or with none for `null`. Keys another action had move to this one, as
 * Arc's do, and that action is left without. Keys that are the default again stop counting as a change.
 */
export const withShortcut = (bindings: KeyBindings, id: ActionId, pressed: string | null): KeyBindings => {
	const keys = pressed === null ? null : canonicalKeys(pressed)
	const holder = keys === null ? undefined : actionOnKeys(keys, bindings)
	const moved = holder !== undefined && holder !== id ? holder : undefined
	const kept = Object.entries(bindings.keys).filter(([each]) => each !== id && each !== moved)
	// The action that had the keys is left without, unless it has none of its own anyway.
	const left = moved === undefined || actionOf(moved).shortcut === null ? [] : [[moved, null] as const]
	const own = keys === actionOf(id).shortcut ? [] : [[id, keys] as const]
	return { keys: Object.fromEntries([...kept, ...left, ...own]), priorities: bindings.priorities }
}

const without = <A>(record: Readonly<Record<string, A>>, id: string) =>
	Object.fromEntries(Object.entries(record).filter(([each]) => each !== id))

export const withPriority = (
	bindings: KeyBindings,
	id: ActionId,
	priority: ShortcutPriority,
): KeyBindings => {
	const rest = without(bindings.priorities, id)
	return {
		keys: bindings.keys,
		priorities: priority === defaultPriority(id) ? rest : { ...rest, [id]: priority },
	}
}

/**
 * The action back to Bark's keys and priority. Its default keys come back to it from whichever action took
 * them, wherever that action is in `ACTIONS`, as `withShortcut` moves keys.
 */
export const resetShortcut = (bindings: KeyBindings, id: ActionId): KeyBindings => {
	const priorities = without(bindings.priorities, id)
	const taken = actionOf(id).shortcut
	if (taken === null) return { keys: without(bindings.keys, id), priorities }
	return withShortcut({ keys: bindings.keys, priorities }, id, taken)
}

const isActionId = Schema.is(ActionId)

/**
 * What a saved file holds, less what this Bark has no action for or cannot bind, each binding made again as
 * `withShortcut` makes it: keys written another way are Bark's way, and keys this Bark gives an action by
 * default that the user gave another are that other's alone.
 */
export const knownBindings = (bindings: KeyBindings): KeyBindings =>
	Object.entries(bindings.keys)
		.flatMap(([id, keys]) =>
			isActionId(id) && (keys === null || unbindableReason(keys, id) === null) ? [{ id, keys }] : [],
		)
		.reduce((known, { id, keys }) => withShortcut(known, id, keys), {
			keys: {},
			priorities: Object.fromEntries(
				Object.entries(bindings.priorities).filter(([id]) => isActionId(id)),
			),
		})

const MODIFIER_WORDS: ReadonlyMap<string, string> = new Map([
	["command", "⌘"],
	["cmd", "⌘"],
	["⌘", "⌘"],
	["shift", "⇧"],
	["⇧", "⇧"],
	["option", "⌥"],
	["opt", "⌥"],
	["alt", "⌥"],
	["⌥", "⌥"],
	["control", "⌃"],
	["ctrl", "⌃"],
	["⌃", "⌃"],
])

const KEY_WORDS: ReadonlyMap<string, string> = new Map([
	["tab", "⇥"],
	["left", "←"],
	["right", "→"],
	["up", "↑"],
	["down", "↓"],
	["delete", "⌫"],
	["backspace", "⌫"],
	["plus", "+"],
	["minus", "-"],
	["comma", ","],
	["period", "."],
	["slash", "/"],
])

/**
 * The shortcut a query spells in words or glyphs, `command e`, `cmd+shift+k` or `⇧⌘K`, as Arc's Shortcuts search
 * reads it, or `null` when it spells none: some modifiers and exactly one key.
 */
export const chordOfQuery = (query: string): string | null => {
	const held = new Set<string>()
	let key: string | null = null
	// A plus joins keys (`cmd+shift+k`) unless it is the key itself (`cmd++`, `⌘+`).
	for (const word of query
		.toLowerCase()
		.split(/\s+|\+(?=.)/)
		.filter((each) => each !== "")) {
		const modifier = MODIFIER_WORDS.get(word)
		if (modifier !== undefined) {
			held.add(modifier)
			continue
		}
		let rest = Array.from(word)
		while (rest.length > 0 && MODIFIER_WORDS.has(rest[0] ?? "")) {
			held.add(MODIFIER_WORDS.get(rest[0] ?? "") ?? "")
			rest = rest.slice(1)
		}
		if (rest.length === 0) continue
		if (key !== null) return null
		const named = KEY_WORDS.get(rest.join(""))
		if (named === undefined && rest.length !== 1) return null
		key = named ?? rest.join("").toUpperCase()
	}
	if (key === null || held.size === 0) return null
	return (
		Array.from(MODIFIERS)
			.filter((glyph) => held.has(glyph))
			.join("") + key
	)
}

/**
 * Whether a shortcut row answers the query: by every word of its name, or by its keys spelled out (`command e`
 * finds ⌘E, never ⇧⌘E).
 */
export const shortcutMatchesQuery = (query: string, title: string, keys: string | null): boolean => {
	const words = query
		.toLowerCase()
		.split(/\s+/)
		.filter((word) => word !== "")
	if (words.every((word) => title.toLowerCase().includes(word))) return true
	return keys !== null && chordOfQuery(query) === keys
}
