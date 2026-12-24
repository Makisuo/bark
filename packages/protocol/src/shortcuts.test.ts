import { describe, expect, it } from "vitest"
import {
	NO_KEY_BINDINGS,
	actionOnKeys,
	boundShortcuts,
	chordOf,
	chordOfQuery,
	extensionShortcuts,
	knownBindings,
	priorityOf,
	resetShortcut,
	shortcutChanged,
	shortcutMatchesQuery,
	shortcutOf,
	unbindableReason,
	withPriority,
	withShortcut,
} from "./shortcuts.ts"

describe("shortcut priorities", () => {
	it("keeps tab and window keys before the page and leaves editing keys to it", () => {
		expect(priorityOf("CloseTab", NO_KEY_BINDINGS)).toBe("PreferBark")
		expect(priorityOf("NewTab", NO_KEY_BINDINGS)).toBe("PreferBark")
		expect(priorityOf("FindInPage", NO_KEY_BINDINGS)).toBe("PreferWebsites")
		expect(priorityOf("Print", NO_KEY_BINDINGS)).toBe("PreferWebsites")
		expect(priorityOf("PasteAndGo", NO_KEY_BINDINGS)).toBe("PreferWebsites")
	})

	it("stores only a priority that differs from the default", () => {
		const both = withPriority(NO_KEY_BINDINGS, "CloseTab", "UseBoth")
		expect(priorityOf("CloseTab", both)).toBe("UseBoth")
		expect(shortcutChanged("CloseTab", both)).toBe(true)
		const back = withPriority(both, "CloseTab", "PreferBark")
		expect(back.priorities).toEqual({})
		expect(shortcutChanged("CloseTab", back)).toBe(false)
	})
})

describe("rebinding", () => {
	it("moves keys from the action that had them, leaving it without", () => {
		const moved = withShortcut(NO_KEY_BINDINGS, "CopyUrl", "⌘F")
		expect(shortcutOf("CopyUrl", moved)).toBe("⌘F")
		expect(shortcutOf("FindInPage", moved)).toBeNull()
		expect(actionOnKeys("⌘F", moved)).toBe("CopyUrl")
		expect(boundShortcuts(moved).filter((each) => each.keys === "⌘F")).toHaveLength(1)
	})

	it("forgets an override once the keys are the default again", () => {
		const changed = withShortcut(NO_KEY_BINDINGS, "FindInPage", "⌘E")
		expect(changed.keys).toEqual({ FindInPage: "⌘E" })
		expect(withShortcut(changed, "FindInPage", "⌘F").keys).toEqual({})
	})

	it("removes an action's keys with null", () => {
		const removed = withShortcut(NO_KEY_BINDINGS, "FindInPage", null)
		expect(shortcutOf("FindInPage", removed)).toBeNull()
		expect(actionOnKeys("⌘F", removed)).toBeUndefined()
	})

	it("resets an action, taking its default keys back from whichever action took them", () => {
		const taken = withPriority(withShortcut(NO_KEY_BINDINGS, "CopyUrl", "⌘F"), "FindInPage", "UseBoth")
		const reset = resetShortcut(taken, "FindInPage")
		expect(shortcutOf("FindInPage", reset)).toBe("⌘F")
		expect(priorityOf("FindInPage", reset)).toBe("PreferWebsites")
		expect(shortcutOf("CopyUrl", reset)).toBeNull()
	})

	it("takes its keys back on reset from an action listed after it, which is left without", () => {
		const taken = withShortcut(NO_KEY_BINDINGS, "FindNext", "⌘F")
		expect(shortcutOf("FindInPage", taken)).toBeNull()
		const reset = resetShortcut(taken, "FindInPage")
		expect(reset.keys).toEqual({ FindNext: null })
		expect(actionOnKeys("⌘F", reset)).toBe("FindInPage")
		expect(boundShortcuts(reset).filter((each) => each.keys === "⌘F")).toHaveLength(1)
		// An action with no keys of its own that took them keeps no change once they go back.
		const folder = withShortcut(NO_KEY_BINDINGS, "NewFolder", "⌘F")
		expect(resetShortcut(folder, "FindInPage").keys).toEqual({})
		expect(shortcutChanged("NewFolder", resetShortcut(folder, "FindInPage"))).toBe(false)
	})

	it("refuses keys without ⌘ or ⌃, chords of several keys and the system's", () => {
		expect(unbindableReason("⌘E")).toBeNull()
		expect(unbindableReason("⌃⇧K")).toBeNull()
		expect(unbindableReason("⇧E")).toBe("Shortcuts need ⌘ or ⌃.")
		expect(unbindableReason("⌘")).toBe("Press a key with ⌘ or ⌃.")
		expect(unbindableReason("⌘Q")).toBe("⌘Q is reserved by the system.")
		expect(unbindableReason("⌘1")).toBe("⌘1 is reserved by the system.")
		expect(unbindableReason("⌘⌥H")).toBe("⌥⌘H is reserved by the system.")
		expect(unbindableReason("⌘q")).toBe("⌘Q is reserved by the system.")
		expect(unbindableReason("⌃⌥⌘n")).toBe("⌃⌥⌘N is reserved by the system.")
		// Bark's only while the tab switcher is open, so free to bind.
		expect(unbindableReason("⌃`")).toBeNull()
		for (const keys of ["⌘C", "⌘V", "⌘X", "⌘A", "⌘Z", "⇧⌘Z", "⌘c"])
			expect(unbindableReason(keys)).toBe(`${keys.toUpperCase()} is for editing text.`)
		expect(unbindableReason("⌥⌘C")).toBeNull()
		expect(unbindableReason("⌘\u{1b}")).toBe("Press a key with ⌘ or ⌃.")
		expect(unbindableReason("⌘\r")).toBe("Press a key with ⌘ or ⌃.")
	})

	it("reserves ⌘Z for sidebar Undo and keeps the other editing keys off it", () => {
		expect(unbindableReason("⌘z", "UndoSidebar")).toBeNull()
		expect(unbindableReason("⌘Z", "CloseTab")).toBe("⌘Z is for editing text.")
		expect(unbindableReason("⇧⌘Z", "UndoSidebar")).toBe("⇧⌘Z is for editing text.")
		const saved = knownBindings({ keys: { UndoSidebar: null, CloseTab: "⌘Z" }, priorities: {} })
		expect(actionOnKeys("⌘Z", saved)).toBeUndefined()
		expect(actionOnKeys("⌘Z", resetShortcut(saved, "UndoSidebar"))).toBe("UndoSidebar")
	})

	it("drops saved bindings for actions this Bark lacks or keys it cannot bind", () => {
		const saved = {
			keys: { FindInPage: "⌘E", Gone: "⌘G", CopyUrl: "E", Print: null },
			priorities: { CloseTab: "UseBoth" as const, Gone: "UseBoth" as const },
		}
		expect(knownBindings(saved)).toEqual({
			keys: { FindInPage: "⌘E", Print: null },
			priorities: { CloseTab: "UseBoth" },
		})
	})

	it("writes saved keys as Bark does and leaves a default the user gave away with the action they chose", () => {
		const saved = { keys: { FindInPage: "⌘⌥e", NewFolder: "⇧⌘C" }, priorities: {} }
		const known = knownBindings(saved)
		expect(known.keys).toEqual({ FindInPage: "⌥⌘E", NewFolder: "⇧⌘C", CopyUrl: null })
		expect(actionOnKeys("⇧⌘C", known)).toBe("NewFolder")
		expect(shortcutOf("CopyUrl", known)).toBeNull()
	})

	it("orders modifiers as macOS writes them", () => {
		expect(chordOf("⌘⇧⌥K")).toEqual({ modifiers: "⌥⇧⌘", key: "K" })
	})
})

describe("searching shortcuts by keys", () => {
	it("reads modifier words, glyphs and key names", () => {
		expect(chordOfQuery("command e")).toBe("⌘E")
		expect(chordOfQuery("cmd+shift+k")).toBe("⇧⌘K")
		expect(chordOfQuery("⇧⌘K")).toBe("⇧⌘K")
		expect(chordOfQuery("ctrl tab")).toBe("⌃⇥")
		expect(chordOfQuery("option command down")).toBe("⌥⌘↓")
		expect(chordOfQuery("cmd++")).toBe("⌘+")
		expect(chordOfQuery("⌘+")).toBe("⌘+")
		expect(chordOfQuery("command plus")).toBe("⌘+")
		expect(chordOfQuery("command")).toBeNull()
		expect(chordOfQuery("e")).toBeNull()
		expect(chordOfQuery("command e f")).toBeNull()
	})

	it("matches by name or by exactly the keys spelled", () => {
		expect(shortcutMatchesQuery("command e", "Find", "⌘E")).toBe(true)
		expect(shortcutMatchesQuery("command e", "Copy", "⇧⌘E")).toBe(false)
		expect(shortcutMatchesQuery("new tab", "New Tab", "⌘T")).toBe(true)
		expect(shortcutMatchesQuery("command e", "Find", null)).toBe(false)
	})
})

describe("extensionShortcuts", () => {
	const asks = (id: string, shortcut?: string) => ({ id, ...(shortcut !== undefined && { shortcut }) })
	const holders = (
		extensions: ReadonlyArray<{ readonly id: string; readonly shortcut?: string }>,
		bindings = NO_KEY_BINDINGS,
	) => [...extensionShortcuts(extensions, bindings)].map(([keys, { id }]) => [keys, id])

	it("gives each extension the keys it asks for, and the first of two that ask for the same", () => {
		expect(holders([asks("a", "⇧⌘X"), asks("b"), asks("c", "⇧⌘X"), asks("d", "⌃.")])).toEqual([
			["⇧⌘X", "a"],
			["⌃.", "d"],
		])
	})

	it("leaves Bark's own keys, the system's and typing alone", () => {
		expect(holders([asks("a", "⌘T"), asks("b", "⌘Q"), asks("c", "⌘C"), asks("d", "⌥P")])).toEqual([])
		expect(holders([asks("a", "⌘←"), asks("b", "⇧⌘↑"), asks("c", "⌃⌫")])).toEqual([])
		expect(holders([asks("a", "⌃A"), asks("b", "⌃K"), asks("c", "⌃⇧E")])).toEqual([])
		expect(holders([asks("a", "⌃⌘A"), asks("b", "⌃M")])).toEqual([
			["⌃⌘A", "a"],
			["⌃M", "b"],
		])
	})

	it("gives way to an action the user puts on the keys, and takes keys they freed", () => {
		const moved = withShortcut(NO_KEY_BINDINGS, "NewTab", "⇧⌘X")
		expect(holders([asks("a", "⇧⌘X"), asks("b", "⌘T")], moved)).toEqual([["⌘T", "b"]])
	})
})
