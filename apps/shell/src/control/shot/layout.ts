/**
 * Where the shot goes on the canvas and how large: fitted inside the padding, zoomed, held to an edge or
 * corner, nudged, and turned in space. A shot larger than the room it has bleeds off the side opposite
 * the one it is held to, which is how a tall page peeks up from the bottom of a wide canvas.
 *
 * A turned shot is fitted by its outline as it will be seen, so what `contain` shows is all of it,
 * whichever way it leans.
 */
import type { CanvasSize, ShotFit, ShotPosition, ShotTilt } from "@bark/control"
import { CANVAS_MAX, CANVAS_MIN } from "@bark/control"
import { Match } from "effect"

/** A turn in space, in degrees about each axis, seen from `distance` times the shot's longer side away. */
export interface Turn {
	readonly x: number
	readonly y: number
	readonly z: number
	readonly distance: number
}

export const TILTS = {
	none: { x: 0, y: 0, z: 0, distance: 3 },
	left: { x: 4, y: 24, z: -1, distance: 2.2 },
	right: { x: 4, y: -24, z: 1, distance: 2.2 },
	up: { x: 28, y: 0, z: 0, distance: 2.2 },
	down: { x: -22, y: 0, z: 0, distance: 2.2 },
	"iso-left": { x: 46, y: 0, z: -30, distance: 4 },
	"iso-right": { x: 46, y: 0, z: 30, distance: 4 },
} satisfies { readonly [Tilt in ShotTilt]: Turn }

/**
 * The same turns for a laptop, whose lid is what is turned. Its deck is at a fixed angle to the lid
 * (`deck.ts`), so the lid cannot lie back as a card does without the deck being seen from underneath:
 * a laptop is turned as one is walked round on a desk, and seen from a little above throughout.
 */
export const LAPTOP_TILTS = {
	none: { x: -7, y: 0, z: 0, distance: 3 },
	left: { x: -6, y: 26, z: -1.5, distance: 2.4 },
	right: { x: -6, y: -26, z: 1.5, distance: 2.4 },
	up: { x: 6, y: 0, z: 0, distance: 2.4 },
	down: { x: -24, y: 0, z: 0, distance: 2.4 },
	"iso-left": { x: -20, y: 34, z: -6, distance: 2.6 },
	"iso-right": { x: -20, y: -34, z: 6, distance: 2.6 },
} satisfies { readonly [Tilt in ShotTilt]: Turn }

/** The outline of something seen: its size, and where its left and top are from its own middle. */
export interface Outline {
	readonly width: number
	readonly height: number
	readonly left: number
	readonly top: number
}

const radians = (degrees: number) => (degrees * Math.PI) / 180

export type Point = readonly [x: number, y: number, z: number]

/** A flap hinged along a line across a turned thing, as a laptop's deck is along the foot of its lid. */
export interface Hinge {
	/** How far below the thing's middle the hinge runs. */
	readonly y: number
	/** How far the flap is folded up toward the eye from lying flat below the thing, in degrees. */
	readonly fold: number
}

/**
 * Where a point of a flap is, in the terms of the thing it hangs from. The flap's own x runs along the
 * hinge, its y away from the hinge, and its z out of its face.
 */
export const foldedOn = (hinge: Hinge, [x, y, z]: Point): Point => {
	const fold = radians(hinge.fold)
	return [x, hinge.y + y * Math.cos(fold) - z * Math.sin(fold), y * Math.sin(fold) + z * Math.cos(fold)]
}

/** A turned thing as the eye sees it, measured from its middle: x to the right, y down, z toward the eye. */
export interface View {
	/** A point of the thing after its turn, before it is seen from anywhere. */
	readonly turned: (x: number, y: number, z: number) => Point
	/** A direction of the thing after its turn. */
	readonly facing: (x: number, y: number, z: number) => Point
	/** Where a point of the thing is seen. */
	readonly seen: (x: number, y: number, z: number) => readonly [x: number, y: number]
	/**
	 * The step along the thing's own face that is seen as the step (`x`, `y`) on the canvas, near its
	 * middle: what moves a shadow under it straight down the picture, whichever way it is turned.
	 */
	readonly laid: (x: number, y: number) => readonly [x: number, y: number]
	/** Whether a face through the point `at`, whose outward side is the direction `out`, is toward the eye. */
	readonly faces: (at: Point, out: Point) => boolean
}

/**
 * How something turned by `turn` about its middle is seen from `eye` pixels away, as CSS draws
 * `perspective() rotateX() rotateY() rotateZ()`: the turn about z first, then y, then x, then seen from
 * the distance. With a `hinge` it is the flap hanging from the thing that is seen, in the flap's own terms.
 */
export const viewOf = (turn: Turn, eye: number, hinge?: Hinge): View => {
	const [ax, ay, az] = [radians(turn.x), radians(turn.y), radians(turn.z)]
	const turn3 = (x: number, y: number, z: number): Point => {
		const x1 = x * Math.cos(az) - y * Math.sin(az)
		const y1 = x * Math.sin(az) + y * Math.cos(az)
		const x2 = x1 * Math.cos(ay) + z * Math.sin(ay)
		const z2 = -x1 * Math.sin(ay) + z * Math.cos(ay)
		return [x2, y1 * Math.cos(ax) - z2 * Math.sin(ax), y1 * Math.sin(ax) + z2 * Math.cos(ax)]
	}
	const turned = (x: number, y: number, z: number) =>
		turn3(...(hinge === undefined ? ([x, y, z] as const) : foldedOn(hinge, [x, y, z])))
	// A direction is folded as a point is, and not moved to the hinge.
	const facing = (x: number, y: number, z: number) =>
		turn3(...(hinge === undefined ? ([x, y, z] as const) : foldedOn({ ...hinge, y: 0 }, [x, y, z])))
	const [across, down] = [facing(1, 0, 0), facing(0, 1, 0)]
	const area = across[0] * down[1] - down[0] * across[1]
	return {
		turned,
		facing,
		// Seen edge on, no step along the face is seen as any step at all: it is left as it is.
		laid: (x, y) =>
			Math.abs(area) < 0.05
				? [x, y]
				: [(x * down[1] - y * down[0]) / area, (y * across[0] - x * across[1]) / area],
		seen: (x, y, z) => {
			const [x3, y3, z3] = turned(x, y, z)
			const near = eye / (eye - z3)
			return [x3 * near, y3 * near]
		},
		faces: (at, out) => {
			const [x, y, z] = turned(...at)
			const [nx, ny, nz] = facing(...out)
			return nx * -x + ny * -y + nz * (eye - z) > 0
		},
	}
}

/**
 * The outline of a `width` by `height` rectangle turned by `turn` about its middle, as it is seen. One
 * `depth` thick has its back that far behind it, which is seen past its edges once it is turned; and
 * `reach` is whatever else of it there is to see, as points measured from its middle.
 */
export const outlineOf = (
	width: number,
	height: number,
	turn: Turn,
	depth = 0,
	reach: ReadonlyArray<Point> = [],
): Outline => {
	const view = viewOf(turn, turn.distance * Math.max(width, height))
	const corners = (depth === 0 ? [0] : [0, -depth]).flatMap((z): ReadonlyArray<Point> => [
		[-width / 2, -height / 2, z],
		[width / 2, -height / 2, z],
		[width / 2, height / 2, z],
		[-width / 2, height / 2, z],
	])
	const seen = [...corners, ...reach].map((point) => view.seen(...point))
	const xs = seen.map(([x]) => x)
	const ys = seen.map(([, y]) => y)
	const left = Math.min(...xs)
	const top = Math.min(...ys)
	return { width: Math.max(...xs) - left, height: Math.max(...ys) - top, left, top }
}

export interface Placement {
	/** The canvas a request names, or `auto` for one that wraps the shot. */
	readonly canvas: CanvasSize | "auto"
	/** The shot in its frame, at the size it was pictured. */
	readonly card: { readonly width: number; readonly height: number }
	/** How thick the card is, at the size it was pictured: a device's body. 0 for a window. */
	readonly depth: number
	/**
	 * What more of the card there is to see than its face and its back, as points from its middle at the
	 * size it was pictured: the corners of a laptop's deck.
	 */
	readonly reach: ReadonlyArray<Point>
	/** The band around the card, in the design's pixels (see `Layout.unit`). */
	readonly band: number
	/** Room left around the shot, as a percentage of the canvas's shorter side. */
	readonly padding: number
	readonly fit: ShotFit
	/** 1 leaves the fitted size as it is. */
	readonly zoom: number
	readonly position: ShotPosition
	/** A nudge, as percentages of the canvas's width and height. */
	readonly offsetX: number
	readonly offsetY: number
	readonly turn: Turn
}

export interface Layout {
	readonly width: number
	readonly height: number
	/** How many canvas pixels one of the design's is: 1 on a canvas 900 pixels on its shorter side. */
	readonly unit: number
	/** The card's size on the canvas over the size it was pictured at. */
	readonly scale: number
	/** The band in canvas pixels. */
	readonly band: number
	/** The card and its band before the turn: where its box is on the canvas. */
	readonly box: {
		readonly left: number
		readonly top: number
		readonly width: number
		readonly height: number
	}
	/** How thick the card is, in canvas pixels. */
	readonly depth: number
	/** How far the eye is, in canvas pixels, for CSS's `perspective()`. */
	readonly eye: number
}

/** The shorter side of the canvas the design's sizes (radii, shadows, bands) are drawn for. */
const DESIGN_SIDE = 900
/** A canvas that wraps the shot shows the card between these widths, and no taller than this. */
const AUTO_MIN_WIDTH = 520
const AUTO_MAX_WIDTH = 1400
const AUTO_MAX_HEIGHT = 1600
/**
 * The shorter side of the shot itself that the design's sizes are drawn for on a canvas that wraps it:
 * such a canvas has no padding inside its own shorter side, so the shot stands in for it.
 */
const AUTO_DESIGN_SIDE = 700

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value))

const along = (position: ShotPosition) => ({
	x: position.endsWith("left") ? 0 : position.endsWith("right") ? 1 : 0.5,
	y: position.startsWith("top") ? 0 : position.startsWith("bottom") ? 1 : 0.5,
})

export const layoutOf = (placement: Placement): Layout => {
	const { card, turn } = placement
	const sized = (scale: number, band: number) => ({
		width: card.width * scale + band * 2,
		height: card.height * scale + band * 2,
	})
	const seenAt = (scale: number, band: number) => {
		const box = sized(scale, band)
		return outlineOf(
			box.width,
			box.height,
			turn,
			placement.depth * scale,
			placement.reach.map(([x, y, z]) => [x * scale, y * scale, z * scale]),
		)
	}
	if (placement.canvas === "auto") {
		const fitted =
			Math.min(
				clamp(card.width, AUTO_MIN_WIDTH, AUTO_MAX_WIDTH) / card.width,
				AUTO_MAX_HEIGHT / card.height,
			) * placement.zoom
		const unit = clamp(Math.min(card.width, card.height) * fitted, 420, 1400) / AUTO_DESIGN_SIDE
		const band = placement.band * unit
		const seen = seenAt(fitted, band)
		// A long thin shot has little shorter side to take a share of: its room is no less than a
		// squarer shot's would be, so its shadow is not cut off at the ends.
		const room = Math.max(
			(placement.padding / 100) * Math.min(seen.width, seen.height),
			(placement.padding / 100) * AUTO_DESIGN_SIDE * unit,
		)
		const width = clamp(Math.ceil(seen.width + room * 2), CANVAS_MIN, CANVAS_MAX)
		const height = clamp(Math.ceil(seen.height + room * 2), CANVAS_MIN, CANVAS_MAX)
		const box = sized(fitted, band)
		const middle = {
			x: (width - seen.width) / 2 - seen.left + (placement.offsetX / 100) * width,
			y: (height - seen.height) / 2 - seen.top + (placement.offsetY / 100) * height,
		}
		return {
			width,
			height,
			unit,
			scale: fitted,
			band,
			depth: placement.depth * fitted,
			box: { left: middle.x - box.width / 2, top: middle.y - box.height / 2, ...box },
			eye: turn.distance * Math.max(box.width, box.height),
		}
	}
	const { width, height } = placement.canvas
	const unit = Math.min(width, height) / DESIGN_SIDE
	const band = placement.band * unit
	const room = (placement.padding / 100) * Math.min(width, height)
	const free = { width: Math.max(1, width - room * 2), height: Math.max(1, height - room * 2) }
	// The band does not grow with the card, so the scale that fits is found in a few rounds.
	let scale = Math.min(free.width / card.width, free.height / card.height)
	for (let round = 0; round < 6; round++) {
		const seen = seenAt(scale, band)
		const grow = Match.value(placement.fit).pipe(
			Match.when("width", () => free.width / seen.width),
			Match.when("height", () => free.height / seen.height),
			Match.when("contain", () => Math.min(free.width / seen.width, free.height / seen.height)),
			Match.exhaustive,
		)
		const box = sized(scale, band)
		scale = Math.max(0.01, (box.width * grow - band * 2) / card.width)
	}
	scale *= placement.zoom
	const seen = seenAt(scale, band)
	const box = sized(scale, band)
	const held = along(placement.position)
	const middle = {
		x: room + (free.width - seen.width) * held.x - seen.left + (placement.offsetX / 100) * width,
		y: room + (free.height - seen.height) * held.y - seen.top + (placement.offsetY / 100) * height,
	}
	return {
		width,
		height,
		unit,
		scale,
		band,
		depth: placement.depth * scale,
		box: { left: middle.x - box.width / 2, top: middle.y - box.height / 2, ...box },
		eye: turn.distance * Math.max(box.width, box.height),
	}
}
