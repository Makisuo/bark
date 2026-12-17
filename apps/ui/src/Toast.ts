/**
 * A toast, after Arc's: a pill that rises at the bottom of the page for a moment to say what a shortcut
 * did, such as ⇧⌘C copying the page's URL. The shell says which one (`BrowserState.toast`) and lays the
 * overlay's view just around it (`toastBounds` in `apps/shell/src/layout.ts`), so the page keeps the
 * pointer everywhere else; `.toast` fills that view less the room for its shadow.
 *
 * Gone, it sinks and fades as the find bar does, while the shell keeps its view in place a moment longer.
 * An overlay that takes the view takes the toast with it at once.
 *
 * `Zoomed` is Arc's zoom readout: the page's zoom alone, in the tab's top right corner (`zoomToastBounds`),
 * dropping down rather than rising. Zoomed again while it shows, it keeps its id and only its number changes:
 * its digits turn like an odometer's wheels.
 */
import { BrowserState, type Toast as ToastState } from "@bark/protocol"
import { Component, Subscription, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Match, Schema, Stream } from "effect"
import { type Glyph, Icon } from "./Icon.ts"
import { TOAST_EXIT_MS, WaitForExit, waitForExit } from "./overlay-exit.ts"
import { isMac, shortcutText } from "./keys.ts"
import { ShellBridge } from "./ShellBridge.ts"
import { NativeClass } from "./native-contract.ts"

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
type H = Component.Helper<typeof ToastDef>

/** What Pause All Media says it did. */
const pausedText = (count: number) =>
	count === 0 ? "Nothing Is Playing" : count === 1 ? "Paused 1 Tab" : `Paused ${count} Tabs`

/**
 * What a toast says, and its glyph; a Little Arc's toolbar says the same (`LittleArc.ts`). Keys are written as
 * the platform writes them (`mac`): ⌘W on macOS, Ctrl+W elsewhere.
 */
export const wordsOf = (
	{ kind, zoom, keys, title, count }: ToastState,
	mac = true,
): { readonly glyph: Glyph; readonly text: string } =>
	Match.value(kind).pipe(
		Match.when("OpeningChromium", () => ({ glyph: "expand" as const, text: "Opening in Chromium…" })),
		Match.when("OpeningWebKit", () => ({ glyph: "expand" as const, text: "Opening in WebKit…" })),
		Match.when("CopiedUrl", () => ({ glyph: "link" as const, text: "Copied Current URL" })),
		Match.when("CopiedMarkdownUrl", () => ({ glyph: "link" as const, text: "Copied URL as Markdown" })),
		Match.when("CopiedLinks", () => ({ glyph: "link" as const, text: "Copied Links" })),
		Match.when("CopiedScreenshot", () => ({
			glyph: "camera" as const,
			text: "Copied and Saved Screenshot",
		})),
		Match.when("ClearedCache", () => ({ glyph: "clear" as const, text: "Cleared Cache" })),
		Match.when("SentFeedback", () => ({ glyph: "chat" as const, text: "Thanks, Feedback Sent" })),
		Match.when("PausedMedia", () => ({ glyph: "pause-solid" as const, text: pausedText(count ?? 0) })),
		Match.when("HidSidebar", () => ({
			glyph: "sidebar" as const,
			// Arc says "You can use ⌘S to easily show and hide your Sidebar!", which overflows the toast. The
			// keys are Toggle Sidebar's as bound (`keys`); with none bound, its menu still has it.
			text:
				keys === undefined
					? "The View menu shows the Sidebar"
					: `${shortcutText(keys, mac)} shows and hides the Sidebar`,
		})),
		Match.when("Zoomed", () => ({ glyph: "zoom" as const, text: `${zoom ?? 100}%` })),
		// A Use Both shortcut the page kept: its next press is Bark's while this shows.
		Match.when("PressAgain", () => ({
			glyph: "key" as const,
			text: `Press ${shortcutText(keys ?? "", mac)} again to ${title ?? ""}`,
		})),
		Match.when("RoutedTab", () => ({
			glyph: "new-tab" as const,
			text: `New Tab Created in ${title ?? ""}`,
		})),
		Match.when("WindowFailed", () => ({
			glyph: "reload" as const,
			text: "Something went wrong. Restart Bark to fix it",
		})),
		Match.exhaustive,
	)

const changedBrowserState = ToastDef.update("ChangedBrowserState", ($, { state }) => {
	const before = $.model.browser?.toast ?? null
	// An overlay over the window takes the view, so the toast goes without its exit.
	if (state.toast === null && state.overlay !== null) return $.evolve({ browser: state, leaving: null })
	if (state.toast === null && before !== null)
		return $.evolve({ browser: state, leaving: $.model.browser }).run(
			waitForExit(TOAST_EXIT_MS, ToastMessage.CompletedWaitForExit()),
		)
	if (state.toast !== null) return $.evolve({ browser: state, leaving: null })
	return $.evolve({ browser: state })
})

/** The ten digits an odometer's wheel carries. */
const DIGITS = ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9"]

/**
 * The readout's number as an odometer: each digit a wheel of 0 to 9, turned to its digit. The wheels are
 * keyed by their place from the right, so the units keep theirs when the number gains a digit, and a wheel
 * that stays turns (a CSS transition) to its new digit rather than being swapped for another.
 */
const ZoomDigits = (h: H, zoom: number) => {
	const digits = [...String(zoom)]
	return h.span
		.class("toast-text", "toast-digits")
		.attrs({ "aria-hidden": "true" })
		.children(
			...digits.map((digit, index) =>
				h.span
					.key(`place-${digits.length - index}`)
					.class("toast-wheel")
					.children(
						h.span
							.class("toast-wheel-digits")
							.children(...DIGITS.map((each) => h.span.children(each))),
					),
			),
			h.span.key("percent").children("%"),
		)
}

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
		const { glyph, text } = wordsOf(toast, isMac(browser))
		const zoom = toast.kind === "Zoomed"
		// Zoom says a state and Press Again asks for a key, rather than saying a deed: neither has the check.
		const deed = !zoom && toast.kind !== "PressAgain"
		return h.div.class("toast-layer", !open && NativeClass.leaving).children(
			h.div
				.class("toast", zoom && "zoom")
				.attrs({
					role: "status",
					"aria-live": "polite",
					"aria-label": zoom ? `Zoom ${text}` : undefined,
				})
				.children(
					// Keyed by the toast, so the same words again rise again.
					h.div
						.key(String(toast.id))
						.class("toast-pill")
						.children(
							// The kind's glyph, with a check that pops onto its corner once the pill lands; the zoom
							// readout says a state rather than a deed, so it has none.
							h.span
								.class("toast-glyph")
								.children(
									Icon(h, glyph),
									deed && h.span.class("toast-check").children(Icon(h, "check")),
								),
							zoom
								? ZoomDigits(h, toast.zoom ?? 100)
								: h.span.class("toast-text").children(text),
						),
				),
		)
	},
})

export const Toast = ToastNoDeps.pipe(Component.provide(WaitForExit.layer))
