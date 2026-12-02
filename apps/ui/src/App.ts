/**
 * The browser's own UI: an Arc-style sidebar. From the top: the window controls with the sidebar toggle
 * and navigation, the address field, the Favorites grid, the Pinned tabs, a divider that clears Today, a
 * New Tab row, the Today tabs, and the bottom bar with the extensions and the space. The active tab is not
 * drawn here: the shell lays its view over the space right of the sidebar.
 */
import {
	BrowserState,
	clampSidebarWidth,
	SIDEBAR_WIDTH,
	ShellCommand,
	type Tab,
	TabId,
	TabZone,
	UiRequest,
} from "@bark/protocol"
import { Command, Component, Mount, Subscription, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Layer, Match, Queue, Schema, Stream } from "effect"
import { Icon, Mark } from "./Icon.ts"
import { ShellBridge } from "./ShellBridge.ts"

/** The drag type a tab carries while it is dragged around the sidebar. */
const TAB_DRAG = "application/x-bark-tab"

const DropSlot = Schema.Struct({ zone: TabZone, index: Schema.Int })
type DropSlot = typeof DropSlot.Type

const AppMessage = UiSchema.TaggedEnum({
	ChangedBrowserState: { state: BrowserState },
	ReceivedUiRequest: { request: UiRequest },
	FocusedAddress: {},
	BlurredAddress: {},
	UpdatedAddress: { value: Schema.String },
	SubmittedAddress: {},
	PressedEscapeInAddress: {},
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
})
type AppMessage = typeof AppMessage.Type

class SendShellCommand extends Command.Service<SendShellCommand>()("shell/SendShellCommand", {
	args: { command: ShellCommand },
	success: Component.Noop,
}) {
	static readonly layer = this.toLayer(
		Effect.gen(function* () {
			const bridge = yield* ShellBridge
			return ({ command }) => bridge.send(command).pipe(Effect.as(Component.noop))
		}),
	)
}

/** Selects the whole address when the field takes focus, as Arc does, so typing replaces it. */
const selectOnFocus = (node: HTMLInputElement) =>
	Stream.callback<never>(() =>
		Effect.acquireRelease(
			Effect.sync(() => {
				const select = () => requestAnimationFrame(() => node.select())
				node.addEventListener("focus", select)
				return select
			}),
			(select) => Effect.sync(() => node.removeEventListener("focus", select)),
		),
	)

/**
 * Focuses the address field whenever the shell asks for it (Cmd+L, Cmd+T), and reports the request.
 * Focus from a click selects the address too.
 */
const FollowUiRequests = Mount.makeStream("FollowUiRequests", { args: {} }, (node: HTMLInputElement) =>
	Stream.unwrap(ShellBridge.useSync((bridge) => bridge.requests)).pipe(
		Stream.tap(() =>
			Effect.sync(() => {
				node.focus()
				node.select()
			}),
		),
		Stream.merge(selectOnFocus(node)),
	),
)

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

const BrowserActionList = Html.customElement({ tag: "browser-action-list", properties: {} })

const AppModel = Schema.Struct({
	browser: Schema.NullOr(BrowserState),
	address: Schema.String,
	editingAddress: Schema.Boolean,
	/** Whether the address field opens a new tab (Cmd+T) rather than navigating the active one. */
	openingTab: Schema.Boolean,
	/** The tab being dragged around the sidebar, which shows the empty zones it could land in. */
	dragging: Schema.NullOr(TabId),
	/** Where the dragged tab would land, drawn as a line between tabs. */
	dropSlot: Schema.NullOr(DropSlot),
	/** The sidebar's width when its edge was pressed, while the edge is dragged. */
	resizeFrom: Schema.NullOr(Schema.Int),
})
type AppModel = typeof AppModel.Type

const AppDef = Html.component({ name: "App", model: AppModel, message: AppMessage })

type H = Component.Helper<typeof AppDef>

const activeTab = (browser: BrowserState | null): Tab | undefined =>
	browser === null ? undefined : browser.tabs.find((tab) => tab.id === browser.activeTabId)

const inZone = (browser: BrowserState | null, zone: TabZone) =>
	browser === null ? [] : browser.tabs.filter((tab) => tab.zone === zone)

/** What the address field shows at rest: the site's host, as Arc does, or the URL when it has none. */
const displayAddress = (url: string) => {
	if (!URL.canParse(url)) return url
	const parsed = new URL(url)
	if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return url === "about:blank" ? "" : url
	return parsed.host.replace(/^www\./, "")
}

const titleOf = (tab: Tab) => (tab.title === "" ? displayAddress(tab.url) || "New Tab" : tab.title)

const send = (command: ShellCommand) => SendShellCommand.make({ command })

/** The command for the active tab, if there is one. */
const forActiveTab = (browser: BrowserState | null, command: (id: TabId) => ShellCommand) => {
	const tab = activeTab(browser)
	return tab === undefined ? undefined : send(command(tab.id))
}

const submittedAddress = AppDef.update("SubmittedAddress", ($) => {
	const input = $.model.address
	const tab = activeTab($.model.browser)
	const command =
		$.model.openingTab || tab === undefined
			? ShellCommand.cases.OpenTab.make({ input })
			: ShellCommand.cases.NavigateTab.make({ id: tab.id, input })
	return $.evolve({ editingAddress: false, openingTab: false }).run(send(command))
})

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

const Favicon = (h: H, tab: Tab) =>
	tab.favicon === null
		? h.span.class("favicon placeholder").children(titleOf(tab).slice(0, 1).toUpperCase())
		: h.img.class("favicon").attrs({ src: tab.favicon, alt: "" })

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
				h.form
					.class("address", model.editingAddress && "editing", tab?.loading === true && "loading")
					.on("submit", AppMessage.SubmittedAddress())
					.children(
						h.input
							.attrs({
								type: "text",
								"aria-label": "Address",
								placeholder: "Search or Enter URL…",
								spellcheck: "false",
							})
							.value(model.editingAddress ? model.address : displayAddress(tab?.url ?? ""))
							.onMount(
								FollowUiRequests().pipe(
									Mount.map((request) => AppMessage.ReceivedUiRequest({ request })),
								),
							)
							.on("focus", AppMessage.FocusedAddress())
							.on("blur", AppMessage.BlurredAddress())
							.on("input", ({ value }) => AppMessage.UpdatedAddress({ value }))
							.on(
								"keydown",
								({ key }) =>
									key === "Escape" ? AppMessage.PressedEscapeInAddress() : undefined,
								{
									preventDefault: true,
								},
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
						.children(
							h.hr,
							today.length > 0 &&
								h.button
									.class("clear")
									.on("click", AppMessage.ClickedClearToday())
									.children(Icon(h, "clear"), "Clear"),
						),
					h.button
						.class("new-tab", model.openingTab && "opening")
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
					browser !== null &&
						BrowserActionList(h).class("extensions").attrs({
							partition: browser.partition,
							alignment: "top left",
						}),
					h.div
						.class("spaces")
						.children(h.span.class("space active").attr("title", "Bark").children(Mark(h))),
					IconButton(h, "plus", "New Tab", AppMessage.ClickedNewTab()),
				),
			)
	)
}

const withActiveTab = (
	$: { readonly model: AppModel },
	command: (id: TabId) => ShellCommand,
): ReturnType<typeof send> | undefined => forActiveTab($.model.browser, command)

const AppNoDeps = AppDef.make({
	init: () => ({
		browser: null,
		address: "",
		editingAddress: false,
		openingTab: false,
		dragging: null,
		dropSlot: null,
		resizeFrom: null,
	}),
	update: {
		ChangedBrowserState: ($, { state }) => $.evolve({ browser: state }),
		ReceivedUiRequest: ($, { request }) =>
			Match.value(request).pipe(
				Match.when("FocusAddress", () =>
					$.evolve({
						editingAddress: true,
						openingTab: false,
						address: activeTab($.model.browser)?.url ?? "",
					}),
				),
				Match.when("OpenNewTabPrompt", () =>
					$.evolve({ editingAddress: true, openingTab: true, address: "" }),
				),
				Match.exhaustive,
			),
		FocusedAddress: ($) =>
			$.model.editingAddress
				? $.model
				: $.evolve({ editingAddress: true, address: activeTab($.model.browser)?.url ?? "" }),
		BlurredAddress: ($) => $.evolve({ editingAddress: false, openingTab: false }),
		UpdatedAddress: ($, { value }) => $.evolve({ address: value }),
		SubmittedAddress: submittedAddress,
		PressedEscapeInAddress: ($) => $.evolve({ editingAddress: false, openingTab: false }),
		ClickedTab: ($, { id }) => $.run(send(ShellCommand.cases.SelectTab.make({ id }))),
		ClickedCloseTab: ($, { id }) => $.run(send(ShellCommand.cases.CloseTab.make({ id }))),
		MiddleClickedTab: ($, { id }) => $.run(send(ShellCommand.cases.CloseTab.make({ id }))),
		RightClickedTab: ($, { id }) => $.run(send(ShellCommand.cases.ShowTabMenu.make({ id }))),
		ClickedNewTab: ($) => $.evolve({ editingAddress: true, openingTab: true, address: "" }),
		ClickedClearToday: ($) => $.run(send(ShellCommand.cases.ClearToday.make({}))),
		ClickedToggleSidebar: ($) => $.run(send(ShellCommand.cases.ToggleSidebar.make({}))),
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
		DoubleClickedSidebarEdge: ($) =>
			$.run(send(ShellCommand.cases.ResizeSidebar.make({ width: SIDEBAR_WIDTH }))).run(
				send(ShellCommand.cases.EndSidebarResize.make({})),
			),
		ClickedBack: ($) => {
			const command = withActiveTab($, (id) => ShellCommand.cases.GoBack.make({ id }))
			return command === undefined ? $.model : $.run(command)
		},
		ClickedForward: ($) => {
			const command = withActiveTab($, (id) => ShellCommand.cases.GoForward.make({ id }))
			return command === undefined ? $.model : $.run(command)
		},
		ClickedReload: ($) => {
			const command = withActiveTab($, (id) => ShellCommand.cases.Reload.make({ id }))
			return command === undefined ? $.model : $.run(command)
		},
		StartedDraggingTab: ($, { id }) => $.evolve({ dragging: id }),
		EndedDraggingTab: ($) => $.evolve({ dragging: null, dropSlot: null }),
		DraggedTabOver: ($, { slot }) =>
			$.model.dropSlot?.zone === slot.zone && $.model.dropSlot.index === slot.index
				? $.model
				: $.evolve({ dropSlot: slot }),
		DroppedTab: droppedTab,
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
			.style({ "--sidebar-width": `${model.browser?.sidebarWidth ?? SIDEBAR_WIDTH}px` })
			.children(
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
	Component.provide(Layer.provideMerge(SendShellCommand.layer, ShellBridge.layer)),
)
