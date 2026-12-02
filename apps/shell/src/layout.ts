import { CONTENT_INSET, SIDEBAR_WIDTH } from "@bark/protocol"

export interface Bounds {
	readonly x: number
	readonly y: number
	readonly width: number
	readonly height: number
}

/** Where the active tab sits in a window of this content size: right of the sidebar, inset on the rest. */
export const tabBounds = (width: number, height: number): Bounds => ({
	x: SIDEBAR_WIDTH,
	y: CONTENT_INSET,
	width: Math.max(0, width - SIDEBAR_WIDTH - CONTENT_INSET),
	height: Math.max(0, height - CONTENT_INSET * 2),
})
