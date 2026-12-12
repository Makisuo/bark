/**
 * The work the browser UI's root does on its own elements (`App.ts`): following drags of the sidebar's
 * edge and a split's dividers, swiping between profiles, telling which tabs are out of view, selecting
 * at once on a click, and hiding the extensions that are not pinned.
 */
import { ProfileId, ShellCommand, SPLIT_GAP, SplitId, TabId } from "@bark/protocol"
import { Component, Mount } from "@effect/ui"
import { Effect, Match, Queue, Schema, Stream } from "effect"
import { reducedMotion } from "../motion.ts"
import { ShellBridge } from "../ShellBridge.ts"
import {
	IDLE,
	quiet,
	shownOffset,
	SWIPE_QUIET_MS,
	type SwipeContext,
	type SwipeOutcome,
	type SwipeState,
	wheel,
} from "../swipe.ts"
import { AppMessage } from "./def.ts"

/** Sample only while native traffic lights need to follow the sheet. No separate animation clock. */
export const TrackSidebarSlide = Mount.make(
	"TrackSidebarSlide",
	{ args: { nativeButtons: Schema.Boolean } },
	(node: HTMLDivElement, initial, changes) =>
		Effect.gen(function* () {
			const bridge = yield* ShellBridge
			let track = initial.nativeButtons
			let frame = 0
			let last: number | undefined
			const report = (finished: boolean) => {
				const offset = Math.round(node.getBoundingClientRect().x)
				if (finished || offset !== last)
					bridge.sendNow(ShellCommand.cases.SidebarSlide.make({ offset, finished }))
				last = offset
			}
			const sample = () => {
				if (!track) return
				report(false)
				frame = requestAnimationFrame(sample)
			}
			const transition = (event: TransitionEvent) => {
				if (event.target !== node || event.propertyName !== "transform") return
				cancelAnimationFrame(frame)
				if (event.type === "transitionend") report(true)
				if (event.type === "transitionrun") sample()
			}
			const events = ["transitionrun", "transitionend", "transitioncancel"] as const
			yield* Effect.acquireRelease(
				Effect.sync(() => {
					for (const name of events) node.addEventListener(name, transition)
				}),
				() =>
					Effect.sync(() => {
						cancelAnimationFrame(frame)
						for (const name of events) node.removeEventListener(name, transition)
					}),
			)
			yield* Stream.runForEach(changes, (next) =>
				Effect.sync(() => {
					track = next.nativeButtons
				}),
			).pipe(Effect.forkScoped)
			return Component.noop
		}),
)

/**
 * Follows a drag of the sidebar's edge: the press, how far the pointer has moved since, and the release.
 * The edge captures the pointer, so the drag keeps reporting wherever the pointer goes.
 */
export const TrackSidebarEdge = Mount.makeStream("TrackSidebarEdge", { args: {} }, (node: HTMLDivElement) =>
	Stream.callback<AppMessage>((queue) =>
		Effect.acquireRelease(
			Effect.sync(() => {
				let startX: number | null = null
				const down = (event: PointerEvent) => {
					if (event.button !== 0) return
					node.setPointerCapture(event.pointerId)
					// The right panel moves under the pointer as it grows.
					startX = event.screenX
					Queue.offerUnsafe(queue, AppMessage.PressedSidebarEdge())
				}
				const move = (event: PointerEvent) => {
					if (startX === null) return
					Queue.offerUnsafe(queue, AppMessage.DraggedSidebarEdge({ dx: event.screenX - startX }))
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
export const TrackSplitDivider = Mount.makeStream(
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

/** The shortest a released swipe takes to settle, however fast the flick. */
const SETTLE_MIN_MS = 200

/**
 * Panes released slower than this (px/ms), or less than `SETTLE_MIN_DISTANCE` px from where they land,
 * settle on the curve's own time: there is no flick to carry on.
 */
const SETTLE_MIN_VELOCITY = 0.05

const SETTLE_MIN_DISTANCE = 1

/**
 * How long panes released at `velocity` (px/ms) take to travel `distance` px on `SETTLE_EASE`, so they
 * leave the fingers at the speed the fingers went instead of jumping to the curve's own.
 */
const settleDuration = (distance: number, velocity: number) => {
	if (
		distance < SETTLE_MIN_DISTANCE ||
		Math.sign(velocity) !== Math.sign(distance) ||
		Math.abs(velocity) < SETTLE_MIN_VELOCITY
	)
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
export const SwipeProfiles = Mount.makeStream(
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
export const TrackOffScreenTabs = Mount.makeStream(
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
export const SelectAtOnce = Mount.makeStream("SelectAtOnce", { args: {} }, (node: HTMLElement) =>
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
