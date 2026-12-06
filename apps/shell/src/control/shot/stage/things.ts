/**
 * The things a shot is shown on, built for the stage: a sheet, a phone or tablet, and a laptop. Each is
 * built about the middle of its face, facing the eye, at the size it has on the canvas; the stage turns
 * it after (`main.ts`).
 */
import * as THREE from "three"
import { keyboardOf } from "./keys.ts"
import { discOf, laidOn, patchOf, put, slabOf } from "./solids.ts"
import type { Laptop, Model, Patch, Sheet, Slab } from "./spec.ts"
import { bezelOf, blackOf, metalOf, screenOf, sheenOf } from "./studio.ts"

/** What a thing is drawn with, beside its own size. */
export interface Dressing {
	/** The picture on its face. */
	readonly shot: THREE.Texture
	/** How much its glass mirrors the room. */
	readonly sheen: number
	/** The light its screen throws on what is near it in a dark room, or `null` in a bright one. */
	readonly glow: THREE.Color | null
}

/** Where the middle of `patch` is from the middle of a face `width` by `height`. */
const middleOf = (patch: Patch, width: number, height: number) =>
	[patch.left + patch.width / 2 - width / 2, patch.top + patch.height / 2 - height / 2] as const

/** A screen on a face: the shot, and the glass's sheen over it. */
const screenOn = (
	patch: Patch,
	face: { width: number; height: number },
	dressing: Dressing,
	layer: number,
) => {
	const [x, y] = middleOf(patch, face.width, face.height)
	const lit = patchOf(patch.width, patch.height, patch.corner)
	const group = new THREE.Group()
	group.add(put(laidOn(lit, screenOf(dressing.shot), layer), x, y, 0))
	if (dressing.sheen > 0) group.add(put(laidOn(lit, sheenOf(dressing.sheen), layer + 1), x, y, 0))
	return group
}

const sheet = (model: Sheet, dressing: Dressing) => {
	const group = new THREE.Group()
	// The sheet's edge is the dark or pale side of a pane, and its face is all screen.
	const edge = new THREE.MeshStandardMaterial({
		color: model.finish === "dark" ? 0x17171a : 0xd9dadd,
		metalness: 0,
		roughness: 0.4,
	})
	group.add(new THREE.Mesh(slabOf(model.width, model.height, model.corner, model.depth, 0), edge))
	group.add(
		screenOn(
			{ left: 0, top: 0, width: model.width, height: model.height, corner: model.corner },
			model,
			dressing,
			1,
		),
	)
	return group
}

const slab = (model: Slab, dressing: Dressing) => {
	const group = new THREE.Group()
	const metal = metalOf(model.finish, "titanium")
	group.add(
		new THREE.Mesh(slabOf(model.width, model.height, model.corner, model.depth, model.round), metal),
	)
	// The glass covers the face up to where the body's edge starts to round over.
	const inset = model.round * 0.86
	group.add(
		laidOn(
			patchOf(model.width - inset * 2, model.height - inset * 2, model.corner - inset),
			bezelOf(),
			1,
		),
	)
	group.add(screenOn(model.screen, model, dressing, 2))
	if (model.island !== null) {
		const [x, y] = middleOf(model.island, model.width, model.height)
		group.add(
			put(
				laidOn(
					patchOf(model.island.width, model.island.height, model.island.corner),
					new THREE.MeshBasicMaterial({ color: 0x000000 }),
					4,
				),
				x,
				y,
				0,
			),
		)
	}
	if (model.camera !== null)
		group.add(
			put(
				laidOn(
					discOf(model.camera.radius),
					new THREE.MeshStandardMaterial({ color: 0x0c1020, roughness: 0.15 }),
					4,
				),
				model.camera.x - model.width / 2,
				model.camera.y - model.height / 2,
				0,
			),
		)
	for (const button of model.buttons) {
		const thick = model.depth * 0.3
		// A button is a small slab on its side, half of it sunk in the body.
		const piece = slabOf(thick, button.height, thick / 2, model.proud * 2, model.proud * 0.5)
		piece.rotateY(Math.PI / 2)
		const toward = button.side === "left" ? -1 : 1
		group.add(
			put(
				new THREE.Mesh(piece, metal),
				(toward * model.width) / 2 + model.proud,
				button.top + button.height / 2 - model.height / 2,
				-model.depth / 2 + thick / 2,
			),
		)
	}
	if (model.port) group.add(put(portOf(model), 0, model.height / 2, -model.depth / 2))
	return group
}

/** A phone's foot: its port, and the speakers' holes either side, lying on the body's lower side. */
const portOf = (model: Slab) => {
	const group = new THREE.Group()
	const unit = model.depth / 50
	const hole = blackOf(0.5)
	group.add(laidOn(patchOf(52 * unit, 15 * unit, 7.5 * unit), hole, 1))
	for (const side of [-1, 1])
		for (let index = 0; index < 5; index++)
			group.add(put(laidOn(discOf(4.4 * unit), hole, 1), side * (58 + index * 14.5) * unit, 0, 0))
	// The foot faces down the page: its outward side is the page's y.
	group.rotation.x = Math.PI / 2
	return group
}

const laptop = (model: Laptop, dressing: Dressing) => {
	const group = new THREE.Group()
	const metal = metalOf(model.finish, "aluminium")
	const unit = model.depth / 18
	group.add(
		new THREE.Mesh(
			slabOf(model.width, model.height, model.corner, model.depth, model.depth * 0.3),
			metal,
		),
	)
	const inset = model.depth * 0.12
	group.add(
		laidOn(
			patchOf(model.width - inset * 2, model.height - inset * 2, model.corner - inset),
			bezelOf(),
			1,
		),
	)
	group.add(screenOn(model.screen, model, dressing, 2))
	group.add(
		put(
			laidOn(
				discOf(model.camera.radius),
				new THREE.MeshStandardMaterial({ color: 0x0c1020, roughness: 0.15 }),
				4,
			),
			model.camera.x - model.width / 2,
			model.camera.y - model.height / 2,
			0,
		),
	)

	// The deck hangs from the lid's foot. Measured in its own terms: x along the hinge, y away from it.
	const deck = new THREE.Group()
	const { length, thick } = model.deck
	// It runs a little behind the hinge, so the lid stands on it and not at its very edge.
	const behind = model.depth * 1.5
	deck.add(
		put(
			new THREE.Mesh(
				slabOf(model.width, length + behind, model.deck.corner, thick, thick * 0.16),
				metal,
			),
			0,
			(length - behind) / 2,
			0,
		),
	)
	deck.add(keyboardOf({ width: model.width, length, unit, finish: model.finish, glow: dressing.glow }))
	// The hinge: a dark bar along the lid's foot, which is all that shows of it.
	const hinge = new THREE.Mesh(
		new THREE.CylinderGeometry(model.depth * 0.62, model.depth * 0.62, model.width * 0.78, 24, 1),
		blackOf(0.5),
	)
	hinge.rotation.z = Math.PI / 2
	deck.add(put(hinge, 0, -model.depth * 0.5, model.depth * 0.1))
	deck.rotation.x = (-model.deck.fold * Math.PI) / 180
	group.add(put(deck, 0, model.height / 2, 0))
	return group
}

/** The thing `model` describes, facing the eye, with `dressing.shot` on its screen. */
export const thingOf = (model: Model, dressing: Dressing): THREE.Group => {
	if (model.kind === "sheet") return sheet(model, dressing)
	if (model.kind === "slab") return slab(model, dressing)
	return laptop(model, dressing)
}
