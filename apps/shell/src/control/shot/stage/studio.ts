/**
 * The room a thing is photographed in, and what things are made of. Nothing in the picture is lit by a
 * lamp: the room is a few large soft lights around the thing, and every surface shows the room in itself,
 * sharply or dully by how polished it is. That is what a studio is, and why metal there has long soft
 * highlights along its edges and glass a sheen.
 */
import * as THREE from "three"
import type { Finish } from "./spec.ts"

/** A soft light: where it hangs from the thing, how large it is, and how bright. */
interface Softbox {
	readonly at: readonly [x: number, y: number, z: number]
	readonly size: readonly [width: number, height: number]
	readonly light: number
	/** A tint, for a light that is not white. */
	readonly tint?: readonly [r: number, g: number, b: number]
}

/** A room: how bright its walls are, and the lights in it. x is to the right, y up, z toward the eye. */
interface Room {
	readonly walls: number
	readonly boxes: ReadonlyArray<Softbox>
}

const BRIGHT: Room = {
	walls: 0.46,
	boxes: [
		// The key: above, to the left, in front.
		{ at: [-5, 6, 5], size: [7, 7], light: 2.6 },
		// A wide one overhead, which is what a lid or a deck seen from above shows.
		{ at: [0, 9, 1], size: [14, 10], light: 1.25 },
		// The fill, to the right.
		{ at: [8, 1, 3], size: [5, 9], light: 0.9 },
		// Strips behind, for the edges turned away.
		{ at: [-7, 2, -6], size: [2, 11], light: 2.4 },
		{ at: [7, 3, -6], size: [2, 11], light: 1.8 },
	],
}

/** A dark room has the same lights, narrower, and walls that give almost nothing back. */
const DARK: Room = {
	walls: 0.035,
	boxes: [
		{ at: [-5, 6, 5], size: [6, 6], light: 3.4 },
		{ at: [0, 9, 0], size: [12, 7], light: 1.5 },
		{ at: [8, 2, 2], size: [3, 8], light: 1, tint: [0.8, 0.88, 1] },
		{ at: [-7, 2, -6], size: [1.8, 11], light: 6 },
		{ at: [7, 3, -6], size: [1.8, 11], light: 4.6, tint: [0.85, 0.9, 1] },
	],
}

/** The room as every surface in the scene shows it. */
export const roomOf = (renderer: THREE.WebGLRenderer, bright: boolean): THREE.Texture => {
	const room = bright ? BRIGHT : DARK
	const scene = new THREE.Scene()
	scene.add(
		new THREE.Mesh(
			new THREE.SphereGeometry(40, 32, 16),
			new THREE.MeshBasicMaterial({
				color: new THREE.Color().setScalar(room.walls),
				side: THREE.BackSide,
			}),
		),
	)
	// The floor of a bright room is a little darker than its walls, and of a dark room darker still.
	const floor = new THREE.Mesh(
		new THREE.CircleGeometry(40, 32),
		new THREE.MeshBasicMaterial({
			color: new THREE.Color().setScalar(room.walls * (bright ? 0.62 : 0.4)),
			side: THREE.DoubleSide,
		}),
	)
	floor.rotation.x = -Math.PI / 2
	floor.position.y = -6
	scene.add(floor)
	for (const box of room.boxes) {
		const [r, g, b] = box.tint ?? [1, 1, 1]
		const light = new THREE.Mesh(
			new THREE.PlaneGeometry(...box.size),
			new THREE.MeshBasicMaterial({
				color: new THREE.Color(r * box.light, g * box.light, b * box.light),
				side: THREE.DoubleSide,
			}),
		)
		light.position.set(...box.at)
		light.lookAt(0, 0, 0)
		scene.add(light)
	}
	const maker = new THREE.PMREMGenerator(renderer)
	const texture = maker.fromScene(scene, 0.02).texture
	maker.dispose()
	return texture
}

/** A body's metal: anodised aluminium, or a phone's brushed titanium. */
export const metalOf = (finish: Finish, metal: "aluminium" | "titanium") =>
	new THREE.MeshStandardMaterial({
		color: {
			aluminium: { light: 0xdcdcde, dark: 0x58585d },
			titanium: { light: 0xcbc6bc, dark: 0x54545a },
		}[metal][finish],
		metalness: 1,
		roughness: metal === "aluminium" ? 0.46 : 0.36,
	})

/** The black glass round a screen. It shows the room less than glass does, as a bezel under a coating. */
export const bezelOf = () =>
	new THREE.MeshPhysicalMaterial({
		color: 0x020203,
		metalness: 0,
		roughness: 0.12,
		envMapIntensity: 0.14,
	})

/** A screen: the shot, shining as itself whatever the room is. */
export const screenOf = (shot: THREE.Texture) => new THREE.MeshBasicMaterial({ map: shot })

/**
 * The glass over a screen, which adds the room's reflection to the shot under it and takes nothing from
 * it: a sheen, `sheen` of what bare glass would show.
 */
export const sheenOf = (sheen: number) =>
	new THREE.MeshStandardMaterial({
		color: 0x000000,
		metalness: 0,
		roughness: 0.1,
		envMapIntensity: sheen,
		transparent: true,
		depthWrite: false,
		fog: false,
		blending: THREE.CustomBlending,
		blendEquation: THREE.AddEquation,
		blendSrc: THREE.OneFactor,
		blendDst: THREE.OneFactor,
		blendSrcAlpha: THREE.ZeroFactor,
		blendDstAlpha: THREE.OneFactor,
	})

/** Matt black: a keyboard's keys and the well they sit in, a hinge, a port. */
export const blackOf = (roughness = 0.62) =>
	new THREE.MeshStandardMaterial({ color: 0x0b0b0d, metalness: 0, roughness, envMapIntensity: 0.45 })
