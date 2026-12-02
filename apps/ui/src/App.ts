/**
 * The browser's own UI: an Arc-style sidebar. From the top: the window controls with the sidebar toggle
 * and navigation, the address with the pinned extensions and the site controls' button (`SiteControls.ts`
 * draws their popover), the Favorites grid, the Pinned tabs, a divider that clears Today, a
 * New Tab row, the Today tabs, and the bottom bar with the extensions and the space. The address and New
 * Tab open the command palette (`Palette.ts`) rather than taking text here. The active tab is not drawn
 * here: the shell lays its view over the space right of the sidebar.
 */
import {
	type ActionId,
	BrowserState,
	clampSidebarWidth,
	paletteModeOf,
	Rect,
	SIDEBAR_WIDTH,
	ShellCommand,
	type Tab,
	TabId,
	TabZone,
} from "@bark/protocol"
import { Command, Component, Mount, Subscription, UiSchema } from "@effect/ui"
import { Html, HtmlCommand } from "@effect/ui/html"
import { Effect, Layer, Option, Queue, Schema, Stream } from "effect"
import { Favicon, Icon, Mark } from "./Icon.ts"
import { send, SendShellCommand } from "./SendShellCommand.ts"
import { ShellBridge } from "./ShellBridge.ts"
import { activeTab, displayAddress, titleOf } from "./tabs.ts"
import { shownTheme, themeStyle } from "./theme.ts"

/** The drag type a tab carries while it is dragged around the sidebar. */
const TAB_DRAG = "application/x-bark-tab"

const DropSlot = Schema.Struct({ zone: TabZone, index: Schema.Int })
type DropSlot = typeof DropSlot.Type

const AppMessage = UiSchema.TaggedEnum({
	ChangedBrowserState: { state: BrowserState },
	ClickedAddress: {},
	ClickedCopyLink: {},
	CompletedWaitAfterCopy: {},
	ClickedSiteControls: {},
	CompletedMeasureSiteControls: { anchor: Schema.NullOr(Rect) },
	ClickedTab: { id: TabId },
	ClickedCloseTab: { id: TabId },
	MiddleClickedTab: { id: TabId },
	RightClickedTab: { id: TabId },
	ClickedNewTab: {},
	ClickedClearToday: {},
	ClickedToggleSidebar: {},
	PressedSidebarEdge: {},
	DraggedSidebarEdge: { dx: Schema.Finite },
	ReleasedSidebarEdge: {},
	DoubleClickedSidebarEdge: {},
	ClickedBack: {},
	ClickedForward: {},
	ClickedReload: {},
	StartedDraggingTab: { id: TabId },
	EndedDraggingTab: {},
	DraggedTabOver: { slot: DropSlot },
	DroppedTab: { id: TabId, slot: DropSlot },
	ClickedSpace: {},
})
type AppMessage = typeof AppMessage.Type

/**
 * Follows a drag of the sidebar's edge: the press, how far the pointer has moved since, and the release.
 * The edge captures the pointer, so the drag keeps reporting wherever the pointer goes.
 */
const TrackSidebarEdge = Mount.makeStream("TrackSidebarEdge", { args: {} }, (node: HTMLDivElement) =>
	Stream.callback<AppMessage>((queue) =>
		Effect.acquireRelease(
			Effect.sync(() => {
				let startX: number | null = null
				const down = (event: PointerEvent) => {
					if (event.button !== 0) return
					node.setPointerCapture(event.pointerId)
					startX = event.clientX
					Queue.offerUnsafe(queue, AppMessage.PressedSidebarEdge())
				}
				const move = (event: PointerEvent) => {
					if (startX === null) return
					Queue.offerUnsafe(queue, AppMessage.DraggedSidebarEdge({ dx: event.clientX - startX }))
				}
				const up = () => {
					if (startX === null) return
					startX = null
					Queue.offerUnsafe(queue, AppMessage.ReleasedSidebarEdge())
				}
				node.addEventListener("pointerdown", down)
				node.addEventListener("pointermove", move)
				node.addEventListener("pointerup", up)
				node.addEventListener("lostpointercapture", up)
				return () => {
					node.removeEventListener("pointerdown", down)
					node.removeEventListener("pointermove", move)
					node.removeEventListener("pointerup", up)
					node.removeEventListener("lostpointercapture", up)
				}
			}),
			(remove) => Effect.sync(remove),
		),
	),
)

/** How long the copy button shows its check after copying, as Arc's does. */
class WaitAfterCopy extends Command.Service<WaitAfterCopy>()("address/WaitAfterCopy", {
	args: {},
	success: AppMessage,
	// A second copy restarts the wait, so the check stays for the whole time after the last one.
	mode: "switch",
}) {
	static readonly layer = this.toLayer(
		Effect.succeed(() =>
			Effect.sleep("1500 millis").pipe(Effect.as(AppMessage.CompletedWaitAfterCopy())),
		),
	)
}

const BrowserActionList = Html.customElement({ tag: "browser-action-list", properties: {} })

/**
 * Leaves only the pinned extensions' buttons showing in `<browser-action-list>`. The list draws a button
 * for every extension and has no say in which, but its shadow root is open and each button's id is its
 * extension's, so a style of ours in there hides the rest. The buttons stay the library's own, with their
 * badges, per-tab icons and context menus.
 */
const HideExtensions = Mount.make(
	"HideExtensions",
	{ args: { ids: Schema.Array(Schema.String) } },
	(node: HTMLElement, _args, changes) =>
		Effect.gen(function* () {
			const style = document.createElement("style")
			node.shadowRoot?.append(style)
			yield* Stream.runForEach(changes, ({ ids }) =>
				Effect.sync(() => {
					style.textContent = ids
						.map((id) => `[id="${CSS.escape(id)}"] { display: none }`)
						.join("\n")
				}),
			)
			return Component.noop
		}),
)

/** The sliders button, which the site controls' arrow points at. */
const SiteControlsButton = Html.ref("App.siteControls", "button")

const AppModel = Schema.Struct({
	browser: Schema.NullOr(BrowserState),
	/** The tab being dragged around the sidebar, which shows the empty zones it could land in. */
	dragging: Schema.NullOr(TabId),
	/** Where the dragged tab would land, drawn as a line between tabs. */
	dropSlot: Schema.NullOr(DropSlot),
	/** The sidebar's width when its edge was pressed, while the edge is dragged. */
	resizeFrom: Schema.NullOr(Schema.Int),
	/** Whether the address bar's copy button shows that it just copied. */
	copiedLink: Schema.Boolean,
})
type AppModel = typeof AppModel.Type

const AppDef = Html.component({ name: "App", model: AppModel, message: AppMessage })

type H = Component.Helper<typeof AppDef>

/**
 * Which tabs there are, in what order and where: a change to it (pinning, a drop, a close) animates; a new
 * title or a page loading doesn't, so those commit at once.
 */
const arrangementOf = (browser: BrowserState) => browser.tabs.map((tab) => `${tab.zone}:${tab.id}`).join(" ")

const inZone = (browser: BrowserState | null, zone: TabZone) =>
	browser === null ? [] : browser.tabs.filter((tab) => tab.zone === zone)

/**
 * A dropped tab lands before the tab at `slot.index` in its zone. The shell counts that index among the
 * zone's other tabs, so a tab moved down its own zone lands one earlier.
 */
const droppedTab = AppDef.update("DroppedTab", ($, { id, slot }) => {
	const cleared = $.evolve({ dragging: null, dropSlot: null })
	const zone = inZone($.model.browser, slot.zone)
	const from = zone.findIndex((tab) => tab.id === id)
	const index = from !== -1 && from < slot.index ? slot.index - 1 : slot.index
	if (from === index && from !== -1) return cleared
	return cleared.run(send(ShellCommand.cases.MoveTab.make({ id, zone: slot.zone, index })))
})

/** The drag source and drop target every tab is: dropping on its first half lands before it. */
const DraggableTab = <B extends ReturnType<H["li"]["class"]>>(
	builder: B,
	tab: Tab,
	index: number,
	axis: "x" | "y",
) =>
	builder
		.draggable({ [TAB_DRAG]: tab.id }, { effectAllowed: "move" })
		.on("dragstart", AppMessage.StartedDraggingTab({ id: tab.id }))
		.on("dragend", AppMessage.EndedDraggingTab())
		.dropTarget({ accepts: [TAB_DRAG], dropEffect: "move" })
		.on("dragover", (box) =>
			AppMessage.DraggedTabOver({ slot: { zone: tab.zone, index: slotIndex(box, index, axis) } }),
		)
		.on("drop", (box) => {
			const dragged = box.data[TAB_DRAG]
			return dragged === undefined
				? undefined
				: AppMessage.DroppedTab({
						id: TabId.make(dragged),
						slot: { zone: tab.zone, index: slotIndex(box, index, axis) },
					})
		})
		.on("mouseup", ({ button }) =>
			button === 1 ? AppMessage.MiddleClickedTab({ id: tab.id }) : undefined,
		)
		.on("contextmenu", AppMessage.RightClickedTab({ id: tab.id }), { preventDefault: true })
		// Named, a tab glides from its old place to its new one when the arrangement changes.
		.style({ viewTransitionName: `tab-${tab.id}` })

interface Box {
	readonly x: number
	readonly y: number
	readonly width: number
	readonly height: number
}

const slotIndex = (box: Box, index: number, axis: "x" | "y") =>
	(axis === "x" ? box.x < box.width / 2 : box.y < box.height / 2) ? index : index + 1

/** A zone's own box takes drops past its last tab, and into it when it is empty. */
const DropZone = <B extends ReturnType<H["div"]["class"]>>(builder: B, zone: TabZone, count: number) =>
	builder
		.dropTarget({ accepts: [TAB_DRAG], dropEffect: "move" })
		.on("dragover", () => AppMessage.DraggedTabOver({ slot: { zone, index: count } }))
		.on("drop", ({ data }) => {
			const dragged = data[TAB_DRAG]
			return dragged === undefined
				? undefined
				: AppMessage.DroppedTab({ id: TabId.make(dragged), slot: { zone, index: count } })
		})

const dropClass = (slot: DropSlot | null, zone: TabZone, index: number, last: boolean) =>
	slot === null || slot.zone !== zone
		? false
		: slot.index === index
			? "drop-before"
			: last && slot.index === index + 1 && "drop-after"

const FavoriteTile = (h: H, tab: Tab, index: number, count: number, model: AppModel) =>
	DraggableTab(
		h.li.class(
			"favorite",
			tab.id === model.browser?.activeTabId && "active",
			tab.loading && "loading",
			dropClass(model.dropSlot, "Favorite", index, index === count - 1),
		),
		tab,
		index,
		"x",
	).children(
		h.button
			.class("favorite-select")
			.attrs({ title: titleOf(tab), "aria-label": titleOf(tab) })
			.on("click", AppMessage.ClickedTab({ id: tab.id }))
			.children(Favicon(h, tab)),
	)

const TabRow = (h: H, tab: Tab, index: number, count: number, model: AppModel) =>
	DraggableTab(
		h.li.class(
			"tab",
			tab.id === model.browser?.activeTabId && "active",
			tab.loading && "loading",
			dropClass(model.dropSlot, tab.zone, index, index === count - 1),
		),
		tab,
		index,
		"y",
	).children(
		h.button
			.class("tab-select")
			.attr("title", tab.url)
			.on("click", AppMessage.ClickedTab({ id: tab.id }))
			.children(Favicon(h, tab), h.span.class("tab-title").children(titleOf(tab))),
		h.button
			.class("tab-close")
			.attr("aria-label", `Close ${titleOf(tab)}`)
			.on("click", AppMessage.ClickedCloseTab({ id: tab.id }))
			.children(Icon(h, "close")),
	)

const IconButton = (h: H, glyph: Parameters<typeof Icon>[1], label: string, message: AppMessage) =>
	h.button.class("icon-button").attr("aria-label", label).on("click", message).children(Icon(h, glyph))

const Sidebar = (h: H, model: AppModel) => {
	const browser = model.browser
	const tab = activeTab(browser)
	const favorites = inZone(browser, "Favorite")
	const pinned = inZone(browser, "Pinned")
	const today = inZone(browser, "Today")
	const dragging = model.dragging !== null
	const address = displayAddress(tab?.url ?? "")
	const palette = browser === null ? null : paletteModeOf(browser)
	const controlling = browser?.overlay?._tag === "SiteControls"
	return (
		h.aside
			.class("sidebar", dragging && "dragging")
			// Hidden, it slides away but stays in the page, out of reach of the pointer and the keyboard.
			.prop("inert", browser?.sidebarVisible === false)
			.children(
				h.div
					.class("titlebar")
					.children(
						h.div.class("traffic-lights"),
						IconButton(h, "sidebar", "Hide Sidebar", AppMessage.ClickedToggleSidebar()),
						h.div.class("spacer"),
						IconButton(h, "back", "Back", AppMessage.ClickedBack()).disabled(
							tab?.canGoBack !== true,
						),
						IconButton(h, "forward", "Forward", AppMessage.ClickedForward()).disabled(
							tab?.canGoForward !== true,
						),
						IconButton(h, "reload", "Reload", AppMessage.ClickedReload()).disabled(
							tab === undefined,
						),
					),
				// The address bar, as Arc's: the site, then the pinned extensions, then, on hover, copy link and
				// the site controls. The site opens the palette on this tab.
				h.div
					.class(
						"address",
						palette === "CurrentTab" && "editing",
						tab?.loading === true && "loading",
					)
					.children(
						h.button
							.class("address-site")
							.attr("aria-label", "Search or enter URL")
							.on("click", AppMessage.ClickedAddress())
							.children(
								address === ""
									? h.span.class("address-placeholder").children("Search or Enter URL…")
									: h.span.class("address-text").children(address),
							),
						browser !== null &&
							BrowserActionList(h)
								.class("extensions")
								.attrs({ partition: browser.partition, alignment: "bottom right" })
								.onMount(
									HideExtensions({
										ids: browser.extensions
											.filter((each) => !each.pinned)
											.map(({ id }) => id),
									}),
								),
						tab !== undefined &&
							h.div.class("address-actions", controlling && "open").children(
								h.button
									.class("address-button", model.copiedLink && "copied")
									.attrs({ "aria-label": "Copy Link", title: "Copy Link" })
									.on("click", AppMessage.ClickedCopyLink())
									.children(Icon(h, model.copiedLink ? "check" : "link")),
								h.button
									.ref(SiteControlsButton)
									.class("address-button", controlling && "active")
									.attrs({
										"aria-label": "Site Controls",
										"aria-expanded": String(controlling),
										title: "Site Controls",
									})
									.on("click", AppMessage.ClickedSiteControls())
									.children(Icon(h, "sliders")),
							),
					),
				(favorites.length > 0 || dragging) &&
					DropZone(
						h.div.class("favorites-zone", favorites.length === 0 && "empty"),
						"Favorite",
						favorites.length,
					).children(
						favorites.length === 0
							? h.span.class("zone-hint").children("Drop here to add to Favorites")
							: h.ul
									.class("favorites")
									.children(
										favorites.map((each, index) =>
											FavoriteTile(h, each, index, favorites.length, model),
										),
									),
					),
				h.div.class("tab-scroll").children(
					(pinned.length > 0 || dragging) &&
						DropZone(
							h.div.class("pinned-zone", pinned.length === 0 && "empty"),
							"Pinned",
							pinned.length,
						).children(
							pinned.length === 0
								? h.span.class("zone-hint").children("Drop here to pin")
								: h.ul
										.class("tabs")
										.children(
											pinned.map((each, index) =>
												TabRow(h, each, index, pinned.length, model),
											),
										),
						),
					h.div
						.class("divider")
						.style({ viewTransitionName: "divider" })
						.children(
							h.hr,
							today.length > 0 &&
								h.button
									.class("clear")
									.on("click", AppMessage.ClickedClearToday())
									.children(Icon(h, "clear"), "Clear"),
						),
					h.button
						.class("new-tab", palette === "NewTab" && "opening")
						.style({ viewTransitionName: "new-tab" })
						.on("click", AppMessage.ClickedNewTab())
						.children(h.span.class("new-tab-icon").children(Icon(h, "plus")), "New Tab"),
					DropZone(h.div.class("today-zone"), "Today", today.length).children(
						h.ul
							.class("tabs")
							.children(
								today.map((each, index) => TabRow(h, each, index, today.length, model)),
							),
					),
				),
				h.footer.class("bottom-bar").children(
					h.div.class("bottom-spacer"),
					h.div.class("spaces").children(
						h.button
							.class("space active", browser?.overlay?._tag === "ThemeEditor" && "editing")
							.attrs({ title: "Edit Theme", "aria-label": "Edit Theme" })
							.on("click", AppMessage.ClickedSpace())
							.children(Mark(h)),
					),
					IconButton(h, "plus", "New Tab", AppMessage.ClickedNewTab()),
				),
			)
	)
}

const runAction = (id: ActionId) => send(ShellCommand.cases.RunAction.make({ id }))

const AppNoDeps = AppDef.make({
	init: () => ({
		browser: null,
		dragging: null,
		dropSlot: null,
		resizeFrom: null,
		copiedLink: false,
	}),
	update: {
		ChangedBrowserState: ($, { state }) =>
			$.model.browser !== null && arrangementOf($.model.browser) !== arrangementOf(state)
				? $.evolve({ browser: state }).viewTransition(["tabs"])
				: $.evolve({ browser: state }),
		ClickedCopyLink: ($) =>
			$.evolve({ copiedLink: true }).run(runAction("CopyUrl")).run(WaitAfterCopy.make({})),
		CompletedWaitAfterCopy: ($) => $.evolve({ copiedLink: false }),
		// The popover's arrow points at the button, so the shell is told where the button is.
		ClickedSiteControls: ($) =>
			$.run(
				HtmlCommand.measure(SiteControlsButton, (rect) =>
					AppMessage.CompletedMeasureSiteControls({
						anchor: Option.match(rect, {
							onNone: () => null,
							onSome: ({ x, y, width, height }) => ({ x, y, width, height }),
						}),
					}),
				),
			),
		CompletedMeasureSiteControls: ($, { anchor }) =>
			anchor === null ? $.model : $.run(send(ShellCommand.cases.OpenSiteControls.make({ anchor }))),
		ClickedAddress: ($) => $.run(send(ShellCommand.cases.OpenPalette.make({ mode: "CurrentTab" }))),
		ClickedTab: ($, { id }) => $.run(send(ShellCommand.cases.SelectTab.make({ id }))),
		ClickedCloseTab: ($, { id }) => $.run(send(ShellCommand.cases.CloseTab.make({ id }))),
		MiddleClickedTab: ($, { id }) => $.run(send(ShellCommand.cases.CloseTab.make({ id }))),
		RightClickedTab: ($, { id }) => $.run(send(ShellCommand.cases.ShowTabMenu.make({ id }))),
		ClickedNewTab: ($) => $.run(send(ShellCommand.cases.OpenPalette.make({ mode: "NewTab" }))),
		ClickedClearToday: ($) => $.run(runAction("ClearToday")),
		ClickedToggleSidebar: ($) => $.run(runAction("ToggleSidebar")),
		PressedSidebarEdge: ($) =>
			$.model.browser === null
				? $.model
				: $.evolve({ resizeFrom: $.model.browser.sidebarWidth }).run(
						send(ShellCommand.cases.BeginSidebarResize.make({})),
					),
		DraggedSidebarEdge: ($, { dx }) => {
			const from = $.model.resizeFrom
			if (from === null) return $.model
			const width = clampSidebarWidth(from + dx)
			return width === $.model.browser?.sidebarWidth
				? $.model
				: $.run(send(ShellCommand.cases.ResizeSidebar.make({ width })))
		},
		ReleasedSidebarEdge: ($) =>
			$.evolve({ resizeFrom: null }).run(send(ShellCommand.cases.EndSidebarResize.make({}))),
		DoubleClickedSidebarEdge: ($) => $.run(runAction("ResetSidebarWidth")),
		ClickedBack: ($) => $.run(runAction("GoBack")),
		ClickedForward: ($) => $.run(runAction("GoForward")),
		ClickedReload: ($) => $.run(runAction("Reload")),
		StartedDraggingTab: ($, { id }) => $.evolve({ dragging: id }),
		EndedDraggingTab: ($) => $.evolve({ dragging: null, dropSlot: null }),
		DraggedTabOver: ($, { slot }) =>
			$.model.dropSlot?.zone === slot.zone && $.model.dropSlot.index === slot.index
				? $.model
				: $.evolve({ dropSlot: slot }),
		DroppedTab: droppedTab,
		ClickedSpace: ($) => $.run(runAction("EditTheme")),
	},
	subscriptions: () => [
		Subscription.make(
			"browserState",
			Stream.unwrap(ShellBridge.useSync((bridge) => bridge.states)).pipe(
				Stream.map((state) => AppMessage.ChangedBrowserState({ state })),
			),
		),
	],
	view: (h, model) =>
		h.div
			.class(
				"app",
				model.browser?.sidebarVisible === false && "sidebar-hidden",
				model.resizeFrom !== null && "resizing",
			)
			.style({
				...themeStyle(shownTheme(model.browser).backdrop),
				"--sidebar-width": `${model.browser?.sidebarWidth ?? SIDEBAR_WIDTH}px`,
			})
			.children(
				h.div.class("backdrop").attr("aria-hidden", "true"),
				Sidebar(h, model),
				h.div
					.class("sidebar-edge")
					.attr("aria-hidden", "true")
					.on("dblclick", AppMessage.DoubleClickedSidebarEdge())
					.onMount(TrackSidebarEdge()),
				h.main
					.class("content")
					.children(
						model.browser !== null &&
							model.browser.tabs.length === 0 &&
							h.div
								.class("empty")
								.children(Mark(h), h.p.children("No tabs open. Press ⌘T to open one.")),
					),
			),
})

export const App = AppNoDeps.pipe(
	Component.provide(
		Layer.mergeAll(WaitAfterCopy.layer, SendShellCommand.layer).pipe(
			Layer.provideMerge(ShellBridge.layer),
		),
	),
)
