/**
 * Where a tab dragged from the sidebar, or a link, lands when it is let go over the page: Arc's split drop
 * (`SplitViewController`'s `DropTarget`, `.insertContent` and `.replaceContent`), measured in Arc 1.173.1.
 * Pure, so the HTML overlay, the Rune host and the shell all decide alike, and the geometry is tested
 * without a window.
 *
 * Every point and box is in the page's own space: from its top left corner, y growing down.
 */
import { Match, Schema } from "effect"
import { alongSplit, evenSizes, normalSizes, paneSpans, SPLIT_GAP, SplitOrientation } from "./split.ts"

/**
 * What a drop does: a new pane at `index` among the panes, in a split laid out `orientation` (the split's
 * own, or the one a drop on a lone page's top or bottom gives it), or the page takes the place of the pane
 * at `index`, which goes back to the sidebar as a tab of its own.
 */
export const SplitDropTarget = Schema.TaggedUnion({
	Insert: { index: Schema.Int, orientation: SplitOrientation },
	Replace: { index: Schema.Int },
})
export type SplitDropTarget = typeof SplitDropTarget.Type

/**
 * Next to a docked sidebar the drag still belongs to it: Arc offers nothing over the page's first 25 pt
 * there and opens the region by 50; 40 splits it.
 */
export const SIDEBAR_DROP_BAND = 40

/**
 * In a split, how far in from a pane's sides its edges reach, as a share of its length: Arc opened the
 * region 20 pt in and replaced the pane a quarter of the way in (145 pt of 578); a fifth splits it.
 */
const PANE_EDGE_SHARE = 0.2

/**
 * A link offers a split only this close to a pane's edge (Bark's own; Arc takes no link over the page).
 * Everywhere else the page keeps it, so a link still drops into a page's text field, and a pane is never
 * replaced by one.
 */
export const LINK_EDGE_BAND = 60

export interface Box {
	readonly x: number
	readonly y: number
	readonly width: number
	readonly height: number
}

/** What the page shows while something is dragged over it. */
export interface DropScene {
	/** The page's size: what the panes and the gaps between them share. */
	readonly width: number
	readonly height: number
	/** The panes' shares of the split's length, in order; one share for a page on its own. */
	readonly sizes: ReadonlyArray<number>
	readonly orientation: SplitOrientation
	/** A link, not a tab: only a pane's edges take it. */
	readonly link: boolean
	/** The split takes no more panes, so only a pane's middle (replacing it) is offered. */
	readonly full: boolean
	/** A sidebar is docked against the page's left edge, so the first `SIDEBAR_DROP_BAND` is still its. */
	readonly sidebarLeft: boolean
}

/** Where each pane sits in the page, in order, with `orientation` saying which way they run. */
export const paneBoxes = (
	width: number,
	height: number,
	sizes: ReadonlyArray<number>,
	orientation: SplitOrientation,
): Array<Box> =>
	paneSpans(0, alongSplit(orientation, width, height), sizes, SPLIT_GAP).map((span) =>
		alongSplit(
			orientation,
			{ x: span.x, y: 0, width: span.width, height },
			{ x: 0, y: span.x, width, height: span.width },
		),
	)

/**
 * The shares with the new pane among them: it takes an even share, 1/(n+1), and the others keep their
 * proportions in what is left.
 */
export const sizesWithPane = (sizes: ReadonlyArray<number>, index: number): Array<number> => {
	const count = sizes.length
	const kept = normalSizes(sizes, count).map((size) => (size * count) / (count + 1))
	kept.splice(Math.min(Math.max(0, index), count), 0, 1 / (count + 1))
	return kept
}

/**
 * Where the drop shows itself: the empty pane the panes make room for (an insert), or the pane it would
 * take the place of (a replace).
 */
export const dropBox = (scene: DropScene, target: SplitDropTarget): Box | undefined =>
	Match.valueTags(target, {
		Replace: ({ index }) => paneBoxes(scene.width, scene.height, scene.sizes, scene.orientation)[index],
		Insert: ({ index, orientation }) =>
			paneBoxes(
				scene.width,
				scene.height,
				sizesWithPane(scene.sizes.length === 1 ? evenSizes(1) : scene.sizes, index),
				orientation,
			)[index],
	})

const contains = (box: Box, x: number, y: number, outset = 0) =>
	x >= box.x - outset &&
	x <= box.x + box.width + outset &&
	y >= box.y - outset &&
	y <= box.y + box.height + outset

const distance = (box: Box, x: number, y: number) =>
	Math.hypot(
		Math.max(box.x - x, 0, x - (box.x + box.width)),
		Math.max(box.y - y, 0, y - (box.y + box.height)),
	)

const sameTarget = (a: SplitDropTarget, b: SplitDropTarget) =>
	a._tag === "Insert" && b._tag === "Insert"
		? a.index === b.index && a.orientation === b.orientation
		: a._tag === "Replace" && b._tag === "Replace" && a.index === b.index

/** A lone page's edge nearest the point: the region it opens, how far away it is, and the page's extent across it. */
const nearestEdge = (box: Box, x: number, y: number) => {
	const edges = [
		{
			target: SplitDropTarget.cases.Insert.make({ index: 0, orientation: "Horizontal" }),
			away: x - box.x,
			extent: box.width,
		},
		{
			target: SplitDropTarget.cases.Insert.make({ index: 1, orientation: "Horizontal" }),
			away: box.x + box.width - x,
			extent: box.width,
		},
		{
			target: SplitDropTarget.cases.Insert.make({ index: 0, orientation: "Vertical" }),
			away: y - box.y,
			extent: box.height,
		},
		{
			target: SplitDropTarget.cases.Insert.make({ index: 1, orientation: "Vertical" }),
			away: box.y + box.height - y,
			extent: box.height,
		},
	]
	return edges.reduce((best, edge) => (edge.away < best.away ? edge : best))
}

/**
 * What a drag at `x`, `y` proposes, or `undefined` where it proposes nothing and the page (or the sidebar)
 * keeps it. `current` is the proposal shown now, which keeps the drag while the pointer stays on the region
 * it opened, so the region does not flip back and forth as the panes make room for it.
 *
 * Arc 1.173.1, measured: on a lone page the edge nearest the pointer decides, its left or right side by
 * side, its top or bottom stacked. In a split the pane under the pointer has an edge along the split, a
 * fifth of it, at each end: the first opens the region before the pane, the other after it, and the gap
 * between two panes opens it there. The rest of the pane, its top and bottom too, is replaced; a split
 * keeps its direction. A split of four takes no more panes.
 */
export const proposeSplitDrop = (
	scene: DropScene,
	x: number,
	y: number,
	current: SplitDropTarget | null,
): SplitDropTarget | undefined => {
	const page = { x: 0, y: 0, width: scene.width, height: scene.height }
	const count = scene.sizes.length
	if (count === 0 || !contains(page, x, y)) return undefined
	if (scene.sidebarLeft && x < SIDEBAR_DROP_BAND) return undefined
	const panes = paneBoxes(scene.width, scene.height, scene.sizes, scene.orientation)
	const region =
		current === null ? undefined : current._tag === "Insert" ? dropBox(scene, current) : undefined
	if (!scene.full && current !== null && region !== undefined && contains(region, x, y, SPLIT_GAP / 2)) {
		// A lone page's region reaches its middle, so a drag that crossed the middle on its way to another
		// edge would keep the region it opened first: reaching another edge's band wins.
		const only = panes[0]
		if (count === 1 && only !== undefined) {
			const edge = nearestEdge(only, x, y)
			if (
				edge.away <= edge.extent * PANE_EDGE_SHARE &&
				(!scene.link || edge.away <= LINK_EDGE_BAND) &&
				!sameTarget(edge.target, current)
			)
				return edge.target
		}
		return current
	}
	// The pane under the pointer, or in a gap the nearest one.
	const nearest = panes
		.map((box, index) => ({ box, index, away: distance(box, x, y) }))
		.reduce<{ box: Box; index: number; away: number } | undefined>(
			(best, each) => (best === undefined || each.away < best.away ? each : best),
			undefined,
		)
	if (nearest === undefined || nearest.away > SPLIT_GAP) return undefined
	const { box, index } = nearest
	if (count === 1) {
		const edge = nearestEdge(box, x, y)
		return scene.link && edge.away > LINK_EDGE_BAND ? undefined : edge.target
	}
	const length = alongSplit(scene.orientation, box.width, box.height)
	const along = alongSplit(scene.orientation, x - box.x, y - box.y)
	const edge = scene.link ? Math.min(length * PANE_EDGE_SHARE, LINK_EDGE_BAND) : length * PANE_EDGE_SHARE
	const insert = (at: number) =>
		scene.full
			? undefined
			: SplitDropTarget.cases.Insert.make({ index: at, orientation: scene.orientation })
	if (along < edge) return insert(index)
	if (along > length - edge) return insert(index + 1)
	return scene.link ? undefined : SplitDropTarget.cases.Replace.make({ index })
}

/**
 * A link dropped at `x`, `y` in a tab's page of `width` by `height`, which the page asks to open in Split
 * View where the drop lands. Decoded from what the page said, which its own scripts could shape.
 */
export const SplitLink = Schema.TaggedStruct("Drop", {
	url: Schema.String,
	x: Schema.Finite,
	y: Schema.Finite,
	width: Schema.Finite,
	height: Schema.Finite,
})
export type SplitLink = typeof SplitLink.Type

/**
 * Where a link dropped in pane `pane` of the page lands (`SplitLink.Drop`). The page takes a drop within
 * `LINK_EDGE_BAND` of its edge in its own CSS pixels (`split-link-page.ts`), and whatever it takes opens
 * somewhere, so the same band decides here, and no drop is lost between the page and the shell. On a lone
 * page the nearest edge decides, as a tab's. In a split the drop opens a pane beside its own, on the side
 * of the half it is in, even at an edge across the split, which keeps its direction. A link only ever
 * opens a pane, so this is an insert, or nothing in the middle of the page or with no room.
 */
export const linkDropTarget = (
	scene: Omit<DropScene, "link" | "sidebarLeft">,
	pane: number,
	dropped: { readonly x: number; readonly y: number; readonly width: number; readonly height: number },
): Extract<SplitDropTarget, { _tag: "Insert" }> | undefined => {
	const box = paneBoxes(scene.width, scene.height, scene.sizes, scene.orientation)[pane]
	const { x, y, width, height } = dropped
	if (box === undefined || scene.full || width <= 0 || height <= 0) return undefined
	if (Math.min(x, y, width - x, height - y) > LINK_EDGE_BAND) return undefined
	// The page's point in its pane: a zoomed page has more or fewer pixels than its pane.
	const fx = x / width
	const fy = y / height
	if (scene.sizes.length === 1)
		return nearestEdge(box, box.x + fx * box.width, box.y + fy * box.height).target
	const along = alongSplit(scene.orientation, fx, fy)
	return SplitDropTarget.cases.Insert.make({
		index: along < 0.5 ? pane : pane + 1,
		orientation: scene.orientation,
	})
}
