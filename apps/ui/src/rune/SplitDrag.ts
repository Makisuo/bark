import { type BrowserState, dropBox, ShellCommand, type SplitDropTarget } from "@bark/protocol"
import { Equal } from "effect"
import { dropSceneOf, dropTargetAt } from "../SplitDrop.ts"
import type { Input, Node } from "./Host.ts"

/**
 * Lays out the overlay's drop parts over the page, `w` by `h`: the surface fills it, and the preview is
 * where the drop would land (`dropBox`), an empty pane to open or the pane it would take the place of.
 */
export function splitDragStyle(
	n: Node,
	a: Record<string, string>,
	w: number,
	h: number,
	state: BrowserState | null,
) {
	if (!n.parent?.has("split-drop") || state?.overlay?._tag !== "SplitDrop") return false
	const { tab, target } = state.overlay
	let box = { x: 0, y: 0, width: w, height: h }
	if (n.has("split-drop-preview")) {
		const placed = target === null ? undefined : dropBox(dropSceneOf(state, tab, w, h), target)
		if (placed === undefined) return false
		box = placed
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
export function splitDrag(state: () => BrowserState, send: (command: ShellCommand) => void) {
	let shown: SplitDropTarget | null = null
	return (event: typeof Input.Type) => {
		const { kind, x, y, rect, value } = event
		if (kind === "dragstart" || kind === "dragend") shown = null
		if (kind !== "dragover" && kind !== "drop") return
		const browser = state()
		const dragged = browser.overlay?._tag === "SplitDrop" ? browser.overlay.tab : null
		const target =
			(kind === "dragover" || kind === "drop") &&
			value === "split-panes" &&
			dragged !== null &&
			x !== undefined &&
			y !== undefined &&
			rect !== undefined
				? dropTargetAt(browser, { x, y, width: rect[2], height: rect[3] })
				: null
		if (kind === "drop" && dragged !== null && target !== null) {
			shown = null
			send(ShellCommand.cases.DropInSplit.make({ id: dragged, target }))
			return
		}
		if (dragged === null || Equal.equals(target, shown)) return
		shown = target
		send(ShellCommand.cases.HoverSplitDrop.make({ target }))
	}
}
