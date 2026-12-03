/**
 * The page's edges while a tab is dragged in the sidebar, as Arc's: drop the tab on the left or right edge
 * to show it in Split View there, beside what the page shows. The shell lays the overlay's view over the
 * page alone (not the sidebar, where the drag may still land) while `BrowserState.overlay` is `SplitDrop`,
 * and takes it away as soon as the drag ends, so there is no exit to play.
 *
 * The page under the pointer's edge shows where the tab would go: a pane's worth of the page lit in the
 * accent. A split that already holds four tabs takes no more, and says so.
 */
import { BrowserState, MAX_SPLIT_TABS, ShellCommand, SplitSide, splitOf, type TabId } from "@bark/protocol"
import { Component, Subscription, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Layer, Match, Schema, Stream } from "effect"
import { send, SendShellCommand } from "./SendShellCommand.ts"
import { ShellBridge } from "./ShellBridge.ts"
import { shownTheme, themeStyle } from "./theme.ts"

/** The drag type a tab carries while it is dragged from the sidebar. */
export const TAB_DRAG = "application/x-bark-tab"

const SplitDropMessage = UiSchema.TaggedEnum({
	ChangedBrowserState: { state: BrowserState },
	EnteredEdge: { side: SplitSide },
	LeftEdge: { side: SplitSide },
	DroppedOnEdge: { side: SplitSide },
})

const SplitDropModel = Schema.Struct({
	browser: Schema.NullOr(BrowserState),
	/** The edge the dragged tab is over, which shows where it would go. */
	over: Schema.NullOr(SplitSide),
})

const SplitDropDef = Html.component({
	name: "SplitDrop",
	model: SplitDropModel,
	message: SplitDropMessage,
})

type H = Component.Helper<typeof SplitDropDef>

/** The tab being dragged, while the page's edges take it. */
const draggedOf = (browser: BrowserState | null): TabId | null =>
	browser?.overlay?._tag === "SplitDrop" ? browser.overlay.tab : null

/** How many panes the page would show with the dragged tab in it, or `null` when it has no room. */
const panesWith = (browser: BrowserState, dragged: TabId): number | null => {
	const shown = splitOf(browser.splits, browser.activeTabId)?.tabs ?? [browser.activeTabId]
	if (shown.includes(dragged)) return shown.length
	return shown.length >= MAX_SPLIT_TABS ? null : shown.length + 1
}

const Edge = (h: H, side: SplitSide, over: boolean) =>
	h.div
		.class("split-drop-edge", side === "Left" ? "left" : "right", over && "over")
		.dropTarget({ accepts: [TAB_DRAG], dropEffect: "move" })
		.on("dragenter", SplitDropMessage.EnteredEdge({ side }))
		.on("dragleave", SplitDropMessage.LeftEdge({ side }))
		.on("drop", SplitDropMessage.DroppedOnEdge({ side }))

const SplitDropNoDeps = SplitDropDef.make({
	init: () => ({ browser: null, over: null }),
	update: {
		ChangedBrowserState: ($, { state }) =>
			draggedOf(state) === null
				? $.evolve({ browser: state, over: null })
				: $.evolve({ browser: state }),
		EnteredEdge: ($, { side }) => $.evolve({ over: side }),
		LeftEdge: ($, { side }) => ($.model.over === side ? $.evolve({ over: null }) : $.model),
		DroppedOnEdge: ($, { side }) => {
			const dragged = draggedOf($.model.browser)
			return dragged === null
				? $.evolve({ over: null })
				: $.evolve({ over: null }).run(
						send(ShellCommand.cases.SplitWithTab.make({ id: dragged, side })),
					)
		},
	},
	subscriptions: () => [
		Subscription.make(
			"browserState",
			Stream.unwrap(ShellBridge.useSync((bridge) => bridge.states)).pipe(
				Stream.map((state) => SplitDropMessage.ChangedBrowserState({ state })),
			),
		),
	],
	view: (h, model) => {
		const browser = model.browser
		const dragged = draggedOf(browser)
		if (browser === null || dragged === null) return h.div.class("split-drop")
		const panes = panesWith(browser, dragged)
		return h.div
			.class("split-drop", "open")
			.style({ ...themeStyle(shownTheme(browser).backdrop), "--panes": String(panes ?? 1) })
			.children(
				panes === null
					? h.p.class("split-drop-full").children(`Split View shows up to ${MAX_SPLIT_TABS} tabs`)
					: [
							model.over !== null &&
								h.div.class(
									"split-drop-preview",
									Match.value(model.over).pipe(
										Match.when("Left", () => "left"),
										Match.when("Right", () => "right"),
										Match.exhaustive,
									),
								),
							Edge(h, "Left", model.over === "Left"),
							Edge(h, "Right", model.over === "Right"),
						],
			)
	},
})

export const SplitDrop = SplitDropNoDeps.pipe(
	Component.provide(SendShellCommand.layer.pipe(Layer.provideMerge(ShellBridge.layer))),
)
