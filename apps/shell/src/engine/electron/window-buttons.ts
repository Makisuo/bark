import type { HostWindow, WindowOptions } from "@bark/engine"
import type { BaseWindow } from "electron"

/** Showing the traffic lights resets their AppKit frames even when Electron still reports
 * the requested position. Reapply the position after every reveal, including at the same offset. */
export const macWindowButtons = (
	window: Pick<BaseWindow, "setWindowButtonVisibility" | "setWindowButtonPosition">,
	origin: WindowOptions["buttons"],
): HostWindow["setWindowButtons"] => {
	let shown: boolean | undefined
	let offset = 0
	let wasSliding = false
	return (visible, offsetX, sliding) => {
		const changed = shown !== visible
		if (changed) {
			window.setWindowButtonVisibility(visible)
			shown = visible
			// macOS can keep its sharing indicator beside the hidden traffic lights.
			if (!visible && offset !== 0) window.setWindowButtonPosition(origin)
		}
		if (!visible || (!changed && offset === offsetX && wasSliding === sliding)) return

		const x = origin.x + offsetX
		// Horizontal moves leave AppKit's group hover area behind. A titlebar height
		// change invalidates it. Restore the inset in the same turn, before painting.
		if (!sliding) window.setWindowButtonPosition({ x, y: origin.y + 1 })
		window.setWindowButtonPosition({ x, y: origin.y })
		offset = offsetX
		wasSliding = sliding
	}
}
