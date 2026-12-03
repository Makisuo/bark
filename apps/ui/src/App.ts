/**
 * The browser's own UI: an Arc-style sidebar. From the top: the window controls with the sidebar toggle
 * and navigation, the address with the pinned extensions and the site controls' button (`SiteControls.ts`
 * draws their popover), the Favorites grid, the Pinned tabs, a divider that clears Today, a
 * New Tab row, the Today tabs, the media player while a tab off screen plays, and the bottom bar with the
 * profiles. Each profile's tabs are a pane of
 * their own, side by side, and a two-finger swipe slides between them as Arc's spaces do
 * (`SwipeProfiles`). The address and New Tab open the command palette (`Palette.ts`) rather than taking
 * text here. The active tab is not drawn here: the shell lays its view over the space right of the sidebar.
 */
import {
	type ActionId,
	type Backdrop,
	backdropOf,
	DEFAULT_THEME,
	BrowserState,
	clampSidebarWidth,
	downloadProgress,
	isActive,
	DEFAULT_PROFILE_ID,
	paletteModeOf,
	type Profile,
	ProfileId,
	Rect,
	SIDEBAR_WIDTH,
	ShellCommand,
	GroupId,
	isItemTab,
	type LiveFolder,
	LiveFolderId,
	type MediaAction,
	type NowPlaying,
	type Tab,
	type TabGroup,
	TabId,
	TabZone,
} from "@bark/protocol"
import { Command, Component, Mount, Subscription, UiSchema } from "@effect/ui"
import { Html, HtmlCommand } from "@effect/ui/html"
import { Effect, Layer, Match, Option, Queue, Schema, Stream } from "effect"
import { Favicon, Icon, Mark, ProfileIconView } from "./Icon.ts"
import { send, SendShellCommand } from "./SendShellCommand.ts"
import { ShellBridge } from "./ShellBridge.ts"
import {
	IDLE,
	quiet,
	shownOffset,
	type SwipeContext,
	type SwipeOutcome,
	type SwipeState,
	SWIPE_QUIET_MS,
	wheel,
} from "./swipe.ts"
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
	ClickedTabSound: { id: TabId },
	ClickedMediaPlayer: { id: TabId },
	ClickedMediaPlay: { id: TabId },
	ClickedMediaPause: { id: TabId },
	ClickedMediaPrevious: { id: TabId },
	ClickedMediaNext: { id: TabId },
	ClickedMediaSound: { id: TabId },
	MiddleClickedTab: { id: TabId },
	RightClickedTab: { id: TabId },
	ClickedNewTab: {},
	ClickedNew: {},
	CompletedMeasureNew: { anchor: Schema.NullOr(Rect) },
	ClickedProfile: { id: ProfileId },
	RightClickedProfile: { id: ProfileId, x: Schema.Finite, y: Schema.Finite },
	ClickedProfileName: { id: ProfileId, x: Schema.Finite, y: Schema.Finite },
	SwipedToProfile: { id: ProfileId },
	ClickedClearToday: {},
	ClickedToggleSidebar: {},
	PressedSidebarEdge: {},
	DraggedSidebarEdge: { dx: Schema.Finite },
	ReleasedSidebarEdge: {},
	DoubleClickedSidebarEdge: {},
	ClickedBack: {},
	ClickedForward: {},
	ClickedReload: {},
	ClickedStopAgents: {},
	ClickedGroupHeader: { id: GroupId },
	ClickedCloseGroup: { id: GroupId },
	ClickedLiveFolderHeader: { id: LiveFolderId },
	ClickedLiveFolderItem: { id: LiveFolderId, url: Schema.String },
	ClickedLiveFolderKey: { id: LiveFolderId },
	RightClickedLiveFolder: { id: LiveFolderId },
	StartedDraggingTab: { id: TabId },
	EndedDraggingTab: {},
	DraggedTabOver: { slot: DropSlot },
	DroppedTab: { id: TabId, slot: DropSlot },
	ClickedSpace: {},
	EnteredBucket: {},
	LeftBucket: {},
	CompletedHoverIntent: {},
	ClickedBucket: {},
	CompletedMeasureBucket: { anchor: Schema.NullOr(Rect), expanded: Schema.Boolean },
	ScrolledTabs: { offScreen: Schema.Array(TabId) },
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

/** How long the panes, and the window's theme, take to settle: `.profile-track`'s transition. */
const SETTLE_MS = 460
const SETTLE_EASE = "cubic-bezier(0.22, 1, 0.36, 1)"
/** `SETTLE_EASE`'s slope where it starts: how much faster than its average it begins. */
const SETTLE_EASE_START = 1 / 0.22
const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)")
/** The shortest a released swipe takes to settle, however fast the flick. */
const SETTLE_MIN_MS = 200

/**
 * How long panes released at `velocity` (px/ms) take to travel `distance` px on `SETTLE_EASE`, so they
 * leave the fingers at the speed the fingers went instead of jumping to the curve's own.
 */
const settleDuration = (distance: number, velocity: number) => {
	if (distance < 1 || Math.sign(velocity) !== Math.sign(distance) || Math.abs(velocity) < 0.05)
		return SETTLE_MS
	return Math.round(
		Math.min(
			SETTLE_MS,
			Math.max(SETTLE_MIN_MS, (SETTLE_EASE_START * Math.abs(distance)) / Math.abs(velocity)),
		),
	)
}

/**
 * Swipes between profiles with two fingers on the trackpad, as Arc does between spaces (`swipe.ts`
 * decides; this draws). The panes follow the fingers, and so does the window: the next profile's theme
 * fades in over the current one as its pane comes in. When the swipe lands on a profile the shell is told
 * to bring it on screen. The mount owns the track's `transform` and the theme layers' opacity, so a change
 * of profile from elsewhere (an icon, the keyboard) slides and fades them too.
 */
const SwipeProfiles = Mount.makeStream(
	"SwipeProfiles",
	{ args: { ids: Schema.Array(ProfileId), index: Schema.Int } },
	(node: HTMLDivElement, initial, changes) =>
		Stream.callback<AppMessage>((queue) =>
			Effect.gen(function* () {
				const track = node.querySelector<HTMLElement>(".profile-track")
				if (track === null) return
				let { ids, index } = initial
				let state: SwipeState = IDLE
				let quietTimer: ReturnType<typeof setTimeout> | undefined
				let fadeTimer: ReturnType<typeof setTimeout> | undefined
				/** The neighbour whose theme shows over the current one while the fingers drag. */
				let showing: number | null = null
				/** Where the fingers have the panes, in pixels off the active pane. */
				let shown = 0
				const context = (): SwipeContext => ({ index, count: ids.length, width: node.clientWidth })

				/** The profiles' theme layers behind the window, in the profiles' order. */
				const layers = () => [
					...(node.closest(".app")?.querySelectorAll<HTMLElement>(".backdrop-layer") ?? []),
				]

				/**
				 * Shows profile `base`'s theme, with `over`'s on top of it at `opacity`. Animated, the top
				 * layer fades on the panes' curve.
				 */
				const paint = (base: number, over: number | null, opacity: number, duration: number) => {
					clearTimeout(fadeTimer)
					layers().forEach((layer, i) => {
						const top = i === over
						layer.style.transition =
							top && duration > 0 ? `opacity ${duration}ms ${SETTLE_EASE}` : "none"
						layer.style.zIndex = top ? "1" : "0"
						layer.style.opacity = top ? String(opacity) : i === base ? "1" : "0"
					})
				}

				/**
				 * Settles on `next` from `from`, the panes `offset` px off `from`'s and moving at `velocity`:
				 * the next profile's theme fades in over the old one, on the panes' time, and the old one goes.
				 */
				const settleOn = (next: number, from: number, offset = 0, velocity = 0) => {
					const distance = (from - next) * node.clientWidth - offset
					const duration = reducedMotion.matches ? 0 : settleDuration(distance, velocity)
					track.style.transition = `transform ${duration}ms ${SETTLE_EASE}`
					track.style.transform = `translateX(${-next * 100}%)`
					if (next === from) return duration
					paint(from, next, 1, duration)
					fadeTimer = setTimeout(() => paint(next, null, 0, 0), duration)
					return duration
				}

				const follow = (offset: number) => {
					shown = shownOffset(offset, context())
					track.style.transition = "none"
					track.style.transform = `translateX(calc(${-index * 100}% + ${shown}px))`
					const neighbour = index + (offset < 0 ? 1 : -1)
					const progress = Math.min(1, Math.abs(shown) / Math.max(1, node.clientWidth))
					showing = ids[neighbour] === undefined ? null : neighbour
					paint(index, showing, progress, 0)
				}

				const apply = (outcome: SwipeOutcome) =>
					Match.valueTags(outcome, {
						Ignore: () => undefined,
						Swallow: () => undefined,
						Follow: ({ offset }) => follow(offset),
						Land: ({ index: next, velocity }) => {
							const from = index
							const id = ids[next]
							if (next !== from && id !== undefined) {
								index = next
								Queue.offerUnsafe(queue, AppMessage.SwipedToProfile({ id }))
							}
							const offset = shown
							const over = showing
							shown = 0
							showing = null
							const duration = settleOn(index, from, offset, velocity)
							// Springing back, the neighbour's theme fades back out with its pane.
							if (index === from) paint(from, over, 0, duration)
						},
					})

				const step = (next: { state: SwipeState; outcome: SwipeOutcome }) => {
					state = next.state
					apply(next.outcome)
				}

				const onWheel = (event: WheelEvent) => {
					const next = wheel(
						state,
						{ dx: event.deltaX, dy: event.deltaY, at: event.timeStamp },
						context(),
					)
					if (next.outcome._tag === "Ignore") return
					event.preventDefault()
					step(next)
					clearTimeout(quietTimer)
					quietTimer = setTimeout(() => step(quiet(state, context())), SWIPE_QUIET_MS)
				}

				track.style.transform = `translateX(${-index * 100}%)`
				paint(index, null, 0, 0)
				yield* Effect.acquireRelease(
					Effect.sync(() => node.addEventListener("wheel", onWheel, { passive: false })),
					() =>
						Effect.sync(() => {
							clearTimeout(quietTimer)
							clearTimeout(fadeTimer)
							node.removeEventListener("wheel", onWheel)
						}),
				)
				yield* Stream.runForEach(changes, (next) =>
					Effect.sync(() => {
						const from = index
						const added = next.ids.join() !== ids.join()
						ids = next.ids
						index = next.index
						if (state._tag === "Tracking") return
						if (index !== from) settleOn(index, from)
						// A profile added or taken away: its layers are new, and need their opacity. Only
						// then: the shell confirming the profile a swipe landed on must not cut its fade short.
						else if (added) paint(index, null, 0, 0)
					}),
				).pipe(Effect.forkScoped)
			}),
		),
)

/** How far past the visible part of the tab list a tab still counts as on screen, in list heights. */
const OFF_SCREEN_MARGIN = 0.5

/**
 * Reports which of the active pane's listed tabs are out of view by more than `OFF_SCREEN_MARGIN`: those
 * don't glide when the arrangement changes. A view transition captures every named element and restyles
 * each one's pseudo-elements every frame, which with a few hundred Pinned tabs drops frames for tabs no
 * one can see move. Scrolling reports again only once the list has scrolled past what the last report
 * covered, and a change of tabs or profile always reports.
 */
const TrackOffScreenTabs = Mount.makeStream(
	"TrackOffScreenTabs",
	{ args: { arrangement: Schema.String, profile: ProfileId } },
	(node: HTMLDivElement, _initial, changes) =>
		Stream.callback<AppMessage>((queue) =>
			Effect.gen(function* () {
				/** The stretch of the list, in its scrolled pixels, that the last report covered. */
				let covered = { top: 0, bottom: -1 }
				let reported = ""
				const report = (always: boolean) => {
					const list = node.querySelector<HTMLElement>(".profile-pane.active .tab-scroll")
					if (list === null) return
					const top = list.scrollTop
					const bottom = top + list.clientHeight
					if (!always && top >= covered.top && bottom <= covered.bottom) return
					const margin = list.clientHeight * OFF_SCREEN_MARGIN
					covered = { top: top - margin, bottom: bottom + margin }
					const origin = list.getBoundingClientRect().top - top
					const offScreen = [...list.querySelectorAll<HTMLElement>("[data-tab]")].flatMap((row) => {
						const box = row.getBoundingClientRect()
						const at = box.top - origin
						const id = row.dataset.tab
						return id !== undefined && (at + box.height < covered.top || at > covered.bottom)
							? [TabId.make(id)]
							: []
					})
					const key = offScreen.join(" ")
					if (key === reported) return
					reported = key
					Queue.offerUnsafe(queue, AppMessage.ScrolledTabs({ offScreen }))
				}
				let frame = 0
				const later = (always: boolean) => {
					cancelAnimationFrame(frame)
					frame = requestAnimationFrame(() => report(always))
				}
				const scrolled = () => later(false)
				const resized = new ResizeObserver(() => later(true))
				yield* Effect.acquireRelease(
					Effect.sync(() => {
						// Scrolling doesn't bubble; captured here, it is heard from every pane's list.
						node.addEventListener("scroll", scrolled, { capture: true, passive: true })
						resized.observe(node)
					}),
					() =>
						Effect.sync(() => {
							cancelAnimationFrame(frame)
							node.removeEventListener("scroll", scrolled, { capture: true })
							resized.disconnect()
						}),
				)
				later(true)
				yield* Stream.runForEach(changes, () => Effect.sync(() => later(true))).pipe(
					Effect.forkScoped,
				)
			}),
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
const NewMenuButton = Html.ref("App.newMenu", "button")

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
	/** Whether the pointer is on the bucket, which peeks at the downloads once it has rested there. */
	hoveringBucket: Schema.Boolean,
	/**
	 * The active pane's listed tabs well out of view, which don't glide when the arrangement changes
	 * (`TrackOffScreenTabs`). Favorites and tabs not measured yet do.
	 */
	offScreen: Schema.Array(TabId),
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

/**
 * The drag source and drop target every tab is: dropping on its first half lands before it. Named, it
 * glides from its old place to its new one when the arrangement changes.
 */
const DraggableTab = <B extends ReturnType<H["li"]["class"]>>(
	builder: B,
	tab: Tab,
	index: number,
	axis: "x" | "y",
	named: boolean,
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
		.attr("data-tab", tab.id)
		.style({ viewTransitionName: named ? `tab-${tab.id}` : "none" })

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

/**
 * What a profile's pane draws its tabs with: its own active tab, and in the active pane the drop line
 * and which tabs glide when the arrangement changes.
 */
interface Pane {
	readonly activeTabId: TabId | null
	readonly dropSlot: DropSlot | null
	/** The tabs agents are acting on, which are marked. */
	readonly driving: ReadonlyArray<TabId>
	readonly named: (id: TabId) => boolean
}

const FavoriteTile = (h: H, tab: Tab, index: number, count: number, pane: Pane) =>
	DraggableTab(
		h.li
			.key(tab.id)
			.class(
				"favorite",
				tab.id === pane.activeTabId && "active",
				drivenOf(pane, tab) && "driven",
				tab.loading && "loading",
				dropClass(pane.dropSlot, "Favorite", index, index === count - 1),
			),
		tab,
		index,
		"x",
		pane.named(tab.id),
	).children(
		h.button
			.class("favorite-select")
			.attrs({ title: titleOf(tab), "aria-label": titleOf(tab) })
			.on("click", AppMessage.ClickedTab({ id: tab.id }))
			.children(Favicon(h, tab)),
	)

/** Whether an agent is acting on the tab, which the sidebar marks so the user can see it. */
const drivenOf = (pane: Pane, tab: Tab) => pane.driving.includes(tab.id)

const TabRow = (h: H, tab: Tab, index: number, count: number, pane: Pane) =>
	DraggableTab(
		h.li
			.key(tab.id)
			.class(
				"tab",
				tab.id === pane.activeTabId && "active",
				drivenOf(pane, tab) && "driven",
				tab.loading && "loading",
				dropClass(pane.dropSlot, tab.zone, index, index === count - 1),
			),
		tab,
		index,
		"y",
		pane.named(tab.id),
	).children(
		h.button
			.class("tab-select")
			.attr("title", tab.url)
			.on("click", AppMessage.ClickedTab({ id: tab.id }))
			.children(
				Favicon(h, tab),
				h.span.class("tab-title").children(titleOf(tab)),
				drivenOf(pane, tab) &&
					h.span
						.class("tab-agent")
						.attr("title", "An agent is acting on this tab")
						.children(Icon(h, "agent")),
			),
		TabSound(h, tab),
		h.button
			.class("tab-close")
			.attr("aria-label", `Close ${titleOf(tab)}`)
			.on("click", AppMessage.ClickedCloseTab({ id: tab.id }))
			.children(Icon(h, "close")),
	)

/** The speaker on a row whose page is making sound, or is muted: a click mutes it, or lets it be heard. */
const TabSound = (h: H, tab: Tab) =>
	(tab.audible || tab.muted) &&
	h.button
		.class("tab-sound", tab.muted && "muted")
		.attrs({
			"aria-label": tab.muted ? `Unmute ${titleOf(tab)}` : `Mute ${titleOf(tab)}`,
			title: tab.muted ? "Unmute Tab" : "Mute Tab",
		})
		.on("click", AppMessage.ClickedTabSound({ id: tab.id }))
		.children(Icon(h, tab.muted ? "muted" : "sound"))

/**
 * The Today tabs, with each group's tabs drawn together under its header: where its first tab is, the
 * group's coloured name, and its tabs unless it is collapsed.
 */
const TodayRows = (h: H, today: ReadonlyArray<Tab>, groups: ReadonlyArray<TabGroup>, pane: Pane) => {
	const drawn = new Set<GroupId>()
	return today.flatMap((tab, index) => {
		const group = groups.find((each) => each.tabs.includes(tab.id))
		if (group === undefined) return [TabRow(h, tab, index, today.length, pane)]
		if (drawn.has(group.id)) return []
		drawn.add(group.id)
		const members = today.flatMap((each, at) => (group.tabs.includes(each.id) ? [{ each, at }] : []))
		return [
			h.li
				.class("tab-group", `group-${group.color.toLowerCase()}`, group.collapsed && "collapsed")
				.children(
					h.div.class("tab-group-header").children(
						h.button
							.class("tab-group-toggle")
							.attrs({ "aria-expanded": String(!group.collapsed), title: group.name })
							.on("click", AppMessage.ClickedGroupHeader({ id: group.id }))
							.children(
								h.span.class("tab-group-dot"),
								h.span.class("tab-group-name").children(group.name),
								h.span.class("tab-group-count").children(String(members.length)),
							),
						h.button
							.class("tab-close")
							.attr("aria-label", `Close the tabs in ${group.name}`)
							.on("click", AppMessage.ClickedCloseGroup({ id: group.id }))
							.children(Icon(h, "close")),
					),
					!group.collapsed &&
						h.ul
							.class("tabs tab-group-tabs")
							.children(members.map(({ each, at }) => TabRow(h, each, at, today.length, pane))),
				),
		]
	})
}

/** What a live folder shows at the right of its header: its key, that it is reading, or how many it has. */
const LiveFolderStatusView = (h: H, folder: LiveFolder) =>
	Match.value(folder.status).pipe(
		Match.when("SignedOut", () =>
			h.button
				.class("live-folder-key")
				.attrs({ "aria-label": "Sign in to GitHub", title: "Sign in to GitHub" })
				.on("click", AppMessage.ClickedLiveFolderKey({ id: folder.id }))
				.children(Icon(h, "key")),
		),
		Match.when("Loading", () => h.span.class("live-folder-spinner").attr("aria-label", "Loading")),
		Match.when("Failed", () =>
			h.span
				.class("live-folder-failed")
				.attrs({
					title: folder.error ?? "Could not reach GitHub",
					"aria-label": "Could not reach GitHub",
				})
				.children("!"),
		),
		Match.when("Ready", () => h.span.class("live-folder-count").children(String(folder.items.length))),
		Match.exhaustive,
	)

/** The line a live folder shows in place of items it has none of. */
const liveFolderEmpty = (folder: LiveFolder): string | null =>
	Match.value(folder.status).pipe(
		Match.when("SignedOut", () => "Click the key to sign in to GitHub"),
		Match.when("Ready", () => (folder.items.length === 0 ? "No open pull requests" : null)),
		Match.whenOr("Loading", "Failed", () => null),
		Match.exhaustive,
	)

/**
 * A live folder, as Arc's: a folder above the Pinned tabs that fills itself. Its header collapses it,
 * right-clicked it has its menu (refresh, remove), and each item opens its tab, or the one already on it.
 */
const LiveFolderView = (h: H, folder: LiveFolder, activeUrl: string | null) => {
	const empty = liveFolderEmpty(folder)
	return h.div
		.key(folder.id)
		.class("live-folder", folder.collapsed && "collapsed")
		.on("contextmenu", AppMessage.RightClickedLiveFolder({ id: folder.id }), { preventDefault: true })
		.children(
			h.div.class("live-folder-header").children(
				h.button
					.class("live-folder-toggle")
					.attrs({ "aria-expanded": String(!folder.collapsed), title: folder.name })
					.on("click", AppMessage.ClickedLiveFolderHeader({ id: folder.id }))
					.children(Icon(h, "folder"), h.span.class("live-folder-name").children(folder.name)),
				LiveFolderStatusView(h, folder),
			),
			!folder.collapsed &&
				h.ul.class("tabs live-folder-items").children(
					folder.items.map((item) =>
						h.li
							.key(item.url)
							.class(
								"tab",
								"live-folder-item",
								item.role === "Reviewer" && "review",
								activeUrl !== null && isItemTab(item.url, activeUrl) && "active",
								item.draft && "draft",
							)
							.children(
								h.button
									.class("tab-select")
									.attr(
										"title",
										`${item.repository} #${item.number}${item.draft ? " (draft)" : ""}${item.role === "Reviewer" ? " · review requested" : ""}`,
									)
									.on(
										"click",
										AppMessage.ClickedLiveFolderItem({ id: folder.id, url: item.url }),
									)
									.children(
										h.span
											.class("live-folder-item-glyph")
											.children(Icon(h, "pull-request")),
										h.span.class("tab-title").children(item.title),
									),
							),
					),
					empty !== null && h.li.class("live-folder-empty").children(empty),
				),
		)
}

const IconButton = (h: H, glyph: Parameters<typeof Icon>[1], label: string, message: AppMessage) =>
	h.button.class("icon-button").attr("aria-label", label).on("click", message).children(Icon(h, glyph))

/** The bottom bar's plus, which turns into a cross while its menu (`NewMenu.ts`) is open. */
const NewButton = (h: H, open: boolean) =>
	h.button
		.ref(NewMenuButton)
		.class("icon-button", "new-button", open && "open")
		.attrs({ "aria-label": "New", "aria-haspopup": "menu", "aria-expanded": String(open) })
		.on("click", AppMessage.ClickedNew())
		.children(Icon(h, "plus"))

/**
 * One profile's tabs: Favorites, the profile's name, Pinned, the divider, New Tab and Today. Only the
 * active profile's pane takes the pointer and drops; its neighbours are drawn so a swipe shows them coming in.
 */
const ProfilePane = (h: H, model: AppModel, profile: Profile, active: boolean) => {
	// The active profile's tabs are the state's own.
	const tabs = active && model.browser !== null ? model.browser.tabs : profile.tabs
	const inPane = (zone: TabZone) => tabs.filter((tab) => tab.zone === zone)
	const favorites = inPane("Favorite")
	const pinned = inPane("Pinned")
	const today = inPane("Today")
	const folders = (model.browser?.liveFolders ?? []).filter((each) => each.profile === profile.id)
	const activeUrl = tabs.find((tab) => tab.id === profile.activeTabId)?.url ?? null
	const dragging = active && model.dragging !== null
	const offScreen = new Set(model.offScreen)
	const pane: Pane = {
		activeTabId: profile.activeTabId,
		dropSlot: active ? model.dropSlot : null,
		named: (id) => active && !offScreen.has(id),
		driving: model.browser?.agent.driving ?? [],
	}
	const palette = active && model.browser !== null ? paletteModeOf(model.browser) : null
	// The line parts Pinned from Today, so with nothing pinned it goes; the row stays while Clear has work.
	const parted = pinned.length > 0 || folders.length > 0 || dragging
	return h.div
		.class("profile-pane", active && "active")
		.attr("aria-label", profile.name)
		.prop("inert", !active)
		.children(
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
										FavoriteTile(h, each, index, favorites.length, pane),
									),
								),
				),
			h.button
				.class("profile-header")
				.attrs({ title: `Rename ${profile.name} or Change Its Icon`, "aria-haspopup": "dialog" })
				.on("click", ({ x, y }) => AppMessage.ClickedProfileName({ id: profile.id, x, y }))
				.on("contextmenu", ({ x, y }) => AppMessage.RightClickedProfile({ id: profile.id, x, y }), {
					preventDefault: true,
				})
				.children(
					ProfileIconView(h, profile.icon),
					h.span.class("profile-header-name").children(profile.name),
				),
			h.div
				.class("tab-scroll")
				// The list's rows glide inside its group, which clips them to the list (`styles.css`).
				.style({ viewTransitionName: active ? "tab-list" : "none" })
				.children(
					folders.length > 0 &&
						h.div
							.class("live-folders")
							.children(folders.map((folder) => LiveFolderView(h, folder, activeUrl))),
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
												TabRow(h, each, index, pinned.length, pane),
											),
										),
						),
					(parted || today.length > 0) &&
						h.div
							.class("divider")
							// Named only in the active pane: a view transition needs each name once.
							.style({ viewTransitionName: active ? "divider" : "none" })
							.children(
								parted && h.hr,
								today.length > 0 &&
									h.button
										.class("clear")
										.on("click", AppMessage.ClickedClearToday())
										.children(Icon(h, "clear"), "Clear"),
							),
					h.button
						.class("new-tab", palette === "NewTab" && "opening")
						.style({ viewTransitionName: active ? "new-tab" : "none" })
						.on("click", AppMessage.ClickedNewTab())
						.children(Icon(h, "plus"), "New Tab"),
					DropZone(h.div.class("today-zone"), "Today", today.length).children(
						h.ul.class("tabs").children(TodayRows(h, today, model.browser?.groups ?? [], pane)),
					),
				),
		)
}

/**
 * A profile's icon in the bottom bar, as Arc's spaces: the active one in its colour, the rest dimmed.
 * Click another profile's icon to go to it, and the active one's to edit its theme; right-click any for
 * its menu (Change Icon, Edit Theme, Delete).
 */
const ProfileButton = (h: H, profile: Profile, active: boolean, editing: boolean) =>
	h.button
		.class("space", active && "active", active && editing && "editing")
		.attrs({
			title: active ? `${profile.name}: Edit Theme` : profile.name,
			"aria-label": profile.name,
			"aria-current": active ? "true" : "false",
		})
		// The active profile's icon opens its theme, as clicking the space does in Arc.
		.on("click", active ? AppMessage.ClickedSpace() : AppMessage.ClickedProfile({ id: profile.id }))
		.on("contextmenu", ({ x, y }) => AppMessage.RightClickedProfile({ id: profile.id, x, y }), {
			preventDefault: true,
		})
		.children(ProfileIconView(h, profile.icon))

const MediaButton = (h: H, glyph: Parameters<typeof Icon>[1], label: string, message: AppMessage) =>
	h.button
		.class("media-button")
		.attrs({ "aria-label": label, title: label })
		.on("click", message)
		.children(Icon(h, glyph))

/**
 * The media player at the sidebar's foot, as Arc's: what a tab off screen is playing, with its artwork,
 * title and site, and its controls. Clicking the artwork or the title goes to the tab.
 */
const MediaPlayer = (h: H, media: NowPlaying) => {
	const id = media.tabId
	const byline = media.artist === "" ? media.site : `${media.artist} · ${media.site}`
	return h.div
		.class("media-player", media.playing && "playing")
		.attrs({ role: "group", "aria-label": "Now Playing" })
		.children(
			h.button
				.class("media-open")
				.attr("title", `Go to ${media.title}`)
				.on("click", AppMessage.ClickedMediaPlayer({ id }))
				.children(
					h.span
						.class("media-artwork")
						.style({
							backgroundImage:
								media.artwork === null ? "none" : `url(${JSON.stringify(media.artwork)})`,
						})
						.children(media.artwork === null && Icon(h, "sound")),
					h.span
						.class("media-text")
						.children(
							h.span.class("media-title").children(media.title),
							h.span.class("media-byline").children(byline),
						),
				),
			h.div
				.class("media-controls")
				.children(
					MediaButton(
						h,
						"previous",
						"Previous Track",
						AppMessage.ClickedMediaPrevious({ id }),
					).disabled(!media.canPrevious),
					media.playing
						? MediaButton(h, "pause", "Pause", AppMessage.ClickedMediaPause({ id }))
						: MediaButton(h, "play", "Play", AppMessage.ClickedMediaPlay({ id })),
					MediaButton(h, "next", "Next Track", AppMessage.ClickedMediaNext({ id })).disabled(
						!media.canNext,
					),
					MediaButton(
						h,
						media.muted ? "muted" : "sound",
						media.muted ? "Unmute" : "Mute",
						AppMessage.ClickedMediaSound({ id }),
					),
				),
		)
}

/** The downloads' bucket at the sidebar's foot, where the downloads peek out from. */
const BucketButton = Html.ref("App.bucket", "button")

/** The bucket: an inbox, with a ring round it filling up while something downloads. */
const Bucket = (h: H, browser: BrowserState | null) => {
	const active = browser?.downloads.filter(isActive) ?? []
	const total = active.reduce((sum, each) => sum + each.totalBytes, 0)
	const received = active.reduce((sum, each) => sum + each.receivedBytes, 0)
	const known = total > 0 && active.every((each) => downloadProgress(each) !== null)
	const open = browser?.overlay?._tag === "Downloads"
	return h.button
		.ref(BucketButton)
		.class("bucket", active.length > 0 && "busy", !known && "indeterminate", open && "open")
		.attrs({ "aria-label": "Downloads", title: "Downloads" })
		.style({ "--progress": `${(known ? received / total : 0.25) * 360}deg` })
		.on("mouseenter", AppMessage.EnteredBucket())
		.on("mouseleave", AppMessage.LeftBucket())
		.on("click", AppMessage.ClickedBucket())
		.children(Icon(h, "downloads"))
}

const Sidebar = (h: H, model: AppModel) => {
	const browser = model.browser
	const tab = activeTab(browser)
	const profiles = browser?.profiles ?? []
	const activeIndex = Math.max(
		0,
		profiles.findIndex((each) => each.id === browser?.activeProfileId),
	)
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
				h.div
					.class("profile-viewport", dragging && "dragging")
					.onMount(SwipeProfiles({ ids: profiles.map(({ id }) => id), index: activeIndex }))
					.children(
						h.div
							.class("profile-track")
							.onMount(
								TrackOffScreenTabs({
									arrangement: browser === null ? "" : arrangementOf(browser),
									profile: browser?.activeProfileId ?? DEFAULT_PROFILE_ID,
								}),
							)
							.children(
								profiles.map((each, index) =>
									ProfilePane(h, model, each, index === activeIndex),
								),
							),
					),
				AgentBar(h, model),
				browser?.nowPlaying != null && MediaPlayer(h, browser.nowPlaying),
				h.footer.class("bottom-bar").children(
					h.div.class("bottom-start").children(Bucket(h, browser)),
					h.nav
						.class("spaces")
						.attr("aria-label", "Profiles")
						.children(
							profiles.map((each, index) =>
								ProfileButton(
									h,
									each,
									index === activeIndex,
									browser?.overlay?._tag === "ThemeEditor",
								),
							),
						),
					NewButton(h, browser?.overlay?._tag === "NewMenu"),
				),
			)
	)
}

/**
 * How long the pointer rests on the bucket before the downloads peek out, so passing over it on the way to
 * somewhere else shows nothing.
 */
class WaitForHoverIntent extends Command.Service<WaitForHoverIntent>()("bucket/WaitForHoverIntent", {
	args: {},
	success: AppMessage,
	mode: "switch",
}) {
	static readonly layer = this.toLayer(
		Effect.succeed(() => Effect.sleep("140 millis").pipe(Effect.as(AppMessage.CompletedHoverIntent()))),
	)
}

/** Where the bucket is, for the downloads' card and its stand-in in the overlay's view. */
const measureBucket = (expanded: boolean) =>
	HtmlCommand.measure(BucketButton, (rect) =>
		AppMessage.CompletedMeasureBucket({
			anchor: Option.match(rect, {
				onNone: () => null,
				onSome: ({ x, y, width, height }) => ({ x, y, width, height }),
			}),
			expanded,
		}),
	)

/** A profile's theme as the window shows it in the system's current appearance. */
const profileBackdrop = (browser: BrowserState, profile: Profile) =>
	backdropOf(
		browser.themes.find((theme) => theme.id === profile.themeId) ?? DEFAULT_THEME,
		browser.appearance,
	)

const BackdropLayer = (h: H, backdrop: Backdrop) => {
	const style = themeStyle(backdrop)
	return h.div
		.class("backdrop-layer")
		.children(
			h.div
				.class("backdrop")
				.style({ "--backdrop": style["--backdrop"] ?? "", "--grain": style["--grain"] ?? "0" }),
		)
}

/**
 * The window's colour: a layer for each profile's theme, stacked, of which `SwipeProfiles` shows the
 * active profile's, and fades the next one's in over it as a swipe brings it in.
 */
const Backdrops = (h: H, browser: BrowserState | null) =>
	h.div
		.class("backdrops")
		.attr("aria-hidden", "true")
		.children(
			browser === null
				? BackdropLayer(h, shownTheme(browser).backdrop)
				: browser.profiles.map((profile) => BackdropLayer(h, profileBackdrop(browser, profile))),
		)

/**
 * Shows while an agent is connected or still has tabs it acts on, with Stop: that disconnects every
 * agent and lets go of their tabs, and agent control stays on for the next one.
 */
const AgentBar = (h: H, model: AppModel) => {
	const agent = model.browser?.agent
	if (agent === undefined || (agent.clients === 0 && agent.driving.length === 0)) return null
	const tabs = agent.driving.length === 1 ? "1 tab" : `${agent.driving.length} tabs`
	return h.div
		.class("agent-bar")
		.attr("role", "status")
		.children(
			Icon(h, "agent"),
			h.span
				.class("agent-label")
				.children(agent.clients > 0 ? `Agent connected · ${tabs}` : `Agent used ${tabs}`),
			h.button.class("agent-stop").on("click", AppMessage.ClickedStopAgents()).children("Stop"),
		)
}

const runAction = (id: ActionId) => send(ShellCommand.cases.RunAction.make({ id }))

const controlMedia = (id: TabId, action: MediaAction) =>
	send(ShellCommand.cases.ControlMedia.make({ id, action }))

const AppNoDeps = AppDef.make({
	init: () => ({
		browser: null,
		dragging: null,
		dropSlot: null,
		resizeFrom: null,
		copiedLink: false,
		hoveringBucket: false,
		offScreen: [],
	}),
	update: {
		// A new profile on screen slides in with its pane instead.
		ChangedBrowserState: ($, { state }) =>
			$.model.browser !== null &&
			$.model.browser.activeProfileId === state.activeProfileId &&
			arrangementOf($.model.browser) !== arrangementOf(state)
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
		ClickedTabSound: ($, { id }) => $.run(send(ShellCommand.cases.ToggleTabMuted.make({ id }))),
		ClickedMediaPlayer: ($, { id }) => $.run(send(ShellCommand.cases.SelectTab.make({ id }))),
		ClickedMediaPlay: ($, { id }) => $.run(controlMedia(id, "Play")),
		ClickedMediaPause: ($, { id }) => $.run(controlMedia(id, "Pause")),
		ClickedMediaPrevious: ($, { id }) => $.run(controlMedia(id, "PreviousTrack")),
		ClickedMediaNext: ($, { id }) => $.run(controlMedia(id, "NextTrack")),
		ClickedMediaSound: ($, { id }) => $.run(send(ShellCommand.cases.ToggleTabMuted.make({ id }))),
		MiddleClickedTab: ($, { id }) => $.run(send(ShellCommand.cases.CloseTab.make({ id }))),
		RightClickedTab: ($, { id }) => $.run(send(ShellCommand.cases.ShowTabMenu.make({ id }))),
		ClickedNewTab: ($) => $.run(send(ShellCommand.cases.OpenPalette.make({ mode: "NewTab" }))),
		// The menu stands over the plus, so the shell is told where the plus is.
		ClickedNew: ($) =>
			$.run(
				HtmlCommand.measure(NewMenuButton, (rect) =>
					AppMessage.CompletedMeasureNew({
						anchor: Option.match(rect, {
							onNone: () => null,
							onSome: ({ x, y, width, height }) => ({ x, y, width, height }),
						}),
					}),
				),
			),
		CompletedMeasureNew: ($, { anchor }) =>
			anchor === null ? $.model : $.run(send(ShellCommand.cases.ShowNewMenu.make({ anchor }))),
		ClickedProfile: ($, { id }) => $.run(send(ShellCommand.cases.SelectProfile.make({ id }))),
		ClickedProfileName: ($, { id, x, y }) =>
			$.run(send(ShellCommand.cases.EditProfile.make({ id, x: Math.round(x), y: Math.round(y) }))),
		RightClickedProfile: ($, { id, x, y }) =>
			$.run(send(ShellCommand.cases.ShowProfileMenu.make({ id, x: Math.round(x), y: Math.round(y) }))),
		SwipedToProfile: ($, { id }) => $.run(send(ShellCommand.cases.SelectProfile.make({ id }))),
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
		ClickedStopAgents: ($) => $.run(send(ShellCommand.cases.StopAgents.make({}))),
		ClickedLiveFolderHeader: ($, { id }) =>
			$.run(send(ShellCommand.cases.ToggleLiveFolderCollapsed.make({ id }))),
		ClickedLiveFolderItem: ($, { id, url }) =>
			$.run(send(ShellCommand.cases.OpenLiveFolderItem.make({ id, url }))),
		ClickedLiveFolderKey: ($, { id }) => $.run(send(ShellCommand.cases.ConnectLiveFolder.make({ id }))),
		RightClickedLiveFolder: ($, { id }) =>
			$.run(send(ShellCommand.cases.ShowLiveFolderMenu.make({ id }))),
		ClickedGroupHeader: ($, { id }) => $.run(send(ShellCommand.cases.ToggleGroupCollapsed.make({ id }))),
		ClickedCloseGroup: ($, { id }) => $.run(send(ShellCommand.cases.CloseGroup.make({ id }))),
		StartedDraggingTab: ($, { id }) => $.evolve({ dragging: id }),
		EndedDraggingTab: ($) => $.evolve({ dragging: null, dropSlot: null }),
		DraggedTabOver: ($, { slot }) =>
			$.model.dropSlot?.zone === slot.zone && $.model.dropSlot.index === slot.index
				? $.model
				: $.evolve({ dropSlot: slot }),
		DroppedTab: droppedTab,
		ClickedSpace: ($) => $.run(runAction("EditTheme")),
		EnteredBucket: ($) => $.evolve({ hoveringBucket: true }).run(WaitForHoverIntent.make({})),
		LeftBucket: ($) => $.evolve({ hoveringBucket: false }),
		CompletedHoverIntent: ($) =>
			$.model.hoveringBucket && $.model.browser?.overlay === null
				? $.run(measureBucket(false))
				: $.model,
		ClickedBucket: ($) => $.evolve({ hoveringBucket: false }).run(measureBucket(true)),
		CompletedMeasureBucket: ($, { anchor, expanded }) =>
			$.run(send(ShellCommand.cases.OpenDownloads.make({ anchor, expanded }))),
		ScrolledTabs: ($, { offScreen }) => $.evolve({ offScreen }),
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
				Backdrops(h, model.browser),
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
		Layer.mergeAll(WaitAfterCopy.layer, WaitForHoverIntent.layer, SendShellCommand.layer).pipe(
			Layer.provideMerge(ShellBridge.layer),
		),
	),
)
