/**
 * The page while a tab is dragged in the sidebar, as Arc's: let go over the page, the tab opens in Split
 * View where the page shows it would (`split-drop.ts`). On a page on its own the nearest edge decides:
 * its left or right side by side, its top or bottom stacked. In a split, a pane's ends and the gaps
 * between panes open a new pane there, and a pane's middle is replaced by the tab. The shell lays the
 * overlay's view over the page alone (not the sidebar, where the drag may still land) while
 * `BrowserState.overlay` is `SplitDrop`, and takes it away as soon as the drag ends, so there is no exit
 * to play.
 *
 * Where it would land shows in the accent: the empty pane the others make room for, or a ring round the
 * pane it would take the place of. A split that already holds four tabs takes no more panes, and says so.
 */
import {
	BrowserState,
	type DropScene,
	hasOverlay,
	MAX_SPLIT_TABS,
	proposeSplitDrop,
	ShellCommand,
	SplitDropTarget,
	splitOf,
	type TabId,
} from "@bark/protocol"
import { Component, Subscription, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Equal, Match, Schema, Stream } from "effect"
import { send, SendShellCommand } from "./SendShellCommand.ts"
import { ShellBridge } from "./ShellBridge.ts"

/** The drag type a tab carries while it is dragged from the sidebar. */
export const TAB_DRAG = "application/x-bark-tab"

const Point = { x: Schema.Finite, y: Schema.Finite, width: Schema.Finite, height: Schema.Finite }

const SplitDropMessage = UiSchema.TaggedEnum({
	ChangedBrowserState: { state: BrowserState },
	MovedOver: Point,
	Left: {},
	Dropped: Point,
})

const SplitDropModel = Schema.Struct({
	browser: Schema.NullOr(BrowserState),
})

const SplitDropDef = Html.component({
	name: "SplitDrop",
	model: SplitDropModel,
	message: SplitDropMessage,
})

/** The tab being dragged, while the page takes it. */
const draggedOf = (browser: BrowserState | null): TabId | null =>
	hasOverlay(browser, "SplitDrop") ? browser.overlay.tab : null

/** How many panes the page would show with the dragged tab in it, or `null` when it has no room. */
const panesWith = (browser: BrowserState, dragged: TabId): number | null => {
	const shown = splitOf(browser.splits, browser.activeTabId)?.tabs ?? [browser.activeTabId]
	if (shown.includes(dragged)) return shown.length
	return shown.length >= MAX_SPLIT_TABS ? null : shown.length + 1
}

/** What the page shows a tab dragged over it, `width` by `height`. */
export const dropSceneOf = (
	browser: BrowserState,
	dragged: TabId,
	width: number,
	height: number,
): DropScene => {
	const split = splitOf(browser.splits, browser.activeTabId)
	return {
		width,
		height,
		sizes: split?.sizes ?? [1],
		orientation: split?.orientation ?? "Horizontal",
		link: false,
		full: panesWith(browser, dragged) === null,
		sidebarLeft: browser.sidebarVisible,
	}
}

/** Where the dragged tab would land at the point, with the overlay's state, or `null` for nowhere. */
export const dropTargetAt = (
	browser: BrowserState,
	point: { readonly x: number; readonly y: number; readonly width: number; readonly height: number },
): SplitDropTarget | null => {
	if (!hasOverlay(browser, "SplitDrop")) return null
	const scene = dropSceneOf(browser, browser.overlay.tab, point.width, point.height)
	return proposeSplitDrop(scene, point.x, point.y, browser.overlay.target) ?? null
}

/** The class that says what a drop does: `insert` opens a pane, `replace` takes one's place. */
const previewClass = (target: SplitDropTarget) =>
	SplitDropTarget.match(target, { Insert: () => "insert", Replace: () => "replace" })

const SplitDropNoDeps = SplitDropDef.make({
	init: () => ({ browser: null }),
	update: {
		ChangedBrowserState: ($, { state }) => $.evolve({ browser: state }),
		MovedOver: ($, point) => {
			const browser = $.model.browser
			if (browser === null || !hasOverlay(browser, "SplitDrop")) return $.model
			const target = dropTargetAt(browser, point)
			return Equal.equals(target, browser.overlay.target)
				? $.model
				: $.run(send(ShellCommand.cases.HoverSplitDrop.make({ target })))
		},
		Left: ($) =>
			hasOverlay($.model.browser, "SplitDrop") && $.model.browser.overlay.target !== null
				? $.run(send(ShellCommand.cases.HoverSplitDrop.make({ target: null })))
				: $.model,
		Dropped: ($, point) => {
			const browser = $.model.browser
			const dragged = draggedOf(browser)
			const target = browser === null ? null : dropTargetAt(browser, point)
			return dragged === null || target === null
				? $.model
				: $.run(send(ShellCommand.cases.DropInSplit.make({ id: dragged, target })))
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
		if (browser === null || !hasOverlay(browser, "SplitDrop")) return h.div.class("split-drop")
		const { tab, target } = browser.overlay
		return h.div.class("split-drop", "open").children(
			panesWith(browser, tab) === null &&
				(target === null || Match.valueTags(target, { Insert: () => true, Replace: () => false })) &&
				h.p.class("split-drop-full").children(`Split View shows up to ${MAX_SPLIT_TABS} tabs`),
			target !== null && h.div.class("split-drop-preview", previewClass(target)),
			h.div
				.class("split-drop-surface")
				.dropTarget({ accepts: [TAB_DRAG], dropEffect: "move" })
				.on("dragover", (point) => SplitDropMessage.MovedOver(point))
				.on("dragleave", () => SplitDropMessage.Left())
				.on("drop", ({ x, y, width, height }) => SplitDropMessage.Dropped({ x, y, width, height })),
		)
	},
})

export const SplitDrop = SplitDropNoDeps.pipe(Component.provide(SendShellCommand.layer))
