/**
 * The browser's own UI: a Dia-style top bar over an Arc-style sidebar. The top bar runs across the window:
 * the window controls with the sidebar toggle and navigation, the address, and at its right end the pinned
 * extensions and the site controls' button (`SiteControls.ts` draws their popover). The sidebar, from the
 * top: the Favorites grid, the Pinned tabs, a divider that clears Today, a
 * New Tab row, the Today tabs, the media player while a tab off screen plays, and the bottom bar with the
 * profiles. Each profile's tabs are a pane of
 * their own, side by side, and a two-finger swipe slides between them as Arc's spaces do
 * (`SwipeProfiles`). The address and New Tab open the command palette (`Palette.ts`) rather than taking
 * text here. The active tab is not drawn here: the shell lays its view over the space right of the sidebar.
 * A split's panes are the shell's too; drawn here are only what shows between them, the dividers that
 * resize them and the ring round the focused one (`SplitPanes`), and its one row in the sidebar.
 */
import {
	type ActionId,
	APP_MENUS,
	AppMenu,
	type Backdrop,
	backdropOf,
	DEFAULT_THEME,
	BrowserState,
	clampSidebarWidth,
	downloadProgress,
	FOLDER_NAME_MAX,
	FolderId,
	hexOfHsl,
	isActive,
	DEFAULT_PROFILE_ID,
	dragDivider,
	evenSizes,
	MIN_PANE_WIDTH,
	paletteModeOf,
	type Split,
	SPLIT_GAP,
	SplitId,
	splitOf,
	clearedToday,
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
	type PinnedFolder,
	type Tab,
	type TabGroup,
	type PageProblem,
	TAB_NAME_MAX,
	TabId,
	TabZone,
	type UpdateState,
	updateShown,
	WindowButton,
} from "@bark/protocol"
import { Command, Component, Mount, Subscription, UiSchema } from "@effect/ui"
import { Html, HtmlCommand } from "@effect/ui/html"
import { Effect, Layer, Match, Option, Queue, Schema, Stream } from "effect"
import { AgentOrb, type OrbLook } from "./AgentOrb.ts"
import { Favicon, type Glyph, Icon, Mark, ProfileMark } from "./Icon.ts"
import { isMac, shortcutKeys } from "./keys.ts"
import { Spark } from "./Spark.ts"
import { problemText } from "./page-problem.ts"
import { makeRowCache } from "./row-cache.ts"
import {
	Dragged,
	DropSlot,
	pinnedIndex,
	type PinnedRow,
	pinnedTree,
	sameSlot,
	activeWithin,
	slotOnFolder,
	slotOnPinnedTab,
} from "./pinned.ts"
import { send, SendShellCommand } from "./SendShellCommand.ts"
import { ShellBridge } from "./ShellBridge.ts"
import { SELECTING_MS, selectsAhead, stillSelecting, withActive } from "./selection.ts"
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
import { addressPath, barStyle } from "./top-bar.ts"
import { TAB_DRAG } from "./SplitDrop.ts"
import { accentOf, iconTone, shownTheme, shownWindowOpacity, themeStyle, tintStyle } from "./theme.ts"

/** The drag type a Pinned folder carries while it is dragged. */
const FOLDER_DRAG = "application/x-bark-folder"

const AppMessage = UiSchema.TaggedEnum({
	ChangedBrowserState: { state: BrowserState },
	ClickedAddress: {},
	ClickedCopyLink: {},
	CompletedWaitAfterCopy: {},
	ClickedSiteControls: {},
	CompletedMeasureSiteControls: { anchor: Schema.NullOr(Rect) },
	ClickedTab: { id: TabId },
	ExpiredSelecting: {},
	ClickedCloseTab: { id: TabId },
	ClickedRemoveTab: { id: TabId },
	ClickedTabSound: { id: TabId },
	ClickedMediaPlayer: { id: TabId },
	ClickedMediaPlay: { id: TabId },
	ClickedMediaPause: { id: TabId },
	ClickedMediaPrevious: { id: TabId },
	ClickedMediaNext: { id: TabId },
	ClickedMediaSound: { id: TabId },
	ClickedMediaClose: { id: TabId },
	MiddleClickedTab: { id: TabId },
	RightClickedTab: { id: TabId, x: Schema.Finite, y: Schema.Finite },
	ClickedNewTab: {},
	ClickedReopenClosedTab: {},
	ClickedNew: {},
	CompletedMeasureNew: { anchor: Schema.NullOr(Rect) },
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
	ClickedWindowButton: { button: WindowButton },
	/** One of the unified top bar's menus, or its menu button (`null`) while the window is too narrow. */
	ClickedAppMenu: { menu: Schema.NullOr(AppMenu) },
	CompletedMeasureAppMenu: { menu: Schema.NullOr(AppMenu), anchor: Schema.NullOr(Rect) },
	ClickedStopAgents: {},
	ClickedRestartToUpdate: {},
	ClickedGroupHeader: { id: GroupId },
	ClickedCloseGroup: { id: GroupId },
	ClickedLiveFolderHeader: { id: LiveFolderId },
	ClickedLiveFolderItem: { id: LiveFolderId, url: Schema.String },
	ClickedLiveFolderKey: { id: LiveFolderId },
	RightClickedLiveFolder: { id: LiveFolderId, x: Schema.Finite, y: Schema.Finite },
	StartedDraggingTab: { id: TabId },
	StartedDraggingFolder: { id: FolderId },
	EndedDragging: {},
	DraggedOver: { slot: DropSlot },
	Dropped: { item: Dragged, slot: DropSlot },
	ClickedFolderHeader: { id: FolderId },
	RightClickedFolder: { id: FolderId, x: Schema.Finite, y: Schema.Finite },
	DoubleClickedFolderName: { id: FolderId },
	TypedFolderName: { value: Schema.String },
	PressedEnterInFolderName: {},
	PressedEscapeInFolderName: {},
	BlurredFolderName: {},
	DoubleClickedTab: { id: TabId },
	TypedTabName: { value: Schema.String },
	PressedEnterInTabName: {},
	PressedEscapeInTabName: {},
	BlurredTabName: {},
	ClickedSpace: {},
	EnteredBucket: {},
	LeftBucket: {},
	CompletedHoverIntent: {},
	ClickedBucket: {},
	ClickedFeedback: {},
	CompletedMeasureBucket: { anchor: Schema.NullOr(Rect), expanded: Schema.Boolean },
	ScrolledTabs: { offScreen: Schema.Array(Schema.String) },
	PressedSplitDivider: { id: SplitId, index: Schema.Int },
	DraggedSplitDivider: { dx: Schema.Finite, room: Schema.Finite },
	ReleasedSplitDivider: {},
	DoubleClickedSplitDivider: { id: SplitId },
	ClickedReloadTab: { id: TabId },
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

/**
 * Follows a drag of a split's divider, as `TrackSidebarEdge` does the sidebar's edge, with the room the
 * panes share (the split's width less its gaps), which the move is a share of.
 */
const TrackSplitDivider = Mount.makeStream(
	"TrackSplitDivider",
	{ args: { id: SplitId, index: Schema.Int } },
	(node: HTMLDivElement, initial, changes) =>
		Stream.callback<AppMessage>((queue) =>
			Effect.gen(function* () {
				let current = initial
				let startX: number | null = null
				const room = () => {
					const panes = node.parentElement
					if (panes === null) return 1
					const gaps = panes.querySelectorAll(".split-divider").length
					return Math.max(1, panes.clientWidth - gaps * SPLIT_GAP)
				}
				const down = (event: PointerEvent) => {
					if (event.button !== 0) return
					node.setPointerCapture(event.pointerId)
					startX = event.clientX
					Queue.offerUnsafe(queue, AppMessage.PressedSplitDivider(current))
				}
				const move = (event: PointerEvent) => {
					if (startX === null) return
					Queue.offerUnsafe(
						queue,
						AppMessage.DraggedSplitDivider({ dx: event.clientX - startX, room: room() }),
					)
				}
				const up = () => {
					if (startX === null) return
					startX = null
					Queue.offerUnsafe(queue, AppMessage.ReleasedSplitDivider())
				}
				yield* Effect.acquireRelease(
					Effect.sync(() => {
						node.addEventListener("pointerdown", down)
						node.addEventListener("pointermove", move)
						node.addEventListener("pointerup", up)
						node.addEventListener("lostpointercapture", up)
					}),
					() =>
						Effect.sync(() => {
							node.removeEventListener("pointerdown", down)
							node.removeEventListener("pointermove", move)
							node.removeEventListener("pointerup", up)
							node.removeEventListener("lostpointercapture", up)
						}),
				)
				yield* Stream.runForEach(changes, (next) =>
					Effect.sync(() => {
						current = next
					}),
				).pipe(Effect.forkScoped)
			}),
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

/** The first of `count` indices where `past` holds, given that once it holds it holds for every later one. */
const firstIndex = (count: number, past: (index: number) => boolean) => {
	let low = 0
	let high = count
	while (low < high) {
		const middle = (low + high) >>> 1
		if (past(middle)) high = middle
		else low = middle + 1
	}
	return low
}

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
					const rows = [...list.querySelectorAll<HTMLElement>("[data-tab]")]
					// The rows go down the list in order, so the ones in view are a run of them, found by halving
					// rather than measuring a thousand rows; those before and after it are out of view.
					const above = firstIndex(rows.length, (index) => {
						const box = rows[index]?.getBoundingClientRect()
						return box !== undefined && box.top - origin + box.height >= covered.top
					})
					const below = firstIndex(rows.length, (index) => {
						const box = rows[index]?.getBoundingClientRect()
						return box !== undefined && box.top - origin > covered.bottom
					})
					const offScreen = [
						...rows.slice(0, above),
						...rows.slice(Math.max(above, below)),
					].flatMap((row) => (row.dataset.tab === undefined ? [] : [row.dataset.tab]))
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

/**
 * Sends the shell what a click in the sidebar selects, a tab or a profile, in the click's own task. The
 * buttons name it in `data-select-tab` or `data-select-profile`, and send nothing else for it (`ClickedTab`
 * only draws the tab selected ahead of the shell). A Command would start in a later task, which Chromium runs
 * only after the frame it draws for the click, so the page would come a frame later.
 */
const SelectAtOnce = Mount.makeStream("SelectAtOnce", { args: {} }, (node: HTMLElement) =>
	Stream.callback<AppMessage, never, ShellBridge>(() =>
		Effect.gen(function* () {
			const bridge = yield* ShellBridge
			const clicked = (event: MouseEvent) => {
				if (event.button !== 0 || !(event.target instanceof Element)) return
				const button = event.target.closest<HTMLElement>("[data-select-tab], [data-select-profile]")
				const { selectTab, selectProfile } = button?.dataset ?? {}
				if (selectTab !== undefined)
					bridge.sendNow(ShellCommand.cases.SelectTab.make({ id: TabId.make(selectTab) }))
				else if (selectProfile !== undefined)
					bridge.sendNow(
						ShellCommand.cases.SelectProfile.make({ id: ProfileId.make(selectProfile) }),
					)
			}
			yield* Effect.acquireRelease(
				Effect.sync(() => node.addEventListener("click", clicked, { capture: true })),
				() => Effect.sync(() => node.removeEventListener("click", clicked, { capture: true })),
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

/** How long a tab clicked ahead of the shell is drawn selected without the shell saying so. */
class ExpireSelecting extends Command.Service<ExpireSelecting>()("tabs/ExpireSelecting", {
	args: {},
	success: AppMessage,
	// Each click starts the wait again: it is the last one the shell has to answer.
	mode: "switch",
}) {
	static readonly layer = this.toLayer(
		Effect.succeed(() =>
			Effect.sleep(`${SELECTING_MS} millis`).pipe(Effect.as(AppMessage.ExpiredSelecting())),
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
/** The unified top bar's menus, each opened under its own button, and the one button for all of them. */
const AppMenuButtons = Object.fromEntries(
	APP_MENUS.map((menu) => [menu, Html.ref(`App.appMenu.${menu}`, "button")]),
) as Record<AppMenu, ReturnType<typeof Html.ref<"button">>>
const AllMenusButton = Html.ref("App.appMenu", "button")

/** The Pinned folder's name being typed, which the sidebar edits in place of the name. */
const FolderNameInput = Html.ref("App.folderName", "input")

/** The Favorite or Pinned tab's name being typed (Rename Tab…), in place of its title. */
const TabNameInput = Html.ref("App.tabName", "input")

const AppModel = Schema.Struct({
	browser: Schema.NullOr(BrowserState),
	/** The tab or folder being dragged around the sidebar, which shows the empty zones it could land in. */
	dragging: Schema.NullOr(Dragged),
	/** Where the dragged tab would land, drawn as a line between tabs. */
	dropSlot: Schema.NullOr(DropSlot),
	/** The sidebar's width when its edge was pressed, while the edge is dragged. */
	resizeFrom: Schema.NullOr(Schema.Int),
	/** The split whose divider right of pane `index` is being dragged, and its shares when it was pressed. */
	splitResize: Schema.NullOr(
		Schema.Struct({ id: SplitId, index: Schema.Int, from: Schema.Array(Schema.Finite) }),
	),
	/** Whether the address bar's copy button shows that it just copied. */
	copiedLink: Schema.Boolean,
	/** How many times Reload was clicked: each click draws its arrow anew, so it turns once more. */
	reloads: Schema.Int,
	/** Whether the pointer is on the bucket, which peeks at the downloads once it has rested there. */
	hoveringBucket: Schema.Boolean,
	/**
	 * The active pane's listed tabs well out of view, which don't glide when the arrangement changes
	 * (`TrackOffScreenTabs`). Favorites and tabs not measured yet do.
	 */
	offScreen: Schema.Array(Schema.String),
	/**
	 * The tab just clicked, drawn selected at once rather than a round trip to the shell later, until the
	 * shell's state selects it too (or it is gone).
	 */
	selecting: Schema.NullOr(Schema.Struct({ id: TabId, from: Schema.NullOr(TabId) })),
	/** The folder whose name is being edited here: `BrowserState.renamingFolder` until it is done. */
	renaming: Schema.NullOr(FolderId),
	/** The name typed so far, or `null` while it is the folder's own. */
	folderName: Schema.NullOr(Schema.String),
	/**
	 * The folder whose new name was just sent: until the shell stops naming it in `renamingFolder`, it is
	 * not edited again.
	 */
	renamed: Schema.NullOr(FolderId),
	/** The tab whose name is being edited here: `BrowserState.renamingTab` until it is done. */
	renamingTab: Schema.NullOr(TabId),
	/** The tab's name typed so far, or `null` while it is the tab's own. */
	tabName: Schema.NullOr(Schema.String),
	/** The tab whose new name was just sent: not edited again until the shell stops naming it. */
	renamedTab: Schema.NullOr(TabId),
})
type AppModel = typeof AppModel.Type

const AppDef = Html.component({ name: "App", model: AppModel, message: AppMessage })

type H = Component.Helper<typeof AppDef>

/**
 * Which tabs there are, in what order and where: a change to it (pinning, a drop, a close) animates; a new
 * title or a page loading doesn't, so those commit at once.
 */
const arrangementOf = (browser: BrowserState) =>
	[
		...browser.tabs.map((tab) => `${tab.zone}:${tab.folder ?? ""}:${tab.id}`),
		// A folder collapsing or expanding is not a change of arrangement: its rows fold away in place
		// (`.pinned-folder-body`), with the rows below following them down or up, rather than gliding.
		...browser.folders.map((folder) => `${folder.id}:${folder.parent ?? ""}:${folder.at}`),
	].join(" ")

const inZone = (browser: BrowserState | null, zone: TabZone) =>
	browser === null ? [] : browser.tabs.filter((tab) => tab.zone === zone)

/** The Pinned tree of the profile on screen. */
const activePinned = (browser: BrowserState | null): ReadonlyArray<PinnedRow> =>
	browser === null
		? []
		: pinnedTree(
				inZone(browser, "Pinned"),
				browser.folders.filter((folder) => folder.profile === browser.activeProfileId),
			)

/**
 * A dropped tab lands before the tab at `slot.index` in its zone or folder. The shell counts that index
 * among the other children there, so one moved down its own zone or folder lands one earlier. In Pinned
 * a tab dropped on a tab makes a folder of the two, and one dropped on a folder's header goes in first.
 */
const dropped = AppDef.update("Dropped", ($, { item, slot }) => {
	const cleared = $.evolve({ dragging: null, dropSlot: null })
	const moveTo = (folder: FolderId | null, index: number) =>
		item._tag === "Tab"
			? send(ShellCommand.cases.MovePinnedTab.make({ id: item.id, folder, index }))
			: send(ShellCommand.cases.MoveFolder.make({ id: item.id, parent: folder, index }))
	return Match.valueTags(slot, {
		Zone: ({ zone, index }) => {
			if (item._tag === "Folder") return cleared
			const tabs = inZone($.model.browser, zone)
			// A tab in a split takes the split along, except into Favorites, where it goes alone. The shell
			// counts the index among the zone's tabs that are not moving.
			const split = zone === "Favorite" ? undefined : splitOf($.model.browser?.splits ?? [], item.id)
			const moving: ReadonlyArray<TabId> = split?.tabs ?? [item.id]
			const from = tabs.findIndex((tab) => moving.includes(tab.id))
			const at = tabs.slice(0, index).filter((tab) => !moving.includes(tab.id)).length
			if (from === at && from !== -1) return cleared
			return cleared.run(send(ShellCommand.cases.MoveTab.make({ id: item.id, zone, index: at })))
		},
		Pinned: ({ folder, index }) => {
			// A split's tab moves the split, as one.
			const moving =
				item._tag === "Tab"
					? (splitOf($.model.browser?.splits ?? [], item.id)?.tabs ?? [item.id])
					: [item.id]
			const at = pinnedIndex(activePinned($.model.browser), folder, index, moving)
			return at === null ? cleared : cleared.run(moveTo(folder, at))
		},
		Onto: ({ tab }) =>
			item._tag === "Tab" && item.id !== tab
				? cleared.run(send(ShellCommand.cases.CreateFolder.make({ at: tab, add: item.id })))
				: cleared,
		Into: ({ folder }) => (item.id === folder ? cleared : cleared.run(moveTo(folder, 0))),
	})
})

/** What a drop of the sidebar's own drag on `slot` says: the tab or folder it carries, landing there. */
const droppedOn = (data: Readonly<Record<string, string>>, slot: DropSlot) => {
	const tab = data[TAB_DRAG]
	const folder = data[FOLDER_DRAG]
	if (tab !== undefined)
		return AppMessage.Dropped({ item: Dragged.cases.Tab.make({ id: TabId.make(tab) }), slot })
	if (folder !== undefined)
		return AppMessage.Dropped({ item: Dragged.cases.Folder.make({ id: FolderId.make(folder) }), slot })
	return undefined
}

/** The folder name to send when its editing ends: what was typed, or its name as it was. */
const endRename = (model: AppModel) => {
	const id = model.renaming
	if (id === null) return null
	const folder = model.browser?.folders.find((each) => each.id === id)
	return send(ShellCommand.cases.RenameFolder.make({ id, name: model.folderName ?? folder?.name ?? "" }))
}

/** The tab name to send when its editing ends: what was typed, or the name it showed. */
const endTabRename = (model: AppModel) => {
	const id = model.renamingTab
	if (id === null) return null
	const tab = model.browser?.tabs.find((each) => each.id === id)
	const name = model.tabName ?? (tab === undefined ? "" : titleOf(tab))
	return send(ShellCommand.cases.RenameTab.make({ id, name }))
}

/**
 * The field a Favorite's or Pinned tab's name is typed into while it is renamed: Enter keeps what was
 * typed, Escape the name it had, and an empty name gives it back its page's title.
 */
const TabNameField = (h: H, tab: Tab, typed: string | null) =>
	h.input
		.ref(TabNameInput)
		.class("tab-name-input")
		.attrs({
			type: "text",
			"aria-label": "Tab Name",
			placeholder: tab.title === "" ? "Tab Name" : tab.title,
			spellcheck: "false",
			autocomplete: "off",
			maxlength: String(TAB_NAME_MAX),
		})
		.value(typed ?? titleOf(tab))
		.on("input", ({ value }) => AppMessage.TypedTabName({ value }))
		.on("keydown", ({ key, composing }) =>
			composing
				? undefined
				: key === "Enter"
					? AppMessage.PressedEnterInTabName()
					: key === "Escape"
						? AppMessage.PressedEscapeInTabName()
						: undefined,
		)
		.on("blur", AppMessage.BlurredTabName())

/**
 * The drag source and drop target every tab is: `slotAt` says where a drop on it lands, from where the
 * pointer is in its box. A Pinned tab also takes folders. Named, it glides from its old place to its new
 * one when the arrangement changes. `style` is the row's own inline style: a builder's `.style` replaces
 * the one before it, so the row's goes in here with the transition's name rather than ahead of it.
 */
const DraggableTab = <B extends ReturnType<H["li"]["class"]>>(
	builder: B,
	tab: Tab,
	slotAt: (box: Box) => DropSlot,
	named: boolean,
	style: Readonly<Record<string, string>> = {},
) =>
	TabDragSource(builder, tab)
		.dropTarget({
			accepts: tab.zone === "Pinned" ? [TAB_DRAG, FOLDER_DRAG] : [TAB_DRAG],
			dropEffect: "move",
		})
		.on("dragover", (box) => AppMessage.DraggedOver({ slot: slotAt(box) }))
		.on("drop", (box) => droppedOn(box.data, slotAt(box)))
		.attr("data-tab", tab.id)
		.style({ ...style, viewTransitionName: named ? `tab-${tab.id}` : "none" })

/**
 * What a tab is to the pointer: dragged around the sidebar (or onto the page's edges, into Split View),
 * closed with the middle button, and its menu on a right click.
 */
const TabDragSource = <B extends ReturnType<H["li"]["class"]>>(builder: B, tab: Tab) =>
	builder
		.draggable({ [TAB_DRAG]: tab.id }, { effectAllowed: "move" })
		.on("dragstart", AppMessage.StartedDraggingTab({ id: tab.id }))
		.on("dragend", AppMessage.EndedDragging())
		.on("mouseup", ({ button }) =>
			button === 1 ? AppMessage.MiddleClickedTab({ id: tab.id }) : undefined,
		)
		.on("contextmenu", ({ x, y }) => AppMessage.RightClickedTab({ id: tab.id, x, y }), {
			preventDefault: true,
		})

interface Box {
	readonly x: number
	readonly y: number
	readonly width: number
	readonly height: number
}

/** Where a drop on a row of `span` tabs from `index` lands: before them, or after them. */
const slotIndex = (box: Box, index: number, axis: "x" | "y", span = 1) =>
	(axis === "x" ? box.x < box.width / 2 : box.y < box.height / 2) ? index : index + span

/** How far down its box the pointer is, from 0 at the top to 1 at the bottom. */
const fractionOf = (box: Box) => (box.height <= 0 ? 0.5 : box.y / box.height)

/**
 * A zone's own box takes drops past its last tab or row, and into it when it is empty. Pinned's takes
 * folders too.
 */
const DropZone = <B extends ReturnType<H["div"]["class"]>>(builder: B, slot: DropSlot) =>
	builder
		.dropTarget({
			accepts: slot._tag === "Zone" ? [TAB_DRAG] : [TAB_DRAG, FOLDER_DRAG],
			dropEffect: "move",
		})
		.on("dragover", () => AppMessage.DraggedOver({ slot }))
		.on("drop", ({ data }) => droppedOn(data, slot))

const dropClass = (
	slot: DropSlot | null,
	zone: "Favorite" | "Today",
	index: number,
	last: boolean,
	span = 1,
) =>
	slot?._tag !== "Zone" || slot.zone !== zone
		? false
		: slot.index === index
			? "drop-before"
			: last && slot.index === index + span && "drop-after"

/** The line before or after a Pinned row, or the ring on a tab a drop would fold into a folder with. */
const pinnedDropClass = (
	slot: DropSlot | null,
	folder: FolderId | null,
	index: number,
	last: boolean,
	id: string,
	span = 1,
): string | false =>
	slot === null
		? false
		: Match.valueTags(slot, {
				Pinned: (at): string | false =>
					at.folder !== folder
						? false
						: at.index === index
							? "drop-before"
							: last && at.index === index + span
								? "drop-after"
								: false,
				Onto: ({ tab }): string | false => (tab === id ? "drop-onto" : false),
				Into: (): false => false,
				Zone: (): false => false,
			})

/**
 * What a profile's pane draws its tabs with: its own active tab, and in the active pane the drop line
 * and which tabs glide when the arrangement changes.
 */
interface Pane {
	readonly activeTabId: TabId | null
	readonly dropSlot: DropSlot | null
	/** What is being dragged in the active pane. */
	readonly dragging: Dragged | null
	/** The folder whose name is being edited, in the active pane, and the name typed so far. */
	readonly renaming: FolderId | null
	readonly folderName: string | null
	/** The tab whose name is being edited, in the active pane, and the name typed so far. */
	readonly renamingTab: TabId | null
	readonly tabName: string | null
	/** The tabs agents are acting on, which are marked. */
	readonly driving: ReadonlyArray<TabId>
	/** How the mark on those tabs is coloured. */
	readonly orb: OrbLook
	/** Whether the tab or folder of this id glides when the arrangement changes. */
	readonly named: (id: string) => boolean
	/** Every split, each drawn as one row where its first tab is. */
	readonly splits: ReadonlyArray<Split>
}

/**
 * What a row draws from beyond its tab, in the order its cache compares them: whether it is the active
 * tab, marked as driven, named for the glide, and the drop line on it. Not `h`, which is new every
 * render: a row is elements alone, whose builders do not keep it, so one drawn with an earlier `h` is
 * still good.
 */
const rowDeps = (tab: Tab, pane: Pane, drop: string | false) => [
	tab.id === pane.activeTabId,
	tab.id === pane.renamingTab && `edit:${pane.tabName ?? ""}`,
	drivenOf(pane, tab) && `${pane.orb.color}|${pane.orb.light}`,
	pane.named(tab.id),
	drop,
]

const keptFavorites = makeRowCache<Row>()
const keptToday = makeRowCache<Row>()
const keptPinned = makeRowCache<Row>()

const FavoriteTile = (h: H, tab: Tab, index: number, count: number, pane: Pane) => {
	const drop = dropClass(pane.dropSlot, "Favorite", index, index === count - 1)
	return keptFavorites(tab.id, tab, [...rowDeps(tab, pane, drop), index], () =>
		FavoriteTileOf(h, tab, index, pane, drop),
	)
}

const FavoriteTileOf = (h: H, tab: Tab, index: number, pane: Pane, drop: string | false) => {
	const tone = iconTone(tab.tint)
	return DraggableTab(
		h.li
			.key(tab.id)
			.class(
				"favorite",
				tab.id === pane.activeTabId && "active",
				drivenOf(pane, tab) && "driven",
				tab.loading && "loading",
				tab.tint !== null && "tinted",
				tone === "Light" && "icon-light",
				tone === "Dark" && "icon-dark",
				drop,
			),
		tab,
		(box) => DropSlot.cases.Zone.make({ zone: "Favorite", index: slotIndex(box, index, "x") }),
		pane.named(tab.id),
		tab.tint === null ? {} : tintStyle(tab.tint),
	).children(
		h.button
			.class("favorite-select")
			.attrs({ title: titleOf(tab), "aria-label": titleOf(tab) })
			.attr("data-select-tab", tab.id)
			.on("click", AppMessage.ClickedTab({ id: tab.id }))
			.children(Favicon(h, tab)),
	)
}

/** Whether an agent is acting on the tab, which the sidebar marks so the user can see it. */
const drivenOf = (pane: Pane, tab: Tab) => pane.driving.includes(tab.id)

/** How the agent orb is coloured: the window theme's accent, drawn for its light or dark sidebar. */
const orbLookOf = (browser: BrowserState | null): OrbLook => {
	const { backdrop } = shownTheme(browser)
	return { color: hexOfHsl(accentOf(backdrop)), light: backdrop.scheme === "Light" }
}

/** A Today tab's row: dropping on its top half lands before it. */
const TabRow = (h: H, tab: Tab, index: number, count: number, pane: Pane) => {
	const drop = dropClass(pane.dropSlot, "Today", index, index === count - 1)
	return keptToday(tab.id, tab, [...rowDeps(tab, pane, drop), index], () =>
		TabRowOf(h, tab, pane, drop, (box) =>
			DropSlot.cases.Zone.make({ zone: "Today", index: slotIndex(box, index, "y") }),
		),
	)
}

/**
 * A Pinned tab's row, the child at `index` of `folder`: its top and bottom quarters drop before and after
 * it, its middle onto it, which folds the two tabs into a folder.
 */
const PinnedTabRow = (h: H, tab: Tab, folder: FolderId | null, index: number, count: number, pane: Pane) => {
	const drop = pinnedDropClass(pane.dropSlot, folder, index, index === count - 1, tab.id)
	return keptPinned(tab.id, tab, [...rowDeps(tab, pane, drop), folder, index, pane.dragging], () =>
		TabRowOf(h, tab, pane, drop, (box) =>
			slotOnPinnedTab(tab, folder, index, fractionOf(box), pane.dragging),
		),
	)
}

const TabRowOf = (h: H, tab: Tab, pane: Pane, drop: string | false, slotAt: (box: Box) => DropSlot) =>
	DraggableTab(
		h.li
			.key(tab.id)
			.class(
				"tab",
				tab.id === pane.activeTabId && "active",
				drivenOf(pane, tab) && "driven",
				tab.loading && "loading",
				drop,
			),
		tab,
		slotAt,
		pane.named(tab.id),
	).children(
		...(pane.renamingTab === tab.id
			? [h.span.class("tab-rename").children(Favicon(h, tab), TabNameField(h, tab, pane.tabName))]
			: TabRowContent(h, tab, pane)),
	)

/** A tab row's button, with its icon and title, its speaker, and its close button. */
const TabRowContent = (h: H, tab: Tab, pane: Pane) => {
	// Closing a Pinned tab puts it to sleep where it is; then, as in Arc, its × folds into a − that unpins it.
	const removes = tab.zone === "Pinned" && tab.asleep
	return [
		h.button
			.class("tab-select")
			.attr("title", tab.url)
			.attr("data-select-tab", tab.id)
			.on("click", AppMessage.ClickedTab({ id: tab.id }))
			.on("dblclick", () =>
				tab.zone === "Pinned" ? AppMessage.DoubleClickedTab({ id: tab.id }) : undefined,
			)
			.children(
				Favicon(h, tab),
				h.span.class("tab-title").children(titleOf(tab)),
				drivenOf(pane, tab) &&
					h.span
						.class("tab-agent")
						.attr("title", "An agent is acting on this tab")
						.children(AgentOrb(h, pane.orb)),
			),
		TabSound(h, tab),
		h.button
			.class("tab-close", removes && "removes")
			.attrs({
				"aria-label": removes ? `Unpin ${titleOf(tab)}` : `Close ${titleOf(tab)}`,
				title: removes ? "Unpin Tab" : "Close Tab",
			})
			.on(
				"click",
				removes
					? AppMessage.ClickedRemoveTab({ id: tab.id })
					: AppMessage.ClickedCloseTab({ id: tab.id }),
			)
			.children(
				h.span
					.class("close-morph")
					.attr("aria-hidden", "true")
					.children(h.span.class("close-bar"), h.span.class("close-bar")),
			),
	]
}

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
 * One tab of a split's row, as Arc draws a split: its icon and title, side by side with the split's
 * others, the focused one lifted. Each is its own drag source: dropped in the sidebar it takes the split
 * along, and dropped on Favorites or on the page's edge it leaves the split.
 */
const SplitPart = (h: H, tab: Tab, pane: Pane) =>
	TabDragSource(
		h.li
			.key(tab.id)
			.class(
				"split-part",
				tab.id === pane.activeTabId && "focused",
				drivenOf(pane, tab) && "driven",
				tab.loading && "loading",
			),
		tab,
	).children(
		h.button
			.class("tab-select")
			.attrs({ title: tab.url, "aria-label": titleOf(tab) })
			.attr("data-select-tab", tab.id)
			.on("click", AppMessage.ClickedTab({ id: tab.id }))
			.children(
				Favicon(h, tab),
				h.span.class("tab-title").children(titleOf(tab)),
				drivenOf(pane, tab) &&
					h.span
						.class("tab-agent")
						.attr("title", "An agent is acting on this tab")
						.children(AgentOrb(h, pane.orb)),
			),
		h.button
			.class("tab-close")
			.attr("aria-label", `Close ${titleOf(tab)}`)
			.on("click", AppMessage.ClickedCloseTab({ id: tab.id }))
			.children(Icon(h, "close")),
	)

/**
 * A split's tabs as one row, in Today or Pinned, which takes drops before or after the whole split:
 * `slotAt` says where, and `drop` is the line that shows it.
 */
const SplitRow = (
	h: H,
	first: Tab,
	members: ReadonlyArray<Tab>,
	pane: Pane,
	drop: string | false,
	slotAt: (box: Box) => DropSlot,
) =>
	h.li
		.key(`split-${first.id}`)
		.class("tab", "split-row", members.some((tab) => tab.id === pane.activeTabId) && "active", drop)
		.dropTarget({
			accepts: first.zone === "Pinned" ? [TAB_DRAG, FOLDER_DRAG] : [TAB_DRAG],
			dropEffect: "move",
		})
		.on("dragover", (box) => AppMessage.DraggedOver({ slot: slotAt(box) }))
		.on("drop", (box) => droppedOn(box.data, slotAt(box)))
		.attrs({ "data-tab": first.id, "aria-label": "Split View" })
		.style({ viewTransitionName: pane.named(first.id) ? `tab-${first.id}` : "none" })
		.children(h.ul.class("split-parts").children(members.map((tab) => SplitPart(h, tab, pane))))

/** The split's tabs among `listed`, in the split's order, when every one of them is there. */
const splitAmong = (pane: Pane, tab: Tab, listed: ReadonlyArray<Tab>) => {
	const split = splitOf(pane.splits, tab.id)
	if (split === undefined) return undefined
	const members = split.tabs.flatMap((id) => listed.find((each) => each.id === id) ?? [])
	const first = members[0]
	return first === undefined || members.length < split.tabs.length ? undefined : { split, first, members }
}

/**
 * The row for the Today tab at `index` of `listed`: its own, or its split's, drawn where the split's first
 * tab is. The split's other tabs draw nothing; `drawn` remembers which splits are drawn.
 */
const rowOf = (
	h: H,
	tab: Tab,
	index: number,
	listed: ReadonlyArray<Tab>,
	pane: Pane,
	drawn: Set<SplitId>,
) => {
	const found = splitAmong(pane, tab, listed)
	if (found === undefined) return [TabRow(h, tab, index, listed.length, pane)]
	if (drawn.has(found.split.id)) return []
	drawn.add(found.split.id)
	const span = found.members.length
	return [
		SplitRow(
			h,
			found.first,
			found.members,
			pane,
			dropClass(pane.dropSlot, "Today", index, index + span === listed.length, span),
			(box) => DropSlot.cases.Zone.make({ zone: "Today", index: slotIndex(box, index, "y", span) }),
		),
	]
}

/**
 * The Today tabs, with each group's tabs drawn together under its header: where its first tab is, the
 * group's coloured name, and its tabs unless it is collapsed.
 */
const TodayRows = (h: H, today: ReadonlyArray<Tab>, groups: ReadonlyArray<TabGroup>, pane: Pane) => {
	const drawn = new Set<GroupId>()
	const splitsDrawn = new Set<SplitId>()
	return today.flatMap((tab, index) => {
		const group = groups.find((each) => each.tabs.includes(tab.id))
		if (group === undefined) return rowOf(h, tab, index, today, pane, splitsDrawn)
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
							.children(
								members.flatMap(({ each, at }) =>
									rowOf(h, each, at, today, pane, splitsDrawn),
								),
							),
				),
		]
	})
}

/** A row of the sidebar's lists. */
type Row = ReturnType<H["li"]["class"]>

/** The rows of a Pinned folder's children, or of the top of Pinned for `folder` `null`. */
const PinnedRows = (
	h: H,
	rows: ReadonlyArray<PinnedRow>,
	folder: FolderId | null,
	pane: Pane,
): Array<Row> => {
	const listed = rows.flatMap((row) => (row._tag === "Tab" ? [row.tab] : []))
	// A split is one row, where its first tab is.
	const drawn = new Set<SplitId>()
	return rows.flatMap((row, index): Array<Row> => {
		if (row._tag === "Folder") return [FolderView(h, row.folder, row.children, index, rows.length, pane)]
		const found = splitAmong(pane, row.tab, listed)
		if (found === undefined) return [PinnedTabRow(h, row.tab, folder, index, rows.length, pane)]
		if (drawn.has(found.split.id)) return []
		drawn.add(found.split.id)
		const span = found.members.length
		return [
			SplitRow(
				h,
				found.first,
				found.members,
				pane,
				pinnedDropClass(
					pane.dropSlot,
					folder,
					index,
					index + span === rows.length,
					found.first.id,
					span,
				),
				(box) =>
					DropSlot.cases.Pinned.make({
						folder,
						index: box.y < box.height / 2 ? index : index + span,
					}),
			),
		]
	})
}

/**
 * The folder's header row: a button with its glyph and name that collapses or expands it (double-click
 * renames it), or, while it is being named, the glyph and the field the name is typed into.
 */
const FolderHeading = (h: H, folder: PinnedFolder, pane: Pane) => {
	const glyph = Icon(h, folder.collapsed ? "folder" : "folder-open")
	if (pane.renaming !== folder.id)
		return [
			h.button
				.class("pinned-folder-toggle")
				.attrs({ "aria-expanded": String(!folder.collapsed), title: folder.name })
				.on("click", AppMessage.ClickedFolderHeader({ id: folder.id }))
				.on("dblclick", AppMessage.DoubleClickedFolderName({ id: folder.id }))
				.children(glyph, h.span.class("pinned-folder-name").children(folder.name)),
		]
	return [
		h.span.class("pinned-folder-glyph").children(glyph),
		h.input
			.ref(FolderNameInput)
			.class("pinned-folder-input")
			.attrs({
				type: "text",
				"aria-label": "Folder Name",
				placeholder: "Folder Name",
				spellcheck: "false",
				autocomplete: "off",
				maxlength: String(FOLDER_NAME_MAX),
			})
			.value(pane.folderName ?? folder.name)
			.on("input", ({ value }) => AppMessage.TypedFolderName({ value }))
			.on("keydown", ({ key, composing }) =>
				composing
					? undefined
					: key === "Enter"
						? AppMessage.PressedEnterInFolderName()
						: key === "Escape"
							? AppMessage.PressedEscapeInFolderName()
							: undefined,
			)
			.on("blur", AppMessage.BlurredFolderName()),
	]
}

/**
 * A folder in Pinned, as Arc's: its header (click to collapse or expand, double-click the name to rename,
 * right-click for its menu) and, open, what it holds, a step in. The header is dragged to move the folder;
 * a drop on its top third lands before it, below that into it. Empty and open, it says so, and takes drops.
 */
function FolderView(
	h: H,
	folder: PinnedFolder,
	children: ReadonlyArray<PinnedRow>,
	index: number,
	count: number,
	pane: Pane,
): Row {
	const into = pane.dropSlot?._tag === "Into" && pane.dropSlot.folder === folder.id
	const slotAt = (box: Box) => slotOnFolder(folder, index, fractionOf(box))
	return h.li
		.key(`folder:${folder.id}`)
		.class(
			"pinned-folder",
			folder.collapsed && "collapsed",
			pinnedDropClass(pane.dropSlot, folder.parent, index, index === count - 1, folder.id),
		)
		.children(
			h.div
				.class("pinned-folder-header", into && "drop-into")
				.draggable({ [FOLDER_DRAG]: folder.id }, { effectAllowed: "move" })
				.on("dragstart", AppMessage.StartedDraggingFolder({ id: folder.id }))
				.on("dragend", AppMessage.EndedDragging())
				.dropTarget({ accepts: [TAB_DRAG, FOLDER_DRAG], dropEffect: "move" })
				.on("dragover", (box) => AppMessage.DraggedOver({ slot: slotAt(box) }))
				.on("drop", (box) => droppedOn(box.data, slotAt(box)))
				.on("contextmenu", ({ x, y }) => AppMessage.RightClickedFolder({ id: folder.id, x, y }), {
					preventDefault: true,
				})
				.style({ viewTransitionName: pane.named(folder.id) ? `folder-${folder.id}` : "none" })
				.children(FolderHeading(h, folder, pane)),
			// What it holds stays drawn while it is collapsed, folded to nothing, so it opens and closes
			// in place. Folded, it takes no pointer or keyboard, and none of it glides or takes a drop.
			h.div
				.class("pinned-folder-body")
				.prop("inert", folder.collapsed)
				.children(
					h.div
						.class("pinned-folder-clip")
						.children(
							h.ul
								.class("tabs pinned-folder-children")
								.children(
									children.length === 0
										? h.li
												.class("pinned-folder-empty-row")
												.children(
													DropZone(
														h.div.class("pinned-folder-empty"),
														DropSlot.cases.Into.make({ folder: folder.id }),
													).children("Empty"),
												)
										: PinnedRows(
												h,
												children,
												folder.id,
												folder.collapsed ? foldedPane(pane) : pane,
											),
								),
						),
				),
			folder.collapsed && CollapsedActiveTab(h, children, pane),
		)
}

/** What a collapsed folder's hidden rows are drawn with: none of them glides, takes a drop or is renamed. */
const foldedPane = (pane: Pane): Pane => ({
	...pane,
	dropSlot: null,
	renaming: null,
	renamingTab: null,
	named: () => false,
})

/** A collapsed folder's active tab, which it still shows under its header, as Arc's does. */
const CollapsedActiveTab = (h: H, children: ReadonlyArray<PinnedRow>, pane: Pane) => {
	const active = activeWithin(children, pane.activeTabId)
	if (active === undefined) return false
	// The active tab's split shows whole, as its row does when the folder is open.
	const found = splitAmong(pane, active.tab, tabsIn(children))
	return h.ul
		.class("tabs pinned-folder-children")
		.children(
			found === undefined
				? PinnedTabRow(h, active.tab, active.folder, active.index, active.count, pane)
				: SplitRow(h, found.first, found.members, pane, false, () =>
						DropSlot.cases.Pinned.make({ folder: active.folder, index: active.index }),
					),
		)
}

/** Every tab in the rows, in folders too. */
const tabsIn = (rows: ReadonlyArray<PinnedRow>): Array<Tab> =>
	rows.flatMap((row) => (row._tag === "Tab" ? [row.tab] : tabsIn(row.children)))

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
		.on("contextmenu", ({ x, y }) => AppMessage.RightClickedLiveFolder({ id: folder.id, x, y }), {
			preventDefault: true,
		})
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

/**
 * The window's close, minimize and zoom, drawn where the system's sit, for full screen: there macOS only
 * shows its own with the menu bar. Minimize is disabled, as the system's is in full screen.
 */
const WindowButtons = (h: H) =>
	h.div.class("traffic-lights", "window-buttons").children(
		h.button
			.class("window-button", "close")
			.attr("aria-label", "Close")
			.on("click", AppMessage.ClickedWindowButton({ button: "Close" })),
		h.button.class("window-button", "minimize").attr("aria-label", "Minimize").disabled(true),
		h.button
			.class("window-button", "zoom")
			.attr("aria-label", "Exit Full Screen")
			.on("click", AppMessage.ClickedWindowButton({ button: "Zoom" })),
	)

/**
 * Off macOS, the window's minimize, maximize and close, in the sidebar's top row where the traffic lights
 * would be, rather than the system's over the page's top right.
 */
const CaptionButtons = (h: H) =>
	h.div.class("caption-buttons").children(
		h.button
			.class("caption-button", "minimize")
			.attrs({ title: "Minimize", "aria-label": "Minimize" })
			.on("click", AppMessage.ClickedWindowButton({ button: "Minimize" })),
		h.button
			.class("caption-button", "maximize")
			.attrs({ title: "Maximize", "aria-label": "Maximize" })
			.on("click", AppMessage.ClickedWindowButton({ button: "Zoom" })),
		h.button
			.class("caption-button", "close")
			.attrs({ title: "Close", "aria-label": "Close" })
			.on("click", AppMessage.ClickedWindowButton({ button: "Close" })),
	)

/**
 * Off macOS the system draws no menu bar, so the unified top bar leads with the app menu's menus, as the
 * macOS menu bar has them. Where the window is too narrow for them, one button opens them all
 * (`.app-menus` in `styles.css` shows one or the other). The shell opens the menus themselves, the
 * system's, with their shortcuts (`ShowAppMenu`).
 */
const AppMenus = (h: H) =>
	h.nav
		.class("app-menus")
		.attr("aria-label", "Menu")
		.children(
			h.button
				.ref(AllMenusButton)
				.class("icon-button", "app-menus-all")
				.attrs({ "aria-label": "Menu", title: "Menu", "aria-haspopup": "menu" })
				.on("click", AppMessage.ClickedAppMenu({ menu: null }))
				.children(Icon(h, "more")),
			...APP_MENUS.map((menu) =>
				h.button
					.ref(AppMenuButtons[menu])
					.class("app-menu")
					.attr("aria-haspopup", "menu")
					.on("click", AppMessage.ClickedAppMenu({ menu }))
					.children(menu),
			),
		)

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
	const pinnedRows = pinnedTree(
		pinned,
		(model.browser?.folders ?? []).filter((each) => each.profile === profile.id),
	)
	const activeUrl = tabs.find((tab) => tab.id === profile.activeTabId)?.url ?? null
	const dragging = active && model.dragging !== null
	const offScreen = new Set<string>(model.offScreen)
	const pane: Pane = {
		activeTabId: profile.activeTabId,
		dropSlot: active ? model.dropSlot : null,
		dragging: active ? model.dragging : null,
		renaming: active ? model.renaming : null,
		folderName: model.folderName,
		renamingTab: active ? model.renamingTab : null,
		tabName: model.tabName,
		named: (id) => active && !offScreen.has(id),
		driving: model.browser?.agent.driving ?? [],
		orb: orbLookOf(model.browser),
		splits: model.browser?.splits ?? [],
	}
	const palette = active && model.browser !== null ? paletteModeOf(model.browser) : null
	// The profile's name, just above Pinned, takes a drop as the top of Pinned: a tab carried up past the
	// first row, a folder's header above all, still lands first.
	const topOfPinned = DropSlot.cases.Pinned.make({ folder: null, index: 0 })
	// The line parts Pinned from Today, and carries Clear: with nothing pinned it stays while Clear has work.
	const parted = pinnedRows.length > 0 || folders.length > 0 || dragging
	const clearable = clearedToday(today, model.browser?.splits ?? [], profile.activeTabId).length > 0
	return h.div
		.class("profile-pane", active && "active", profile.private && "private")
		.attr("aria-label", profile.name)
		.prop("inert", !active)
		.children(
			(favorites.length > 0 || dragging) &&
				DropZone(
					h.div.class("favorites-zone", favorites.length === 0 && "empty"),
					DropSlot.cases.Zone.make({ zone: "Favorite", index: favorites.length }),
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
			// A Favorite is an icon alone, so its name is typed under the grid, beside its icon.
			favorites
				.filter((each) => each.id === pane.renamingTab)
				.map((each) =>
					h.div
						.class("favorite-rename")
						.children(Favicon(h, each), TabNameField(h, each, pane.tabName)),
				),
			profile.private
				? // The Private profile is not renamed: it says what it is, and its menu closes it.
					h.div
						.class("profile-header", "private")
						.dropTarget({ accepts: [TAB_DRAG, FOLDER_DRAG], dropEffect: "move" })
						.on("dragover", () => AppMessage.DraggedOver({ slot: topOfPinned }))
						.on("drop", ({ data }) => droppedOn(data, topOfPinned))
						.attr(
							"title",
							"Private: nothing here is kept, and it all goes when you close it or quit",
						)
						.on(
							"contextmenu",
							({ x, y }) => AppMessage.RightClickedProfile({ id: profile.id, x, y }),
							{ preventDefault: true },
						)
						.children(
							ProfileMark(h, profile),
							h.span.class("profile-header-name").children(profile.name),
							h.span.class("private-note").children("Nothing is kept"),
						)
				: h.button
						.class("profile-header")
						.dropTarget({ accepts: [TAB_DRAG, FOLDER_DRAG], dropEffect: "move" })
						.on("dragover", () => AppMessage.DraggedOver({ slot: topOfPinned }))
						.on("drop", ({ data }) => droppedOn(data, topOfPinned))
						.attrs({
							title: `Rename ${profile.name} or Change Its Icon`,
							"aria-haspopup": "dialog",
						})
						.on("click", ({ x, y }) => AppMessage.ClickedProfileName({ id: profile.id, x, y }))
						.on(
							"contextmenu",
							({ x, y }) => AppMessage.RightClickedProfile({ id: profile.id, x, y }),
							{ preventDefault: true },
						)
						.children(
							ProfileMark(h, profile),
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
					(pinnedRows.length > 0 || dragging) &&
						DropZone(
							h.div.class("pinned-zone", pinnedRows.length === 0 && "empty"),
							DropSlot.cases.Pinned.make({ folder: null, index: pinnedRows.length }),
						).children(
							pinnedRows.length === 0
								? h.span.class("zone-hint").children("Drop here to pin")
								: h.ul.class("tabs").children(PinnedRows(h, pinnedRows, null, pane)),
						),
					(parted || clearable) &&
						h.div
							.class("divider")
							// Named only in the active pane: a view transition needs each name once.
							.style({ viewTransitionName: active ? "divider" : "none" })
							.children(
								h.hr,
								clearable &&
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
					DropZone(
						h.div.class("today-zone"),
						DropSlot.cases.Zone.make({ zone: "Today", index: today.length }),
					).children(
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
		.class("space", active && "active", active && editing && "editing", profile.private && "private")
		.attrs({
			// The Private profile always wears its own theme.
			title: active && !profile.private ? `${profile.name}: Edit Theme` : profile.name,
			"aria-label": profile.name,
			"aria-current": active ? "true" : "false",
		})
		// The active profile's icon opens its theme, as clicking the space does in Arc.
		// Another profile's icon is `SelectAtOnce`'s to send.
		.attr("data-select-profile", active ? undefined : profile.id)
		.on("click", () => (active && !profile.private ? AppMessage.ClickedSpace() : undefined))
		.on("contextmenu", ({ x, y }) => AppMessage.RightClickedProfile({ id: profile.id, x, y }), {
			preventDefault: true,
		})
		.children(ProfileMark(h, profile))

const MediaButton = (
	h: H,
	glyph: Parameters<typeof Icon>[1],
	label: string,
	message: AppMessage,
	primary = false,
) =>
	h.button
		.class("media-button", primary && "primary")
		.attrs({ "aria-label": label, title: label })
		.on("click", message)
		.children(Icon(h, glyph))

/** Three bars that bounce on the artwork's corner while the tab plays. */
const MediaBars = (h: H) => h.span.class("media-bars").attr("aria-hidden", "true").children(h.i, h.i, h.i)

/**
 * One media player, as Arc's: what a tab off screen is playing, with its artwork, title and site, and its
 * controls. Clicking the artwork or the title goes to the tab; the close button, shown on hover, pauses it
 * and hides the player. `depth` is its place in the stack, 0 in front.
 */
const MediaPlayer = (h: H, media: NowPlaying, depth: number) => {
	const id = media.tabId
	const byline = media.artist === "" ? media.site : `${media.artist} · ${media.site}`
	return h.div
		.key(media.tabId)
		.class("media-player", media.playing && "playing", depth > 0 && "behind")
		.style({ "--depth": String(depth) })
		.attrs({ role: "group", "aria-label": media.title })
		.children(
			h.button
				.class("media-close")
				.attrs({ "aria-label": "Close Player", title: "Close Player" })
				.on("click", AppMessage.ClickedMediaClose({ id }))
				.children(Icon(h, "close")),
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
						.children(media.artwork === null && Icon(h, "sound"), media.playing && MediaBars(h)),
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
						? MediaButton(h, "pause", "Pause", AppMessage.ClickedMediaPause({ id }), true)
						: MediaButton(h, "play", "Play", AppMessage.ClickedMediaPlay({ id }), true),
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

/**
 * The media players at the sidebar's foot: one card per tab off screen with media, the front one on top
 * and the rest peeking out above it. Pointed at or focused, the stack fans out over the tabs so each can
 * be played, paused or gone to.
 */
const MediaStack = (h: H, players: ReadonlyArray<NowPlaying>) =>
	h.div
		.class("media-stack", players.length > 1 && "stacked")
		.style({ "--count": String(players.length) })
		.attrs({
			role: "group",
			"aria-label": players.length > 1 ? `Now Playing, ${players.length} tabs` : "Now Playing",
		})
		.children(players.map((media, depth) => MediaPlayer(h, media, depth)))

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

/** The speech bubble beside the bucket: opens the feedback sheet (`Feedback.ts`), as ⌥⌘F does. */
const FeedbackButton = (h: H, open: boolean) =>
	h.button
		.class("feedback-button", open && "open")
		.attrs({ "aria-label": "Send Feedback", title: "Send Feedback (⌥⌘F)", "aria-haspopup": "dialog" })
		.on("click", AppMessage.ClickedFeedback())
		.children(Icon(h, "chat"))

/**
 * The top bar, as Dia's: navigation and the address on top of the page, in the colour along the page's
 * top edge (`Tab.color`), so bar and page read as one card apart from the sidebar. It follows the page's
 * left edge as the sidebar comes and goes, and with the sidebar hidden it makes room for the traffic
 * lights. The sidebar toggle, Back, Forward and Reload, then the address, which takes the rest of the
 * row: the site's host and, after it, the page's title. Under the pointer it shows as a field across the
 * row, as Dia's does, with the whole URL (the path after the host) and copy link and the site controls
 * at its right end. It opens the palette on this tab. The pinned extensions sit at the bar's right end.
 */
/**
 * The unified top chrome bar (Windows and Linux): a full-width strip in the window's theme colour carrying
 * navigation on the left, a centred address pill in the middle, and pinned extensions with the window's
 * caption buttons on the right, unless the user hid them (Settings ▸ General): the bar's three columns
 * keep the address centred either way. The sidebar and the page start flush underneath it.
 */
const UnifiedBar = (h: H, model: AppModel) => {
	const browser = model.browser
	const tab = activeTab(browser)
	const address = displayAddress(tab?.url ?? "")
	const path = addressPath(tab?.url ?? "")
	const palette = browser === null ? null : paletteModeOf(browser)
	const controlling = browser?.overlay?._tag === "SiteControls"
	return h.header.class("unified-bar").children(
		h.div
			.class("unified-bar-start")
			.children(
				AppMenus(h),
				IconButton(
					h,
					"sidebar",
					browser?.sidebarVisible === false ? "Show Sidebar" : "Hide Sidebar",
					AppMessage.ClickedToggleSidebar(),
				),
				IconButton(h, "back", "Back", AppMessage.ClickedBack()).disabled(tab?.canGoBack !== true),
				IconButton(h, "forward", "Forward", AppMessage.ClickedForward()).disabled(
					tab?.canGoForward !== true,
				),
			),
		h.div.class("unified-bar-center").children(
			h.div
				.class(
					"address",
					"unified-address",
					palette === "CurrentTab" && "editing",
					tab?.loading === true && "loading",
				)
				.children(
					h.div.class("unified-address-start").children(
						tab !== undefined &&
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
					h.button
						.class("address-site")
						.attrs({ "aria-label": "Search or enter URL", title: tab?.url ?? "" })
						.on("click", AppMessage.ClickedAddress())
						.children(
							address === ""
								? h.span.class("address-placeholder").children("Search or Enter URL…")
								: [
										tab?.certificateError === true && NotSecure(h),
										h.span.class("address-text").children(address),
										path !== "" && h.span.class("address-path").children(path),
									],
						),
					h.div.class("unified-address-end").children(
						tab !== undefined &&
							h.button
								.class("address-button", "unified-copy", model.copiedLink && "copied")
								.attrs({ "aria-label": "Copy Link", title: "Copy Link" })
								.on("click", AppMessage.ClickedCopyLink())
								.children(
									Icon(h, model.copiedLink ? "check" : "link"),
									model.copiedLink && Spark(h),
								),
						h.button
							.class("address-button", "reload-button", model.reloads > 0 && "turned")
							.attr("aria-label", "Reload")
							.on("click", AppMessage.ClickedReload())
							.disabled(tab === undefined)
							.children(Icon(h, "reload").key(`reload-${model.reloads}`)),
					),
					// The loading light: always there so it can fade out where it stopped, lit while the page loads.
					h.span
						.class("address-shine")
						.attr("aria-hidden", "true")
						.children(h.span.class("address-rim").children(h.i, h.i), h.b, h.b),
				),
		),
		h.div.class("unified-bar-end").children(
			browser !== null && PinnedExtensions(h, browser),
			Match.value(browser?.windowButtons ?? "Windows").pipe(
				Match.whenOr("System", "FullScreen", "Windows", () => CaptionButtons(h)),
				Match.when("Hidden", () => null),
				Match.exhaustive,
			),
		),
	)
}

/**
 * The top bar over the page, as Dia's (`TopBar`), drawn in the colour along the page's top edge.
 */
const TopBar = (h: H, model: AppModel) => {
	const browser = model.browser
	const tab = activeTab(browser)
	const address = displayAddress(tab?.url ?? "")
	const title = tab === undefined || tab.title === "" || tab.title === address ? null : tab.title
	const path = addressPath(tab?.url ?? "")
	const palette = browser === null ? null : paletteModeOf(browser)
	return h.header
		.class("top-bar")
		.style(barStyle(tab?.color ?? null))
		.children(
			// Off macOS with the sidebar hidden, the window's buttons come with the bar, as the lights stay.
			browser?.windowButtons === "Windows" && !browser.sidebarVisible && CaptionButtons(h),
			...NavButtons(h, model),
			h.div
				.class("address", palette === "CurrentTab" && "editing", tab?.loading === true && "loading")
				.children(
					h.button
						.class("address-site")
						.attrs({ "aria-label": "Search or enter URL", title: tab?.url ?? "" })
						.on("click", AppMessage.ClickedAddress())
						.children(
							address === ""
								? h.span.class("address-placeholder").children("Search or Enter URL…")
								: [
										tab?.certificateError === true && NotSecure(h),
										h.span.class("address-text").children(address),
										title !== null &&
											h.span.class("address-title").children(` / ${title}`),
										path !== "" && h.span.class("address-path").children(path),
									],
						),
					AddressActions(h, model),
				),
			h.div.class("top-bar-end").children(browser !== null && PinnedExtensions(h, browser)),
		)
}

/**
 * Before the address, in either place, while the page's host is one whose untrusted certificate the user
 * chose to visit anyway (Visit Anyway): as Chrome says it, in the site controls' warning colour.
 */
const NotSecure = (h: H) =>
	h.span
		.class("address-not-secure")
		.attr("title", "Its certificate is not trusted, and you chose to visit it anyway")
		.children(Icon(h, "unlocked"), "Not Secure")

/**
 * The sidebar toggle, Back, Forward and Reload, wherever navigation is: in the top bar, or the sidebar's
 * top row. Reload's arrow is keyed by the clicks, so each one draws it anew and it turns once
 * (`.reload-button`).
 */
const NavButtons = (h: H, model: AppModel) => {
	const browser = model.browser
	const tab = activeTab(browser)
	return [
		IconButton(
			h,
			"sidebar",
			browser?.sidebarVisible === false ? "Show Sidebar" : "Hide Sidebar",
			AppMessage.ClickedToggleSidebar(),
		),
		IconButton(h, "back", "Back", AppMessage.ClickedBack()).disabled(tab?.canGoBack !== true),
		IconButton(h, "forward", "Forward", AppMessage.ClickedForward()).disabled(tab?.canGoForward !== true),
		h.button
			.class("icon-button", "reload-button", model.reloads > 0 && "turned")
			.attr("aria-label", "Reload")
			.on("click", AppMessage.ClickedReload())
			.disabled(tab === undefined)
			.children(Icon(h, "reload").key(`reload-${model.reloads}`)),
	]
}

/** The pinned extensions' buttons; the others are hidden (`HideExtensions`). */
const PinnedExtensions = (h: H, browser: BrowserState) =>
	BrowserActionList(h)
		.class("extensions")
		.attrs({
			partition: browser.partition,
			alignment: browser.addressBar === "Sidebar" ? "bottom right" : "bottom left",
		})
		.onMount(
			HideExtensions({ ids: browser.extensions.filter((each) => !each.pinned).map(({ id }) => id) }),
		)

/** Copy link and the site controls, at the address's right end, shown while the pointer is over it. */
const AddressActions = (h: H, model: AppModel) => {
	const tab = activeTab(model.browser)
	const controlling = model.browser?.overlay?._tag === "SiteControls"
	return (
		tab !== undefined &&
		h.div.class("address-actions", controlling && "open").children(
			h.button
				.class("address-button", model.copiedLink && "copied")
				.attrs({ "aria-label": "Copy Link", title: "Copy Link" })
				.on("click", AppMessage.ClickedCopyLink())
				.children(Icon(h, model.copiedLink ? "check" : "link"), model.copiedLink && Spark(h)),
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
		)
	)
}

/**
 * The address in the sidebar, as Arc's, when it is there rather than in the top bar: a soft pill with the
 * site's host, then the pinned extensions, then copy link and the site controls, all always there so the
 * extensions stay put under the pointer. The site opens the palette on this tab.
 */
const SidebarAddress = (h: H, model: AppModel) => {
	const browser = model.browser
	const tab = activeTab(browser)
	const address = displayAddress(tab?.url ?? "")
	const palette = browser === null ? null : paletteModeOf(browser)
	return h.div
		.class("address", palette === "CurrentTab" && "editing", tab?.loading === true && "loading")
		.children(
			h.button
				.class("address-site")
				.attrs({ "aria-label": "Search or enter URL", title: tab?.url ?? "" })
				.on("click", AppMessage.ClickedAddress())
				.children(
					address === ""
						? h.span.class("address-placeholder").children("Search or Enter URL…")
						: [
								tab?.certificateError === true && NotSecure(h),
								h.span.class("address-text").children(address),
							],
				),
			browser !== null && PinnedExtensions(h, browser),
			AddressActions(h, model),
			// The loading light: always there so it can fade out where it stopped, lit while the page loads.
			h.span
				.class("address-shine")
				.attr("aria-hidden", "true")
				.children(h.span.class("address-rim").children(h.i, h.i), h.b, h.b),
		)
}

/**
 * The page's place with no tab on screen, as a blank tab: the top bar's card carries on down to the
 * page's foot in the bar's colour, so the bar never hangs over nothing. In it, the mark, the way to open
 * a page (the palette, as ⌘T), and, when there is one to bring back, the last tab closed.
 */
const EmptyPage = (h: H, browser: BrowserState) => {
	const mac = isMac(browser)
	return h.div.class("empty-page").children(
		h.div.class("empty-start").children(
			Mark(h),
			h.p.class("empty-title").children("No tabs open"),
			h.button
				.class("empty-search")
				.on("click", AppMessage.ClickedNewTab())
				.children(
					Icon(h, "search"),
					h.span.class("empty-search-label").children("Search or enter URL"),
					h.span
						.class("empty-search-keys")
						.attr("aria-hidden", "true")
						.children(shortcutKeys("⌘T", mac).map((key) => h.kbd.children(key))),
				),
			browser.closedTabs > 0 &&
				h.button
					.class("empty-reopen")
					.on("click", AppMessage.ClickedReopenClosedTab())
					.children(
						Icon(h, "reopen"),
						h.span.class("empty-reopen-label").children("Reopen Closed Tab"),
						h.span
							.class("empty-search-keys")
							.attr("aria-hidden", "true")
							.children(shortcutKeys("⇧⌘T", mac).map((key) => h.kbd.children(key))),
					),
		),
	)
}

const Sidebar = (h: H, model: AppModel) => {
	const browser = model.browser
	const profiles = browser?.profiles ?? []
	const activeIndex = Math.max(
		0,
		profiles.findIndex((each) => each.id === browser?.activeProfileId),
	)
	const dragging = model.dragging !== null
	const addressInSidebar = browser?.addressBar === "Sidebar"
	const unified = browser?.addressBar === "Unified"
	return (
		h.aside
			.class("sidebar", dragging && "dragging")
			.onMount(SelectAtOnce({}))
			// Hidden, it slides away but stays in the page, out of reach of the pointer and the keyboard.
			.prop("inert", browser?.sidebarVisible === false)
			.children(
				// Room for the traffic lights, or the sidebar's own in full screen, where macOS hides them, and
				// off macOS, where the system's would sit over the page's top right; with
				// the address in the sidebar, navigation too, and the address under them. In Unified mode the
				// top bar carries them across the window, so Favorites start at the top. Off macOS with the
				// buttons hidden there is nothing here but navigation, and with the address on top the row is
				// not drawn at all (`.app.no-window-buttons`), so the tabs move up.
				!unified &&
					h.div.class("titlebar").children(
						Match.value(browser?.windowButtons ?? "System").pipe(
							Match.when("System", () => h.div.class("traffic-lights")),
							Match.when("FullScreen", () => WindowButtons(h)),
							Match.when("Windows", () => CaptionButtons(h)),
							Match.when("Hidden", () => null),
							Match.exhaustive,
						),
						addressInSidebar && [h.div.class("spacer"), ...NavButtons(h, model)],
					),
				addressInSidebar && SidebarAddress(h, model),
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
				browser != null && UpdateBar(h, browser.update),
				browser != null && browser.nowPlaying.length > 0 && MediaStack(h, browser.nowPlaying),
				h.footer.class("bottom-bar").children(
					h.div
						.class("bottom-start")
						.children(
							Bucket(h, browser),
							FeedbackButton(h, browser?.overlay?._tag === "Feedback"),
						),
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

/**
 * Bark's own page in a tab's place when its page could not load or crashed (`Tab.problem`): the shell
 * takes the blank page off the screen, so this shows through, with the way to load it again.
 */
const PageProblemView = (h: H, tab: Tab, problem: PageProblem) => {
	const text = problemText(problem)
	return h.div
		.class("page-problem")
		.attr("role", "alert")
		.children(
			h.h2.class("page-problem-title").children(text.title),
			h.p.class("page-problem-detail").children(text.detail),
			text.code !== null && h.p.class("page-problem-code").children(text.code),
			h.button
				.class("page-problem-button")
				.on("click", AppMessage.ClickedReloadTab({ id: tab.id }))
				.children(text.action),
		)
}

/**
 * What a tab last looked like, in its page's place while its page loads again (`Tab.waking`): the shell
 * draws the page clear until it paints, so this shows through rather than a blank page. A tab with no
 * snapshot shows the theme, with the loading line along its top.
 */
const PageWakingView = (h: H, tab: Tab) =>
	h.div
		.class("page-waking")
		.attr("aria-hidden", "true")
		.children(
			tab.snapshot !== null &&
				h.img.class("page-waking-snapshot").attrs({ src: tab.snapshot, alt: "", draggable: "false" }),
			h.div.class("page-waking-line"),
		)

/**
 * The page's place, laid out as the shell lays the tabs over it (`paneSpans`): the active tab, or its
 * split's panes side by side. Between a split's panes, a divider in each gap that drags to resize the
 * panes beside it (double-click to even them out), and a ring round the focused pane, in the gap round
 * it. A pane whose page could not load or crashed shows why, and one whose page is loading again shows
 * what it last looked like.
 */
const PagePanes = (h: H, browser: BrowserState) => {
	const split = splitOf(browser.splits, browser.activeTabId)
	const shown = split?.tabs ?? (browser.activeTabId === null ? [] : [browser.activeTabId])
	if (shown.length === 0) return null
	return h.div.class("split-panes").children(
		shown.flatMap((id, index) => {
			const problem = browser.tabs.find((tab) => tab.id === id)
			return [
				split !== undefined &&
					index > 0 &&
					h.div
						.key(`divider-${index}`)
						.class("split-divider")
						.attr("aria-hidden", "true")
						.on("dblclick", AppMessage.DoubleClickedSplitDivider({ id: split.id }))
						.onMount(TrackSplitDivider({ id: split.id, index: index - 1 })),
				h.div
					.key(id)
					.class("split-pane", split !== undefined && id === browser.activeTabId && "focused")
					.style({ flexGrow: String(split?.sizes[index] ?? 1) })
					.children(
						problem !== undefined &&
							(problem.problem !== null
								? PageProblemView(h, problem, problem.problem)
								: problem.waking && PageWakingView(h, problem)),
					),
			]
		}),
	)
}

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
 * active profile's, and fades the next one's in over it as a swipe brings it in. All of them as solid as
 * the window's opacity, so the desktop shows through where the window can show it.
 */
const Backdrops = (h: H, browser: BrowserState | null) =>
	h.div
		.class("backdrops")
		.attr("aria-hidden", "true")
		.style({ "--window-opacity": shownWindowOpacity(browser).toFixed(2) })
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
			AgentOrb(h, orbLookOf(model.browser)),
			h.span
				.class("agent-label")
				.children(agent.clients > 0 ? `Agent connected · ${tabs}` : `Agent used ${tabs}`),
			h.button.class("agent-stop").on("click", AppMessage.ClickedStopAgents()).children("Stop"),
		)
}

/**
 * Bark's update, as Arc shows it at the sidebar's foot: Restart to Update once one is downloaded, and how
 * a check the user asked for goes. A quiet check shows nothing until its update is ready.
 */
const UpdateBar = (h: H, update: UpdateState) => {
	const shown = updateShown(update)
	if (shown === null) return null
	const line = (glyph: Glyph | null, text: string, look: "busy" | "done" | "failed") =>
		h.div
			.class("update-bar", look)
			.attrs({ role: "status", title: text })
			.children(glyph !== null && Icon(h, glyph), h.span.class("update-label").children(text))
	return Match.value(shown).pipe(
		Match.tagsExhaustive({
			Idle: () => null,
			Checking: () => line("reload", "Checking for updates…", "busy"),
			Downloading: () => line("downloads", "Downloading the update…", "busy"),
			UpToDate: () => line("check", `Bark ${update.version} is up to date`, "done"),
			Failed: ({ message }) => line(null, message, "failed"),
			Ready: ({ version }) =>
				h.button
					.class("update-bar", "ready")
					.attr("title", `Restart Bark to update to ${version}`)
					.on("click", AppMessage.ClickedRestartToUpdate())
					.children(
						Icon(h, "sparkle"),
						h.span.class("update-label").children("Restart to Update"),
						h.span.class("update-version").children(version),
					),
		}),
	)
}

const runAction = (id: ActionId) => send(ShellCommand.cases.RunAction.make({ id }))

const controlMedia = (id: TabId, action: MediaAction) =>
	send(ShellCommand.cases.ControlMedia.make({ id, action }))
const silent = () => Component.noop

const AppNoDeps = AppDef.make({
	init: () => ({
		browser: null,
		dragging: null,
		dropSlot: null,
		resizeFrom: null,
		splitResize: null,
		copiedLink: false,
		reloads: 0,
		hoveringBucket: false,
		offScreen: [],
		selecting: null,
		renaming: null,
		folderName: null,
		renamed: null,
		renamingTab: null,
		tabName: null,
		renamedTab: null,
	}),
	update: {
		// A new profile on screen slides in with its pane instead.
		ChangedBrowserState: ($, { state: sent }) => {
			// A tab clicked a moment ago stays drawn selected while the states sent before the click arrive.
			const selecting = stillSelecting($.model.selecting, sent)
			const state = selecting === null ? sent : withActive(sent, selecting.id)
			// A drop on the page's edge can take the dragged row away before its `dragend` comes, which then
			// never does: the drag is over once the edges stop taking it.
			const dropped =
				$.model.browser?.overlay?._tag === "SplitDrop" && state.overlay?._tag !== "SplitDrop"
			const evolved = dropped
				? $.evolve({ browser: state, selecting, dragging: null, dropSlot: null })
				: $.evolve({ browser: state, selecting })
			const arranged =
				$.model.browser !== null &&
				$.model.browser.activeProfileId === state.activeProfileId &&
				arrangementOf($.model.browser) !== arrangementOf(state)
					? evolved.viewTransition(["tabs"])
					: evolved
			// A tab chosen to rename (Rename Tab…, or a double-click): its name is selected, to type over.
			const nextTab = state.renamingTab
			const changed =
				nextTab === null
					? $.model.renamingTab === null && $.model.renamedTab === null
						? arranged
						: arranged.evolve({ renamingTab: null, tabName: null, renamedTab: null })
					: nextTab === $.model.renamingTab || nextTab === $.model.renamedTab
						? arranged
						: arranged
								.evolve({ renamingTab: nextTab, tabName: null, renamedTab: null })
								.run(HtmlCommand.focus(TabNameInput, silent))
								.run(HtmlCommand.select(TabNameInput, silent))
			const next = state.renamingFolder
			if (next === null)
				return $.model.renaming === null && $.model.renamed === null
					? changed
					: changed.evolve({ renaming: null, folderName: null, renamed: null })
			if (next === $.model.renaming || next === $.model.renamed) return changed
			// A new folder, or one chosen to rename: its name is selected, to type over.
			return changed
				.evolve({ renaming: next, folderName: null, renamed: null })
				.run(HtmlCommand.focus(FolderNameInput, silent))
				.run(HtmlCommand.select(FolderNameInput, silent))
		},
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
		// With no tab on screen there is no address to edit: the palette opens a new one.
		ClickedAddress: ($) =>
			$.run(
				send(
					ShellCommand.cases.OpenPalette.make({
						mode: activeTab($.model.browser) === undefined ? "NewTab" : "CurrentTab",
					}),
				),
			),
		// `SelectAtOnce` has sent the shell `SelectTab` already, from the click's own task.
		ClickedTab: ($, { id }) => {
			const browser = $.model.browser
			if (browser === null || !selectsAhead(browser, id)) return $.model
			// A click before the shell got to the last one is still ahead of the tab the shell has selected.
			const from = $.model.selecting?.from ?? browser.activeTabId
			return $.evolve({ browser: withActive(browser, id), selecting: { id, from } }).run(
				ExpireSelecting.make({}),
			)
		},
		// The shell never said: what it last said stands (it went A and back before sending anything).
		ExpiredSelecting: ($) => {
			const { browser, selecting } = $.model
			if (browser === null || selecting === null) return $.model
			return $.evolve({ browser: withActive(browser, selecting.from), selecting: null })
		},
		ClickedCloseTab: ($, { id }) => $.run(send(ShellCommand.cases.CloseTab.make({ id }))),
		ClickedRemoveTab: ($, { id }) => $.run(send(ShellCommand.cases.RemoveTab.make({ id }))),
		ClickedTabSound: ($, { id }) => $.run(send(ShellCommand.cases.ToggleTabMuted.make({ id }))),
		ClickedMediaPlayer: ($, { id }) => $.run(send(ShellCommand.cases.SelectTab.make({ id }))),
		ClickedMediaPlay: ($, { id }) => $.run(controlMedia(id, "Play")),
		ClickedMediaPause: ($, { id }) => $.run(controlMedia(id, "Pause")),
		ClickedMediaPrevious: ($, { id }) => $.run(controlMedia(id, "PreviousTrack")),
		ClickedMediaNext: ($, { id }) => $.run(controlMedia(id, "NextTrack")),
		ClickedMediaSound: ($, { id }) => $.run(send(ShellCommand.cases.ToggleTabMuted.make({ id }))),
		ClickedMediaClose: ($, { id }) => $.run(send(ShellCommand.cases.DismissMedia.make({ id }))),
		MiddleClickedTab: ($, { id }) => $.run(send(ShellCommand.cases.CloseTab.make({ id }))),
		RightClickedTab: ($, { id, x, y }) =>
			$.run(send(ShellCommand.cases.ShowTabMenu.make({ id, x: Math.round(x), y: Math.round(y) }))),
		ClickedNewTab: ($) => $.run(send(ShellCommand.cases.OpenPalette.make({ mode: "NewTab" }))),
		ClickedReopenClosedTab: ($) => $.run(runAction("ReopenClosedTab")),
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
		ClickedReload: ($) => $.evolve({ reloads: $.model.reloads + 1 }).run(runAction("Reload")),
		ClickedWindowButton: ($, { button }) =>
			$.run(send(ShellCommand.cases.PressWindowButton.make({ button }))),
		// The menu drops from under its button, so the shell is told where the button is.
		ClickedAppMenu: ($, { menu }) =>
			$.run(
				HtmlCommand.measure(menu === null ? AllMenusButton : AppMenuButtons[menu], (rect) =>
					AppMessage.CompletedMeasureAppMenu({
						menu,
						anchor: Option.match(rect, {
							onNone: () => null,
							onSome: ({ x, y, width, height }) => ({ x, y, width, height }),
						}),
					}),
				),
			),
		CompletedMeasureAppMenu: ($, { menu, anchor }) =>
			anchor === null
				? $.model
				: $.run(
						send(
							ShellCommand.cases.ShowAppMenu.make({
								menu,
								x: Math.round(anchor.x),
								y: Math.round(anchor.y + anchor.height),
							}),
						),
					),
		ClickedStopAgents: ($) => $.run(send(ShellCommand.cases.StopAgents.make({}))),
		ClickedRestartToUpdate: ($) => $.run(runAction("RestartToUpdate")),
		ClickedLiveFolderHeader: ($, { id }) =>
			$.run(send(ShellCommand.cases.ToggleLiveFolderCollapsed.make({ id }))),
		ClickedLiveFolderItem: ($, { id, url }) =>
			$.run(send(ShellCommand.cases.OpenLiveFolderItem.make({ id, url }))),
		ClickedLiveFolderKey: ($, { id }) => $.run(send(ShellCommand.cases.ConnectLiveFolder.make({ id }))),
		RightClickedLiveFolder: ($, { id, x, y }) =>
			$.run(
				send(ShellCommand.cases.ShowLiveFolderMenu.make({ id, x: Math.round(x), y: Math.round(y) })),
			),
		ClickedGroupHeader: ($, { id }) => $.run(send(ShellCommand.cases.ToggleGroupCollapsed.make({ id }))),
		ClickedCloseGroup: ($, { id }) => $.run(send(ShellCommand.cases.CloseGroup.make({ id }))),
		// While a tab is dragged, the page's edges take it too, into Split View (`SplitDrop.ts`).
		StartedDraggingTab: ($, { id }) =>
			$.evolve({ dragging: Dragged.cases.Tab.make({ id }) }).run(
				send(ShellCommand.cases.BeganTabDrag.make({ id })),
			),
		StartedDraggingFolder: ($, { id }) => $.evolve({ dragging: Dragged.cases.Folder.make({ id }) }),
		EndedDragging: ($) =>
			$.evolve({ dragging: null, dropSlot: null }).run(send(ShellCommand.cases.EndedTabDrag.make({}))),
		PressedSplitDivider: ($, { id, index }) => {
			const split = $.model.browser?.splits.find((each) => each.id === id)
			return split === undefined ? $.model : $.evolve({ splitResize: { id, index, from: split.sizes } })
		},
		DraggedSplitDivider: ($, { dx, room }) => {
			const resizing = $.model.splitResize
			if (resizing === null) return $.model
			const sizes = dragDivider(resizing.from, resizing.index, dx / room, MIN_PANE_WIDTH / room)
			return $.run(send(ShellCommand.cases.ResizeSplit.make({ id: resizing.id, sizes })))
		},
		ReleasedSplitDivider: ($) => $.evolve({ splitResize: null }),
		ClickedReloadTab: ($, { id }) => $.run(send(ShellCommand.cases.ReloadTab.make({ id }))),
		DoubleClickedSplitDivider: ($, { id }) => {
			const split = $.model.browser?.splits.find((each) => each.id === id)
			return split === undefined
				? $.model
				: $.run(
						send(
							ShellCommand.cases.ResizeSplit.make({ id, sizes: evenSizes(split.tabs.length) }),
						),
					)
		},
		DraggedOver: ($, { slot }) =>
			sameSlot($.model.dropSlot, slot) ? $.model : $.evolve({ dropSlot: slot }),
		Dropped: dropped,
		ClickedFolderHeader: ($, { id }) =>
			$.run(send(ShellCommand.cases.ToggleFolderCollapsed.make({ id }))),
		RightClickedFolder: ($, { id, x, y }) =>
			$.run(send(ShellCommand.cases.ShowFolderMenu.make({ id, x: Math.round(x), y: Math.round(y) }))),
		// The shell starts the edit, as it does from the menu, so the next state keeps it going.
		DoubleClickedFolderName: ($, { id }) => $.run(send(ShellCommand.cases.EditFolderName.make({ id }))),
		TypedFolderName: ($, { value }) => $.evolve({ folderName: value }),
		PressedEnterInFolderName: ($) => {
			const rename = endRename($.model)
			return rename === null
				? $.model
				: $.evolve({ renaming: null, folderName: null, renamed: $.model.renaming }).run(rename)
		},
		// Escape keeps the name it had.
		PressedEscapeInFolderName: ($) => {
			const id = $.model.renaming
			const folder = $.model.browser?.folders.find((each) => each.id === id)
			return id === null
				? $.model
				: $.evolve({ renaming: null, folderName: null, renamed: id }).run(
						send(ShellCommand.cases.RenameFolder.make({ id, name: folder?.name ?? "" })),
					)
		},
		BlurredFolderName: ($) => {
			const rename = endRename($.model)
			return rename === null
				? $.model
				: $.evolve({ renaming: null, folderName: null, renamed: $.model.renaming }).run(rename)
		},
		// The shell starts the edit, as Rename Tab… in the tab's menu does.
		DoubleClickedTab: ($, { id }) => $.run(send(ShellCommand.cases.EditTabName.make({ id }))),
		TypedTabName: ($, { value }) => $.evolve({ tabName: value }),
		PressedEnterInTabName: ($) => {
			const rename = endTabRename($.model)
			return rename === null
				? $.model
				: $.evolve({ renamingTab: null, tabName: null, renamedTab: $.model.renamingTab }).run(rename)
		},
		// Escape keeps the name it had: the one it was given, or none.
		PressedEscapeInTabName: ($) => {
			const id = $.model.renamingTab
			const tab = $.model.browser?.tabs.find((each) => each.id === id)
			return id === null
				? $.model
				: $.evolve({ renamingTab: null, tabName: null, renamedTab: id }).run(
						send(ShellCommand.cases.RenameTab.make({ id, name: tab?.name ?? "" })),
					)
		},
		BlurredTabName: ($) => {
			const rename = endTabRename($.model)
			return rename === null
				? $.model
				: $.evolve({ renamingTab: null, tabName: null, renamedTab: $.model.renamingTab }).run(rename)
		},
		ClickedSpace: ($) => $.run(runAction("EditTheme")),
		EnteredBucket: ($) => $.evolve({ hoveringBucket: true }).run(WaitForHoverIntent.make({})),
		LeftBucket: ($) => $.evolve({ hoveringBucket: false }),
		CompletedHoverIntent: ($) =>
			$.model.hoveringBucket && $.model.browser?.overlay === null
				? $.run(measureBucket(false))
				: $.model,
		ClickedBucket: ($) => $.evolve({ hoveringBucket: false }).run(measureBucket(true)),
		ClickedFeedback: ($) => $.run(runAction("SendFeedback")),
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
	view: (h, model) => {
		const { backdrop } = shownTheme(model.browser)
		return h.div
			.class(
				"app",
				backdrop.scheme === "Dark" ? "theme-dark" : "theme-light",
				model.browser?.sidebarVisible === false && "sidebar-hidden",
				model.browser !== null && model.browser.windowButtons !== "System" && "own-buttons",
				model.browser?.windowButtons === "Hidden" && "no-window-buttons",
				model.browser?.addressBar === "Sidebar" && "address-in-sidebar",
				model.browser?.addressBar === "Unified" && "address-unified",
				model.resizeFrom !== null && "resizing",
				model.splitResize !== null && "resizing-split",
			)
			.style({
				...themeStyle(backdrop),
				"--sidebar-width": `${model.browser?.sidebarWidth ?? SIDEBAR_WIDTH}px`,
			})
			.children(
				Backdrops(h, model.browser),
				model.browser?.addressBar === "TopBar" && TopBar(h, model),
				model.browser?.addressBar === "Unified" && UnifiedBar(h, model),
				Sidebar(h, model),
				h.div
					.class("sidebar-edge")
					.attr("aria-hidden", "true")
					.on("dblclick", AppMessage.DoubleClickedSidebarEdge())
					.onMount(TrackSidebarEdge()),
				h.main
					.class("content")
					.children(
						model.browser !== null && PagePanes(h, model.browser),
						model.browser !== null &&
							activeTab(model.browser) === undefined &&
							EmptyPage(h, model.browser),
					),
			)
	},
})

export const App = AppNoDeps.pipe(
	Component.provide(
		Layer.mergeAll(
			WaitAfterCopy.layer,
			WaitForHoverIntent.layer,
			ExpireSelecting.layer,
			SendShellCommand.layer,
		).pipe(Layer.provideMerge(ShellBridge.layer)),
	),
)
