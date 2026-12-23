/**
 * What the keyboard shortcuts sheet (`Shortcuts.ts`, ⌘/) and Settings ▸ Shortcuts list: every action that has a
 * shortcut, by what it acts on, with the user's keys (`shortcutOf`), and the numbered ones the app menu adds (⌘1
 * to ⌘9, ⌃1 to ⌃9) and a split's panes (⌃⇧1 to ⌃⇧4), which are not actions.
 */
import {
	type ActionId,
	actionOf,
	actionSupported,
	type BrowserState,
	type KeyBindings,
	NO_KEY_BINDINGS,
	shortcutMatchesQuery,
	shortcutOf,
} from "@bark/protocol"

export interface ShortcutRow {
	readonly title: string
	/** The keys, one chip each: `⇧⌘C` is three. Empty for an action the user left without. */
	readonly keys: ReadonlyArray<string>
	/** The action the keys run, which a host that cannot run it leaves out. The numbered rows have none. */
	readonly action?: ActionId
}

export interface ShortcutSection {
	readonly title: string
	readonly rows: ReadonlyArray<ShortcutRow>
}

/** What each section lists, in its order: an action, or a numbered row, which is no action. */
type Entry = ActionId | { readonly title: string; readonly keys: ReadonlyArray<string> }

const LAYOUT: ReadonlyArray<{ readonly title: string; readonly entries: ReadonlyArray<Entry> }> = [
	{
		title: "Tabs",
		entries: [
			"NewTab",
			"OpenLocation",
			"CloseTab",
			"ReopenClosedTab",
			"UndoSidebar",
			"RecentTab",
			"RecentTabBackward",
			"NextTab",
			"PreviousTab",
			{ title: "Go to Tab 1 to 8", keys: ["⌘", "1–8"] },
			{ title: "Go to Last Tab", keys: ["⌘", "9"] },
			"TogglePin",
			"ToggleFavorite",
			"ClearToday",
			"NewFolder",
			"SplitView",
			"NewLittleArc",
			"OpenLittleArcIn",
			"CloseSplitPane",
			"FlipSplit",
			"SeparateSplit",
			"ExpandSplitPane",
			{ title: "Go to Split View Pane 1 to 4", keys: ["⌃", "⇧", "1–4"] },
		],
	},
	{
		title: "Page",
		entries: [
			"CopyUrl",
			"CopyMarkdownUrl",
			"CopyCleanUrl",
			"PasteAndGo",
			"TakeScreenshot",
			"OpenInTab",
			"DuplicateTab",
			"Reload",
			"ReloadWithoutCache",
			"ClearCacheAndReload",
			"StopLoading",
			"GoBack",
			"GoForward",
			"FindInPage",
			"FindNext",
			"FindPrevious",
			"ZoomIn",
			"ZoomOut",
			"ActualSize",
			"ViewSource",
			"Print",
			"PictureInPicture",
			"ToggleMute",
			"PauseAllMedia",
			"OpenDevTools",
		],
	},
	{
		title: "Window",
		entries: [
			"ToggleSidebar",
			"ShowHistory",
			"ShowDownloads",
			"ShowArchive",
			"ToggleFullScreen",
			"NextProfile",
			"PreviousProfile",
			{ title: "Go to Profile 1 to 9", keys: ["⌃", "1–9"] },
			"NewPrivateProfile",
			"OpenUiDevTools",
			"ShowShortcuts",
			"SendFeedback",
			"ShowSettings",
			"ClearBrowsingData",
		],
	},
]

const rowOf = (id: ActionId, bindings: KeyBindings): ShortcutRow => ({
	title: actionOf(id).title.replace(/…$/, ""),
	keys: Array.from(shortcutOf(id, bindings) ?? ""),
	action: id,
})

/**
 * Every section's rows with the user's keys. `all` keeps the actions that have none, which Settings can give keys
 * to; the sheet lists only what a key does.
 */
const shortcutSections = (
	bindings: KeyBindings = NO_KEY_BINDINGS,
	all = false,
): ReadonlyArray<ShortcutSection> =>
	LAYOUT.map((section) => ({
		title: section.title,
		rows: section.entries.flatMap((entry) => {
			if (typeof entry !== "string") return [entry]
			const row = rowOf(entry, bindings)
			return all || row.keys.length > 0 ? [row] : []
		}),
	}))

export const SHORTCUT_SECTIONS: ReadonlyArray<ShortcutSection> = shortcutSections()

/**
 * The sections with only the rows the query finds, by every word of their name or by their keys spelled out
 * (`command e` finds ⌘E), leaving out those left empty, and the rows of actions `host` cannot run: their keys do
 * nothing there.
 */
export const shortcutMatches = (
	query: string,
	host: Partial<Pick<BrowserState, "unsupported" | "keyBindings">> | null = null,
	all = false,
): ReadonlyArray<ShortcutSection> => {
	const limits = host?.unsupported ?? []
	const sections = shortcutSections(host?.keyBindings ?? NO_KEY_BINDINGS, all)
	if (query.trim() === "" && limits.length === 0 && host?.keyBindings === undefined && !all)
		return SHORTCUT_SECTIONS
	return sections.flatMap((section) => {
		const rows = section.rows.filter(
			(row) =>
				(row.action === undefined || actionSupported(row.action, { unsupported: limits })) &&
				shortcutMatchesQuery(query, row.title, row.action === undefined ? null : row.keys.join("")),
		)
		return rows.length === 0 ? [] : [{ title: section.title, rows }]
	})
}
