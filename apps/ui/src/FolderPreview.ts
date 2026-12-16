/**
 * A collapsed Pinned folder's preview, after Arc's: rest the pointer on the folder's header and a dark card
 * comes up beside the sidebar with every tab the folder holds, in its folders too, the one last shown
 * first, under a search field. It leaves the keyboard where it was, so a pointer resting on a folder never
 * takes the typing: the field has it once the pointer comes onto the card or presses the field. Type to
 * narrow them by title or address, the arrows and Enter or a click open one, and Escape, a press outside or
 * the pointer leaving both the header and the card closes it. `folder-preview.ts` has its measures.
 *
 * It is drawn in the overlay's view while `BrowserState.overlay` is `FolderPreview`. That view covers the
 * sidebar too, so the header is stood in for here (`.fp-anchor`), where it keeps the card open under the
 * pointer. The native overlay lets presses there through to the header itself (`hitTest`'s hole in
 * `rune/Document.ts`), so it is dragged, renamed and clicked as ever; where a host cannot, a click on the
 * stand-in opens the folder as the header's would. Closed, the card fades away, then tells the shell
 * (`FinishedOverlayExit`).
 */
import { BrowserState, hasOverlay, ShellCommand, type Tab, TabId } from "@bark/protocol"
import { Command, Component, Subscription, UiSchema } from "@effect/ui"
import { Html, HtmlCommand, HtmlSubscription } from "@effect/ui/html"
import { Effect, Layer, Match, Schema, Stream } from "effect"
import { previewRows } from "./folder-preview.ts"
import { Favicon, Icon } from "./Icon.ts"
import {
	closeOverlay,
	finishExit,
	FOLDER_PREVIEW_EXIT_MS,
	silent,
	WaitForExit,
	waitForExit,
} from "./overlay-exit.ts"
import { send, SendShellCommand } from "./SendShellCommand.ts"
import { ShellBridge } from "./ShellBridge.ts"
import { titleOf } from "./tabs.ts"

/** The keys the card takes from its search field: the arrows move the light, Enter opens, Escape closes. */
const PreviewKey = Schema.Literals(["ArrowDown", "ArrowUp", "Enter", "Escape"])
const isPreviewKey = Schema.is(PreviewKey)

const Point = Schema.Struct({ x: Schema.Finite, y: Schema.Finite })

const FolderPreviewMessage = UiSchema.TaggedEnum({
	ChangedBrowserState: { state: BrowserState },
	EnteredPreview: {},
	EnteredCard: {},
	PressedQuery: {},
	LeftPreview: {},
	CompletedWaitToClose: {},
	PressedOutside: {},
	PressedKey: { key: PreviewKey },
	TypedQuery: { value: Schema.String },
	HoveredRow: { index: Schema.Int, at: Point },
	ClickedRow: { id: TabId },
	ClickedFolder: {},
	RightClickedFolder: { x: Schema.Finite, y: Schema.Finite },
	CompletedWaitForExit: {},
})
type FolderPreviewMessage = typeof FolderPreviewMessage.Type

const FolderPreviewModel = Schema.Struct({
	browser: Schema.NullOr(BrowserState),
	/** What the card showed when it closed, which it keeps showing while it fades. */
	leaving: Schema.NullOr(BrowserState),
	/** Whether the pointer is over the card or the folder's header, which keeps it open. */
	hovered: Schema.Boolean,
	/** Whether the card has taken the keyboard, which it does once the pointer comes onto it. */
	keyboard: Schema.Boolean,
	query: Schema.String,
	/** The highlighted row among those that match, from the first; Enter opens it. */
	highlighted: Schema.Int,
	/**
	 * Where the pointer was when it last lit a row. Rows that scroll or change under a still pointer report a
	 * hover at the same place, which must not take the light from the arrow keys.
	 */
	pointer: Schema.NullOr(Point),
})
type FolderPreviewModel = typeof FolderPreviewModel.Type

const FolderPreviewDef = Html.component({
	name: "FolderPreview",
	model: FolderPreviewModel,
	message: FolderPreviewMessage,
})

type H = Component.Helper<typeof FolderPreviewDef>

const QueryInput = Html.ref("FolderPreview.query", "input")
const Row = Html.ref("FolderPreview.row", "button")

/**
 * How long the card stays once the pointer has left it and the header: long enough to cross the gap
 * between them, or to come back after overshooting.
 */
class WaitToClose extends Command.Service<WaitToClose>()("folderPreview/WaitToClose", {
	args: {},
	success: FolderPreviewMessage,
	mode: "switch",
}) {
	static readonly layer = this.toLayer(
		Effect.succeed(() =>
			Effect.sleep("160 millis").pipe(Effect.as(FolderPreviewMessage.CompletedWaitToClose())),
		),
	)
}

/** The preview while it is open, which is all that says it is. */
const openOf = (browser: BrowserState | null) =>
	hasOverlay(browser, "FolderPreview") ? browser.overlay : null

const shownOf = (model: FolderPreviewModel) =>
	openOf(model.browser) !== null ? model.browser : model.leaving

const rowsOf = (model: FolderPreviewModel): ReadonlyArray<Tab> => {
	const browser = shownOf(model)
	const open = openOf(browser)
	return browser === null || open === null ? [] : previewRows(browser.tabs, open.order, model.query)
}

const open = (id: TabId) => send(ShellCommand.cases.SelectTab.make({ id }))

/** Whether the open card has yet to take the keyboard, which it does once. */
const taking = (model: FolderPreviewModel) => !model.keyboard && openOf(model.browser) !== null
const takeKeyboard = send(ShellCommand.cases.TakeOverlayKeyboard.make({}))
const focusQuery = HtmlCommand.focus(QueryInput, silent)

const PreviewRow = (h: H, tab: Tab, at: number, highlighted: boolean) =>
	h.button
		.ref(Row.at(String(at)))
		.class("fp-row", highlighted && "highlighted")
		.attrs({
			id: `fp-row-${at}`,
			role: "option",
			"aria-selected": String(highlighted),
			title: tab.url,
			tabindex: "-1",
		})
		.on("mouseenter", ({ x, y }) => FolderPreviewMessage.HoveredRow({ index: at, at: { x, y } }))
		.on("click", FolderPreviewMessage.ClickedRow({ id: tab.id }))
		.children(Favicon(h, tab), h.span.class("fp-title").children(titleOf(tab)))

const FolderPreviewNoDeps = FolderPreviewDef.make({
	init: () => ({
		browser: null,
		leaving: null,
		hovered: true,
		keyboard: false,
		query: "",
		highlighted: 0,
		pointer: null,
	}),
	update: {
		ChangedBrowserState: ($, { state }) => {
			const was = openOf($.model.browser)
			const now = openOf(state)
			if (now !== null) {
				// The same folder's again: its rows may have changed or moved, so the light stays on the tab it
				// was on, or on a row near where that was.
				if (was !== null && was.folder === now.folder) {
					const lit = rowsOf($.model)[$.model.highlighted]?.id
					const rows = previewRows(state.tabs, now.order, $.model.query)
					const at = rows.findIndex((tab) => tab.id === lit)
					return $.evolve({
						browser: state,
						highlighted:
							at >= 0 ? at : Math.max(0, Math.min($.model.highlighted, rows.length - 1)),
					})
				}
				// Opened, because the pointer rests on the header: the first row lit, the keyboard left where it is.
				return $.evolve({
					browser: state,
					leaving: null,
					hovered: true,
					keyboard: false,
					query: "",
					highlighted: 0,
					pointer: null,
				})
			}
			return was !== null
				? $.evolve({ browser: state, leaving: $.model.browser }).run(
						waitForExit(FOLDER_PREVIEW_EXIT_MS, FolderPreviewMessage.CompletedWaitForExit()),
					)
				: $.evolve({ browser: state })
		},
		EnteredPreview: ($) => $.evolve({ hovered: true }),
		// On the card, it takes the keyboard from wherever it was, once, and its field has it.
		EnteredCard: ($) =>
			taking($.model)
				? $.evolve({ hovered: true, keyboard: true }).run(takeKeyboard).run(focusQuery)
				: $.evolve({ hovered: true }),
		PressedQuery: ($) =>
			taking($.model) ? $.evolve({ keyboard: true }).run(takeKeyboard).run(focusQuery) : $.model,
		LeftPreview: ($) => $.evolve({ hovered: false }).run(WaitToClose.make({})),
		CompletedWaitToClose: ($) =>
			openOf($.model.browser) !== null && !$.model.hovered ? $.run(closeOverlay) : $.model,
		PressedOutside: ($) => {
			if (openOf($.model.browser) !== null) return $.run(closeOverlay)
			// A press while it fades is meant for the page: the exit ends now, so the next one lands.
			return $.model.leaving === null ? $.model : $.evolve({ leaving: null }).run(finishExit)
		},
		PressedKey: ($, { key }) => {
			const rows = rowsOf($.model)
			const step = (by: number) => {
				if (rows.length === 0) return $.model
				const highlighted = ($.model.highlighted + by + rows.length) % rows.length
				return $.evolve({ highlighted }).run(
					HtmlCommand.scrollIntoView(Row.at(String(highlighted)), silent, { block: "nearest" }),
				)
			}
			return Match.value(key).pipe(
				Match.when("Escape", () => $.run(closeOverlay)),
				Match.when("ArrowDown", () => step(1)),
				Match.when("ArrowUp", () => step(-1)),
				Match.when("Enter", () => {
					const tab = rows[$.model.highlighted]
					return tab === undefined ? $.model : $.run(closeOverlay).run(open(tab.id))
				}),
				Match.exhaustive,
			)
		},
		TypedQuery: ($, { value }) => $.evolve({ query: value, highlighted: 0 }),
		HoveredRow: ($, { index, at }) =>
			$.model.pointer?.x === at.x && $.model.pointer.y === at.y
				? $.model
				: $.evolve({ highlighted: index, pointer: at }),
		// Closed first: shown before, the tab would jump to the top of the card's rows as it goes.
		ClickedRow: ($, { id }) => $.run(closeOverlay).run(open(id)),
		// The folder's menu, from its header under the card, as the header's own right-click opens it.
		RightClickedFolder: ($, { x, y }) => {
			const preview = openOf($.model.browser)
			return preview === null
				? $.model
				: $.run(
						send(
							ShellCommand.cases.ShowFolderMenu.make({
								id: preview.folder,
								x: Math.round(x),
								y: Math.round(y),
							}),
						),
					)
		},
		ClickedFolder: ($) => {
			const preview = openOf($.model.browser)
			return preview === null
				? $.model
				: $.run(send(ShellCommand.cases.ToggleFolderCollapsed.make({ id: preview.folder }))).run(
						closeOverlay,
					)
		},
		CompletedWaitForExit: ($) =>
			$.model.leaving === null ? $.model : $.evolve({ leaving: null }).run(finishExit),
	},
	subscriptions: ({ model }) => [
		Subscription.make(
			"browserState",
			Stream.unwrap(ShellBridge.useSync((bridge) => bridge.states)).pipe(
				Stream.map((state) => FolderPreviewMessage.ChangedBrowserState({ state })),
			),
		),
		// Escape closes it wherever the keyboard is, as the other overlays do.
		openOf(model.browser) !== null &&
			HtmlSubscription.onDocument("keydown", ({ key }) =>
				key === "Escape" ? FolderPreviewMessage.PressedKey({ key: "Escape" }) : undefined,
			),
	],
	view: (h, model) => {
		const leaving = openOf(model.browser) === null
		const browser = shownOf(model)
		const preview = openOf(browser)
		if (browser === null || preview === null) return h.div.class("fp-layer")
		const rows = rowsOf(model)
		const name = browser.folders.find((each) => each.id === preview.folder)?.name ?? "Folder"
		return h.div.class("fp-layer", leaving && "leaving").children(
			h.div
				.class("fp-outside")
				.on("pointerdown", FolderPreviewMessage.PressedOutside())
				.on("mouseenter", FolderPreviewMessage.LeftPreview()),
			h.button
				.class("fp-anchor")
				.attrs({ "aria-label": `Open ${name}`, tabindex: "-1" })
				.on("mouseenter", FolderPreviewMessage.EnteredPreview())
				.on("mouseleave", FolderPreviewMessage.LeftPreview())
				.on("click", FolderPreviewMessage.ClickedFolder())
				.on("contextmenu", ({ x, y }) => FolderPreviewMessage.RightClickedFolder({ x, y }), {
					preventDefault: true,
				}),
			h.div
				.class("folder-preview")
				.attrs({ role: "dialog", "aria-label": name, "data-rows": String(rows.length) })
				.attr("inert", leaving ? "" : undefined)
				.on("mouseenter", FolderPreviewMessage.EnteredCard())
				.on("mouseleave", FolderPreviewMessage.LeftPreview())
				.children(
					h.div.class("fp-search").children(
						Icon(h, "search"),
						h.input
							.ref(QueryInput)
							.attrs({
								type: "text",
								role: "combobox",
								"aria-label": `Search ${name}`,
								"aria-autocomplete": "list",
								"aria-expanded": "true",
								"aria-controls": "fp-rows",
								"aria-activedescendant":
									rows.length === 0 ? undefined : `fp-row-${model.highlighted}`,
								placeholder: "Search…",
								spellcheck: "false",
								autocomplete: "off",
							})
							.value(model.query)
							.on("pointerdown", FolderPreviewMessage.PressedQuery())
							.on("input", ({ value }) => FolderPreviewMessage.TypedQuery({ value }))
							.on(
								"keydown",
								({ key, composing }) =>
									isPreviewKey(key) && !composing
										? FolderPreviewMessage.PressedKey({ key })
										: undefined,
								{ preventDefault: true },
							),
					),
					rows.length === 0
						? model.query !== "" &&
								h.div.class("fp-empty").children("No tabs matching that search 🤔")
						: h.div
								.class("fp-rows")
								.attrs({ id: "fp-rows", role: "listbox", "aria-label": `Tabs in ${name}` })
								.children(
									rows.map((tab, at) => PreviewRow(h, tab, at, at === model.highlighted)),
								),
				),
		)
	},
})

export const FolderPreview = FolderPreviewNoDeps.pipe(
	Component.provide(Layer.mergeAll(WaitToClose.layer, WaitForExit.layer, SendShellCommand.layer)),
)
