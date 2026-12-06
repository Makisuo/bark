/**
 * What is on a laptop's deck: the well with its keys and their legends, the speakers' grilles either
 * side, and the trackpad. It is laid out from a real one's proportions, as shares of the deck's width,
 * and built in the deck's own terms: x along the hinge from its middle, y away from the hinge, z up out
 * of the deck.
 */
import * as THREE from "three"
import { laidOn, patchOf, put, slabOf } from "./solids.ts"
import type { Finish } from "./spec.ts"
import { blackOf, metalOf } from "./studio.ts"

/** A key: where its top left is in the well and its size, in units of one key's pitch, and what it says. */
interface Key {
	readonly x: number
	readonly y: number
	readonly wide: number
	readonly tall: number
	readonly says: string
	/** Where the legend is on the key: a letter in its middle, a word in the corner it is read from. */
	readonly held: "middle" | "left" | "right"
}

/** A row of keys as what each says and how many pitches wide it is. */
type Row = ReadonlyArray<readonly [says: string, wide?: number, held?: Key["held"]]>

const letters = (row: string): Row => [...row].map((letter) => [letter] as const)

const ROWS: ReadonlyArray<Row> = [
	[["esc", 1.5, "left"], ...Array.from({ length: 12 }, (_, index) => [`F${index + 1}`] as const), [""]],
	[...letters("`1234567890-="), ["delete", 1.5, "right"]],
	[["tab", 1.5, "left"], ...letters("QWERTYUIOP[]\\")],
	[["caps lock", 1.75, "left"], ...letters("ASDFGHJKL;'"), ["return", 1.75, "right"]],
	[["shift", 2.25, "left"], ...letters("ZXCVBNM,./"), ["shift", 2.25, "right"]],
	[
		["fn", 1, "left"],
		["control", 1, "left"],
		["option", 1, "left"],
		["command", 1.25, "left"],
		["", 5],
		["command", 1.25, "left"],
		["option", 1, "left"],
	],
]

/** How many pitches wide the well is, and how many rows deep. */
const ACROSS = 14.5
const DOWN = ROWS.length

/** Every key, the arrows among them: a half key each, as a laptop has them. */
const KEYS: ReadonlyArray<Key> = [
	...ROWS.flatMap((row, y) => {
		let x = 0
		return row.map(([says, wide = 1, held = "middle"]) => {
			const key: Key = { x, y, wide, tall: 1, says, held }
			x += wide
			return key
		})
	}),
	{ x: 11.5, y: 5.5, wide: 1, tall: 0.5, says: "◀", held: "middle" },
	{ x: 12.5, y: 5, wide: 1, tall: 0.5, says: "▲", held: "middle" },
	{ x: 12.5, y: 5.5, wide: 1, tall: 0.5, says: "▼", held: "middle" },
	{ x: 13.5, y: 5.5, wide: 1, tall: 0.5, says: "▶", held: "middle" },
]

/** The deck's parts as shares of its width. */
const WELL = { width: 0.884, top: 0.05, height: 0.345 }
const PAD = { width: 0.416, gap: 0.021, height: 0.26 }
/** The gap between two keys, as a share of a key's pitch. */
const GAP = 0.13
/** How many pixels across the legends are drawn. */
const LEGEND_PIXELS = 4096
const FONT = `-apple-system, BlinkMacSystemFont, "SF Pro Text", "Helvetica Neue", Arial, sans-serif`

/** The legends of every key, as one picture the size of the well, clear where nothing is written. */
const legendsOf = () => {
	const canvas = document.createElement("canvas")
	canvas.width = LEGEND_PIXELS
	canvas.height = Math.round((LEGEND_PIXELS * WELL.height) / WELL.width)
	const pitch = { x: canvas.width / ACROSS, y: canvas.height / DOWN }
	const pen = canvas.getContext("2d")
	if (pen === null) return null
	pen.fillStyle = "rgb(255 255 255 / 0.92)"
	pen.textBaseline = "middle"
	for (const key of KEYS) {
		if (key.says === "") continue
		const word = key.says.length > 1 && key.held !== "middle"
		const small = word || key.says.startsWith("F") || key.tall < 1
		pen.font = `500 ${Math.round(pitch.y * (small ? (key.tall < 1 ? 0.13 : 0.16) : 0.3))}px ${FONT}`
		const inside = pitch.x * 0.17
		if (key.held === "middle") {
			pen.textAlign = "center"
			pen.fillText(key.says, (key.x + key.wide / 2) * pitch.x, (key.y + key.tall / 2) * pitch.y)
		} else {
			pen.textAlign = key.held
			pen.fillText(
				key.says,
				key.held === "left" ? key.x * pitch.x + inside : (key.x + key.wide) * pitch.x - inside,
				(key.y + 0.76) * pitch.y,
			)
		}
	}
	const texture = new THREE.CanvasTexture(canvas)
	texture.colorSpace = THREE.SRGBColorSpace
	texture.anisotropy = 16
	return texture
}

/** A speaker's grille: rows of holes, as a picture that is clear between them. */
const grilleOf = (across: number, down: number) => {
	const canvas = document.createElement("canvas")
	canvas.width = 32
	canvas.height = 32
	const pen = canvas.getContext("2d")
	if (pen === null) return null
	pen.fillStyle = "rgb(0 0 0 / 0.78)"
	for (const [x, y] of [
		[8, 8],
		[24, 24],
	] as const) {
		pen.beginPath()
		pen.arc(x, y, 5.2, 0, Math.PI * 2)
		pen.fill()
	}
	const texture = new THREE.CanvasTexture(canvas)
	texture.colorSpace = THREE.SRGBColorSpace
	texture.wrapS = THREE.RepeatWrapping
	texture.wrapT = THREE.RepeatWrapping
	texture.repeat.set(across, down)
	texture.anisotropy = 16
	return texture
}

/** A fall from white at the top to nothing at the foot: what a screen's light on the deck is drawn with. */
const fallOf = () => {
	const canvas = document.createElement("canvas")
	canvas.width = 4
	canvas.height = 128
	const pen = canvas.getContext("2d")
	if (pen === null) return null
	const fall = pen.createLinearGradient(0, 0, 0, canvas.height)
	fall.addColorStop(0, "rgb(255 255 255)")
	fall.addColorStop(0.35, "rgb(120 120 120)")
	fall.addColorStop(1, "rgb(0 0 0)")
	pen.fillStyle = fall
	pen.fillRect(0, 0, canvas.width, canvas.height)
	const texture = new THREE.CanvasTexture(canvas)
	texture.colorSpace = THREE.SRGBColorSpace
	return texture
}

/** The shade the lid leaves on the deck along the hinge: dark at the hinge, gone a little way off. */
const shadeOf = () => {
	const canvas = document.createElement("canvas")
	canvas.width = 4
	canvas.height = 128
	const pen = canvas.getContext("2d")
	if (pen === null) return null
	const fall = pen.createLinearGradient(0, 0, 0, canvas.height)
	fall.addColorStop(0, "rgb(0 0 0 / 0.62)")
	fall.addColorStop(0.25, "rgb(0 0 0 / 0.3)")
	fall.addColorStop(0.6, "rgb(0 0 0 / 0.08)")
	fall.addColorStop(1, "rgb(0 0 0 / 0)")
	pen.fillStyle = fall
	pen.fillRect(0, 0, canvas.width, canvas.height)
	const texture = new THREE.CanvasTexture(canvas)
	texture.colorSpace = THREE.SRGBColorSpace
	return texture
}

/** The top of a deck `width` across and `length` from the hinge to its front. */
export const keyboardOf = (deck: {
	readonly width: number
	readonly length: number
	readonly unit: number
	readonly finish: Finish
	/** The light the screen throws on the deck in a dark room, or `null` in a bright one. */
	readonly glow: THREE.Color | null
}): THREE.Group => {
	const group = new THREE.Group()
	const { width } = deck
	const well = { width: width * WELL.width, top: width * WELL.top, height: width * WELL.height }
	const pitch = { x: well.width / ACROSS, y: well.height / DOWN }
	const middle = well.top + well.height / 2
	group.add(put(laidOn(patchOf(well.width, well.height, pitch.x * 0.16), blackOf(0.7), 1), 0, middle, 0))

	const gap = pitch.x * GAP
	const tall = pitch.x * 0.07
	const plastic = blackOf(0.56)
	const pieces = new Map<string, THREE.BufferGeometry>()
	for (const key of KEYS) {
		const size = { width: key.wide * pitch.x - gap, height: key.tall * pitch.y - gap }
		const name = `${key.wide}x${key.tall}`
		const piece =
			pieces.get(name) ?? slabOf(size.width, size.height, pitch.x * 0.085, tall, pitch.x * 0.02)
		pieces.set(name, piece)
		group.add(
			put(
				new THREE.Mesh(piece, plastic),
				-well.width / 2 + (key.x + key.wide / 2) * pitch.x,
				well.top + (key.y + key.tall / 2) * pitch.y,
				tall,
			),
		)
	}
	const legends = legendsOf()
	if (legends !== null)
		group.add(
			put(
				laidOn(
					patchOf(well.width, well.height, 0),
					new THREE.MeshBasicMaterial({ map: legends, transparent: true, depthWrite: false }),
					1,
				),
				0,
				middle,
				tall,
			),
		)

	const shade = shadeOf()
	if (shade !== null)
		group.add(
			put(
				laidOn(
					patchOf(width * 0.985, width * 0.075, 0),
					new THREE.MeshBasicMaterial({ map: shade, transparent: true, depthWrite: false }),
					3,
				),
				0,
				width * 0.0375,
				0,
			),
		)

	// In the dark the screen lights the keys nearest it: its own colour, added, falling off down the deck.
	const fall = deck.glow === null ? null : fallOf()
	if (deck.glow !== null && fall !== null)
		group.add(
			put(
				laidOn(
					patchOf(width, deck.length * 0.8, 0),
					new THREE.MeshBasicMaterial({
						map: fall,
						color: deck.glow,
						transparent: true,
						depthWrite: false,
						fog: false,
						blending: THREE.CustomBlending,
						blendEquation: THREE.AddEquation,
						blendSrc: THREE.OneFactor,
						blendDst: THREE.OneFactor,
						blendSrcAlpha: THREE.ZeroFactor,
						blendDstAlpha: THREE.OneFactor,
					}),
					4,
				),
				0,
				deck.length * 0.4,
				tall,
			),
		)

	// The speakers, either side of the well.
	const strip = { width: width * 0.034, at: well.width / 2 + width * 0.024 }
	const holes = width * 0.0038
	const grille = grilleOf(strip.width / holes / 2, well.height / holes / 2)
	if (grille !== null)
		for (const side of [-1, 1])
			group.add(
				put(
					laidOn(
						patchOf(strip.width, well.height, 0),
						new THREE.MeshBasicMaterial({ map: grille, transparent: true, depthWrite: false }),
						1,
					),
					side * strip.at,
					middle,
					0,
				),
			)

	// The trackpad: the deck's own metal a little smoother, with the hairline of its gap round it.
	const pad = {
		width: width * PAD.width,
		height: Math.min(width * PAD.height, deck.length - well.top - well.height - width * PAD.gap * 2),
		top: well.top + well.height + width * PAD.gap,
	}
	if (pad.height > 0) {
		const hair = Math.max(0.5, width * 0.0011)
		const smooth = metalOf(deck.finish, "aluminium")
		smooth.roughness = 0.36
		const place = pad.top + pad.height / 2
		group.add(
			put(
				laidOn(
					patchOf(pad.width + hair * 2, pad.height + hair * 2, width * 0.012 + hair),
					blackOf(0.8),
					1,
				),
				0,
				place,
				0,
			),
		)
		group.add(put(laidOn(patchOf(pad.width, pad.height, width * 0.012), smooth, 2), 0, place, 0))
	}
	return group
}
