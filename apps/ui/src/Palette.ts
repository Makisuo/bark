/**
 * The command palette, after Arc's command bar: one field that goes to an address or searches, switches
 * to an open tab, or runs any of the browser's actions. The shell lays this page over the window in a
 * transparent view while `BrowserState.overlay` is `Palette` (`apps/shell/src/browser.ts`), so all it
 * draws is a dim backdrop and the panel. Whatever it sends the shell closes it.
 *
 * Closed, it fades before it goes, as the site controls do (`SiteControls.ts`): it keeps drawing what it
 * last showed, with `leaving` on its layer, and then tells the shell the overlay's view can go.
 *
 * It never leaves the page. Closed, it stays drawn, transparent and inert, on the suggestions it opens
 * on, so opening only turns on `open` and the compositor animates layers that are already rasterized.
 * Inserted on open instead, its first frame had to lay out and paint the whole panel, and missed.
 */
import { styled } from "./presentation.ts"
import {
	asksSuggestionsFor,
	suggestionsUrl,
	type ActionId,
	BrowserState,
	EMPTY_PALETTE_MEMORY,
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
	searchEngineLabel,
	searchUrl,
	ShellCommand,
	splitOf,
	shortcutOf,
} from "@bark/protocol"
import { Component, type Renderer, Subscription, UiSchema } from "@effect/ui"
import { Html, HtmlCommand, HtmlSubscription } from "@effect/ui/html"
import { Clock, Effect, Layer, Match, Option, Schema, Stream } from "effect"
import { ModFrame } from "./app/Widget.ts"
import { Favicon, type Glyph, Icon } from "./Icon.ts"
import { isMac } from "./keys.ts"
import { selectionStep } from "./palette-keys.ts"
import { Shortcut } from "./SheetControls.ts"
import {
	type Completion,
	extensionTitle,
	inlineCompletion,
	PaletteItem,
	type PaletteSection,
	paletteSections,
	warmHistory,
} from "./results.ts"
import { offeredScope, PaletteScope, scopeHint, scopeName } from "./palette-scope.ts"
import { runAction, send, SendShellCommand } from "./SendShellCommand.ts"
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
import { NativeClass } from "./native-contract.ts"

const Point = Schema.Struct({ x: Schema.Finite, y: Schema.Finite })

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
	UpdatedQuery: { value: Schema.String, inputType: Schema.String },
	AcceptedCompletion: {},
	/** `alt`: ⌥Return, which opens the result beside the page in Split View. */
	PressedKey: { key: Schema.String, alt: Schema.Boolean },
	/** ⌃J and ⌃N (down) or ⌃K and ⌃P (up), as Arc's command bar takes them. */
	MovedSelection: { by: Schema.Int },
	EnteredScope: { scope: PaletteScope },
	/** Backspace on the empty field, which gives back `text`, or Escape, which gives back nothing. */
	LeftScope: { text: Schema.String },
	/** ⌥⌘⌫, Arc's Delete Suggestion: the highlighted visited page leaves the history. */
	DeletedSuggestion: {},
	CompletedMeasureExtension: { id: Schema.String, anchor: Schema.NullOr(Anchor) },
	HoveredResult: { index: Schema.Int, at: Point },
	ClickedResult: { index: Schema.Int },
	PressedOutside: {},
	ClickedShortcuts: {},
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
	query: Schema.String,
	/** What the palette is narrowed to (`%` Tab, Tab, or a site's keyword and Tab), or `null`. */
	scope: Schema.NullOr(PaletteScope),
	/** What was typed when the scope was entered (`%`, `you`), which Backspace on its empty field gives back. */
	typedBeforeScope: Schema.String,
	/**
	 * Whether the query may complete inline: after typing, not after deleting, as in Chrome, so a
	 * completion can be backed out of.
	 */
	completing: Schema.Boolean,
	/** The highlighted result, counted through the sections; Enter runs it. */
	highlighted: Schema.Int,
	/**
	 * Where the pointer was when it last highlighted a result. Results that scroll or change under a
	 * still pointer report a hover at the same place, which must not take the highlight from the keys.
	 */
	pointer: Schema.NullOr(Point),
})
type PaletteModel = typeof PaletteModel.Type

const PaletteDef = Html.component({ name: "Palette", model: PaletteModel, message: PaletteMessage })

type H = Component.Helper<typeof PaletteDef>

const QueryInput = Html.ref("Palette.query", "input")
const ResultRow = Html.ref("Palette.result", "li")
const FirstSection = Html.ref("Palette.firstSection", "section")

const GLYPHS = {
	NewTab: "plus",
	OpenLocation: "search",
	CloseTab: "close",
	ReopenClosedTab: "reopen",
	DuplicateTab: "duplicate",
	CopyUrl: "link",
	CopyMarkdownUrl: "link",
	OpenInTab: "expand",
	OpenLittleArcIn: "expand",
	OpenInOtherEngine: "expand",
	ToggleSiteEngine: "switch",
	Reload: "reload",
	ReloadWithoutCache: "reload",
	ClearCache: "clear",
	ClearCacheAndReload: "reload",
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
	ShowSettings: "gear",
	ClearBrowsingData: "clear",
	ToggleFullScreen: "expand",
	PictureInPicture: "pip",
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
} satisfies Record<ActionId, Glyph>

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
	query: "",
	scope: null,
	typedBeforeScope: "",
	completing: false,
	highlighted: 0,
	pointer: null,
} satisfies Partial<PaletteModel>
const scrollToTop = HtmlCommand.scrollIntoView(FirstSection, silent, { block: "start" })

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
		cached?.query === model.query &&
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
			? inlineCompletion(model.history, shown.tabs, model.query)
			: null
	const sections = paletteSections(shown, model.history, model.query, completion, {
		now: model.now,
		scope: model.scope,
		keywords: shown.siteSearches,
		memory: model.memory,
		// The suggestions for another text, typed before, are not this text's.
		suggestions: model.suggested.text === model.query ? model.suggested.suggestions : [],
	})
	const results = {
		query: model.query,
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
					ShellCommand.cases.SelectTab.make({ id: target.id }),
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
		).run(...(turnedOn ? askSuggestions(state, $.model.scope, $.model.query) : []))
		return hasOverlay(previous, "Palette") &&
			previous.overlay.mod &&
			hasOverlay(state, "Palette") &&
			!state.overlay.mod
			? next.run(HtmlCommand.focus(QueryInput, silent))
			: next
	}
	// Opened, or switched between Cmd+T and Cmd+L: start over, with the active tab's URL selected for Cmd+L.
	// Opened again mid-fade, the fade turns around from wherever it got to.
	return $.evolve({
		browser: state,
		now,
		leaving: null,
		suggested: NO_SUGGESTIONS,
		query: mode === "CurrentTab" ? (activeTab(state)?.url ?? "") : "",
		scope: null,
		typedBeforeScope: "",
		completing: false,
		highlighted: 0,
		pointer: null,
	})
		.run(HtmlCommand.focus(QueryInput, silent))
		.run(HtmlCommand.select(QueryInput, silent))
})

/**
 * An extension's popup hangs from where its row was picked: the field it was picked from with Return, or
 * the row it was clicked on.
 */
const measureExtension = <N extends globalThis.Element>(id: string, from: Renderer.Ref<N>) =>
	HtmlCommand.measure(from, (rect) =>
		PaletteMessage.CompletedMeasureExtension({
			id,
			anchor: Option.match(rect, {
				onNone: () => null,
				onSome: ({ x, y, width, height }) => ({ x, y, width, height }),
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
			: measureExtension(item.extension.id, QueryInput)
	const command = commandFor(item, model.browser, split)
	return command === null ? undefined : send(command)
}

const moveSelection = PaletteDef.update("MovedSelection", ($, { by }) => {
	const count = itemsOf($.model).length
	if (count === 0) return $.model
	const highlighted = ($.model.highlighted + by + count) % count
	return $.evolve({ highlighted }).run(
		HtmlCommand.scrollIntoView(ResultRow.at(String(highlighted)), silent, { block: "nearest" }),
	)
})

/**
 * What picking the item teaches the palette, or `null`: the page picked for what was typed, which then
 * ranks first for it, or an action run, which ranks higher the more it is.
 * The address typed or completed inline is not learned: the text already says where it goes.
 */
const lessonOf = (model: PaletteModel, index: number): ShellCommand | null => {
	const item = itemsOf(model)[index]
	if (item === undefined) return null
	const typed = model.query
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

const pressedKey = PaletteDef.update("PressedKey", ($, { key, alt }) => {
	if (key === "Escape") return $.run(closeOverlay)
	const commands = picked($.model, $.model.highlighted, alt)
	return commands === undefined ? $.model : $.run(...commands)
})

const HANDLED_KEYS = new Set(["Enter", "Escape"])

/**
 * Arc's Delete Suggestion: a visited page's row leaves the history at once, and the shell forgets it.
 * The highlight stays on its line, or the last one. Nothing else in the palette is deleted.
 */
const deletedSuggestion = PaletteDef.update("DeletedSuggestion", ($) => {
	const item = itemsOf($.model)[$.model.highlighted]
	if (item?._tag !== "OpenHistory") return $.model
	const { url } = item.entry
	const history = $.model.history.filter((entry) => entry.url !== url)
	const count = itemsOf({ ...$.model, history }).length
	return $.evolve({ history, highlighted: Math.max(0, Math.min($.model.highlighted, count - 1)) }).run(
		send(ShellCommand.cases.DeleteHistoryEntry.make({ url })),
	)
})

const ItemContent = (h: H, item: PaletteItem, browser: BrowserState) => {
	const mode = paletteModeOf(browser)
	const destination = Match.value(mode).pipe(
		Match.when("CurrentTab", () => "Open"),
		Match.when("Split", () => "Open in Split View"),
		Match.when("LittleArc", () => "Open in Little Arc"),
		Match.whenOr("NewTab", null, () => "Open in New Tab"),
		Match.exhaustive,
	)
	return PaletteItem.$match(item, {
		Go: ({ input, url }) => [
			Icon(h, "globe"),
			h.span.class("palette-title").children(input),
			h.span.class("palette-detail").children(url === input ? "" : url),
			h.span.class("palette-hint").children(destination),
		],
		Search: ({ input }) => [
			Icon(h, "search"),
			h.span.class("palette-title").children(input),
			h.span.class("palette-detail").children(`Search ${searchEngineLabel(browser.searchEngine)}`),
			h.span.class("palette-hint").children(destination),
		],
		Shortcut: ({ site, url }) => [
			Icon(h, "globe"),
			h.span.class("palette-title").children(site.name),
			h.span.class("palette-detail").children(displayAddress(url)),
			h.span.class("palette-hint").children(destination),
		],
		SiteSearch: ({ site, input }) => [
			Icon(h, "search"),
			h.span.class("palette-title").children(input),
			h.span.class("palette-detail").children(`Search ${site.name}`),
			h.span.class("palette-hint").children(destination),
		],
		SwitchTab: ({ tab }) => [
			Favicon(h, tab),
			h.span.class("palette-title").children(titleOf(tab)),
			h.span.class("palette-detail").children(displayAddress(tab.url)),
			h.span.class("palette-hint").children(mode === "Split" ? "Add to Split View" : "Switch to Tab"),
		],
		RestoreTab: ({ tab }) => [
			Favicon(h, tab),
			h.span.class("palette-title").children(titleOf(tab)),
			h.span.class("palette-detail").children(displayAddress(tab.url)),
			h.span.class("palette-hint").children("Restore from Archive"),
		],
		OpenHistory: ({ entry }) => [
			Favicon(h, entry),
			h.span.class("palette-title").children(titleOf(entry)),
			h.span.class("palette-detail").children(displayAddress(entry.url)),
			h.span.class("palette-hint").children(destination),
		],
		ModProvider: ({ title }) => [
			Icon(h, "key"),
			h.span.class("palette-title").children(title),
			h.span.class("palette-detail"),
			h.span.class("palette-hint").children("Browser extension"),
		],
		ModView: ({ title, name }) => [
			Icon(h, "puzzle"),
			h.span.class("palette-title").children(title),
			h.span.class("palette-detail").children(name),
			h.span.class("palette-hint").children("Open command", Icon(h, "chevron-right")),
		],
		ModCommand: ({ title, name, url }) => [
			Icon(h, "puzzle"),
			h.span.class("palette-title").children(title),
			h.span.class("palette-detail").children(displayAddress(url)),
			h.span.class("palette-hint").children(name),
		],
		RunAction: ({ action, title }) => [
			Icon(h, GLYPHS[action.id]),
			h.span.class("palette-title").children(title),
			h.span.class("palette-detail"),
			ShortcutChip(h, shortcutOf(action.id, browser.keyBindings), isMac(browser)),
		],
		RunExtension: ({ extension }) => [
			Icon(h, "puzzle"),
			h.span.class("palette-title").children(extensionTitle(extension)),
			h.span.class("palette-detail"),
			h.span.class("palette-hint").children("Extension"),
		],
		SuggestionsNotice: ({ answer, engine }) =>
			answer === "On"
				? [
						Icon(h, "search"),
						h.span.class("palette-title").children(`Show suggestions from ${engine}`),
						h.span.class("palette-detail").children(`Sends what you type to ${engine}.`),
						h.span.class("palette-hint").children("Turn On"),
					]
				: [
						Icon(h, "close"),
						h.span.class("palette-title").children("Don’t show search suggestions"),
						h.span.class("palette-detail").children("Change it in Settings ▸ General."),
						h.span.class("palette-hint").children("Turn Off"),
					],
	})
}

const ShortcutChip = (h: H, keys: string | null, mac: boolean) => keys !== null && Shortcut(h, keys, mac)

const Results = (h: H, model: PaletteModel, browser: BrowserState) => {
	const sections = sectionsOf(model)
	let index = 0
	return h.div
		.class("palette-results")
		.attrs({ id: "palette-results", role: "listbox", "aria-label": "Results" })
		.children(
			sections.map((section, at) =>
				(at === 0 ? h.section.ref(FirstSection) : h.section).children(
					h.h2.class("palette-heading").children(section.title),
					h.ul.attr("role", "group").children(
						section.items.map((item) => {
							const at = index++
							return h.li
								.ref(ResultRow.at(String(at)))
								.class("palette-row", at === model.highlighted && "highlighted")
								.attrs({
									id: `palette-result-${at}`,
									role: "option",
									"aria-selected": String(at === model.highlighted),
								})
								.on("mouseenter", ({ x, y }) =>
									PaletteMessage.HoveredResult({ index: at, at: { x, y } }),
								)
								.on("click", PaletteMessage.ClickedResult({ index: at }))
								.children(ItemContent(h, item, browser))
						}),
					),
				),
			),
		)
}

const NewTabViews = (h: H, browser: BrowserState) => {
	const views = browser.mods.flatMap((mod) => {
		const view = mod.manifest.ui?.newTab
		if (!view || !mod.enabled || mod.hidden?.includes("newTab")) return []
		return [
			h.section
				.key(mod.manifest.id)
				.children(
					h.h2.class("palette-heading").children(mod.manifest.name),
					ModFrame(h, browser.activeProfileId, mod, "newTab", { height: view.height }),
				),
		]
	})
	return views.length ? h.div.class("new-tab-mods").children(views) : null
}

const CommandView = (h: H, browser: BrowserState, route: { id: string; command: string }, open: boolean) => {
	const mod = browser.mods.find((each) => each.manifest.id === route.id)
	const entry = modCommand(mod, route.command)
	return [
		styled(h.div, { layout: "row", gap: "md", height: 48, foreground: "text", font: "body" })
			.class("mod-command-header")
			.on("keydown", ({ key }) => (key === "Escape" ? PaletteMessage.BackMod() : undefined))
			.children(
				h.button
					.class("icon-button")
					.attrs({
						"aria-label": "Back to commands",
						title: "Back to commands",
					})
					.on("click", PaletteMessage.BackMod())
					.children(Icon(h, "back")),
				styled(h.span, { foreground: "muted" })
					.class("mod-command-owner")
					.children(mod?.manifest.name ?? "Bark mods"),
				Icon(h, "chevron-right"),
				h.strong.children(entry?.title ?? "Command unavailable"),
				h.span.class("mod-command-space"),
				entry &&
					h.button
						.class("icon-button")
						.attrs({
							"aria-label": "Pop out command",
							title: "Pop out command",
						})
						.on("click", PaletteMessage.DetachMod())
						.children(Icon(h, "expand")),
				h.button
					.class("icon-button")
					.attrs({
						"aria-label": "Close command",
						title: "Close command",
					})
					.on("click", PaletteMessage.PressedOutside())
					.children(Icon(h, "close")),
			),
		open &&
			mod &&
			entry &&
			ModFrame(h, browser.activeProfileId, mod, "command", { height: entry.height }, entry.id),
	]
}

/** What a key in the field asks for, or `undefined` to leave it to the field. */
const fieldKey = (
	model: PaletteModel,
	completion: Completion | null,
	offered: PaletteScope | null,
	event: {
		readonly key: string
		readonly ctrl: boolean
		readonly alt: boolean
		readonly meta: boolean
		readonly shift: boolean
		readonly composing: boolean
		readonly selectionStart: number | null
		readonly selectionEnd: number | null
	},
) => {
	const { key, composing, selectionStart, selectionEnd } = event
	if (composing) return undefined
	const by = selectionStep(key, event, isMac(model.browser))
	if (by !== undefined) return PaletteMessage.MovedSelection({ by })
	// ⌥⌘⌫ deletes the highlighted suggestion, in a scope too; ⌘⌫ and ⌥⌫ edit the text, and ⇧⌘⌫ is Clear
	// Browsing Data.
	if (key === "Backspace" && event.alt && event.meta && !event.shift && !event.ctrl)
		return PaletteMessage.DeletedSuggestion()
	if (model.scope !== null) {
		// Backspace on the empty field leaves the scope, giving back what entered it; Escape leaves it too.
		if (key === "Backspace" && model.query === "" && selectionEnd === 0)
			return PaletteMessage.LeftScope({ text: model.typedBeforeScope })
		if (key === "Escape") return PaletteMessage.LeftScope({ text: "" })
	}
	const plain = !event.shift && !event.ctrl && !event.alt && !event.meta
	// Tab narrows to the scope the text offers before it takes a completion, as in Arc.
	if (model.scope === null && key === "Tab" && plain && offered !== null)
		return PaletteMessage.EnteredScope({ scope: offered })
	const atEnd = selectionStart === model.query.length && selectionEnd === model.query.length
	if (completion !== null && plain && (key === "Tab" || (key === "ArrowRight" && atEnd))) {
		return PaletteMessage.AcceptedCompletion()
	}
	return HANDLED_KEYS.has(key) ? PaletteMessage.PressedKey({ key, alt: event.alt }) : undefined
}

/**
 * The field: the search glyph, the scope's pill when narrowed, the query with its inline completion, and
 * at its end what Tab would narrow to ("Search Tabs", "Search YouTube").
 */
const Field = (h: H, model: PaletteModel, browser: BrowserState, completion: Completion | null) => {
	const offered =
		model.scope === null
			? offeredScope(model.query, browser.siteSearches, paletteModeOf(browser) === "Split")
			: null
	const hint = offered === null ? null : scopeHint(offered)
	const scope = model.scope
	return h.label.class("palette-field").children(
		Icon(h, "search"),
		// Keyed, as the field's parts appear and go before it: unkeyed, the field would be made anew.
		scope !== null &&
			h.span
				.key("pill")
				.class("palette-scope-pill")
				.attrs({
					"data-color": scope._tag === "Site" ? (scope.site.color ?? undefined) : undefined,
					"aria-label": `Searching ${scopeName(scope)}`,
				})
				.children(scopeName(scope)),
		h.span
			.key("input")
			.class("palette-input")
			.children(
				completion !== null &&
					h.span
						.class("palette-completion")
						.attr("aria-hidden", "true")
						.children(
							h.span.class("palette-typed").children(model.query),
							h.span.class("palette-rest").children(completion.text.slice(model.query.length)),
						),
				// Keyed: unkeyed siblings are matched by position, so the completion appearing before it would
				// take its place and a new, unfocused input would be made mid-typing.
				h.input
					.key("query")
					.ref(QueryInput)
					.attrs({
						type: "text",
						role: "combobox",
						"data-completion": completion?.text.slice(model.query.length),
						// Tab narrows to it; with no scope to narrow to, Tab moves focus as in any field.
						"data-scope": offered === null ? undefined : offered._tag,
						"aria-label": "Search or enter URL",
						"aria-autocomplete": "list",
						"aria-expanded": "true",
						"aria-controls": "palette-results",
						// Only a row that is there: with no results, nothing is active.
						"aria-activedescendant":
							model.highlighted <
							sectionsOf(model).reduce((n, section) => n + section.items.length, 0)
								? `palette-result-${model.highlighted}`
								: undefined,
						// A scope searches only what it names; the Private profile says so where its pages open.
						placeholder:
							scope !== null
								? "Search…"
								: privateOnScreen(browser)
									? "Search Privately or Enter URL…"
									: "Search or Enter URL…",
						spellcheck: "false",
						autocomplete: "off",
					})
					.value(model.query)
					.on("input", ({ value, inputType }) => PaletteMessage.UpdatedQuery({ value, inputType }))
					.on("keydown", (event) => fieldKey(model, completion, offered, event), {
						preventDefault: true,
					}),
			),
		hint !== null &&
			h.span
				.key("hint")
				.class("palette-scope-hint")
				.attr("aria-hidden", "true")
				.children(hint, h.kbd.children("Tab")),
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
		query: "",
		scope: null,
		typedBeforeScope: "",
		completing: false,
		highlighted: 0,
		pointer: null,
	}),
	update: {
		ChangedBrowserState: changedBrowserState,
		ChangedHistory: ($, { history }) => $.evolve(keptHighlight({ ...$.model, history })),
		ChangedPaletteMemory: ($, { memory }) => $.evolve(keptHighlight({ ...$.model, memory })),
		ChangedSuggestions: ($, { suggested }) => $.evolve(keptHighlight({ ...$.model, suggested })),
		UpdatedQuery: ($, { value, inputType }) =>
			$.evolve({ query: value, completing: !inputType.startsWith("delete"), highlighted: 0 }).run(
				...askSuggestions($.model.browser, $.model.scope, value),
			),
		AcceptedCompletion: ($) => {
			const completion = completionOf($.model)
			return completion === null
				? $.model
				: $.evolve({ query: completion.text, completing: false, highlighted: 0 })
		},
		PressedKey: pressedKey,
		MovedSelection: moveSelection,
		EnteredScope: ($, { scope }) =>
			$.evolve({
				scope,
				typedBeforeScope: $.model.query,
				query: "",
				completing: false,
				highlighted: 0,
				pointer: null,
			}),
		LeftScope: ($, { text }) =>
			$.evolve({ scope: null, query: text, completing: false, highlighted: 0, pointer: null }),
		DeletedSuggestion: deletedSuggestion,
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
		HoveredResult: ($, { index, at }) =>
			$.model.pointer?.x === at.x && $.model.pointer.y === at.y
				? $.model
				: $.evolve({ highlighted: index, pointer: at }),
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
		ClickedShortcuts: ($) => (isOpen($.model) ? $.run(runAction("ShowShortcuts")) : $.model),
		PressedOutside: ($) => {
			if (isOpen($.model)) return $.run(closeOverlay)
			// A press while it fades is meant for the page: the exit ends now, so the next one lands.
			return $.model.leaving === null ? $.model : $.evolve(EXITED).run(finishExit).run(scrollToTop)
		},
		CompletedWaitForExit: ($) =>
			$.model.leaving === null ? $.model : $.evolve(EXITED).run(finishExit).run(scrollToTop),
	},
	subscriptions: ({ model }) => [
		// Escape can reach the document before the field takes focus. The field
		// cancels the key when it handles it, and mods own their Back action.
		isOpen(model) &&
			!(hasOverlay(model.browser, "Palette") && model.browser.overlay.mod) &&
			HtmlSubscription.onDocument("keydown", ({ key, composing, defaultPrevented }) =>
				key === "Escape" && !composing && !defaultPrevented
					? PaletteMessage.PressedKey({ key, alt: false })
					: undefined,
			),
		Subscription.make(
			"browserState",
			Stream.unwrap(ShellBridge.useSync((bridge) => bridge.states)).pipe(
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
	],
	view: (h, model) => {
		const browser = shownOf(model)
		const open = isOpen(model)
		const route = hasOverlay(browser, "Palette") ? browser.overlay.mod : undefined
		const address =
			browser !== null &&
			!route &&
			browser.addressBar === "Sidebar" &&
			browser.sidebarVisible &&
			paletteModeOf(browser) === "CurrentTab"
		const completion = open && !route ? completionOf(model) : null
		return h.div
			.class(NativeClass.paletteLayer, open ? "open" : model.leaving !== null && NativeClass.leaving)
			.children(
				browser !== null && [
					h.div
						.class(NativeClass.paletteBackdrop)
						.on("pointerdown", PaletteMessage.PressedOutside()),
					h.div
						.class(
							NativeClass.palette,
							!route && NativeClass.commandPalette,
							address && NativeClass.addressPalette,
						)
						.attrs({ role: "dialog", "aria-label": "Command Bar" })
						.attr("inert", open ? undefined : "")
						.children(
							route
								? CommandView(h, browser, route, open)
								: [
										Field(h, model, browser, completion),
										h.button
											.class("palette-info")
											.attrs({
												type: "button",
												"aria-label": "Keyboard Shortcuts",
												title: "Keyboard Shortcuts",
											})
											.on("click", PaletteMessage.ClickedShortcuts())
											.children(Icon(h, "info")),
										open &&
											!model.query &&
											model.scope === null &&
											paletteModeOf(browser) === "NewTab" &&
											NewTabViews(h, browser),
										Results(h, model, browser),
									],
						),
				],
			)
	},
})

export const Palette = PaletteNoDeps.pipe(
	Component.provide(Layer.mergeAll(WaitForExit.layer, SendShellCommand.layer)),
)
