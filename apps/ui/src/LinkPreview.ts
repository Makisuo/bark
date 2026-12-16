/**
 * Arc's link preview: the link under the pointer, in a dark capsule at the page's bottom left, drawn as a
 * shade of the space's colour. Its words are `linkPreviewWords`: the address without its scheme, or while
 * ⇧, ⌥ or ⌘ is held what a click will do ("Open <the address> in Peek"), the address bright and the rest
 * dim. The shell says which link (`BrowserState.linkPreview`) and fits the overlay's view just around the
 * capsule (`linkPreviewBounds` in `apps/shell/src/layout.ts`), so the page keeps the pointer everywhere
 * else. On macOS the host draws the capsule itself (`nativeToasts`), beside its toasts, and lets the pointer
 * through to the page under it, so this one is not drawn there.
 */
import { BrowserState, linkPreviewFill, linkPreviewWords } from "@bark/protocol"
import { Subscription, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Schema, Stream } from "effect"
import { ShellBridge } from "./ShellBridge.ts"
import { blendedColors, shownTheme } from "./theme.ts"

const LinkPreviewMessage = UiSchema.TaggedEnum({
	ChangedBrowserState: { state: BrowserState },
})

const LinkPreviewDef = Html.component({
	name: "LinkPreview",
	model: Schema.Struct({ browser: Schema.NullOr(BrowserState) }),
	message: LinkPreviewMessage,
})

/** The capsule's fill: the space's first colour as its theme shows it, darkened (`linkPreviewFill`). */
const linkPreviewFillOf = (browser: BrowserState) =>
	linkPreviewFill(blendedColors(shownTheme(browser).backdrop)[0])

export const LinkPreview = LinkPreviewDef.make({
	init: () => ({ browser: null }),
	update: {
		ChangedBrowserState: ($, { state }) => $.evolve({ browser: state }),
	},
	subscriptions: () => [
		Subscription.make(
			"browserState",
			Stream.unwrap(ShellBridge.useSync((bridge) => bridge.states)).pipe(
				Stream.map((state) => LinkPreviewMessage.ChangedBrowserState({ state })),
			),
		),
	],
	view: (h, { browser }) => {
		const preview = browser?.linkPreview ?? null
		if (browser === null || preview === null) return h.div.class("link-preview-layer")
		const { lead, emphasis, trail } = linkPreviewWords(preview)
		return h.div.class("link-preview-layer").children(
			h.div
				.class("link-preview")
				.attrs({ "data-fill": linkPreviewFillOf(browser), "aria-hidden": "true" })
				.children(
					lead !== "" && h.span.class("link-preview-dim").children(lead),
					// The address gives way, and the words around it keep their room.
					emphasis !== "" &&
						h.span.class("link-preview-bright", "link-preview-address").children(emphasis),
					trail !== "" &&
						h.span
							.class(
								...(emphasis === ""
									? ["link-preview-dim", "link-preview-address"]
									: ["link-preview-dim"]),
							)
							.children(trail),
				),
		)
	},
})
