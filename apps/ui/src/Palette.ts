/**
 * The command palette, after Arc's command bar: one field that goes to an address or searches, switches
 * to an open tab, or runs any of the browser's actions. The shell lays this page over the window in a
 * transparent view while `BrowserState.overlay` is `Palette` (`apps/shell/src/browser.ts`), so all it
 * draws is a dim backdrop and the panel. Whatever it sends the shell closes it.
 */
import { type ActionId, BrowserState, paletteModeOf, ShellCommand } from "@bark/protocol"
import { Component, Subscription, UiSchema } from "@effect/ui"
import { Html, HtmlCommand } from "@effect/ui/html"
import { Layer, Schema, Stream } from "effect"
import { Favicon, type Glyph, Icon } from "./Icon.ts"
import { PaletteItem, type PaletteSection, paletteSections } from "./results.ts"
import { send, SendShellCommand } from "./SendShellCommand.ts"
import { ShellBridge } from "./ShellBridge.ts"
import { activeTab, displayAddress, titleOf } from "./tabs.ts"

const Point = Schema.Struct({ x: Schema.Finite, y: Schema.Finite })

const PaletteMessage = UiSchema.TaggedEnum({
	ChangedBrowserState: { state: BrowserState },
	UpdatedQuery: { value: Schema.String },
	PressedKey: { key: Schema.String },
	HoveredResult: { index: Schema.Int, at: Point },
	ClickedResult: { index: Schema.Int },
	ClickedBackdrop: {},
})

const PaletteModel = Schema.Struct({
	browser: Schema.NullOr(BrowserState),
	query: Schema.String,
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
const silent = () => Component.noop

const GLYPHS = {
	NewTab: "plus",
	OpenLocation: "search",
	CloseTab: "close",
	DuplicateTab: "duplicate",
	CopyUrl: "link",
	Reload: "reload",
	GoBack: "back",
	GoForward: "forward",
	NextTab: "switch",
	PreviousTab: "switch",
	TogglePin: "pin",
	ToggleFavorite: "star",
	ClearToday: "clear",
	ToggleSidebar: "sidebar",
	ResetSidebarWidth: "sidebar",
	ToggleFullScreen: "expand",
	OpenDevTools: "code",
	OpenUiDevTools: "code",
} satisfies Record<ActionId, Glyph>

const sectionsOf = (model: PaletteModel): Array<PaletteSection> =>
	model.browser === null ? [] : paletteSections(model.browser, model.query)

const itemsOf = (model: PaletteModel) => sectionsOf(model).flatMap((section) => section.items)

/** What picking the item asks the shell for: typed text opens a tab or navigates the active one. */
const commandFor = (item: PaletteItem, browser: BrowserState): ShellCommand => {
	const tab = activeTab(browser)
	const open = (input: string) =>
		paletteModeOf(browser) === "CurrentTab" && tab !== undefined
			? ShellCommand.cases.NavigateTab.make({ id: tab.id, input })
			: ShellCommand.cases.OpenTab.make({ input })
	return PaletteItem.$match(item, {
		Go: ({ input }) => open(input),
		Search: ({ input }) => open(input),
		SwitchTab: ({ tab: target }) => ShellCommand.cases.SelectTab.make({ id: target.id }),
		RunAction: ({ action }) => ShellCommand.cases.RunAction.make({ id: action.id }),
	})
}

const close = send(ShellCommand.cases.CloseOverlay.make({}))

const changedBrowserState = PaletteDef.update("ChangedBrowserState", ($, { state }) => {
	const before = $.model.browser === null ? null : paletteModeOf($.model.browser)
	const mode = paletteModeOf(state)
	if (mode === null || mode === before) return $.evolve({ browser: state })
	// Opened, or switched between Cmd+T and Cmd+L: start over, with the active tab's URL selected for Cmd+L.
	return $.evolve({
		browser: state,
		query: mode === "CurrentTab" ? (activeTab(state)?.url ?? "") : "",
		highlighted: 0,
		pointer: null,
	})
		.run(HtmlCommand.focus(QueryInput, silent))
		.run(HtmlCommand.select(QueryInput, silent))
})

/** The command that picks the result at `index`, if there is one. */
const pick = (model: PaletteModel, index: number) => {
	const item = itemsOf(model)[index]
	return item === undefined || model.browser === null ? undefined : send(commandFor(item, model.browser))
}

const pressedKey = PaletteDef.update("PressedKey", ($, { key }) => {
	const count = itemsOf($.model).length
	const step = (by: number) => {
		if (count === 0) return $.model
		const highlighted = ($.model.highlighted + by + count) % count
		return $.evolve({ highlighted }).run(
			HtmlCommand.scrollIntoView(ResultRow.at(String(highlighted)), silent, { block: "nearest" }),
		)
	}
	if (key === "ArrowDown") return step(1)
	if (key === "ArrowUp") return step(-1)
	if (key === "Escape") return $.run(close)
	const command = pick($.model, $.model.highlighted)
	return command === undefined ? $.model : $.run(command)
})

const HANDLED_KEYS = new Set(["ArrowDown", "ArrowUp", "Enter", "Escape"])

const Shortcut = (h: H, shortcut: string) =>
	h.span
		.class("palette-keys")
		.attr("aria-label", shortcut)
		.children(Array.from(shortcut).map((key) => h.kbd.children(key)))

const ItemContent = (h: H, item: PaletteItem, browser: BrowserState) => {
	const destination = paletteModeOf(browser) === "CurrentTab" ? "Open" : "Open in New Tab"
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
			h.span.class("palette-detail").children("Search Google"),
			h.span.class("palette-hint").children(destination),
		],
		SwitchTab: ({ tab }) => [
			Favicon(h, tab),
			h.span.class("palette-title").children(titleOf(tab)),
			h.span.class("palette-detail").children(displayAddress(tab.url)),
			h.span.class("palette-hint").children("Switch to Tab"),
		],
		RunAction: ({ action, title }) => [
			Icon(h, GLYPHS[action.id]),
			h.span.class("palette-title").children(title),
			h.span.class("palette-detail"),
			action.shortcut !== null && Shortcut(h, action.shortcut),
		],
	})
}

const Results = (h: H, model: PaletteModel, browser: BrowserState) => {
	const sections = sectionsOf(model)
	let index = 0
	return h.div
		.class("palette-results")
		.attrs({ id: "palette-results", role: "listbox", "aria-label": "Results" })
		.children(
			sections.map((section) =>
				h.section.children(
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

const PaletteNoDeps = PaletteDef.make({
	init: () => ({ browser: null, query: "", highlighted: 0, pointer: null }),
	update: {
		ChangedBrowserState: changedBrowserState,
		UpdatedQuery: ($, { value }) => $.evolve({ query: value, highlighted: 0 }),
		PressedKey: pressedKey,
		HoveredResult: ($, { index, at }) =>
			$.model.pointer?.x === at.x && $.model.pointer.y === at.y
				? $.model
				: $.evolve({ highlighted: index, pointer: at }),
		ClickedResult: ($, { index }) => {
			const command = pick($.model, index)
			return command === undefined ? $.model : $.run(command)
		},
		ClickedBackdrop: ($) => $.run(close),
	},
	subscriptions: () => [
		Subscription.make(
			"browserState",
			Stream.unwrap(ShellBridge.useSync((bridge) => bridge.states)).pipe(
				Stream.map((state) => PaletteMessage.ChangedBrowserState({ state })),
			),
		),
	],
	view: (h, model) => {
		const browser = model.browser
		return h.div.class("palette-layer").children(
			browser !== null &&
				paletteModeOf(browser) !== null && [
					h.div.class("palette-backdrop").on("click", PaletteMessage.ClickedBackdrop()),
					h.div
						.class("palette")
						.attrs({ role: "dialog", "aria-label": "Command Bar" })
						.children(
							h.label.class("palette-field").children(
								Icon(h, "search"),
								h.input
									.ref(QueryInput)
									.attrs({
										type: "text",
										role: "combobox",
										"aria-label": "Search or enter URL",
										"aria-autocomplete": "list",
										"aria-expanded": "true",
										"aria-controls": "palette-results",
										"aria-activedescendant": `palette-result-${model.highlighted}`,
										placeholder: "Search or Enter URL…",
										spellcheck: "false",
										autocomplete: "off",
									})
									.value(model.query)
									.on("input", ({ value }) => PaletteMessage.UpdatedQuery({ value }))
									.on(
										"keydown",
										({ key, composing }) =>
											HANDLED_KEYS.has(key) && !composing
												? PaletteMessage.PressedKey({ key })
												: undefined,
										{ preventDefault: true },
									),
							),
							Results(h, model, browser),
						),
				],
		)
	},
})

export const Palette = PaletteNoDeps.pipe(
	Component.provide(Layer.provideMerge(SendShellCommand.layer, ShellBridge.layer)),
)
