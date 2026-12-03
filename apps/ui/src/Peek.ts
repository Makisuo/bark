/**
 * Peek, after Arc's: a link from a Favorite or Pinned tab to another site floats over the tab instead of
 * opening one. This draws Peek's frame in the overlay's view while `BrowserState.overlay` is `Peek`: a
 * dim over the window, and a card at `BrowserState.peek.frame` whose header has the page's title and its
 * buttons. The page itself is a view of its own the shell lays over the card, under the header
 * (`apps/shell/src/browser.ts`).
 *
 * A press outside the card, the close button or Escape closes Peek; Open in Tab keeps the page as a Today
 * tab. It leaves as the plus menu does: it keeps drawing the card it last showed, with `leaving` on its
 * layer, until its exit is over, then tells the shell (`FinishedOverlayExit`).
 */
import { BrowserState, PEEK_HEADER_HEIGHT, Peek as PeekPage, ShellCommand } from "@bark/protocol"
import { Command, Component, Subscription, UiSchema } from "@effect/ui"
import { Html, HtmlSubscription } from "@effect/ui/html"
import { Effect, Layer, Schema, Stream } from "effect"
import { Icon } from "./Icon.ts"
import { send, SendShellCommand } from "./SendShellCommand.ts"
import { ShellBridge } from "./ShellBridge.ts"
import { displayAddress } from "./tabs.ts"
import { shownTheme, themeStyle } from "./theme.ts"

const PeekMessage = UiSchema.TaggedEnum({
	ChangedBrowserState: { state: BrowserState },
	PressedOutside: {},
	PressedEscape: {},
	ClickedClose: {},
	ClickedOpenInTab: {},
	CompletedWaitForExit: {},
})

const PeekModel = Schema.Struct({
	browser: Schema.NullOr(BrowserState),
	/** The page Peek showed when it closed, whose card it keeps drawing while it animates away. */
	leaving: Schema.NullOr(PeekPage),
})

const PeekDef = Html.component({ name: "Peek", model: PeekModel, message: PeekMessage })

type H = Component.Helper<typeof PeekDef>

/** How long the exit takes: `.peek-layer.leaving` in `styles.css` is done a frame before this. */
class WaitForExit extends Command.Service<WaitForExit>()("peek/WaitForExit", {
	args: {},
	success: PeekMessage,
	mode: "switch",
}) {
	static readonly layer = this.toLayer(
		Effect.succeed(() => Effect.sleep("150 millis").pipe(Effect.as(PeekMessage.CompletedWaitForExit()))),
	)
}

/** The page in Peek while it is open, which is all that says it is. */
const pageOf = (browser: BrowserState | null): PeekPage | null =>
	browser?.overlay?._tag === "Peek" ? browser.peek : null

const close = send(ShellCommand.cases.CloseOverlay.make({}))
const finishExit = send(ShellCommand.cases.FinishedOverlayExit.make({}))
const openInTab = send(ShellCommand.cases.OpenPeekInTab.make({}))

const Header = (h: H, page: PeekPage) => {
	const address = displayAddress(page.url)
	return h.div
		.class("peek-header")
		.children(
			h.div
				.class("peek-heading")
				.children(
					h.span.class("peek-title").children(page.title === "" ? address : page.title),
					page.title !== "" && h.span.class("peek-address").children(address),
				),
			h.button
				.class("peek-open")
				.attr("title", "Open in a new tab")
				.on("click", PeekMessage.ClickedOpenInTab())
				.children(Icon(h, "expand"), h.span("Open in Tab")),
			h.button
				.class("icon-button", "peek-close")
				.attrs({ title: "Close", "aria-label": "Close" })
				.on("click", PeekMessage.ClickedClose())
				.children(Icon(h, "close")),
		)
}

const PeekNoDeps = PeekDef.make({
	init: () => ({ browser: null, leaving: null }),
	update: {
		ChangedBrowserState: ($, { state }) => {
			const was = pageOf($.model.browser)
			if (pageOf(state) !== null) return $.evolve({ browser: state, leaving: null })
			return was === null
				? $.evolve({ browser: state })
				: $.evolve({ browser: state, leaving: was }).run(WaitForExit.make({}))
		},
		PressedOutside: ($) => {
			if (pageOf($.model.browser) !== null) return $.run(close)
			return $.model.leaving === null ? $.model : $.evolve({ leaving: null }).run(finishExit)
		},
		PressedEscape: ($) => $.run(close),
		ClickedClose: ($) => $.run(close),
		ClickedOpenInTab: ($) => $.run(openInTab),
		CompletedWaitForExit: ($) =>
			$.model.leaving === null ? $.model : $.evolve({ leaving: null }).run(finishExit),
	},
	subscriptions: ({ model }) => [
		Subscription.make(
			"browserState",
			Stream.unwrap(ShellBridge.useSync((bridge) => bridge.states)).pipe(
				Stream.map((state) => PeekMessage.ChangedBrowserState({ state })),
			),
		),
		pageOf(model.browser) !== null &&
			HtmlSubscription.onDocument(
				"keydown",
				({ key }) => (key === "Escape" ? PeekMessage.PressedEscape() : undefined),
				{ preventDefault: true },
			),
	],
	view: (h, model) => {
		const open = pageOf(model.browser)
		const page = open ?? model.leaving
		if (page === null) return h.div.class("peek-layer")
		const { frame } = page
		return h.div
			.class("peek-layer", open === null && "leaving")
			.style({
				...themeStyle(shownTheme(model.browser).backdrop),
				"--peek-x": `${frame.x}px`,
				"--peek-y": `${frame.y}px`,
				"--peek-width": `${frame.width}px`,
				"--peek-height": `${frame.height}px`,
				"--peek-header": `${PEEK_HEADER_HEIGHT}px`,
			})
			.children(
				h.div.class("peek-scrim").on("pointerdown", PeekMessage.PressedOutside()),
				h.div
					.class("peek-card", page.loading && "loading")
					.attrs({ role: "dialog", "aria-label": page.title === "" ? "Peek" : page.title })
					.children(Header(h, page)),
			)
	},
})

export const Peek = PeekNoDeps.pipe(
	Component.provide(
		Layer.mergeAll(WaitForExit.layer, SendShellCommand.layer).pipe(Layer.provideMerge(ShellBridge.layer)),
	),
)
