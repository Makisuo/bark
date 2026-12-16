/**
 * The link preview (`LinkPreview.ts`) as Rune draws it in the overlay's view: Arc's capsule, 24 tall and
 * round, in a dark shade of the space's colour with a white rim at 20%, its 12 point medium words 10 in from
 * its ends. Fitted around the capsule (`linkPreviewBounds` in the shell), the view has it 6 in from its
 * bottom left corner; over the whole window, as a capture draws it, it is in the bottom left corner of the
 * page it is over.
 */
import {
	type BrowserState,
	LINK_PREVIEW_BRIGHT,
	LINK_PREVIEW_DIM,
	LINK_PREVIEW_FONT_SIZE,
	LINK_PREVIEW_HEIGHT,
	LINK_PREVIEW_INSET,
	LINK_PREVIEW_PADDING,
} from "@bark/protocol"
import type { Node } from "./Host.ts"

type Size = { width: number; height: number }

/** A part of the link preview. `a` holds what the panels' shared recipes gave it. */
export function linkPreviewStyle(
	n: Node,
	a: Record<string, string>,
	{ width: w, height: h }: Size,
	state: BrowserState | null,
) {
	const classes = n.style?.classes ?? []
	const has = (name: string) => classes.includes(name)
	if (has("link-preview")) {
		const fitted = h <= LINK_PREVIEW_HEIGHT + LINK_PREVIEW_INSET * 2 + 1
		const frame = state?.linkPreview?.frame
		const left = fitted || frame === undefined ? LINK_PREVIEW_INSET : frame.x + LINK_PREVIEW_INSET
		const bottom = fitted || frame === undefined ? h : frame.y + frame.height
		const room = (fitted || frame === undefined ? w : frame.width) - LINK_PREVIEW_INSET * 2
		Object.assign(a, {
			absolute: "1",
			left: String(left),
			top: String(bottom - LINK_PREVIEW_INSET - LINK_PREVIEW_HEIGHT),
			axis: "row",
			align: "center",
			height: String(LINK_PREVIEW_HEIGHT),
			maxWidth: String(Math.max(0, room)),
			"padding-left": String(LINK_PREVIEW_PADDING),
			"padding-right": String(LINK_PREVIEW_PADDING),
			radius: String(LINK_PREVIEW_HEIGHT / 2),
			fill: n.attrs.get("data-fill") ?? "#121212",
			ring: "#ffffff33",
			ringWidth: "1",
			size: String(LINK_PREVIEW_FONT_SIZE),
			weight: "500",
			clip: "1",
		})
		delete a.shadow
	}
	if (has("link-preview-dim")) Object.assign(a, { color: LINK_PREVIEW_DIM, shrink: "0" })
	if (has("link-preview-bright")) Object.assign(a, { color: LINK_PREVIEW_BRIGHT })
	if (has("link-preview-address")) Object.assign(a, { shrink: "1" })
}
