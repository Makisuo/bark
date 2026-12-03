/**
 * The Archive, after Arc's: the profile's Today tabs that went unseen long enough to be archived, and
 * those Clear Today swept away, newest first. Type to search them, click one (or Enter) to open it again
 * as a Today tab, and choose how long Today tabs may go unseen before they are archived.
 *
 * It is drawn in the overlay's view while `BrowserState.overlay` is `Archive`, as a panel like the command
 * palette's (it borrows its look from `.palette-layer`), and fades away as the palette does.
 */
import {
	ARCHIVE_AFTER,
	ArchiveAfter,
	archiveAfterLabel,
	type ArchivedTab,
	ArchivedTabId,
	BrowserState,
	ShellCommand,
} from "@bark/protocol"
import { Command, Component, Subscription, UiSchema } from "@effect/ui"
import { Html, HtmlCommand, HtmlSubscription } from "@effect/ui/html"
import { Clock, Effect, Layer, Schema, Stream } from "effect"
import { ago } from "./download-text.ts"
import { Favicon, Icon } from "./Icon.ts"
import { archiveMatches } from "./results.ts"
import { send, SendShellCommand } from "./SendShellCommand.ts"
import { ShellBridge } from "./ShellBridge.ts"
import { displayAddress, titleOf } from "./tabs.ts"
import { shownTheme, themeStyle } from "./theme.ts"

const Point = Schema.Struct({ x: Schema.Finite, y: Schema.Finite })

const ArchiveMessage = UiSchema.TaggedEnum({
	ChangedBrowserState: { state: BrowserState, now: Schema.Finite },
	UpdatedQuery: { value: Schema.String },
	PressedKey: { key: Schema.String },
	HoveredRow: { index: Schema.Int, at: Point },
	ClickedRow: { id: ArchivedTabId },
	ClickedForget: { id: ArchivedTabId },
	ClickedAfter: { after: ArchiveAfter },
	PressedOutside: {},
	CompletedWaitForExit: {},
})

const ArchiveModel = Schema.Struct({
	browser: Schema.NullOr(BrowserState),
	/** What the Archive showed when it closed, which it keeps showing while it fades. */
	leaving: Schema.NullOr(BrowserState),
	query: Schema.String,
	/** The highlighted row among those that match; Enter restores it. */
	highlighted: Schema.Int,
	/** The time of the last state, which "3 hours ago" counts from. */
	now: Schema.Finite,
	/**
	 * Where the pointer was when it last highlighted a row. Rows that scroll or change under a still
	 * pointer report a hover at the same place, which must not take the highlight from the keys.
	 */
	pointer: Schema.NullOr(Point),
})
type ArchiveModel = typeof ArchiveModel.Type

const ArchiveDef = Html.component({ name: "Archive", model: ArchiveModel, message: ArchiveMessage })

type H = Component.Helper<typeof ArchiveDef>

const QueryInput = Html.ref("Archive.query", "input")
const Row = Html.ref("Archive.row", "li")
const silent = () => Component.noop

/** How long the exit takes: the palette's, whose `.palette-layer.leaving` it borrows. */
class WaitForExit extends Command.Service<WaitForExit>()("archive/WaitForExit", {
	args: {},
	success: ArchiveMessage,
	mode: "switch",
}) {
	static readonly layer = this.toLayer(
		Effect.succeed(() =>
			Effect.sleep("120 millis").pipe(Effect.as(ArchiveMessage.CompletedWaitForExit())),
		),
	)
}

const isOpen = (browser: BrowserState | null) => browser?.overlay?._tag === "Archive"

const close = send(ShellCommand.cases.CloseOverlay.make({}))
const finishExit = send(ShellCommand.cases.FinishedOverlayExit.make({}))
const restore = (id: ArchivedTabId) => send(ShellCommand.cases.RestoreArchivedTab.make({ id }))

/** The state it draws: the browser's while it is open, and the one it closed on while it fades. */
const shownOf = (model: ArchiveModel) => (isOpen(model.browser) ? model.browser : model.leaving)

const rowsOf = (model: ArchiveModel): ReadonlyArray<ArchivedTab> =>
	archiveMatches(shownOf(model)?.archive.tabs ?? [], model.query)

/**
 * A press on one of its buttons leaves the keyboard in the search field, so the arrows, Enter and Escape
 * keep working after a click on a choice or a row's cross.
 */
const keepFocus = () => undefined

const HANDLED_KEYS = new Set(["ArrowDown", "ArrowUp", "Enter", "Escape"])

const ArchiveRow = (h: H, tab: ArchivedTab, at: number, model: ArchiveModel) =>
	h.li
		.ref(Row.at(String(at)))
		.class("palette-row", "archive-row", at === model.highlighted && "highlighted")
		.attrs({ id: `archive-row-${at}`, role: "option", "aria-selected": String(at === model.highlighted) })
		.on("mouseenter", ({ x, y }) => ArchiveMessage.HoveredRow({ index: at, at: { x, y } }))
		.on("click", ArchiveMessage.ClickedRow({ id: tab.id }))
		.children(
			Favicon(h, tab),
			h.span.class("palette-title").children(titleOf(tab)),
			h.span
				.class("palette-detail")
				.children(
					[
						displayAddress(tab.url),
						tab.reason === "Cleared" ? "Cleared" : "",
						ago(tab.archivedAt, model.now),
					]
						.filter((part) => part !== "")
						.join(" · "),
				),
			h.button
				.class("archive-forget")
				.attrs({ "aria-label": "Remove from Archive", title: "Remove from Archive", tabindex: "-1" })
				.on("mousedown", keepFocus, { preventDefault: "always" })
				.on("click", ArchiveMessage.ClickedForget({ id: tab.id }))
				.children(Icon(h, "close")),
		)

/** How long Today tabs may go unseen before they are archived, as a row of four choices. */
const AfterPicker = (h: H, browser: BrowserState) =>
	h.div.class("archive-after").children(
		h.span.class("archive-after-label").children("Archive Today tabs unseen for"),
		h.div
			.class("archive-after-choices")
			.attrs({ role: "radiogroup", "aria-label": "Archive Today tabs unseen for" })
			.children(
				ARCHIVE_AFTER.map((after) =>
					h.button
						.class("archive-after-choice", after === browser.archive.after && "selected")
						.attrs({ role: "radio", "aria-checked": String(after === browser.archive.after) })
						.on("mousedown", keepFocus, { preventDefault: "always" })
						.on("click", ArchiveMessage.ClickedAfter({ after }))
						.children(archiveAfterLabel(after)),
				),
			),
	)

const ArchiveNoDeps = ArchiveDef.make({
	init: () => ({ browser: null, leaving: null, query: "", highlighted: 0, now: 0, pointer: null }),
	update: {
		ChangedBrowserState: ($, { state, now }) => {
			const wasOpen = isOpen($.model.browser)
			if (isOpen(state)) {
				if (wasOpen) {
					// A row forgotten under the highlight leaves it on the row that took its place.
					const count = archiveMatches(state.archive.tabs, $.model.query).length
					return $.evolve({
						browser: state,
						now,
						highlighted: Math.max(0, Math.min($.model.highlighted, count - 1)),
					})
				}
				// Opened, or again mid-fade: it starts over on the newest, with the field ready to type in.
				return $.evolve({
					browser: state,
					leaving: null,
					query: "",
					highlighted: 0,
					now,
					pointer: null,
				}).run(HtmlCommand.focus(QueryInput, silent))
			}
			return wasOpen
				? $.evolve({ browser: state, leaving: $.model.browser, now }).run(WaitForExit.make({}))
				: $.evolve({ browser: state, now })
		},
		UpdatedQuery: ($, { value }) => $.evolve({ query: value, highlighted: 0 }),
		PressedKey: ($, { key }) => {
			const rows = rowsOf($.model)
			const step = (by: number) => {
				if (rows.length === 0) return $.model
				const highlighted = ($.model.highlighted + by + rows.length) % rows.length
				return $.evolve({ highlighted }).run(
					HtmlCommand.scrollIntoView(Row.at(String(highlighted)), silent, { block: "nearest" }),
				)
			}
			if (key === "ArrowDown") return step(1)
			if (key === "ArrowUp") return step(-1)
			if (key === "Escape") return $.run(close)
			const tab = rows[$.model.highlighted]
			return tab === undefined ? $.model : $.run(restore(tab.id))
		},
		HoveredRow: ($, { index, at }) =>
			$.model.pointer?.x === at.x && $.model.pointer.y === at.y
				? $.model
				: $.evolve({ highlighted: index, pointer: at }),
		ClickedRow: ($, { id }) => $.run(restore(id)),
		ClickedForget: ($, { id }) => $.run(send(ShellCommand.cases.ForgetArchivedTab.make({ id }))),
		ClickedAfter: ($, { after }) => $.run(send(ShellCommand.cases.SetArchiveAfter.make({ after }))),
		PressedOutside: ($) => {
			if (isOpen($.model.browser)) return $.run(close)
			// A press while it fades is meant for the page: the exit ends now, so the next one lands.
			return $.model.leaving === null ? $.model : $.evolve({ leaving: null }).run(finishExit)
		},
		CompletedWaitForExit: ($) =>
			$.model.leaving === null ? $.model : $.evolve({ leaving: null }).run(finishExit),
	},
	subscriptions: ({ model }) => [
		// Escape closes it wherever the keyboard is, as the other overlays do.
		isOpen(model.browser) &&
			HtmlSubscription.onDocument("keydown", ({ key }) =>
				key === "Escape" ? ArchiveMessage.PressedKey({ key }) : undefined,
			),
		Subscription.make(
			"browserState",
			Stream.unwrap(ShellBridge.useSync((bridge) => bridge.states)).pipe(
				Stream.mapEffect((state) =>
					Effect.map(Clock.currentTimeMillis, (now) =>
						ArchiveMessage.ChangedBrowserState({ state, now }),
					),
				),
			),
		),
	],
	view: (h, model) => {
		const browser = shownOf(model)
		const open = isOpen(model.browser)
		if (browser === null) return h.div.class("palette-layer", "archive-layer")
		const rows = rowsOf(model)
		const total = browser.archive.tabs.length
		return h.div
			.class("palette-layer", "archive-layer", open ? "open" : "leaving")
			.style(themeStyle(shownTheme(browser).backdrop))
			.children(
				h.div.class("palette-backdrop").on("pointerdown", ArchiveMessage.PressedOutside()),
				h.div
					.class("palette", "archive")
					.attrs({ role: "dialog", "aria-label": "Archive" })
					.attr("inert", open ? undefined : "")
					.children(
						h.label.class("palette-field").children(
							Icon(h, "archive"),
							h.input
								.ref(QueryInput)
								.attrs({
									type: "text",
									role: "combobox",
									"aria-label": "Search the Archive",
									"aria-autocomplete": "list",
									"aria-expanded": "true",
									"aria-controls": "archive-rows",
									"aria-activedescendant": `archive-row-${model.highlighted}`,
									placeholder: "Search the Archive…",
									spellcheck: "false",
									autocomplete: "off",
								})
								.value(model.query)
								.on("input", ({ value }) => ArchiveMessage.UpdatedQuery({ value }))
								.on(
									"keydown",
									({ key, composing }) =>
										HANDLED_KEYS.has(key) && !composing
											? ArchiveMessage.PressedKey({ key })
											: undefined,
									{ preventDefault: true },
								),
							h.span.class("palette-hint").children(total === 1 ? "1 tab" : `${total} tabs`),
						),
						AfterPicker(h, browser),
						rows.length === 0
							? h.div
									.class("archive-empty")
									.children(
										total === 0
											? "Today tabs you leave unseen, and those you clear, are kept here."
											: "No archived tab matches.",
									)
							: h.ul
									.class("palette-results", "archive-rows")
									.attrs({
										id: "archive-rows",
										role: "listbox",
										"aria-label": "Archived tabs",
									})
									.children(rows.map((tab, at) => ArchiveRow(h, tab, at, model))),
					),
			)
	},
})

export const Archive = ArchiveNoDeps.pipe(
	Component.provide(
		Layer.mergeAll(WaitForExit.layer, SendShellCommand.layer).pipe(Layer.provideMerge(ShellBridge.layer)),
	),
)
