import {
	type BrowserState,
	dropBox,
	ShellCommand,
	SIDEBAR_DROP_BAND,
	splitOf,
	type SplitDropTarget,
} from "@bark/protocol"
import { Effect, Equal, FiberHandle } from "effect"
import { dropSceneOf, dropTargetAt } from "../SplitDrop.ts"
import { NativeClass } from "../native-contract.ts"
import type { Input, Node } from "./Host.ts"

export type SplitPointer = { readonly x: number; readonly y: number } | null

/** Fit a page-shaped miniature inside the overlay, held slightly above its centre. */
const carriedBox = (w: number, h: number, point: SplitPointer) => {
	const scale = Math.min(0.56, 440 / w, 320 / h)
	const width = Math.round(w * scale)
	const height = Math.round(h * scale)
	return {
		x: Math.round(Math.max(0, Math.min(w - width, (point?.x ?? 0) - width * 0.47))),
		y: Math.round(Math.max(0, Math.min(h - height, (point?.y ?? 0) - height * 0.38))),
		width,
		height,
	}
}

/**
 * The hit surface always fills the page. The card follows the pointer until it takes the
 * same bounds as the proposed pane, so the drop target stays stable while the preview moves.
 */
export function splitDragStyle(
	n: Node,
	a: Record<string, string>,
	w: number,
	h: number,
	state: BrowserState | null,
	pointer: SplitPointer = null,
) {
	if (!n.parent?.has("split-drop") || state?.overlay?._tag !== "SplitDrop") return false
	const { tab, target } = state.overlay
	let box = { x: 0, y: 0, width: w, height: h }
	if (n.has(NativeClass.splitDropCard)) {
		const docked = target && dropBox(dropSceneOf(state, tab, w, h), target)
		box = docked ?? carriedBox(w, h, pointer)
		a.clip = "1"
		if (!docked) {
			if (!pointer) a.hidden = "1"
		} else {
			a.settle = "1"
			delete a.shadow
		}
	} else if (n.has("split-drop-preview")) {
		const placed = target === null ? undefined : dropBox(dropSceneOf(state, tab, w, h), target)
		if (placed === undefined) return false
		box = placed
		if (!splitOf(state.splits, state.activeTabId)) {
			a.align = "end"
			a["padding-bottom"] = String(Math.min(28, Math.round(box.height * 0.1)))
			a.snapshot = "1"
		}
		a.radius = "10"
	} else if (!n.has("split-drop-surface")) return false
	Object.assign(a, {
		absolute: "1",
		left: String(box.x),
		top: String(box.y),
		width: String(box.width),
		height: String(box.height),
	})
	return true
}

// The drag stays captured by the main window, which reports it over the page's place (`split-panes`).
// The shell hears only where the drop would land when that changes, never raw motion for every frame.
export const splitDrag = Effect.fnUntraced(function* (
	state: () => BrowserState,
	send: (command: ShellCommand) => void,
	move?: (pointer: SplitPointer) => void,
	onChange?: (listener: () => void) => () => void,
) {
	const delay = yield* FiberHandle.makeRuntime<never, never, void>()
	let entering = true
	let waiting = false
	const cancel = () => {
		if (waiting) delay(Effect.void)
		waiting = false
	}
	let shown: SplitDropTarget | null = null
	// A move can share a native read with dragstart. Keep its position until BeganTabDrag
	// opens the overlay, even if the pointer stops there and never sends another move.
	let pending: typeof Input.Type | undefined
	const route = (event: typeof Input.Type) => {
		const { kind, x, y, rect, value } = event
		if (kind === "dragstart" || kind === "dragend" || kind === "drop") {
			pending = undefined
			cancel()
			entering = true
			shown = null
			move?.(null)
		}
		if (kind !== "dragover") return
		const browser = state()
		const dragged = browser.overlay?._tag === "SplitDrop" ? browser.overlay.tab : null
		pending = dragged === null && value === "split-panes" ? event : undefined
		const point =
			value === "split-panes" &&
			dragged !== null &&
			x !== undefined &&
			y !== undefined &&
			rect !== undefined
				? { x, y, width: rect[2], height: rect[3] }
				: null
		const target = point ? dropTargetAt(browser, point) : null
		const lone = dragged !== null && !splitOf(browser.splits, browser.activeTabId)
		move?.(lone ? point : null)
		// Crossing the left edge from the sidebar should not resize the page on the way
		// to another edge, or to the middle of a split's first pane, which the new pane's
		// place would cover. A quick release still commits immediately.
		if (
			entering &&
			dragged !== null &&
			target?._tag === "Insert" &&
			target.orientation === "Horizontal" &&
			target.index === 0
		) {
			if (!waiting) {
				waiting = true
				delay(
					Effect.delay(
						Effect.sync(() => {
							waiting = false
							const overlay = state().overlay
							if (overlay?._tag !== "SplitDrop" || overlay.tab !== dragged) return
							entering = false
							shown = target
							send(ShellCommand.cases.HoverSplitDrop.make({ target }))
						}),
						210,
					),
				)
			}
			return
		}
		cancel()
		if (!point) entering = true
		else if (target || point.x >= SIDEBAR_DROP_BAND) entering = false
		if (dragged === null || Equal.equals(target, shown)) return
		shown = target
		send(ShellCommand.cases.HoverSplitDrop.make({ target }))
	}
	if (onChange) {
		const stop = onChange(() => {
			if (pending && state().overlay?._tag === "SplitDrop") route(pending)
		})
		yield* Effect.addFinalizer(() => Effect.sync(stop))
	}
	return route
})
