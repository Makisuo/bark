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
import { BrowserState, hasOverlay, Peek as PeekPage, ShellCommand } from "@bark/protocol"
import { Component, Subscription, UiSchema } from "@effect/ui"
import { HtmlSubscription } from "@effect/ui/html"
import { Layer, Schema, Stream } from "effect"
import { barkScreen } from "./tessera/screen.ts"
import { barkThemes, peekStyles } from "./design/index.ts"
import { closeOverlay, finishExit, PEEK_EXIT_MS, WaitForExit, waitForExit } from "./overlay-exit.ts"
import { send, SendShellCommand } from "./SendShellCommand.ts"
import { ShellBridge } from "./ShellBridge.ts"
import { displayAddress } from "./tabs.ts"
import { PeekOpenButton } from "./tessera/extensions.ts"

const PeekMessage = UiSchema.TaggedEnum({
	ChangedBrowserState: { state: BrowserState },
	PressedOutside: {},
	PressedEscape: {},
	ClickedClose: {},
	/** `inSourceTab`: ⌘-clicked (Ctrl off macOS), so the tab Peek came from loads the page. */
	ClickedOpenInTab: { inSourceTab: Schema.Boolean },
	CompletedWaitForExit: {},
})

const PeekModel = Schema.Struct({
	browser: Schema.NullOr(BrowserState),
	/** The page Peek showed when it closed, whose card it keeps drawing while it animates away. */
	leaving: Schema.NullOr(PeekPage),
})

const PeekDef = barkScreen({ name: "Peek", model: PeekModel, message: PeekMessage })

type H = Component.Helper<typeof PeekDef>

/** The page in Peek while it is open, which is all that says it is. */
const pageOf = (browser: BrowserState | null): PeekPage | null =>
	hasOverlay(browser, "Peek") ? browser.peek : null

const Header = (h: H, page: PeekPage) => {
	const address = displayAddress(page.url)
	return h.stack
		.style(peekStyles.header)
		.axis("horizontal")
		.align("center")
		.children(
			h.stack
				.style(peekStyles.heading)
				.axis("horizontal")
				.align("center")
				.children(
					h.text
						.style(peekStyles.title({ loading: page.loading || undefined }))
						.strong()
						.tone(page.loading ? "muted" : "default")
						.children(page.title === "" ? address : page.title),
					page.title !== "" && h.text.style(peekStyles.address).tone("muted").children(address),
				),
			h
				.extension(PeekOpenButton, {})
				.on("press", ({ inSourceTab }) => PeekMessage.ClickedOpenInTab({ inSourceTab })),
			h.button
				.style(peekStyles.close)
				.iconOnly()
				.icon("close")
				.label("Close")
				.on("press", PeekMessage.ClickedClose()),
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
				: $.evolve({ browser: state, leaving: was }).run(
						waitForExit(PEEK_EXIT_MS, PeekMessage.CompletedWaitForExit()),
					)
		},
		PressedOutside: ($) => {
			if (pageOf($.model.browser) !== null) return $.run(closeOverlay)
			return $.model.leaving === null ? $.model : $.evolve({ leaving: null }).run(finishExit)
		},
		PressedEscape: ($) => $.run(closeOverlay),
		ClickedClose: ($) => $.run(closeOverlay),
		ClickedOpenInTab: ($, { inSourceTab }) =>
			$.run(send(ShellCommand.cases.OpenPeekInTab.make(inSourceTab ? { inSourceTab } : {}))),
		CompletedWaitForExit: ($) =>
			$.model.leaving === null ? $.model : $.evolve({ leaving: null }).run(finishExit),
	},
	subscriptions: ({ model }) => [
		Subscription.make(
			"browserState",
			Stream.unwrap(
				ShellBridge.useSync((bridge) => bridge.statesWhen((state) => pageOf(state) !== null)),
			).pipe(Stream.map((state) => PeekMessage.ChangedBrowserState({ state }))),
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
		if (page === null) return h.stack
		return h.dialog
			.theme(barkThemes.peek)
			.open(open !== null)
			.size("large")
			.title(page.title === "" ? "Peek" : page.title)
			.on("dismiss", () => PeekMessage.PressedOutside())
			.children(Header(h, page))
	},
})

export const Peek = PeekNoDeps.pipe(
	Component.provide(Layer.mergeAll(WaitForExit.layer, SendShellCommand.layer)),
)
