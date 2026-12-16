import { Match } from "effect"
import {
	alongSplit,
	CONTENT_INSET,
	LINK_PREVIEW_HEIGHT,
	LINK_PREVIEW_INSET,
	LINK_PREVIEW_PADDING,
	type LinkPreview,
	linkPreviewWords,
	PEEK_HEADER_HEIGHT,
	paneSpans,
	SIDE_PANEL_HEADER_HEIGHT,
	SIDE_PANEL_WIDTH,
	SPLIT_GAP,
	type SplitOrientation,
	type WindowButtons,
} from "@bark/protocol"

/**
 * Who draws the window's buttons (`BrowserState.windowButtons`). Where the UI draws its own (`drawn`: off
 * macOS) the user can hide them; macOS's traffic lights stay, and the sidebar stands in for them only in
 * full screen, where macOS hides them.
 */
export const windowButtonsOf = (window: {
	readonly drawn: boolean
	readonly shown: boolean
	readonly fullScreen: boolean
}): WindowButtons => {
	if (window.drawn) return window.shown ? "Windows" : "Hidden"
	return window.fullScreen ? "FullScreen" : "System"
}

export interface Bounds {
	readonly x: number
	readonly y: number
	readonly width: number
	readonly height: number
}

/**
 * Where the active tab sits in a window of this content size when its left edge is at `left`: the
 * sidebar's width when it shows, the inset when it is hidden, and in between while it animates. Its top
 * is at `top`, under the top bar when there is one (`pageTopOf`). Square (`squarePage`), it runs to the
 * window's right and bottom edges.
 */
export const tabBounds = (
	width: number,
	height: number,
	left: number,
	top: number,
	inset: number = CONTENT_INSET,
): Bounds => {
	const x = Math.round(left)
	return {
		x,
		y: top,
		width: Math.max(0, width - x - inset),
		height: Math.max(0, height - top - inset),
	}
}

/** A tab's page's corners, within the window's inset. */
export const PAGE_RADIUS = 10

/**
 * In full screen with the sidebar hidden, the page fills the screen, square, as Arc's does: no inset
 * around it, and no rounded corners. Under a top bar it still starts below the bar.
 */
export const squarePage = (fullScreen: boolean, sidebarVisible: boolean) => fullScreen && !sidebarVisible

/** Where the page's left edge rests with the sidebar hidden: at the screen's edge in full screen. */
export const hiddenLeft = (fullScreen: boolean) => (fullScreen ? 0 : CONTENT_INSET)

/** The page's top, given the address bar's (`pageTopOf`): square, the inset above it goes. */
export const squareTop = (top: number, square: boolean) => (square && top === CONTENT_INSET ? 0 : top)

/**
 * The page's place `area` shared with an extension's side panel, docked at its right, `SIDE_PANEL_WIDTH`
 * wide past a split's gap: the tabs' place, the panel's card (which the UI draws, header and all) from
 * `top` down to the place's foot, and the panel's page under the header. The card starts higher than the
 * page under the top bar, which then stops short of it. A place too narrow for both leaves the tabs none.
 */
export const sidePanelBounds = (
	area: Bounds,
	top: number,
): { readonly tabs: Bounds; readonly card: Bounds; readonly page: Bounds } => {
	const width = Math.min(SIDE_PANEL_WIDTH, area.width)
	const bottom = area.y + area.height
	const card = { x: area.x + area.width - width, y: top, width, height: Math.max(0, bottom - top) }
	return {
		tabs: { ...area, width: Math.max(0, area.width - width - SPLIT_GAP) },
		card,
		page: {
			x: card.x,
			y: card.y + SIDE_PANEL_HEADER_HEIGHT,
			width: card.width,
			height: Math.max(0, card.height - SIDE_PANEL_HEADER_HEIGHT),
		},
	}
}

/** The find bar's size in CSS pixels, as `.find-bar` in the UI's `styles.css` draws it. */
const FIND_BAR_WIDTH = 340
const FIND_BAR_HEIGHT = 44
/** The clear room around the bar in its view, for its shadow: `.find-bar`'s `inset`. */
const FIND_SHADOW_ROOM = 16
/** How far the bar sits in from the tab's top and right edges. */
const FIND_BAR_INSET = 12

/**
 * Where the overlay's view goes while it shows the find bar: just around the bar, at the top right of the
 * tab at `tab`, so the rest of the page keeps the pointer. Its shadow room hangs over the tab's edge, onto the
 * UI's view, where the view is transparent. In a tab too narrow for it the bar keeps its size
 * and lines up with the tab's left edge.
 */
export const findBounds = (tab: Bounds): Bounds => {
	const width = FIND_BAR_WIDTH + FIND_SHADOW_ROOM * 2
	const right = tab.x + tab.width - FIND_BAR_INSET + FIND_SHADOW_ROOM
	return {
		x: Math.round(Math.max(tab.x - FIND_SHADOW_ROOM, right - width)),
		y: Math.round(tab.y + FIND_BAR_INSET - FIND_SHADOW_ROOM),
		width,
		height: FIND_BAR_HEIGHT + FIND_SHADOW_ROOM * 2,
	}
}

/** A toast's size in CSS pixels, as `.toast` in the UI's `styles.css` draws it at its widest. */
const TOAST_WIDTH = 280
const TOAST_HEIGHT = 40
/** The clear room around the toast in its view, for its shadow and its rise. */
const TOAST_SHADOW_ROOM = 16
/** How far the toast sits up from the tab's bottom edge. */
const TOAST_INSET = 16

/**
 * Where the overlay's view goes while it shows a toast: just around it, centred at the bottom of the tab
 * at `tab`, so the rest of the page keeps the pointer.
 */
export const toastBounds = (tab: Bounds): Bounds => {
	const width = TOAST_WIDTH + TOAST_SHADOW_ROOM * 2
	const height = TOAST_HEIGHT + TOAST_SHADOW_ROOM * 2
	return {
		x: Math.round(tab.x + (tab.width - width) / 2),
		y: Math.round(tab.y + tab.height - TOAST_INSET - TOAST_HEIGHT - TOAST_SHADOW_ROOM),
		width,
		height,
	}
}

/** About how wide a character of the link preview's 12 point medium text is, to fit its view around it. */
const LINK_PREVIEW_CHARACTER = 7

/**
 * Where the overlay's view goes while it draws the link preview, on a host that does not draw it itself:
 * just around the capsule in the bottom left corner of the page it is over, so the rest of the page keeps
 * the pointer. Its words are measured roughly, and the capsule cuts them short in the middle where the
 * page is too narrow for them.
 */
export const linkPreviewBounds = (preview: LinkPreview): Bounds => {
	const { lead, emphasis, trail } = linkPreviewWords(preview)
	const { frame } = preview
	const words = (lead.length + emphasis.length + trail.length) * LINK_PREVIEW_CHARACTER
	const room = Math.max(0, frame.width - LINK_PREVIEW_INSET * 2)
	const width = Math.min(room, words + LINK_PREVIEW_PADDING * 2) + LINK_PREVIEW_INSET * 2
	const height = LINK_PREVIEW_HEIGHT + LINK_PREVIEW_INSET * 2
	return { x: frame.x, y: frame.y + frame.height - height, width: Math.round(width), height }
}

/** The zoom readout's size in CSS pixels, as `.toast.zoom` in the UI's `styles.css` draws it at its widest. */
const ZOOM_TOAST_WIDTH = 120
const ZOOM_TOAST_HEIGHT = 32
/** How far the zoom readout stands in from the tab's top right corner. */
const ZOOM_TOAST_INSET = 12

/**
 * Where the overlay's view goes while it shows the zoom readout: just around it, at the top right of the
 * tab at `tab`, as Arc's sits, so the rest of the page keeps the pointer.
 */
export const zoomToastBounds = (tab: Bounds): Bounds => {
	const width = ZOOM_TOAST_WIDTH + TOAST_SHADOW_ROOM * 2
	const right = tab.x + tab.width - ZOOM_TOAST_INSET + TOAST_SHADOW_ROOM
	return {
		x: Math.round(Math.max(tab.x - TOAST_SHADOW_ROOM, right - width)),
		y: Math.round(tab.y + ZOOM_TOAST_INSET - TOAST_SHADOW_ROOM),
		width,
		height: ZOOM_TOAST_HEIGHT + TOAST_SHADOW_ROOM * 2,
	}
}

/** How far Peek's card stands in from the tab it floats over, at most, on each side. */
const PEEK_MARGIN = 48
/** Peek's card is never wider than this: past it, a page reads better as a tab. */
const PEEK_MAX_WIDTH = 1180

/**
 * Where Peek floats over the tab at `tab`: its card, centred over the tab and stood in from its edges,
 * and the page inside it, under the card's header.
 */
export const peekBounds = (tab: Bounds): { readonly card: Bounds; readonly page: Bounds } => {
	const margin = Math.min(PEEK_MARGIN, Math.round(tab.width * 0.06))
	const width = Math.max(0, Math.min(PEEK_MAX_WIDTH, tab.width - margin * 2))
	const card = {
		x: tab.x + Math.round((tab.width - width) / 2),
		y: tab.y + Math.round(margin / 2),
		width,
		height: Math.max(0, tab.height - margin),
	}
	return {
		card,
		page: {
			x: card.x,
			y: card.y + PEEK_HEADER_HEIGHT,
			width: card.width,
			height: Math.max(0, card.height - PEEK_HEADER_HEIGHT),
		},
	}
}

/** Where a Little Arc's page sits in its window: under the toolbar, inset from the other edges. */
export const littleArcPageBounds = (width: number, height: number, toolbar: number): Bounds => ({
	x: CONTENT_INSET,
	y: toolbar,
	width: Math.max(0, width - CONTENT_INSET * 2),
	height: Math.max(0, height - toolbar - CONTENT_INSET),
})

const lerp = (from: number, to: number, t: number) => Math.round(from + (to - from) * t)

const lerpBounds = (from: Bounds, to: Bounds, t: number): Bounds => ({
	x: lerp(from.x, to.x, t),
	y: lerp(from.y, to.y, t),
	width: lerp(from.width, to.width, t),
	height: lerp(from.height, to.height, t),
})

/**
 * A Little Arc part way (`t`, eased, from 0 to 1) through growing into the main window, as Arc's does on
 * Open in Bark: its content on screen goes from `from` to the main window's, `to`, and its page from its
 * place under the toolbar to the active tab's place there (left edge at `left`, top at `top`). At 1 the page is the
 * size and in the place it has as a tab, so moving it into the main window needs no new layout.
 */
export const littleArcGrowth = (
	from: Bounds,
	to: Bounds,
	toolbar: number,
	left: number,
	top: number,
	t: number,
): { readonly window: Bounds; readonly page: Bounds } => ({
	window: lerpBounds(from, to, t),
	page: lerpBounds(
		littleArcPageBounds(from.width, from.height, toolbar),
		tabBounds(to.width, to.height, left, top),
		t,
	),
})

/**
 * Where each pane of a split sits in the page's `area`, by its share of the length: left to right in a
 * `Horizontal` split, top to bottom in a `Vertical` one. The same boxes the UI draws the dividers and the
 * focused pane's ring between (`.split-panes`).
 */
export const splitBounds = (
	area: Bounds,
	sizes: ReadonlyArray<number>,
	orientation: SplitOrientation,
): Array<Bounds> =>
	Match.value(orientation).pipe(
		Match.when("Horizontal", () =>
			paneSpans(area.x, area.width, sizes, SPLIT_GAP).map(({ x, width }) => ({
				x,
				y: area.y,
				width,
				height: area.height,
			})),
		),
		Match.when("Vertical", () =>
			paneSpans(area.y, area.height, sizes, SPLIT_GAP).map(({ x: y, width: height }) => ({
				x: area.x,
				y,
				width: area.width,
				height,
			})),
		),
		Match.exhaustive,
	)

/** The length a split's panes share along it in the page's `area`: its width or height, less the gaps. */
export const splitRoom = (area: Bounds, count: number, orientation: SplitOrientation): number =>
	Math.max(0, alongSplit(orientation, area.width, area.height) - SPLIT_GAP * Math.max(0, count - 1))

/**
 * CSS's `cubic-bezier(x1, y1, x2, y2)` as a function of time in [0, 1], so the shell can move the tab on
 * the same curve as the sidebar's CSS transition. Solves for the curve's parameter by Newton's method,
 * with bisection when the slope is too flat.
 */
export const cubicBezier = (x1: number, y1: number, x2: number, y2: number) => {
	const at = (a: number, b: number, t: number) =>
		3 * a * t * (1 - t) ** 2 + 3 * b * t ** 2 * (1 - t) + t ** 3
	const slope = (a: number, b: number, t: number) =>
		3 * a * (1 - t) ** 2 + 6 * (b - a) * t * (1 - t) + 3 * (1 - b) * t ** 2
	return (time: number): number => {
		if (time <= 0) return 0
		if (time >= 1) return 1
		let t = time
		for (let i = 0; i < 8; i++) {
			const error = at(x1, x2, t) - time
			if (Math.abs(error) < 1e-6) return at(y1, y2, t)
			const d = slope(x1, x2, t)
			if (Math.abs(d) < 1e-6) break
			t -= error / d
		}
		let low = 0
		let high = 1
		t = time
		for (let i = 0; i < 30; i++) {
			const x = at(x1, x2, t)
			if (Math.abs(x - time) < 1e-6) break
			if (x < time) low = t
			else high = t
			t = (low + high) / 2
		}
		return at(y1, y2, t)
	}
}

/** The sidebar's show and hide curve: quick out of the gate, settling gently, as macOS moves panels. */
export const sidebarEasing = cubicBezier(0.32, 0.72, 0, 1)
