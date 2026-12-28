/**
 * The find bar (⌘F), after Arc's: a field over the active tab's top right corner that highlights what is
 * typed in the page, says how many matches it has (`3 of 12`), and steps through them with Enter and
 * ⇧Enter, its arrows, or ⌘G and ⇧⌘G from the app menu. Escape or its cross closes it, and the highlights
 * go with it.
 *
 * The shell searches with Chromium's own find (`webContents.findInPage`) and sends the counts back in
 * `Overlay.Find`. While the bar is open the overlay's view is only as large as the bar, so the page keeps
 * the pointer everywhere else; `.find-bar` fills that view less the room for its shadow.
 *
 * Its field keeps what was typed in it, so ⌘F later opens on the last search and runs it again, as
 * Chrome's does. Closed, it fades as the site controls do (`SiteControls.ts`), then tells the shell.
 */
import { BrowserState, hasOverlay, type Overlay, ShellCommand } from "@bark/protocol"
import { Component, Renderer, Subscription, UiSchema } from "@effect/ui"
import { HtmlSubscription } from "@effect/ui/html"
import { TesseraCommand, TextField } from "@mapletechlabs/tessera"
import { Layer, Schema, Stream } from "effect"
import { barkScreen } from "./tessera/screen.ts"
import { barkThemes } from "./design/index.ts"
import { findCount } from "./find-text.ts"
import { closeOverlay, FIND_EXIT_MS, finishExit, silent, WaitForExit, waitForExit } from "./overlay-exit.ts"
import { send, SendShellCommand } from "./SendShellCommand.ts"
import { ShellBridge } from "./ShellBridge.ts"

const FindBarMessage = UiSchema.TaggedEnum({
	ChangedBrowserState: { state: BrowserState },
	UpdatedQuery: TextField.ChangePayload.fields,
	PressedEnter: { shift: Schema.Boolean },
	PressedEscape: {},
	ClickedPrevious: {},
	ClickedNext: {},
	ClickedClose: {},
	CompletedWaitForExit: {},
})

const FindBarModel = Schema.Struct({
	browser: Schema.NullOr(BrowserState),
	/** What the bar showed when it closed, which it keeps showing while it fades. */
	leaving: Schema.NullOr(BrowserState),
	/** What is typed in the field; it outlives the bar, for the next ⌘F to open on. */
	query: TextField.State,
})
type FindBarModel = typeof FindBarModel.Type

const FindBarDef = barkScreen({ name: "FindBar", model: FindBarModel, message: FindBarMessage })

const FindField = Renderer.ref("FindBar.query")

type Find = Extract<Overlay, { readonly _tag: "Find" }>

/** The find bar's search while it is open, which is all that says it is. */
const findOf = (browser: BrowserState | null): Find | null =>
	hasOverlay(browser, "Find") ? browser.overlay : null

const find = (text: string, forward: boolean) => send(ShellCommand.cases.FindInPage.make({ text, forward }))

const changedBrowserState = FindBarDef.update("ChangedBrowserState", ($, { state }) => {
	const before = findOf($.model.browser)
	const after = findOf(state)
	if (after === null) {
		// Another overlay in its place covers the whole window at once, so the bar goes without its exit.
		if (state.overlay !== null) return $.evolve({ browser: state, leaving: null })
		if (before === null) return $.evolve({ browser: state })
		return $.evolve({ browser: state, leaving: $.model.browser }).run(
			waitForExit(FIND_EXIT_MS, FindBarMessage.CompletedWaitForExit()),
		)
	}
	// Opened, or ⌘F again while open: the field has the keyboard with its text selected. Until the page
	// has answered a search, it runs the one in its field again (a close and an open can arrive as one
	// state, so a new `request` may be a new bar). Opened again mid-fade, the fade turns around.
	if (before === null || after.request !== before.request) {
		const text = $.model.query.text
		const focused = $.evolve({ browser: state, leaving: null }).run(
			TesseraCommand.select(FindField, { start: 0, end: text.length }, silent),
		)
		return !after.searched && text !== "" ? focused.run(find(text, true)) : focused
	}
	return $.evolve({ browser: state })
})

/** Steps to the next match of what is typed, or the one before; with nothing typed there is none. */
const step = (query: string, forward: boolean) => (query === "" ? undefined : find(query, forward))

/** A click on an arrow hands the keyboard back to the field, so Enter and ⇧Enter step again. */
const refocus = TesseraCommand.focus(FindField, silent)

const FindBarNoDeps = FindBarDef.make({
	init: () => ({ browser: null, leaving: null, query: TextField.empty }),
	update: {
		ChangedBrowserState: changedBrowserState,
		UpdatedQuery: ($, edit) => {
			const query = TextField.changed($.model.query, edit)
			return query === $.model.query ? $.model : $.evolve({ query }).run(find(query.text, true))
		},
		PressedEnter: ($, { shift }) => {
			const command = step($.model.query.text, !shift)
			return command === undefined ? $.model : $.run(command)
		},
		PressedEscape: ($) => $.run(closeOverlay),
		ClickedPrevious: ($) => {
			const command = step($.model.query.text, false)
			return command === undefined ? $.run(refocus) : $.run(command).run(refocus)
		},
		ClickedNext: ($) => {
			const command = step($.model.query.text, true)
			return command === undefined ? $.run(refocus) : $.run(command).run(refocus)
		},
		ClickedClose: ($) => $.run(closeOverlay),
		CompletedWaitForExit: ($) =>
			$.model.leaving === null ? $.model : $.evolve({ leaving: null }).run(finishExit),
	},
	subscriptions: ({ model }) => [
		Subscription.make(
			"browserState",
			Stream.unwrap(
				ShellBridge.useSync((bridge) => bridge.statesWhen((state) => findOf(state) !== null)),
			).pipe(Stream.map((state) => FindBarMessage.ChangedBrowserState({ state }))),
		),
		findOf(model.browser) !== null &&
			HtmlSubscription.onDocument("keydown", ({ key }) =>
				key === "Escape" ? FindBarMessage.PressedEscape() : undefined,
			),
	],
	view: (h, model) => {
		const open = findOf(model.browser) !== null
		const browser = open ? model.browser : model.leaving
		const found = findOf(browser)
		if (browser === null || found === null) return h.stack
		const searched = model.query.text !== ""
		const count = findCount(
			model.query.text,
			found.searched,
			found.matches,
			found.active,
			found.uncounted === true,
		)
		return h.popover
			.theme(barkThemes.findBar)
			.open(open)
			.width("auto")
			.title("Find in Page")
			.children(
				h.searchField
					.ref(FindField)
					.appearance("bare")
					.label("Find in page")
					.placeholder("Find in Page")
					.keys(["Enter", "shift+Enter"])
					.value(model.query)
					.on("change", FindBarMessage.UpdatedQuery)
					.on("key", ({ chord }) =>
						chord === "Enter" || chord === "shift+Enter"
							? FindBarMessage.PressedEnter({ shift: chord === "shift+Enter" })
							: undefined,
					)
					.trailing(
						h.banner.tone("neutral").description(count),
						h.button
							.iconOnly()
							.icon("arrow-up")
							.label("Previous Match")
							.disabled(!searched)
							.on("press", FindBarMessage.ClickedPrevious()),
						h.button
							.iconOnly()
							.icon("chevron-down")
							.label("Next Match")
							.disabled(!searched)
							.on("press", FindBarMessage.ClickedNext()),
						h.button
							.iconOnly()
							.icon("close")
							.label("Done")
							.on("press", FindBarMessage.ClickedClose()),
					),
			)
	},
})

export const FindBar = FindBarNoDeps.pipe(
	Component.provide(Layer.mergeAll(WaitForExit.layer, SendShellCommand.layer)),
)
