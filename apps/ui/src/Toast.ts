/**
 * A toast, after Arc's: a pill that rises at the bottom of the page for a moment to say what a shortcut
 * did, such as ⇧⌘C copying the page's URL. The shell says which one (`BrowserState.toast`) and lays the
 * overlay's view just around it (`toastBounds` in `apps/shell/src/layout.ts`), so the page keeps the
 * pointer everywhere else; `.toast` fills that view less the room for its shadow.
 *
 * Gone, it sinks and fades as the find bar does, while the shell keeps its view in place a moment longer.
 * An overlay that takes the view takes the toast with it at once.
 */
import { BrowserState, type Toast as ToastState, type ToastKind } from "@bark/protocol"
import { Command, Component, Subscription, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Layer, Match, Schema, Stream } from "effect"
import { type Glyph, Icon } from "./Icon.ts"
import { ShellBridge } from "./ShellBridge.ts"
import { shownTheme, themeStyle } from "./theme.ts"

const ToastMessage = UiSchema.TaggedEnum({
	ChangedBrowserState: { state: BrowserState },
	CompletedWaitForExit: {},
})

const ToastModel = Schema.Struct({
	browser: Schema.NullOr(BrowserState),
	/** What showed when the toast went, which it keeps showing while it fades. */
	leaving: Schema.NullOr(BrowserState),
})
type ToastModel = typeof ToastModel.Type

const ToastDef = Html.component({ name: "Toast", model: ToastModel, message: ToastMessage })

/** How long the exit takes: `.toast-layer.leaving` in `styles.css` is done a frame before this is. */
class WaitForExit extends Command.Service<WaitForExit>()("toast/WaitForExit", {
	args: {},
	success: ToastMessage,
	mode: "switch",
}) {
	static readonly layer = this.toLayer(
		Effect.succeed(() => Effect.sleep("160 millis").pipe(Effect.as(ToastMessage.CompletedWaitForExit()))),
	)
}

/** What a toast says, and its glyph; a Little Arc's toolbar says the same (`LittleArc.ts`). */
export const wordsOf = (kind: ToastKind): { readonly glyph: Glyph; readonly text: string } =>
	Match.value(kind).pipe(
		Match.when("CopiedUrl", () => ({ glyph: "link" as const, text: "Copied URL" })),
		Match.when("CopiedMarkdownUrl", () => ({ glyph: "link" as const, text: "Copied URL as Markdown" })),
		Match.when("CopiedScreenshot", () => ({
			glyph: "camera" as const,
			text: "Copied and Saved Screenshot",
		})),
		Match.when("ClearedCache", () => ({ glyph: "clear" as const, text: "Cleared Cache" })),
		Match.when("SentFeedback", () => ({ glyph: "chat" as const, text: "Thanks, Feedback Sent" })),
		Match.exhaustive,
	)

const changedBrowserState = ToastDef.update("ChangedBrowserState", ($, { state }) => {
	const before = $.model.browser?.toast ?? null
	// An overlay over the window takes the view, so the toast goes without its exit.
	if (state.toast === null && state.overlay !== null) return $.evolve({ browser: state, leaving: null })
	if (state.toast === null && before !== null)
		return $.evolve({ browser: state, leaving: $.model.browser }).run(WaitForExit.make({}))
	if (state.toast !== null) return $.evolve({ browser: state, leaving: null })
	return $.evolve({ browser: state })
})

const ToastNoDeps = ToastDef.make({
	init: () => ({ browser: null, leaving: null }),
	update: {
		ChangedBrowserState: changedBrowserState,
		CompletedWaitForExit: ($) => $.evolve({ leaving: null }),
	},
	subscriptions: () => [
		Subscription.make(
			"browserState",
			Stream.unwrap(ShellBridge.useSync((bridge) => bridge.states)).pipe(
				Stream.map((state) => ToastMessage.ChangedBrowserState({ state })),
			),
		),
	],
	view: (h, model) => {
		const open = model.browser?.toast != null
		const browser = open ? model.browser : model.leaving
		const toast: ToastState | null = browser?.toast ?? null
		if (browser === null || toast === null) return h.div.class("toast-layer")
		const { glyph, text } = wordsOf(toast.kind)
		return h.div
			.class("toast-layer", !open && "leaving")
			.style(themeStyle(shownTheme(browser).backdrop))
			.children(
				h.div
					.class("toast")
					.attrs({ role: "status", "aria-live": "polite" })
					.children(
						// Keyed by the toast, so the same words again rise again.
						h.div
							.key(String(toast.id))
							.class("toast-pill")
							.children(
								// The kind's glyph, with a check that pops onto its corner once the pill lands.
								h.span
									.class("toast-glyph")
									.children(
										Icon(h, glyph),
										h.span.class("toast-check").children(Icon(h, "check")),
									),
								h.span.class("toast-text").children(text),
							),
					),
			)
	},
})

export const Toast = ToastNoDeps.pipe(
	Component.provide(WaitForExit.layer.pipe(Layer.provideMerge(ShellBridge.layer))),
)
