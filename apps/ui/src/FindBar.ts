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
import { BrowserState, type Overlay, ShellCommand } from "@bark/protocol"
import { Command, Component, Subscription, UiSchema } from "@effect/ui"
import { Html, HtmlCommand, HtmlSubscription } from "@effect/ui/html"
import { Effect, Layer, Schema, Stream } from "effect"
import { findCount } from "./find-text.ts"
import { type Glyph, Icon } from "./Icon.ts"
import { send, SendShellCommand } from "./SendShellCommand.ts"
import { ShellBridge } from "./ShellBridge.ts"
import { shownTheme, themeStyle } from "./theme.ts"

const FindBarMessage = UiSchema.TaggedEnum({
	ChangedBrowserState: { state: BrowserState },
	UpdatedQuery: { value: Schema.String },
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
	query: Schema.String,
})
type FindBarModel = typeof FindBarModel.Type

const FindBarDef = Html.component({ name: "FindBar", model: FindBarModel, message: FindBarMessage })

type H = Component.Helper<typeof FindBarDef>

const FindInput = Html.ref("FindBar.query", "input")
const silent = () => Component.noop

/** How long the exit takes: `.find-layer.leaving` in `styles.css` is done a frame before this is. */
class WaitForExit extends Command.Service<WaitForExit>()("find/WaitForExit", {
	args: {},
	success: FindBarMessage,
	// Closed, opened and closed again within one exit, only the last close's wait ends it.
	mode: "switch",
}) {
	static readonly layer = this.toLayer(
		Effect.succeed(() =>
			Effect.sleep("130 millis").pipe(Effect.as(FindBarMessage.CompletedWaitForExit())),
		),
	)
}

type Find = Extract<Overlay, { readonly _tag: "Find" }>

/** The find bar's search while it is open, which is all that says it is. */
const findOf = (browser: BrowserState | null): Find | null =>
	browser?.overlay?._tag === "Find" ? browser.overlay : null

const close = send(ShellCommand.cases.CloseOverlay.make({}))
const finishExit = send(ShellCommand.cases.FinishedOverlayExit.make({}))
const find = (text: string, forward: boolean) => send(ShellCommand.cases.FindInPage.make({ text, forward }))

const changedBrowserState = FindBarDef.update("ChangedBrowserState", ($, { state }) => {
	const before = findOf($.model.browser)
	const after = findOf(state)
	if (after === null) {
		// Another overlay in its place covers the whole window at once, so the bar goes without its exit.
		if (state.overlay !== null) return $.evolve({ browser: state, leaving: null })
		if (before === null) return $.evolve({ browser: state })
		return $.evolve({ browser: state, leaving: $.model.browser }).run(WaitForExit.make({}))
	}
	// Opened, or ⌘F again while open: the field has the keyboard with its text selected. Until the page
	// has answered a search, it runs the one in its field again (a close and an open can arrive as one
	// state, so a new `request` may be a new bar). Opened again mid-fade, the fade turns around.
	if (before === null || after.request !== before.request) {
		const focused = $.evolve({ browser: state, leaving: null })
			.run(HtmlCommand.focus(FindInput, silent))
			.run(HtmlCommand.select(FindInput, silent))
		return !after.searched && $.model.query !== "" ? focused.run(find($.model.query, true)) : focused
	}
	return $.evolve({ browser: state })
})

const StepButton = (h: H, glyph: Glyph, label: string, enabled: boolean) =>
	h.button
		.class("find-button")
		.attrs({ type: "button", "aria-label": label, title: label })
		.attr("disabled", enabled ? undefined : "")
		.children(Icon(h, glyph))

const Bar = (h: H, model: FindBarModel, found: Find) => {
	const searched = model.query !== ""
	return h.div
		.class("find-bar")
		.attrs({ role: "search", "aria-label": "Find in Page" })
		.children(
			Icon(h, "search"),
			h.input
				.ref(FindInput)
				.attrs({
					type: "text",
					"aria-label": "Find in page",
					placeholder: "Find in Page",
					spellcheck: "false",
					autocomplete: "off",
				})
				.value(model.query)
				.on("input", ({ value }) => FindBarMessage.UpdatedQuery({ value }))
				.on(
					"keydown",
					({ key, shift, composing }) =>
						key === "Enter" && !composing ? FindBarMessage.PressedEnter({ shift }) : undefined,
					{ preventDefault: true },
				),
			h.span
				.class("find-count")
				.attr("aria-live", "polite")
				.children(findCount(model.query, found.searched, found.matches, found.active)),
			StepButton(h, "chevron-up", "Previous Match", searched).on(
				"click",
				FindBarMessage.ClickedPrevious(),
			),
			StepButton(h, "chevron-down", "Next Match", searched).on("click", FindBarMessage.ClickedNext()),
			h.button
				.class("find-button")
				.attrs({ type: "button", "aria-label": "Done", title: "Done" })
				.on("click", FindBarMessage.ClickedClose())
				.children(Icon(h, "close")),
		)
}

/** Steps to the next match of what is typed, or the one before; with nothing typed there is none. */
const step = (query: string, forward: boolean) => (query === "" ? undefined : find(query, forward))

/** A click on an arrow hands the keyboard back to the field, so Enter and ⇧Enter step again. */
const refocus = HtmlCommand.focus(FindInput, silent)

const FindBarNoDeps = FindBarDef.make({
	init: () => ({ browser: null, leaving: null, query: "" }),
	update: {
		ChangedBrowserState: changedBrowserState,
		UpdatedQuery: ($, { value }) => $.evolve({ query: value }).run(find(value, true)),
		PressedEnter: ($, { shift }) => {
			const command = step($.model.query, !shift)
			return command === undefined ? $.model : $.run(command)
		},
		PressedEscape: ($) => $.run(close),
		ClickedPrevious: ($) => {
			const command = step($.model.query, false)
			return command === undefined ? $.run(refocus) : $.run(command).run(refocus)
		},
		ClickedNext: ($) => {
			const command = step($.model.query, true)
			return command === undefined ? $.run(refocus) : $.run(command).run(refocus)
		},
		ClickedClose: ($) => $.run(close),
		CompletedWaitForExit: ($) =>
			$.model.leaving === null ? $.model : $.evolve({ leaving: null }).run(finishExit),
	},
	subscriptions: ({ model }) => [
		Subscription.make(
			"browserState",
			Stream.unwrap(ShellBridge.useSync((bridge) => bridge.states)).pipe(
				Stream.map((state) => FindBarMessage.ChangedBrowserState({ state })),
			),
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
		if (browser === null || found === null) return h.div.class("find-layer")
		return h.div
			.class("find-layer", !open && "leaving")
			.style(themeStyle(shownTheme(browser).backdrop))
			.children(Bar(h, model, found))
	},
})

export const FindBar = FindBarNoDeps.pipe(
	Component.provide(
		Layer.mergeAll(WaitForExit.layer, SendShellCommand.layer).pipe(Layer.provideMerge(ShellBridge.layer)),
	),
)
