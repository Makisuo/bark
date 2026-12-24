/**
 * While a sidebar tab crosses the page, Rune carries the tab's saved image or its title over it. On a lone
 * page an edge opens a preview and the middle cancels it. In a split, pane ends and gaps add a pane and the
 * middle replaces one. Where the tab cannot land, a line says why. The shell fits this overlay to the page
 * and removes it when the drag ends.
 */
import {
	BrowserState,
	hasOverlay,
	MAX_SPLIT_TABS,
	proposeSplitDrop,
	ShellCommand,
	SplitDropTarget,
	splitOf,
	tabDropScene,
	type TabId,
} from "@bark/protocol"
import { Component, Subscription, UiSchema } from "@effect/ui"
import { Equal, Schema, Stream } from "effect"
import { barkScreen } from "./tessera/screen.ts"
import { send, SendShellCommand } from "./SendShellCommand.ts"
import { ShellBridge } from "./ShellBridge.ts"
import { titleOf } from "./tabs.ts"
import { SplitDropOverlay } from "./tessera/overlays.ts"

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

const SplitDropDef = barkScreen({
	name: "SplitDrop",
	model: SplitDropModel,
	message: SplitDropMessage,
})

/** The tab being dragged, while the page takes it. */
const draggedOf = (browser: BrowserState | null): TabId | null =>
	hasOverlay(browser, "SplitDrop") ? browser.overlay.tab : null

/** Why the tab cannot split the page on screen, wherever it is dropped. */
const refusalOf = (browser: BrowserState, tab: TabId) => {
	const favorite = (id: TabId | null) =>
		browser.tabs.find((each) => each.id === id)?.zone === "Favorite" ||
		browser.sharedFavoriteOrder?.some((each) => each === id) === true
	if (favorite(tab) || favorite(browser.activeTabId)) return "Favorites can’t be in Split View"
	if (tab === browser.activeTabId && splitOf(browser.splits, tab) === undefined)
		return "Drag another tab here to split"
	return null
}

/** What the page shows a tab dragged over it, `width` by `height`. */
export const dropSceneOf = (browser: BrowserState, dragged: TabId, width: number, height: number) => ({
	...tabDropScene(splitOf(browser.splits, browser.activeTabId), dragged, browser.sidebarVisible),
	width,
	height,
})

/** Where the dragged tab would land at the point, with the overlay's state, or `null` for nowhere. */
export const dropTargetAt = (
	browser: BrowserState,
	point: { readonly x: number; readonly y: number; readonly width: number; readonly height: number },
): SplitDropTarget | null => {
	if (!hasOverlay(browser, "SplitDrop") || refusalOf(browser, browser.overlay.tab) !== null) return null
	const scene = dropSceneOf(browser, browser.overlay.tab, point.width, point.height)
	return proposeSplitDrop(scene, point.x, point.y, browser.overlay.target) ?? null
}

/** What the page says to a tab over it that would not land where it is. */
const hintOf = (browser: BrowserState, tab: TabId, target: SplitDropTarget | null) => {
	const refusal = refusalOf(browser, tab)
	if (refusal !== null) return refusal
	const split = splitOf(browser.splits, browser.activeTabId)
	if (split === undefined) return target === null ? "Move to an edge to split" : null
	const { full } = tabDropScene(split, tab, browser.sidebarVisible)
	return full && target?._tag !== "Replace" ? `Split View shows up to ${MAX_SPLIT_TABS} tabs` : null
}

/** Name the action inside the highlighted area, including swaps within an existing split. */
const previewOf = (browser: BrowserState, tab: TabId, target: SplitDropTarget) => {
	const split = splitOf(browser.splits, browser.activeTabId)
	const from = split?.tabs.indexOf(tab) ?? -1
	if (from >= 0 && (target.index === from || (target._tag === "Insert" && target.index === from + 1)))
		return null
	return SplitDropTarget.match(target, {
		Insert: ({ index, orientation }) => {
			const kind = "insert" as const
			if (split) return { kind, label: from >= 0 ? "Move pane" : "Add pane" }
			const [before, after] =
				orientation === "Horizontal" ? ["Split left", "Split right"] : ["Split above", "Split below"]
			return { kind, label: index === 0 ? before : after }
		},
		Replace: () => ({
			kind: "replace" as const,
			label: from >= 0 ? "Swap panes" : "Replace pane",
		}),
	})
}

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
			Stream.unwrap(
				ShellBridge.useSync((bridge) => bridge.statesWhen((state) => hasOverlay(state, "SplitDrop"))),
			).pipe(Stream.map((state) => SplitDropMessage.ChangedBrowserState({ state }))),
		),
	],
	view: (h, model) => {
		const browser = model.browser
		const open = browser !== null && hasOverlay(browser, "SplitDrop")
		const tab = open ? browser.overlay.tab : null
		const target = open ? browser.overlay.target : null
		const carried = open ? browser.tabs.find((each) => each.id === tab) : undefined
		return h
			.extension(SplitDropOverlay, {
				open,
				hint: open ? hintOf(browser, browser.overlay.tab, target) : null,
				card: carried ? { title: titleOf(carried), snapshot: carried.snapshot } : null,
				preview: open && target !== null ? previewOf(browser, browser.overlay.tab, target) : null,
				accepts: TAB_DRAG,
			})
			.on("dragover", (point) => SplitDropMessage.MovedOver(point))
			.on("dragleave", () => SplitDropMessage.Left())
			.on("drop", (point) => SplitDropMessage.Dropped(point))
	},
})

export const SplitDrop = SplitDropNoDeps.pipe(Component.provide(SendShellCommand.layer))
