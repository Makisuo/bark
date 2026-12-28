/**
 * The Archive, after Arc's: the profile's Today tabs that went unseen long enough to be archived, and
 * those Clear Today swept away, newest first. Type to search them, click one (or Enter) to open it again
 * as a Today tab, and choose how long Today tabs may go unseen before they are archived.
 *
 * It is a Tessera screen (`barkScreen`), drawn in the overlay's view while `BrowserState.overlay` is `Archive`:
 * a sheet like the command palette's, its search field over a choice of when tabs are archived and the
 * listbox of archived tabs. It fades away as the palette does.
 */
import {
	ARCHIVE_AFTER,
	ArchiveAfter,
	archiveAfterLabel,
	type ArchivedTab,
	ArchivedTabId,
	BrowserState,
	hasOverlay,
	ShellCommand,
} from "@bark/protocol"
import { Component, Renderer, Subscription, UiSchema } from "@effect/ui"
import { HtmlSubscription } from "@effect/ui/html"
import { TesseraCommand, TextField } from "@mapletechlabs/tessera"
import { Clock, Effect, Layer, Schema, Stream } from "effect"
import { barkScreen } from "./tessera/screen.ts"
import { barkThemes, paletteStyles } from "./design/index.ts"
import { ago } from "./download-text.ts"
import { archiveMatches } from "./results.ts"
import { send, SendShellCommand } from "./SendShellCommand.ts"
import { ShellBridge } from "./ShellBridge.ts"
import { displayAddress, titleOf } from "./tabs.ts"
import {
	closeOverlay,
	finishExit,
	PALETTE_EXIT_MS,
	silent,
	WaitForExit,
	waitForExit,
} from "./overlay-exit.ts"
import { Favicon, Glyph } from "./tessera/extensions.ts"

const ArchiveMessage = UiSchema.TaggedEnum({
	ChangedBrowserState: { state: BrowserState, now: Schema.Finite },
	ChangedQuery: TextField.ChangePayload.fields,
	PressedKey: { chord: Schema.String },
	HoveredRow: { index: Schema.Int },
	ClickedRow: { id: ArchivedTabId },
	ClickedForget: { id: ArchivedTabId },
	ClickedAfter: { after: ArchiveAfter },
	ClickedClose: {},
	PressedOutside: {},
	CompletedWaitForExit: {},
})

const ArchiveModel = Schema.Struct({
	browser: Schema.NullOr(BrowserState),
	/** What the Archive showed when it closed, which it keeps showing while it fades. */
	leaving: Schema.NullOr(BrowserState),
	query: TextField.State,
	/** The highlighted row among those that match; Enter restores it. */
	highlighted: Schema.Int,
	/** The time of the last state, which "3 hours ago" counts from. */
	now: Schema.Finite,
})
type ArchiveModel = typeof ArchiveModel.Type

const ArchiveDef = barkScreen({ name: "Archive", model: ArchiveModel, message: ArchiveMessage })

type H = Component.Helper<typeof ArchiveDef>

const Query = Renderer.ref("Archive.query")

const isOpen = (browser: BrowserState | null) => hasOverlay(browser, "Archive")

const restore = (id: ArchivedTabId) => send(ShellCommand.cases.RestoreArchivedTab.make({ id }))

/** The state it draws: the browser's while it is open, and the one it closed on while it fades. */
const shownOf = (model: ArchiveModel) => (isOpen(model.browser) ? model.browser : model.leaving)

const rowsOf = (model: ArchiveModel): ReadonlyArray<ArchivedTab> =>
	archiveMatches(shownOf(model)?.archive.tabs ?? [], model.query.text)

/** The keys its field gives it: the arrows move the highlight, Return restores, Escape closes. */
const KEYS = ["ArrowDown", "ArrowUp", "Enter", "Escape"]

const ArchiveRow = (h: H, tab: ArchivedTab, at: number, model: ArchiveModel) =>
	h.item
		.title(titleOf(tab))
		.detail(
			[
				displayAddress(tab.url),
				tab.reason === "Cleared" ? "Cleared" : "",
				ago(tab.archivedAt, model.now),
			]
				.filter((part) => part !== "")
				.join(" · "),
		)
		.current(at === model.highlighted)
		.leading(h.extension(Favicon, { title: titleOf(tab), favicon: tab.favicon }))
		.actions(
			h.button
				.variant("ghost")
				.icon("close")
				.iconOnly()
				.label("Remove from Archive")
				.on("press", () => ArchiveMessage.ClickedForget({ id: tab.id })),
		)
		.on("hover", () => ArchiveMessage.HoveredRow({ index: at }))
		.on("press", () => ArchiveMessage.ClickedRow({ id: tab.id }))

/** How long Today tabs may go unseen before they are archived, or Never. */
const AfterPicker = (h: H, browser: BrowserState) =>
	h.stack
		.style(paletteStyles.band)
		.axis("horizontal")
		.align("center")
		.children(
			h.text.style(paletteStyles.bandText).tone("muted").children("Archive inactive Today tabs after"),
			h.choiceGroup
				.appearance("segmented")
				.label("Archive inactive Today tabs after")
				.labelHidden()
				.options(ARCHIVE_AFTER.map((after) => ({ value: after, label: archiveAfterLabel(after) })))
				.selected([browser.archive.after])
				.on("change", ({ selected }) => {
					const after = ARCHIVE_AFTER.find((each) => each === selected[0])
					return after === undefined ? undefined : ArchiveMessage.ClickedAfter({ after })
				}),
		)

export const ArchiveNoDeps = ArchiveDef.make({
	init: () => ({ browser: null, leaving: null, query: TextField.empty, highlighted: 0, now: 0 }),
	update: {
		ChangedBrowserState: ($, { state, now }) => {
			const wasOpen = isOpen($.model.browser)
			if (isOpen(state)) {
				if (wasOpen) {
					// A row forgotten under the highlight leaves it on the row that took its place.
					const count = archiveMatches(state.archive.tabs, $.model.query.text).length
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
					query: TextField.set($.model.query, ""),
					highlighted: 0,
					now,
				}).run(TesseraCommand.focus(Query, silent))
			}
			return wasOpen
				? $.evolve({ browser: state, leaving: $.model.browser, now }).run(
						waitForExit(PALETTE_EXIT_MS, ArchiveMessage.CompletedWaitForExit()),
					)
				: $.evolve({ browser: state, now })
		},
		ChangedQuery: ($, edit) => {
			const query = TextField.changed($.model.query, edit)
			return query === $.model.query ? $.model : $.evolve({ query, highlighted: 0 })
		},
		PressedKey: ($, { chord }) => {
			const rows = rowsOf($.model)
			// The row the keys reach is `current`: the list keeps it in view.
			const step = (by: number) =>
				rows.length === 0
					? $.model
					: $.evolve({ highlighted: ($.model.highlighted + by + rows.length) % rows.length })
			if (chord === "ArrowDown") return step(1)
			if (chord === "ArrowUp") return step(-1)
			if (chord === "Escape") return $.run(closeOverlay)
			const tab = rows[$.model.highlighted]
			return tab === undefined ? $.model : $.run(restore(tab.id))
		},
		HoveredRow: ($, { index }) => $.evolve({ highlighted: index }),
		ClickedRow: ($, { id }) => $.run(restore(id)),
		ClickedForget: ($, { id }) => $.run(send(ShellCommand.cases.ForgetArchivedTab.make({ id }))),
		ClickedAfter: ($, { after }) => $.run(send(ShellCommand.cases.SetArchiveAfter.make({ after }))),
		ClickedClose: ($) => $.run(closeOverlay),
		PressedOutside: ($) => {
			if (isOpen($.model.browser)) return $.run(closeOverlay)
			// A press while it fades is meant for the page: the exit ends now, so the next one lands.
			return $.model.leaving === null ? $.model : $.evolve({ leaving: null }).run(finishExit)
		},
		CompletedWaitForExit: ($) =>
			$.model.leaving === null ? $.model : $.evolve({ leaving: null }).run(finishExit),
	},
	subscriptions: ({ model }) => [
		// Escape closes it wherever the keyboard is, as the other overlays do; the field cancels the key
		// when it takes it.
		isOpen(model.browser) &&
			HtmlSubscription.onDocument("keydown", ({ key, composing, defaultPrevented }) =>
				key === "Escape" && !composing && !defaultPrevented
					? ArchiveMessage.PressedKey({ chord: key })
					: undefined,
			),
		Subscription.make(
			"browserState",
			Stream.unwrap(ShellBridge.useSync((bridge) => bridge.statesWhen(isOpen))).pipe(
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
		const rows = rowsOf(model)
		const total = browser?.archive.tabs.length ?? 0
		return h.sheet
			.theme(barkThemes.palette)
			.open(open)
			.chrome("none")
			.placement("top")
			.width("wide")
			.detent("medium")
			.title("Archive")
			.on("dismiss", () => ArchiveMessage.PressedOutside())
			.children(
				browser !== null && [
					h.searchField
						.ref(Query)
						.appearance("bare")
						.label("Search the Archive")
						.placeholder("Search the Archive…")
						.value(model.query)
						.keys(KEYS)
						.leading(h.extension(Glyph, { name: "archive" }))
						.trailing(
							h.text.tone("muted").children(total === 1 ? "1 tab" : `${total} tabs`),
							h.button
								.variant("secondary")
								.circle()
								.icon("close")
								.iconOnly()
								.label("Close")
								.on("press", () => ArchiveMessage.ClickedClose()),
						)
						.on("change", (edit) => ArchiveMessage.ChangedQuery(edit))
						.on("key", ({ chord }) => ArchiveMessage.PressedKey({ chord })),
					AfterPicker(h, browser),
					rows.length === 0
						? h.emptyState.description(
								total === 0
									? "Inactive tabs and tabs you clear from Today will appear here."
									: "No matching tabs. Try a different title or address.",
							)
						: h.list
								.role("listbox")
								.label("Archived tabs")
								.children(rows.map((tab, at) => ArchiveRow(h, tab, at, model))),
				],
			)
	},
})

export const Archive = ArchiveNoDeps.pipe(
	Component.provide(Layer.mergeAll(WaitForExit.layer, SendShellCommand.layer)),
)
