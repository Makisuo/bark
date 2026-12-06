/**
 * The pieces things on the stage are built from: a slab with round corners and rounded-over edges, which
 * is what a phone's body, a laptop's lid and a key all are, and a flat patch to put on a slab's face.
 * Everything is measured as the page measures it, with y down, and placed with `put`, which turns that
 * into the scene's own y up.
 */
import * as THREE from "three"
import { toCreasedNormals } from "three/examples/jsm/utils/BufferGeometryUtils.js"

/** How many straight runs a quarter turn of a corner is drawn in. */
const CORNER_RUNS = 14
/** Edges that meet at less than this are one curved surface; sharper, and they are an edge. */
const CREASE = (38 * Math.PI) / 180

/** The outline of a rectangle with round corners, about its own middle. */
const outlineOf = (width: number, height: number, corner: number) => {
	const radius = Math.max(0, Math.min(corner, width / 2, height / 2))
	const [x, y] = [width / 2, height / 2]
	const outline = new THREE.Shape()
	if (radius === 0) {
		outline.moveTo(-x, -y).lineTo(x, -y).lineTo(x, y).lineTo(-x, y).closePath()
		return outline
	}
	outline.moveTo(-x + radius, -y)
	outline.lineTo(x - radius, -y)
	outline.absarc(x - radius, -y + radius, radius, -Math.PI / 2, 0, false)
	outline.lineTo(x, y - radius)
	outline.absarc(x - radius, y - radius, radius, 0, Math.PI / 2, false)
	outline.lineTo(-x + radius, y)
	outline.absarc(-x + radius, y - radius, radius, Math.PI / 2, Math.PI, false)
	outline.lineTo(-x, -y + radius)
	outline.absarc(-x + radius, -y + radius, radius, Math.PI, Math.PI * 1.5, false)
	return outline
}

/**
 * A slab `width` by `height` and `depth` thick, about its own middle across, with its face at z = 0 and
 * its back behind. Its corners are round by `corner`, and its edges rounded over by `round`.
 */
export const slabOf = (
	width: number,
	height: number,
	corner: number,
	depth: number,
	round: number,
): THREE.BufferGeometry => {
	const over = Math.max(0, Math.min(round, depth / 2 - 0.001, width / 2 - 0.001, height / 2 - 0.001))
	const slab = new THREE.ExtrudeGeometry(outlineOf(width - over * 2, height - over * 2, corner - over), {
		depth: depth - over * 2,
		curveSegments: CORNER_RUNS,
		bevelEnabled: over > 0,
		bevelThickness: over,
		bevelSize: over,
		bevelSegments: 5,
	})
	slab.translate(0, 0, over - depth)
	slab.deleteAttribute("uv")
	return toCreasedNormals(slab, CREASE)
}

/**
 * A flat patch `width` by `height` with round corners, about its own middle, facing the eye. A picture
 * on it fills it from corner to corner.
 */
export const patchOf = (width: number, height: number, corner: number): THREE.BufferGeometry => {
	const patch = new THREE.ShapeGeometry(outlineOf(width, height, corner), CORNER_RUNS)
	const places = patch.getAttribute("position")
	const across = new Float32Array(places.count * 2)
	for (let index = 0; index < places.count; index++) {
		across[index * 2] = places.getX(index) / width + 0.5
		across[index * 2 + 1] = places.getY(index) / height + 0.5
	}
	patch.setAttribute("uv", new THREE.BufferAttribute(across, 2))
	return patch
}

/** A round disc facing the eye. */
export const discOf = (radius: number): THREE.BufferGeometry => new THREE.CircleGeometry(radius, 32)

/**
 * Puts `thing` where the page would have it: `x` to the right of its parent's middle, `y` below it, and
 * `z` toward the eye.
 */
export const put = <Thing extends THREE.Object3D>(thing: Thing, x: number, y: number, z: number): Thing => {
	thing.position.set(x, -y, z)
	return thing
}

/**
 * A mesh that lies on a face, drawn over what is `layer` layers under it without the two fighting for
 * the same depth.
 */
export const laidOn = (geometry: THREE.BufferGeometry, material: THREE.Material, layer: number) => {
	material.polygonOffset = true
	material.polygonOffsetFactor = -layer
	material.polygonOffsetUnits = -layer * 2
	const mesh = new THREE.Mesh(geometry, material)
	mesh.renderOrder = layer
	return mesh
}
