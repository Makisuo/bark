import { type BrowserState, splitOf, SPLIT_GAP } from "@bark/protocol"
import { Renderer } from "@effect/ui"
import { Effect, FiberHandle } from "effect"
import { IDLE, quiet, shownOffset, wheel, SWIPE_QUIET_MS, type SwipeState, type SwipeStep } from "../swipe.ts"
import { steppedIndex, WHEEL_IDLE, WHEEL_LINE_POINTS, wheelStep, type WheelSpaces } from "../space-switch.ts"
import { App } from "../App.ts"
import { AppMessage } from "../app/def.ts"
import { ShellBridge } from "../ShellBridge.ts"
import { runeHost, type Input, type Patch } from "./Host.ts"
import type { Launch } from "./Widgets.ts"

export const mountShell = (write: (patch: Patch) => void, widgetDir?: string | Launch) =>
	Effect.gen(function* () {
		const bridge = yield* ShellBridge
		let browser: () => BrowserState | null = () => null
		const host = runeHost(() => browser(), write, bridge.sendNow, undefined, widgetDir)
		yield* Effect.addFinalizer(() => Effect.sync(host.dispose))
		const root = yield* Renderer.mount(App, {}, host.root).pipe(Effect.provide(host.layer))
		browser = () => root.model()?.browser ?? null
		let gesture: SwipeState = IDLE
		// The gesture's quiet wait and the slide's release, each replacing the one before, in the shell's scope.
		const quietly = yield* FiberHandle.makeRuntime<never, never, void>()
		const releasing = yield* FiberHandle.makeRuntime<never, never, void>()
		const after = (ms: number, then: () => void) => Effect.delay(Effect.sync(then), ms)
		const swipe = (state: BrowserState, dx: number, dy: number) => {
			const index = state.profiles.findIndex((p) => p.id === state.activeProfileId)
			if (index < 0 || state.profiles.length < 2) return
			const ctx = { index, count: state.profiles.length, width: state.sidebarWidth }
			const apply = ({ state: next, outcome }: SwipeStep) => {
				gesture = next
				if (outcome._tag === "Follow") {
					releasing(Effect.void)
					host.slide({
						origin: index,
						position: index - shownOffset(outcome.offset, ctx) / ctx.width,
						settle: false,
					})
					return
				}
				if (outcome._tag !== "Land") return
				host.slide({ origin: index, position: outcome.index, settle: true })
				releasing(after(380, () => host.slide()))
				if (outcome.index === index) return
				const target = state.profiles[outcome.index]
				if (target && browser()?.activeProfileId === state.activeProfileId)
					root.send(AppMessage.SwipedToProfile({ id: target.id }))
			}
			quietly(Effect.void)
			apply(wheel(gesture, { dx, dy, at: performance.now() }, ctx))
			quietly(after(SWIPE_QUIET_MS, () => apply(quiet(gesture, ctx))))
		}
		let wheeled: WheelSpaces = WHEEL_IDLE
		// A notched mouse wheel turned sideways, or with Shift, goes to the next or previous profile a line at a
		// time, as Arc's does; a trackpad's swipe follows the fingers instead.
		const wheelToProfile = (state: BrowserState, dx: number) => {
			const next = wheelStep(wheeled, dx / WHEEL_LINE_POINTS, performance.now())
			wheeled = next.state
			const index = state.profiles.findIndex((p) => p.id === state.activeProfileId)
			const to = steppedIndex(index, state.profiles.length, next.step)
			const target = to === null ? undefined : state.profiles[to]
			if (target !== undefined) root.send(AppMessage.TurnedWheelToProfile({ id: target.id }))
		}
		const input = (event: typeof Input.Type) => {
			const state = browser()
			if (event.kind === "swipe" && state) {
				if (event.precise === false) wheelToProfile(state, event.x ?? 0)
				else swipe(state, event.x ?? 0, event.y ?? 0)
				return true
			}
			// A drag over no place that takes it (the page, or past the window) is the native side's id 0.
			if (event.kind === "dragover" && event.id === 0) {
				root.send(AppMessage.DraggedOverNothing())
				return true
			}
			if (event.kind.startsWith("split") && state) {
				const split = splitOf(state.splits, state.activeTabId)
				const index = host.dividerIndex(event.id)
				if (event.kind === "splitEnd") root.send(AppMessage.ReleasedSplitDivider())
				else if (!split || index < 0) return false
				else if (event.kind === "splitStart")
					root.send(AppMessage.PressedSplitDivider({ id: split.id, index }))
				else if (event.kind === "split") {
					// A stacked split's dividers move up and down, along its height.
					const vertical = split.orientation === "Vertical"
					const length = (vertical ? event.height : event.width) ?? 0
					root.send(
						AppMessage.DraggedSplitDivider({
							dx: (vertical ? event.y : event.x) ?? 0,
							room: Math.max(1, length - (split.tabs.length - 1) * SPLIT_GAP),
						}),
					)
				}
				return true
			}
			if (event.kind === "resizeStart")
				root.send(AppMessage.PressedSidebarEdge({ at: event.at ?? performance.now() }))
			else if (event.kind === "resize")
				root.send(
					AppMessage.DraggedSidebarEdge({ dx: event.x ?? 0, at: event.at ?? performance.now() }),
				)
			else if (event.kind === "resizeEnd") root.send(AppMessage.ReleasedSidebarEdge())
			else return host.input(event)
			return true
		}
		// What the window takes in, and a way to send it the whole tree again when it lost a patch.
		return Object.assign(input, { resync: host.resync })
	})
