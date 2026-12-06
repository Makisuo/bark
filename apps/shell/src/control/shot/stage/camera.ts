/**
 * The stage's camera: an eye that sees the scene as the page's CSS would draw it, so a thing drawn here
 * and a shadow drawn by CSS meet. The scene keeps CSS's places but with y up, as a 3D scene has it: a
 * point CSS has at (x, y, z) from the model's middle is at (x, -y, z) here.
 *
 * A lens with an opening is drawn as many pinholes: the eye is moved about the opening and the view
 * skewed back, so what is at the focused depth stays where it was and everything else slides, by more the
 * further it is from that depth. Added up, the slides are the blur.
 */
import * as THREE from "three"
import type { StageSpec } from "./spec.ts"

const radians = (degrees: number) => (degrees * Math.PI) / 180

/** The model's turn: about z first, then y, then x, as CSS applies `rotateX() rotateY() rotateZ()`. */
export const turnOf = (turn: StageSpec["turn"]): THREE.Matrix4 =>
	new THREE.Matrix4()
		.makeRotationX(-radians(turn.x))
		.multiply(new THREE.Matrix4().makeRotationY(radians(turn.y)))
		.multiply(new THREE.Matrix4().makeRotationZ(-radians(turn.z)))

/** Where the eye is and what it sees, for one pinhole of the lens. */
export interface Sight {
	readonly position: THREE.Vector3
	readonly projection: THREE.Matrix4
}

/**
 * The view from a pinhole `lens` canvas pixels off the middle of the opening (y up), with the picture
 * moved by `nudge` canvas pixels, which is what smooths its edges once many are added up.
 */
export const sightOf = (
	spec: Pick<StageSpec, "width" | "height" | "origin" | "eye" | "focus">,
	lens: readonly [x: number, y: number] = [0, 0],
	nudge: readonly [x: number, y: number] = [0, 0],
): Sight => {
	const { eye } = spec
	// What is in focus is kept in front of the eye, however the request put it.
	const focused = Math.max(eye * 0.05, eye - spec.focus)
	const near = eye * 0.02
	const far = eye * 6
	// The canvas as a window in the plane z = 0, measured from the model's middle with y up.
	const window = {
		left: -spec.origin.x + nudge[0],
		right: spec.width - spec.origin.x + nudge[0],
		top: spec.origin.y + nudge[1],
		bottom: spec.origin.y - spec.height + nudge[1],
	}
	// The same window where it crosses the focused depth, seen from the pinhole, brought to the near plane.
	const onto = (edge: number, off: number) => (((edge * focused) / eye - off) * near) / focused
	return {
		position: new THREE.Vector3(lens[0], lens[1], eye),
		projection: new THREE.Matrix4().makePerspective(
			onto(window.left, lens[0]),
			onto(window.right, lens[0]),
			onto(window.top, lens[1]),
			onto(window.bottom, lens[1]),
			near,
			far,
		),
	}
}

/** Where on the canvas (x right, y down) the eye of `sight` sees a scene point. */
export const seenBy = (
	sight: Sight,
	spec: Pick<StageSpec, "width" | "height">,
	point: THREE.Vector3,
): readonly [x: number, y: number] => {
	const clip = point.clone().sub(sight.position).applyMatrix4(sight.projection)
	return [((clip.x + 1) / 2) * spec.width, ((1 - clip.y) / 2) * spec.height]
}

/**
 * How the pinholes thin out toward the rim of the opening. At a half they are spread evenly, and what is
 * out of focus is a hard-edged disc; above it they gather toward the middle, and the disc's edge fades,
 * which is what makes blurred lettering go to cream and not to doubled outlines.
 */
const GATHER = 0.7

/**
 * Pinholes spread over a lens's opening of `radius`: a sunflower's seeds, which leave no rows for the
 * blur to show as lines, gathered a little toward the middle. The first is the middle.
 */
export const pinholesOf = (count: number, radius: number): ReadonlyArray<readonly [number, number]> => {
	const golden = Math.PI * (3 - Math.sqrt(5))
	return Array.from({ length: count }, (_, index) => {
		const reach = radius * (index / Math.max(1, count - 1)) ** GATHER
		return [reach * Math.cos(index * golden), reach * Math.sin(index * golden)] as const
	})
}

/**
 * How far a point `depth` in front of the canvas is smeared on it, as a radius in canvas pixels, by a lens
 * open to `aperture` and focused at `spec.focus`.
 */
export const blurAt = (spec: Pick<StageSpec, "eye" | "focus" | "aperture">, depth: number) =>
	(spec.aperture * Math.abs(spec.focus - depth) * spec.eye) /
	(Math.max(1, spec.eye - depth) * Math.max(1, spec.eye - spec.focus))
