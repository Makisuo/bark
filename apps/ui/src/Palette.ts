/**
 * The command palette, after Arc's command bar: one field that goes to an address or searches, switches
 * to an open tab, or runs any of the browser's actions. The shell lays this page over the window in a
 * transparent view while `BrowserState.overlay` is `Palette` (`apps/shell/src/browser.ts`), so all it
 * draws is a dim backdrop and the panel. Whatever it sends the shell closes it.
 *
 * It is a Tessera screen (`barkScreen`): a top-placed sheet with no chrome holding a bare search field over a
 * listbox of sections, which Bark draws natively (`tessera/`) and any other Tessera host can draw too. The
 * browser's own pieces, a glyph, a favicon and a mod's frame, are extensions (`tessera/extensions.ts`).
 * The field takes the keys that move the row and pick it; the pointer moves the same row.
 *
 * Closed, it fades before it goes, as the site controls do (`SiteControls.ts`): it keeps drawing what it
 * last showed while its sheet plays its exit, and then tells the shell the overlay's view can go.
 *
 * It never leaves the page. Closed, it stays drawn, transparent and inert, on the suggestions it opens
 * on, so opening only turns on `open` and the compositor animates layers that are already rasterized.
 * Inserted on open instead, its first frame had to lay out and paint the whole panel, and missed.
 */
import {
	asksSuggestionsFor,
	suggestionsUrl,
	type ActionId,
	BrowserState,
	EMPTY_PALETTE_MEMORY,
	extensionShortcuts,
	SuggestedSearches,
	hasOverlay,
	History,
	MAX_SPLIT_TABS,
	paletteModeOf,
	modCommand,
	PaletteMemory,
	PalettePick,
	privateOnScreen,
	resolveInput,
	runnableExtensions,
	searchEngineLabel,
	searchUrl,
	ShellCommand,
	splitOf,
	shortcutOf,
} from "@bark/protocol"
import { Component, Renderer, Subscription, UiSchema } from "@effect/ui"
import { HtmlSubscription } from "@effect/ui/html"
import { UI, TesseraCommand, TextField } from "@mapletechlabs/tessera/ui"
import { Clock, Effect, Layer, Match, Result, Schema, Stream } from "effect"
import { barkScreen } from "./tessera/screen.ts"
import { barkThemes, paletteStyles, panelStyles } from "./design/index.ts"
import type { Glyph as GlyphName } from "./Icon.ts"
import { isMac, shortcutText } from "./keys.ts"
import { selectionStep } from "./palette-keys.ts"
import {
	type Completion,
	extensionTitle,
	inlineCompletion,
	PaletteItem,
	type PaletteSection,
	paletteSections,
	keptPages,
	warmHistory,
} from "./results.ts"
import { offeredScope, PaletteScope, scopeHint, scopeName } from "./palette-scope.ts"
import { send, SendShellCommand } from "./SendShellCommand.ts"
import { ShellBridge } from "./ShellBridge.ts"
import { activeTab, displayAddress, titleOf } from "./tabs.ts"
import {
	closeOverlay,
	finishExit,
	PALETTE_EXIT_MS,
	silent,
	WaitForExit,
	waitForExit,
} from "./overlay-exit.ts"
import { CommandHeight } from "./tessera/presentation.ts"
import { Favicon, Glyph, ModFrame } from "./tessera/extensions.ts"

const Anchor = Schema.Struct({
	x: Schema.Finite,
	y: Schema.Finite,
	width: Schema.Finite,
	height: Schema.Finite,
})

const PaletteMessage = UiSchema.TaggedEnum({
	ChangedBrowserState: { state: BrowserState, now: Schema.Finite },
	ChangedHistory: { history: History },
	ChangedPaletteMemory: { memory: PaletteMemory },
	ChangedSuggestions: { suggested: SuggestedSearches },
	ChangedQuery: TextField.ChangePayload.fields,
	AcceptedCompletion: {},
	/**
	 * A key the field gave the palette (`keysOf`): Return and ⌥Return (beside the page in Split View),
	 * Escape, ⌥⌘⌫, Tab where it narrows, and the keys that move the highlight.
	 */
	PressedKey: { chord: Schema.String },
	EnteredScope: { scope: PaletteScope },
	/** Backspace on the empty field, which gives back `text`, or Escape, which gives back nothing. */
	LeftScope: { text: Schema.String },
	CompletedMeasureExtension: { id: Schema.String, anchor: Schema.NullOr(Anchor) },
	HoveredResult: { index: Schema.Int },
	ClickedResult: { index: Schema.Int },
	PressedOutside: {},
	BackMod: {},
	DetachMod: {},
	CompletedWaitForExit: {},
})

const PaletteModel = Schema.Struct({
	browser: Schema.NullOr(BrowserState),
	/** What the palette was open on when it closed, which it keeps showing while it fades. */
	leaving: Schema.NullOr(BrowserState),
	/** The profile's history, which the shell sends while the palette is open. */
	history: History,
	/** What the palette learned of the profile (picks, switches, actions run), sent with the history. */
	memory: PaletteMemory,
	/** The search engine's suggestions for the text they were asked for, while suggestions are on. */
	suggested: SuggestedSearches,
	/** When the browser last changed, in ms since the epoch: pages seen lately rank higher. */
	now: Schema.Finite,
	query: TextField.State,
	/** What the palette is narrowed to (`%` Tab, Tab, or a site's keyword and Tab), or `null`. */
	scope: Schema.NullOr(PaletteScope),
	/** What was typed when the scope was entered (`%`, `you`), which Backspace on its empty field gives back. */
	typedBeforeScope: Schema.String,
	/**
	 * Whether the query may complete inline: after typing, not after deleting, as in Chrome, so a
	 * completion can be backed out of.
	 */
	completing: Schema.Boolean,
	/** The highlighted result, counted through the sections; Enter runs it, and the pointer moves it. */
	highlighted: Schema.Int,
})
type PaletteModel = typeof PaletteModel.Type

const PaletteDef = barkScreen({ name: "Palette", model: PaletteModel, message: PaletteMessage })

type H = Component.Helper<typeof PaletteDef>

const Query = Renderer.ref("Palette.query")
const Results = Renderer.ref("Palette.results")
const ResultRow = Renderer.ref("Palette.result")

const GLYPHS = {
	NewTab: "plus",
	OpenLocation: "search",
	CloseTab: "close",
	ReopenClosedTab: "reopen",
	UndoSidebar: "reopen",
	DuplicateTab: "duplicate",
	CopyUrl: "link",
	CopyMarkdownUrl: "link",
	CopyCleanUrl: "link",
	OpenInTab: "expand",
	OpenLittleArcIn: "expand",
	OpenInOtherEngine: "expand",
	ToggleSiteEngine: "switch",
	Reload: "reload",
	ReloadWithoutCache: "reload",
	ClearCache: "clear",
	ClearCacheAndReload: "reload",
	StopLoading: "close",
	GoBack: "back",
	GoForward: "forward",
	ZoomIn: "zoom",
	ZoomOut: "minus",
	ActualSize: "zoom",
	ViewSource: "code",
	Print: "share",
	TakeScreenshot: "camera",
	NextTab: "switch",
	PreviousTab: "switch",
	RecentTab: "switch",
	RecentTabBackward: "switch",
	NewLittleArc: "expand",
	PasteAndGo: "link",
	TogglePin: "pin",
	ToggleFavorite: "star",
	ClearToday: "clear",
	ShowArchive: "archive",
	ShowHistory: "reopen",
	ToggleSidebar: "sidebar",
	ResetSidebarWidth: "sidebar",
	SwitchAddressBar: "switch",
	EditTheme: "brush",
	ImportArcThemes: "import",
	NewProfile: "plus",
	NewPrivateProfile: "private",
	ClosePrivateProfile: "close",
	NextProfile: "forward",
	PreviousProfile: "back",
	ShowDownloads: "downloads",
	PlayIntro: "play",
	ShowOnboarding: "sparkle",
	ShowShortcuts: "sliders",
	SendFeedback: "chat",
	OpenWebsite: "globe",
	OpenSourceCode: "code",
	ShowSettings: "gear",
	ClearBrowsingData: "clear",
	ToggleFullScreen: "expand",
	PictureInPicture: "pip",
	ToggleMute: "muted",
	PauseAllMedia: "pause-solid",
	OpenDevTools: "code",
	OpenUiDevTools: "code",
	ImportFromArc: "import",
	ImportBookmarks: "import",
	ToggleAgentControl: "agent",
	InstallCommandLineTool: "code",
	NewPullRequestsFolder: "pull-request",
	FindInPage: "search",
	FindNext: "chevron-down",
	FindPrevious: "chevron-up",
	MakeDefaultBrowser: "globe",
	NewFolder: "folder",
	SplitView: "split",
	SeparateSplit: "split",
	FlipSplit: "split",
	ExpandSplitPane: "split",
	CloseSplitPane: "split",
	CheckForUpdates: "reload",
	RestartToUpdate: "sparkle",
	AddExtension: "puzzle",
	ManageExtensions: "puzzle",
	ChangeAppIcon: "brush",
} satisfies Record<ActionId, GlyphName>

const isOpen = (model: PaletteModel) => model.browser !== null && paletteModeOf(model.browser) !== null

/**
 * The state the palette draws: the browser's while it is open or closed, and the one it closed on while
 * it fades.
 */
const shownOf = (model: PaletteModel): BrowserState | null =>
	isOpen(model) ? model.browser : (model.leaving ?? model.browser)

/**
 * Its exit is over: the shell can take the view away, and the palette is drawn closed again (`EXITED`),
 * scrolled to the top of the suggestions it next opens on.
 */
const NO_SUGGESTIONS = { text: "", suggestions: [] }

/**
 * What the shell is told of the text as it changes, once the user turned suggestions on: the text, to ask
 * the engine about once typing settles, when it may be sent (`asksSuggestionsFor`); otherwise an empty
 * text, which stops any ask still waiting, so a text that turned private, or was cleared, is never sent.
 * Narrowed to a scope or opening beside the page, nothing is asked; the Private profile tells it nothing.
 */
const askSuggestions = (browser: BrowserState | null, scope: PaletteScope | null, text: string) =>
	browser === null || browser.searchSuggestions !== "On" || privateOnScreen(browser)
		? []
		: [
				send(
					ShellCommand.cases.SuggestSearches.make({
						text:
							scope === null &&
							paletteModeOf(browser) !== "Split" &&
							asksSuggestionsFor(text, browser.searchEngine, browser.siteSearches)
								? text
								: "",
					}),
				),
			]

const EXITED = {
	leaving: null,
	suggested: NO_SUGGESTIONS,
	scope: null,
	typedBeforeScope: "",
	completing: false,
	highlighted: 0,
} satisfies Partial<PaletteModel>
const scrollToTop = TesseraCommand.scrollTo(Results, { to: "start" }, silent)

/** Its exit is over: drawn closed again, on an empty field, scrolled to the top of what it next opens on. */
const exited = (model: PaletteModel) => ({ ...EXITED, query: TextField.set(model.query, "") })

/**
 * The sections for the state and query last asked about. A hover or an arrow key renders the palette
 * again on the same state and query, which need not match every tab and action again.
 */
const sectionsCache = new WeakMap<
	BrowserState,
	{
		query: string
		now: number
		completing: boolean
		history: History
		memory: PaletteMemory
		scope: PaletteScope | null
		suggested: SuggestedSearches
		completion: Completion | null
		sections: Array<PaletteSection>
	}
>()

const resultsOf = (model: PaletteModel) => {
	const shown = shownOf(model)
	if (shown === null) return { completion: null, sections: [] }
	const cached = sectionsCache.get(shown)
	if (
		cached?.query === model.query.text &&
		cached.now === model.now &&
		cached.completing === model.completing &&
		cached.history === model.history &&
		cached.memory === model.memory &&
		cached.scope === model.scope &&
		cached.suggested === model.suggested
	) {
		return cached
	}
	// Opening beside the page, the typed text opens there too, so it completes just the same.
	// A scope searches only what it is narrowed to: nothing there completes to an address.
	const completion =
		model.completing && model.scope === null
			? inlineCompletion(model.history, shown.tabs, model.query.text)
			: null
	const sections = paletteSections(shown, model.history, model.query.text, completion, {
		now: model.now,
		scope: model.scope,
		keywords: shown.siteSearches,
		memory: model.memory,
		// The suggestions for another text, typed before, are not this text's.
		suggestions: model.suggested.text === model.query.text ? model.suggested.suggestions : [],
	})
	const results = {
		query: model.query.text,
		now: model.now,
		completing: model.completing,
		history: model.history,
		memory: model.memory,
		scope: model.scope,
		suggested: model.suggested,
		completion,
		sections,
	}
	sectionsCache.set(shown, results)
	return results
}

const sectionsOf = (model: PaletteModel): Array<PaletteSection> => resultsOf(model).sections

/** What the query completes to inline, shown after it and taken by Enter, Tab or → at its end. */
const completionOf = (model: PaletteModel): Completion | null => resultsOf(model).completion

const itemsOf = (model: PaletteModel) => sectionsOf(model).flatMap((section) => section.items)

/**
 * The model with its highlight on a row it still has: the list can shrink under it, as when the
 * suggestions notice is answered or a page leaves the history.
 */
const keptHighlight = (model: PaletteModel): PaletteModel => {
	const highlighted = Math.max(0, Math.min(model.highlighted, itemsOf(model).length - 1))
	return highlighted === model.highlighted ? model : { ...model, highlighted }
}

/**
 * What picking the item asks the shell for: typed text opens a tab or navigates the active one, and in
 * Split View (⌃⇧=) both it and a picked tab go beside the active tab. `split` (⌥Return) puts a page or a
 * tab beside the active tab whatever the palette opened for. An extension's row is left to `pick`, which
 * must find where its popup hangs first.
 */
const commandFor = (item: PaletteItem, browser: BrowserState, split: boolean): ShellCommand | null => {
	const tab = activeTab(browser)
	// The shell opens a page in a tab of its own where there is nothing to split or no room, as a picked tab
	// cannot join one: beside a Favorite, a Favorite itself, or a full split, ⌥Return switches instead.
	const room =
		tab !== undefined &&
		tab.zone !== "Favorite" &&
		(splitOf(browser.splits, tab.id)?.tabs.length ?? 1) < MAX_SPLIT_TABS
	const mode = split && room ? "Split" : paletteModeOf(browser)
	/** `search`: a search picked, which Air Traffic Control leaves where it is (`OpenTab`'s `search`). */
	const open = (input: string, search = false) =>
		Match.value(mode).pipe(
			Match.when("Split", () => ShellCommand.cases.SplitWithNewTab.make({ input })),
			Match.when("CurrentTab", () =>
				tab === undefined
					? ShellCommand.cases.OpenTab.make(search ? { input, search } : { input })
					: ShellCommand.cases.NavigateTab.make({ id: tab.id, input }),
			),
			Match.when("LittleArc", () => ShellCommand.cases.OpenLittleArc.make({ input })),
			Match.whenOr("NewTab", null, () =>
				ShellCommand.cases.OpenTab.make(search ? { input, search } : { input }),
			),
			Match.exhaustive,
		)
	return PaletteItem.$match(item, {
		Go: ({ input }) => open(input),
		OpenLinks: ({ urls }) => ShellCommand.cases.OpenLinksInFolder.make({ urls }),
		// A search stays a search: an engine's suggestion that reads as an address (`amazon.com`) is searched
		// for, never visited.
		Search: ({ input }) =>
			open(
				resolveInput(input, browser.searchEngine) === searchUrl(browser.searchEngine, input)
					? input
					: searchUrl(browser.searchEngine, input),
				true,
			),
		Shortcut: ({ url }) => open(url),
		SiteSearch: ({ url }) => open(url, true),
		SwitchTab: ({ tab: target }) =>
			Match.value(target.zone === "Favorite" ? "NewTab" : mode).pipe(
				Match.when("Split", () =>
					ShellCommand.cases.SplitWithTab.make({ id: target.id, side: "Right" }),
				),
				Match.whenOr("NewTab", "CurrentTab", "LittleArc", null, () =>
					browser.tabs.some((each) => each.id === target.id)
						? ShellCommand.cases.SelectTab.make({ id: target.id })
						: ShellCommand.cases.OpenSharedFavorite.make({ id: target.id }),
				),
				Match.exhaustive,
			),
		RestoreTab: ({ tab: archived }) => ShellCommand.cases.RestoreArchivedTab.make({ id: archived.id }),
		ModProvider: ({ id, action }) =>
			ShellCommand.cases.UseModProvider.make({ profile: browser.activeProfileId, id, action }),
		ModView: ({ id, command }) =>
			ShellCommand.cases.OpenModCommand.make({
				profile: browser.activeProfileId,
				id,
				command,
				detach: false,
			}),
		ModCommand: ({ url }) => open(url),
		OpenHistory: ({ entry }) => open(entry.url),
		RunAction: ({ action }) => ShellCommand.cases.RunAction.make({ id: action.id }),
		RunExtension: () => null,
		SuggestionsNotice: ({ answer }) => ShellCommand.cases.SetSearchSuggestions.make({ mode: answer }),
	})
}

const changedBrowserState = PaletteDef.update("ChangedBrowserState", ($, { state, now }) => {
	const before = $.model.browser === null ? null : paletteModeOf($.model.browser)
	const mode = paletteModeOf(state)
	if (mode === null) {
		return before === null
			? $.evolve({ browser: state, now })
			: $.evolve({ browser: state, now, leaving: $.model.browser }).run(
					waitForExit(PALETTE_EXIT_MS, PaletteMessage.CompletedWaitForExit()),
				)
	}
	if (mode === before) {
		const previous = $.model.browser
		// Suggestions just turned on (the palette's notice) are asked for the text already typed.
		const turnedOn = previous?.searchSuggestions !== "On" && state.searchSuggestions === "On"
		// Another profile's or engine's suggestions are not this one's.
		const elsewhere =
			previous === null ||
			previous.activeProfileId !== state.activeProfileId ||
			suggestionsUrl(previous.searchEngine, "a") !== suggestionsUrl(state.searchEngine, "a")
		const next = $.evolve(
			keptHighlight({
				...$.model,
				browser: state,
				now,
				suggested: elsewhere ? NO_SUGGESTIONS : $.model.suggested,
			}),
		).run(...(turnedOn ? askSuggestions(state, $.model.scope, $.model.query.text) : []))
		return hasOverlay(previous, "Palette") &&
			previous.overlay.mod &&
			hasOverlay(state, "Palette") &&
			!state.overlay.mod
			? next.run(TesseraCommand.focus(Query, silent))
			: next
	}
	// Opened, or switched between Cmd+T and Cmd+L: start over, with the active tab's URL selected for Cmd+L.
	// Opened again mid-fade, the fade turns around from wherever it got to.
	const text = mode === "CurrentTab" ? (activeTab(state)?.url ?? "") : ""
	return $.evolve({
		browser: state,
		now,
		leaving: null,
		suggested: NO_SUGGESTIONS,
		query: TextField.set($.model.query, text),
		scope: null,
		typedBeforeScope: "",
		completing: false,
		highlighted: 0,
	}).run(TesseraCommand.select(Query, { start: 0, end: text.length }, silent))
})

/**
 * An extension's popup hangs from where its row was picked: the field it was picked from with Return, or
 * the row it was clicked on.
 */
const measureExtension = (id: string, from: Renderer.Ref<unknown>) =>
	TesseraCommand.measure(from, (rect) =>
		PaletteMessage.CompletedMeasureExtension({
			id,
			anchor: Result.match(rect, {
				onFailure: () => null,
				onSuccess: ({ x, y, width, height }) => ({ x, y, width, height }),
			}),
		}),
	)

/**
 * The command that picks the result at `index`, if there is one; `split` for ⌥Return, and `clicked` for
 * a pick by pointer rather than Return.
 */
const pick = (model: PaletteModel, index: number, split = false, clicked = false) => {
	const item = itemsOf(model)[index]
	if (item === undefined || model.browser === null) return undefined
	if (item._tag === "RunExtension")
		return clicked
			? measureExtension(item.extension.id, ResultRow.at(String(index)))
			: measureExtension(item.extension.id, Query)
	const command = commandFor(item, model.browser, split)
	return command === null ? undefined : send(command)
}

/**
 * What picking the item teaches the palette, or `null`: the page picked for what was typed, which then
 * ranks first for it, or an action run, which ranks higher the more it is.
 * The address typed or completed inline is not learned: the text already says where it goes.
 */
const lessonOf = (model: PaletteModel, index: number): ShellCommand | null => {
	const item = itemsOf(model)[index]
	if (item === undefined) return null
	const typed = model.query.text
	const page = (url: string) =>
		typed.trim() === ""
			? null
			: ShellCommand.cases.RememberPalettePick.make({
					typed,
					pick: PalettePick.cases.Page.make({ url }),
				})
	return Match.value(item).pipe(
		Match.tagsExhaustive({
			Go: () => null,
			OpenLinks: () => null,
			OpenHistory: ({ entry }) => page(entry.url),
			SwitchTab: ({ tab }) => page(tab.url),
			RestoreTab: ({ tab }) => page(tab.url),
			RunAction: ({ action }) =>
				ShellCommand.cases.RememberPalettePick.make({
					typed,
					pick: PalettePick.cases.Action.make({ id: action.id }),
				}),
			Search: () => null,
			Shortcut: () => null,
			SiteSearch: () => null,
			ModProvider: () => null,
			ModView: () => null,
			ModCommand: () => null,
			RunExtension: () => null,
			SuggestionsNotice: () => null,
		}),
	)
}

/** Picks the item and tells the shell what the pick taught the palette. */
const picked = (model: PaletteModel, index: number, split = false, clicked = false) => {
	const command = pick(model, index, split, clicked)
	if (command === undefined) return undefined
	const lesson = lessonOf(model, index)
	return lesson === null ? [command] : [send(lesson), command]
}

/** The rows a key moves the highlight by, for the chords `keysOf` gives the field. */
const MOVES: ReadonlyArray<readonly [string, string]> = [
	["ArrowDown", "ArrowDown"],
	["ArrowUp", "ArrowUp"],
	["ctrl+j", "j"],
	["ctrl+n", "n"],
	["ctrl+k", "k"],
	["ctrl+p", "p"],
]
const DELETE_SUGGESTION = "alt+meta+Backspace"

/**
 * The keys the field gives the palette, the rest staying the field's: Return and ⌥Return pick, Escape
 * closes or leaves a scope, ⌥⌘⌫ deletes the highlighted suggestion (⌘⌫ and ⌥⌫ edit the text, and ⇧⌘⌫ is
 * Clear Browsing Data), Tab narrows to the scope the text offers before it takes a completion, as in Arc,
 * and the keys that move the highlight on this platform (`selectionStep`).
 */
const keysOf = (browser: BrowserState, offered: PaletteScope | null) => {
	const mac = isMac(browser)
	const moves = MOVES.filter(([chord, key]) => {
		const ctrl = chord.startsWith("ctrl+")
		return selectionStep(key, { ctrl, alt: false, meta: false, shift: false }, mac) !== undefined
	}).map(([chord]) => chord)
	// Return with any modifier picks the row; ⌥Return picks it another way.
	const returns = ["Enter", "alt+Enter", "shift+Enter", "ctrl+Enter", "meta+Enter"]
	return [...returns, "Escape", DELETE_SUGGESTION, ...(offered === null ? [] : ["Tab"]), ...moves]
}

const moved = (model: PaletteModel, by: number) => {
	const count = itemsOf(model).length
	return count === 0 ? model : { ...model, highlighted: (model.highlighted + by + count) % count }
}

/**
 * Arc's Delete Suggestion: a visited page's row leaves the history at once, and the shell forgets it.
 * The highlight stays on its line, or the last one. Nothing else in the palette is deleted.
 */
const deletedSuggestion = (model: PaletteModel) => {
	const item = itemsOf(model)[model.highlighted]
	if (item?._tag !== "OpenHistory") return undefined
	const { url } = item.entry
	const history = model.history.filter((entry) => entry.url !== url)
	const count = itemsOf({ ...model, history }).length
	return {
		model: { ...model, history, highlighted: Math.max(0, Math.min(model.highlighted, count - 1)) },
		command: send(ShellCommand.cases.DeleteHistoryEntry.make({ url })),
	}
}

const pressedKey = PaletteDef.update("PressedKey", ($, { chord }) => {
	const model = $.model
	if (chord === "Escape") return model.scope === null ? $.run(closeOverlay) : $.evolve(leftScope(model, ""))
	if (chord === DELETE_SUGGESTION) {
		const deleted = deletedSuggestion(model)
		return deleted === undefined ? model : $.evolve(deleted.model).run(deleted.command)
	}
	if (chord === "Tab") {
		const browser = model.browser
		const offered =
			browser === null || model.scope !== null
				? null
				: offeredScope(model.query.text, browser.siteSearches, paletteModeOf(browser) === "Split")
		return offered === null ? model : $.evolve(enteredScope(model, offered))
	}
	const move = MOVES.find(([each]) => each === chord)
	if (move !== undefined)
		return $.evolve(moved(model, move[0] === "ArrowUp" || /[kp]$/.test(chord) ? -1 : 1))
	const commands = picked(model, model.highlighted, chord === "alt+Enter")
	return commands === undefined ? model : $.run(...commands)
})

const enteredScope = (model: PaletteModel, scope: PaletteScope): PaletteModel => ({
	...model,
	scope,
	typedBeforeScope: model.query.text,
	query: TextField.set(model.query, ""),
	completing: false,
	highlighted: 0,
})

const leftScope = (model: PaletteModel, text: string): PaletteModel => ({
	...model,
	scope: null,
	query: TextField.set(model.query, text),
	typedBeforeScope: "",
	completing: false,
	highlighted: 0,
})

/** What a row says: its leading picture, its title and detail, and what picking it does, at its end. */
interface Row {
	readonly leading: "favicon" | GlyphName
	readonly favicon?: { readonly title: string; readonly favicon: string | null }
	readonly title: string
	readonly detail: string
	readonly hint?: string
	/** A glyph after the hint: a mod's view row opens a page of its own. */
	readonly hintGlyph?: GlyphName
	readonly shortcut?: string
}

/** A row as `Row` types it, so its glyph is one Bark has. */
const asRow = (shown: Row): Row => shown

const rowOf = (item: PaletteItem, browser: BrowserState): Row => {
	const mode = paletteModeOf(browser)
	const destination = Match.value(mode).pipe(
		Match.when("CurrentTab", () => "Open"),
		Match.when("Split", () => "Open in Split View"),
		Match.when("LittleArc", () => "Open in Little Arc"),
		Match.whenOr("NewTab", null, () => "Open in New Tab"),
		Match.exhaustive,
	)
	const page = (of: { readonly title: string; readonly url: string; readonly favicon: string | null }) =>
		asRow({
			leading: "favicon",
			favicon: { title: titleOf(of), favicon: of.favicon },
			title: titleOf(of),
			detail: displayAddress(of.url),
		})
	return PaletteItem.$match(item, {
		OpenLinks: ({ urls }) =>
			asRow({
				leading: "folder",
				title: `Open ${urls.length} Links in New Folder`,
				detail: urls.map(displayAddress).join(", "),
				hint: "Pin in Folder",
			}),
		Go: ({ input, url }) =>
			asRow({
				leading: "globe",
				title: input,
				detail: url === input ? "" : url,
				hint: destination,
			}),
		Search: ({ input }) =>
			asRow({
				leading: "search",
				title: input,
				detail: `Search ${searchEngineLabel(browser.searchEngine)}`,
				hint: destination,
			}),
		Shortcut: ({ site, url }) =>
			asRow({
				leading: "globe",
				title: site.name,
				detail: displayAddress(url),
				hint: destination,
			}),
		SiteSearch: ({ site, input }) =>
			asRow({
				leading: "search",
				title: input,
				detail: `Search ${site.name}`,
				hint: destination,
			}),
		SwitchTab: ({ tab }) =>
			asRow({ ...page(tab), hint: mode === "Split" ? "Add to Split View" : "Switch to Tab" }),
		RestoreTab: ({ tab }) => asRow({ ...page(tab), hint: "Restore from Archive" }),
		OpenHistory: ({ entry }) => asRow({ ...page(entry), hint: destination }),
		ModProvider: ({ title }) => asRow({ leading: "key", title, detail: "", hint: "Browser extension" }),
		ModView: ({ title, name }) =>
			asRow({
				leading: "puzzle",
				title,
				detail: name,
				hint: "Open command",
				hintGlyph: "chevron-right",
			}),
		ModCommand: ({ title, name, url }) =>
			asRow({
				leading: "puzzle",
				title,
				detail: displayAddress(url),
				hint: name,
			}),
		RunAction: ({ action, title }) => {
			const keys = shortcutOf(action.id, browser.keyBindings)
			const row = asRow({ leading: GLYPHS[action.id], title, detail: "" })
			return keys === null ? row : { ...row, shortcut: shortcutText(keys, isMac(browser)) }
		},
		RunExtension: ({ extension }) => {
			const row = asRow({
				leading: "puzzle",
				title: extensionTitle(extension),
				detail: "",
				hint: "Extension",
			})
			const { shortcut } = extension
			const bound = extensionShortcuts(runnableExtensions(browser), browser.keyBindings)
			return shortcut === undefined || bound.get(shortcut)?.id !== extension.id
				? row
				: { ...row, shortcut: shortcutText(shortcut, isMac(browser)) }
		},
		SuggestionsNotice: ({ answer, engine }) =>
			answer === "On"
				? asRow({
						leading: "search",
						title: `Show suggestions from ${engine}`,
						detail: `Sends what you type to ${engine}.`,
						hint: "Turn On",
					})
				: asRow({
						leading: "close",
						title: "Don’t show search suggestions",
						detail: "Change it in Settings ▸ General.",
						hint: "Turn Off",
					}),
	})
}

const ResultRowView = (h: H, row: Row, at: number, highlighted: number) =>
	h.item
		.ref(ResultRow.at(String(at)))
		.title(row.title)
		.detail(row.detail)
		.current(at === highlighted)
		.shortcut(row.shortcut)
		.leading(
			// Keyed by kind: a row that changes from a page to a search gets a new picture, not the old one's.
			row.favicon === undefined
				? h.extension(Glyph, { name: row.leading }).key("glyph")
				: h.extension(Favicon, row.favicon).key("favicon"),
		)
		.trailing(
			row.hint !== undefined && h.text.tone("muted").children(row.hint),
			row.hintGlyph !== undefined && h.extension(Glyph, { name: row.hintGlyph }),
		)
		.on("hover", () => PaletteMessage.HoveredResult({ index: at }))
		.on("press", () => PaletteMessage.ClickedResult({ index: at }))

const ResultsView = (h: H, model: PaletteModel, browser: BrowserState) => {
	let index = 0
	return h.list
		.role("listbox")
		.label("Results")
		.ref(Results)
		.children(
			sectionsOf(model).map((section) =>
				h.section
					.appearance("eyebrow")
					.title(section.title)
					.children(
						section.items.map((item) =>
							ResultRowView(h, rowOf(item, browser), index++, model.highlighted),
						),
					),
			),
		)
}

const NewTabViews = (h: H, browser: BrowserState) => {
	const views = browser.mods.flatMap((mod) => {
		const view = mod.manifest.ui?.newTab
		const source = mod.manifest.ui?.source ?? mod.manifest.sidebar?.widget?.source
		if (!view || !mod.enabled || !source || mod.hidden?.includes("newTab")) return []
		return [
			h.section
				.key(mod.manifest.id)
				.appearance("eyebrow")
				.title(mod.manifest.name)
				.children(
					h
						.extension(ModFrame, {
							mod: mod.manifest.id,
							profile: browser.activeProfileId,
							surface: "newTab",
							command: "",
							height: view.height,
						})
						.key(
							JSON.stringify([
								browser.activeProfileId,
								mod.manifest.id,
								mod.instance ?? source,
								"newTab",
							]),
						),
				),
		]
	})
	return views.length ? h.scroll.children(views) : null
}

const CommandView = (h: H, browser: BrowserState, route: { id: string; command: string }, open: boolean) => {
	const mod = browser.mods.find((each) => each.manifest.id === route.id)
	const entry = modCommand(mod, route.command)
	const source = mod?.manifest.ui?.source ?? mod?.manifest.sidebar?.widget?.source
	const frame =
		open && mod && mod.enabled && source && entry
			? h
					.extension(ModFrame, {
						mod: mod.manifest.id,
						profile: browser.activeProfileId,
						surface: "command",
						command: entry.id,
						height: entry.height,
					})
					.key(
						JSON.stringify([
							browser.activeProfileId,
							mod.manifest.id,
							mod.instance ?? source,
							"command",
							entry.id,
						]),
					)
			: null
	return {
		height: frame && entry ? entry.height : 0,
		children: [
			h.stack
				.style(paletteStyles.header)
				.axis("horizontal")
				.align("center")
				.children(
					h.button
						.variant("ghost")
						.icon("arrow-left")
						.iconOnly()
						.label("Back to commands")
						.on("press", () => PaletteMessage.BackMod()),
					h.text
						.tone("muted")
						.truncate()
						.children(mod?.manifest.name ?? "Bark mods"),
					h.extension(Glyph, { name: "chevron-right" }),
					h.text
						.strong()
						.truncate()
						.children(entry?.title ?? "Command unavailable"),
					h.spacer,
					entry &&
						h.button
							.variant("ghost")
							.icon("maximize")
							.iconOnly()
							.label("Pop out command")
							.on("press", () => PaletteMessage.DetachMod()),
					h.button
						.variant("ghost")
						.icon("close")
						.iconOnly()
						.label("Close command")
						.on("press", () => PaletteMessage.PressedOutside()),
				),
			frame,
		],
	}
}

/**
 * The field: the search glyph, the scope's pill when narrowed, the query with its inline completion, and
 * at its end what Tab would narrow to ("Search Tabs", "Search YouTube").
 */
const FieldView = (h: H, model: PaletteModel, browser: BrowserState, completion: Completion | null) => {
	const offered =
		model.scope === null
			? offeredScope(model.query.text, browser.siteSearches, paletteModeOf(browser) === "Split")
			: null
	const hint = offered === null ? null : scopeHint(offered)
	const scope = model.scope
	return (
		h.searchField
			.ref(Query)
			.appearance("bare")
			.label("Search or enter URL")
			// A scope searches only what it names; the Private profile says so where its pages open.
			.placeholder(
				scope !== null
					? "Search…"
					: privateOnScreen(browser)
						? "Search Privately or Enter URL…"
						: "Search or Enter URL…",
			)
			.value(model.query)
			.completion(completion?.text.slice(model.query.text.length))
			.token(scope === null ? undefined : scopeName(scope))
			.tokenColor(scope?._tag === "Site" ? (scope.site.color ?? undefined) : undefined)
			.keys(keysOf(browser, offered))
			.trailing(
				hint !== null &&
					h.stack
						.axis("horizontal")
						.align("center")
						.children(h.text.tone("muted").children(hint), h.text.role("kbd").children("Tab")),
			)
			.on("change", (edit) => PaletteMessage.ChangedQuery(edit))
			.on("key", ({ chord }) => PaletteMessage.PressedKey({ chord }))
			.on("accept", () => PaletteMessage.AcceptedCompletion())
			.on("clearToken", () => PaletteMessage.LeftScope({ text: model.typedBeforeScope }))
	)
}

/** The palette without its services, which a test provides. */
export const PaletteNoDeps = PaletteDef.make({
	init: () => ({
		browser: null,
		leaving: null,
		history: [],
		memory: EMPTY_PALETTE_MEMORY,
		suggested: NO_SUGGESTIONS,
		now: 0,
		query: TextField.empty,
		scope: null,
		typedBeforeScope: "",
		completing: false,
		highlighted: 0,
	}),
	update: {
		ChangedBrowserState: changedBrowserState,
		ChangedHistory: ($, { history }) => $.evolve(keptHighlight({ ...$.model, history })),
		ChangedPaletteMemory: ($, { memory }) => $.evolve(keptHighlight({ ...$.model, memory })),
		ChangedSuggestions: ($, { suggested }) => $.evolve(keptHighlight({ ...$.model, suggested })),
		ChangedQuery: ($, edit) => {
			const query = TextField.changed($.model.query, edit)
			if (query === $.model.query) return $.model
			// After typing, not after deleting. Typing over a selection is shorter and still typing; where the
			// host cannot tell, a shorter text was a deletion.
			const completing = edit.inserting ?? query.text.length > $.model.query.text.length
			return $.evolve({ query, completing, highlighted: 0 }).run(
				...askSuggestions($.model.browser, $.model.scope, query.text),
			)
		},
		AcceptedCompletion: ($) => {
			const completion = completionOf($.model)
			return completion === null
				? $.model
				: $.evolve({
						query: TextField.set($.model.query, completion.text),
						completing: false,
						highlighted: 0,
					})
		},
		PressedKey: pressedKey,
		EnteredScope: ($, { scope }) => $.evolve(enteredScope($.model, scope)),
		LeftScope: ($, { text }) => $.evolve(leftScope($.model, text)),
		CompletedMeasureExtension: ($, { id, anchor }) =>
			anchor === null || $.model.browser === null
				? $.model
				: $.run(
						send(
							ShellCommand.cases.ActivateExtension.make({
								id,
								profile: $.model.browser.activeProfileId,
								menu: false,
								anchor,
								alignment: "bottom left",
							}),
						),
					),
		HoveredResult: ($, { index }) => $.evolve({ highlighted: index }),
		ClickedResult: ($, { index }) => {
			const commands = picked($.model, index, false, true)
			return commands === undefined ? $.model : $.run(...commands)
		},
		BackMod: ($) => $.run(send(ShellCommand.cases.BackModCommand.make({}))),
		DetachMod: ($) => {
			const browser = $.model.browser
			if (!hasOverlay(browser, "Palette") || !browser.overlay.mod) return $.model
			return $.run(
				send(
					ShellCommand.cases.OpenModCommand.make({
						...browser.overlay.mod,
						profile: browser.activeProfileId,
						detach: true,
					}),
				),
			)
		},
		PressedOutside: ($) => {
			if (isOpen($.model)) return $.run(closeOverlay)
			// A press while it fades is meant for the page: the exit ends now, so the next one lands.
			return $.model.leaving === null
				? $.model
				: $.evolve(exited($.model)).run(finishExit).run(scrollToTop)
		},
		CompletedWaitForExit: ($) =>
			$.model.leaving === null ? $.model : $.evolve(exited($.model)).run(finishExit).run(scrollToTop),
	},
	subscriptions: ({ model }) => {
		const mod = hasOverlay(model.browser, "Palette") && model.browser.overlay.mod !== undefined
		return [
			// Escape can reach the document before the field takes focus; the field cancels the key when it
			// handles it. A mod's command goes back to the commands instead.
			isOpen(model) &&
				HtmlSubscription.onDocument("keydown", ({ key, composing, defaultPrevented }) =>
					key === "Escape" && !composing && !defaultPrevented
						? mod
							? PaletteMessage.BackMod()
							: PaletteMessage.PressedKey({ chord: "Escape" })
						: undefined,
				),
			Subscription.make(
				"browserState",
				Stream.unwrap(
					ShellBridge.useSync((bridge) =>
						bridge.statesWhen((state) => paletteModeOf(state) !== null),
					),
				).pipe(
					Stream.mapEffect((state) =>
						Effect.map(Clock.currentTimeMillis, (now) =>
							PaletteMessage.ChangedBrowserState({ state, now }),
						),
					),
				),
			),
			Subscription.make(
				"history",
				Stream.unwrap(ShellBridge.useSync((bridge) => bridge.histories)).pipe(
					// Its texts are prepared as it arrives, so the first key doesn't wait on a full history's.
					Stream.mapAccum(
						(): History => [],
						(last, sent) => {
							const history = keptPages(last, sent)
							return [history, [history]] as const
						},
					),
					Stream.tap((history) => Effect.sync(() => warmHistory(history))),
					Stream.map((history) => PaletteMessage.ChangedHistory({ history })),
				),
			),
			Subscription.make(
				"suggestedSearches",
				Stream.unwrap(ShellBridge.useSync((bridge) => bridge.suggestedSearches)).pipe(
					Stream.map((suggested) => PaletteMessage.ChangedSuggestions({ suggested })),
				),
			),
			Subscription.make(
				"paletteMemory",
				Stream.unwrap(ShellBridge.useSync((bridge) => bridge.paletteMemories)).pipe(
					Stream.map((memory) => PaletteMessage.ChangedPaletteMemory({ memory })),
				),
			),
		]
	},
	view: (h, model) => {
		const browser = shownOf(model)
		const open = isOpen(model)
		const route = hasOverlay(browser, "Palette") ? browser.overlay.mod : undefined
		const completion = open && !route ? completionOf(model) : null
		const command = browser !== null && route ? CommandView(h, browser, route, open) : undefined
		const sheet = h.sheet.annotate(UI.Presentation, "custom")
		return (command ? sheet.annotate(CommandHeight, command.height) : sheet)
			.theme(barkThemes.palette)
			.style(panelStyles.paletteCommandPanel)
			.open(open)
			.chrome("none")
			.placement("top")
			.width("wide")
			.title("Command Bar")
			.on("dismiss", () => PaletteMessage.PressedOutside())
			.children(
				browser !== null &&
					(command?.children ?? [
						FieldView(h, model, browser, completion),
						open &&
							model.query.text === "" &&
							model.scope === null &&
							paletteModeOf(browser) === "NewTab" &&
							NewTabViews(h, browser),
						ResultsView(h, model, browser),
					]),
			)
	},
})

export const Palette = PaletteNoDeps.pipe(
	Component.provide(Layer.mergeAll(WaitForExit.layer, SendShellCommand.layer)),
)
