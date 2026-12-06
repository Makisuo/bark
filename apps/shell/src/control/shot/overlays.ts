/**
 * Light and shadow cast over the whole picture, shot and background alike: sun through a window, through
 * blinds, through a palm, a branch or a tree's crown, bands of it across a wall, a spotlight from a corner,
 * darkened edges. Each is drawn, not a photograph: shapes blurred until they read as shadow, the nearer
 * ones sharper than those far off.
 *
 * A scene says where the sun falls and where it does not, and is laid on one of two ways. As shade it
 * darkens what is in shadow, which is how such a picture is usually lit. As light it leaves the shadow
 * alone and brightens what the sun reaches instead, which washes a picture in light with the shapes kept
 * in it.
 */
import type { ShotOverlay, ShotOverlayMode } from "@bark/control"
import { Match } from "effect"

export interface Cast {
	readonly kind: ShotOverlay
	readonly mode: ShotOverlayMode
	/** 0 for nothing to 1 for as strong as it looks right; above 1 is heavier still. */
	readonly strength: number
	readonly width: number
	readonly height: number
	/** How many canvas pixels one of the design's is. */
	readonly unit: number
}

const n = (value: number) => Number(value.toFixed(1))

/** The same numbers every time: a shot drawn twice has its leaves in the same places. */
const seeded = (seed: number) => {
	let state = seed
	return () => {
		state = (state + 0x6d2b79f5) | 0
		let mixed = Math.imul(state ^ (state >>> 15), 1 | state)
		mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed
		return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296
	}
}

/** Shapes at one distance from what they fall on, drawn in `currentColor`. */
interface Depth {
	readonly body: string
	/** How soft their edges are, in the design's pixels: a shadow far from what casts it is soft. */
	readonly blur: number
	/** How much they count, 0 to 1: far shapes are fainter as well as softer. */
	readonly weight: number
}

interface Scene {
	/** Whether what is drawn is where the sun falls (a window's panes) or what stands in its way (leaves). */
	readonly drawn: "sun" | "shadow"
	readonly depths: ReadonlyArray<Depth>
	/** How dark its shade is and how bright its light, at full strength. */
	readonly shade: number
	readonly light: number
}

const SHADE = "#0b1026"
const SUN = "#fff8ea"

const layer = (blend: string, opacity: number, body: string, { width, height }: Cast) =>
	`<svg class="cast" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" style="mix-blend-mode:${blend};opacity:${Number(Math.min(1, opacity).toFixed(3))}">${body}</svg>`

/**
 * `color` over the part of the canvas that is in the sun, or the part in shadow. Ids are the document's,
 * so each layer's are its own (`id`).
 */
const over = (
	cast: Cast,
	scene: Scene,
	part: "sun" | "shadow",
	paint: { readonly id: string; readonly color: string },
) => {
	const { width, height } = cast
	// What is drawn is the part asked for, or everything else is.
	const asked = scene.drawn === part
	const depths = scene.depths.map(
		(depth, index) =>
			`<filter id="${paint.id}${index}" x="-40%" y="-40%" width="180%" height="180%"><feGaussianBlur stdDeviation="${n(depth.blur * cast.unit)}"/></filter><g fill="currentColor" style="color:${asked ? "#fff" : "#000"}" opacity="${depth.weight}" filter="url(#${paint.id}${index})">${depth.body}</g>`,
	)
	return `<defs><mask id="${paint.id}" maskUnits="userSpaceOnUse" x="0" y="0" width="${width}" height="${height}"><rect width="${width}" height="${height}" fill="${asked ? "#000" : "#fff"}"/>${depths.join("")}</mask></defs><rect width="${width}" height="${height}" fill="${paint.color}" mask="url(#${paint.id})"/>`
}

const laid = (cast: Cast, scene: Scene) =>
	Match.value(cast.mode).pipe(
		Match.when(
			"shade",
			() =>
				layer(
					"multiply",
					scene.shade * cast.strength,
					over(cast, scene, "shadow", { id: "shade", color: SHADE }),
					cast,
				) +
				// Where the sun comes through an opening it is brighter than the picture was, not only less dark.
				(scene.drawn === "sun"
					? layer(
							"soft-light",
							0.26 * cast.strength,
							over(cast, scene, "sun", { id: "sun", color: SUN }),
							cast,
						)
					: ""),
		),
		Match.when("light", () =>
			layer(
				"screen",
				scene.light * cast.strength,
				over(cast, scene, "sun", { id: "sun", color: SUN }),
				cast,
			),
		),
		Match.exhaustive,
	)

/** A window's panes, leaning as late sun through one falls across a wall. */
const windowPanes = (cast: Cast): Scene => {
	const side = Math.max(cast.width, cast.height)
	const pane = { width: side * 0.25, height: side * 0.33, gap: side * 0.02 }
	const panes: Array<string> = []
	for (let row = -1; row < 2; row++)
		for (let column = -1; column < 2; column++)
			panes.push(
				`<rect x="${n(column * (pane.width + pane.gap) - pane.width / 2)}" y="${n(row * (pane.height + pane.gap) - pane.height / 2)}" width="${n(pane.width)}" height="${n(pane.height)}"/>`,
			)
	return {
		drawn: "sun",
		depths: [
			{
				body: `<g transform="translate(${n(cast.width * 0.44)} ${n(cast.height * 0.46)}) rotate(-9) skewX(-26)">${panes.join("")}</g>`,
				blur: 9,
				weight: 1,
			},
		],
		shade: 0.18,
		light: 0.2,
	}
}

/** The slats of a blind: bars of sun with thinner shadow between them. */
const blinds = (cast: Cast): Scene => {
	const side = Math.max(cast.width, cast.height)
	const slat = { height: side * 0.034, gap: side * 0.022, width: side * 1.3 }
	const count = 19
	const slats = Array.from({ length: count }, (_, index) => {
		const y = (index - count / 2) * (slat.height + slat.gap)
		return `<rect x="${n(-slat.width / 2)}" y="${n(y)}" width="${n(slat.width)}" height="${n(slat.height)}" rx="${n(slat.height * 0.2)}"/>`
	})
	return {
		drawn: "sun",
		depths: [
			{
				body: `<g transform="translate(${n(cast.width * 0.47)} ${n(cast.height * 0.5)}) rotate(-17) skewX(-22)">${slats.join("")}</g>`,
				blur: 7,
				weight: 1,
			},
		],
		shade: 0.18,
		light: 0.2,
	}
}

/**
 * Bars across the whole canvas at `angle`, each as thick as one of `thick` and as far from the next as one
 * of `apart`, both as shares of the canvas's longer side: no two alike, as light through anything real.
 */
const bars = (
	cast: Cast,
	random: () => number,
	run: {
		readonly angle: number
		readonly thick: readonly [number, number]
		readonly apart: readonly [number, number]
	},
) => {
	const side = Math.max(cast.width, cast.height)
	const between = ([low, high]: readonly [number, number]) => side * (low + random() * (high - low))
	const drawn: Array<string> = []
	for (let y = -side; y < side;) {
		const thick = between(run.thick)
		drawn.push(`<rect x="${n(-side * 1.2)}" y="${n(y)}" width="${n(side * 2.4)}" height="${n(thick)}"/>`)
		y += thick + between(run.apart)
	}
	return `<g transform="translate(${n(cast.width / 2)} ${n(cast.height / 2)}) rotate(${run.angle})">${drawn.join("")}</g>`
}

/** Soft bands of sun rising across the picture, as through a tall window a long way off. */
const stripes = (cast: Cast): Scene => ({
	drawn: "sun",
	depths: [
		{
			body: bars(cast, seeded(3), { angle: -34, thick: [0.035, 0.085], apart: [0.03, 0.07] }),
			blur: 17,
			weight: 1,
		},
	],
	shade: 0.22,
	light: 0.2,
})

/** A few hard-edged beams of shadow falling the other way, as from a railing close by. */
const beams = (cast: Cast): Scene => ({
	drawn: "shadow",
	depths: [
		{
			body: bars(cast, seeded(11), { angle: 32, thick: [0.04, 0.1], apart: [0.13, 0.24] }),
			blur: 3,
			weight: 1,
		},
	],
	shade: 0.22,
	light: 0.16,
})

interface Point {
	readonly x: number
	readonly y: number
}

/** A stem bending from `from`: where it is and which way it heads at each point along it. */
const stemOf = (
	from: Point,
	growth: { readonly angle: number; readonly length: number; readonly bend: number },
) => {
	const heading = (growth.angle * Math.PI) / 180
	const to = {
		x: from.x + Math.cos(heading) * growth.length,
		y: from.y + Math.sin(heading) * growth.length,
	}
	const control = {
		x: (from.x + to.x) / 2 - Math.sin(heading) * growth.bend * growth.length,
		y: (from.y + to.y) / 2 + Math.cos(heading) * growth.bend * growth.length,
	}
	return {
		at: (t: number): Point => ({
			x: (1 - t) ** 2 * from.x + 2 * (1 - t) * t * control.x + t ** 2 * to.x,
			y: (1 - t) ** 2 * from.y + 2 * (1 - t) * t * control.y + t ** 2 * to.y,
		}),
		heading: (t: number) =>
			Math.atan2(
				2 * (1 - t) * (control.y - from.y) + 2 * t * (to.y - control.y),
				2 * (1 - t) * (control.x - from.x) + 2 * t * (to.x - control.x),
			),
		path: `<path d="M${n(from.x)} ${n(from.y)}Q${n(control.x)} ${n(control.y)} ${n(to.x)} ${n(to.y)}" fill="none" stroke="currentColor" stroke-width="${n(growth.length * 0.008)}" stroke-linecap="round"/>`,
	}
}

/**
 * A leaf from `base`, `reach` long, leaning `lean` (radians). `belly` is how wide it is against its
 * length and `swell` where along it that is: a palm's leaflet is a sliver widest in the middle, a broad
 * leaf is round near its stalk and comes to a point.
 */
const leaf = (
	base: Point,
	lean: number,
	reach: number,
	form: { readonly belly: number; readonly swell: number },
) => {
	const tip = { x: base.x + Math.cos(lean) * reach, y: base.y + Math.sin(lean) * reach }
	const wide = reach * form.belly
	const across = { x: -Math.sin(lean) * wide, y: Math.cos(lean) * wide }
	const along = (share: number) => ({
		x: base.x + Math.cos(lean) * reach * share,
		y: base.y + Math.sin(lean) * reach * share,
	})
	const near = along(form.swell)
	const far = along(Math.min(0.95, form.swell + 0.45))
	const out = `C${n(near.x + across.x)} ${n(near.y + across.y)} ${n(far.x + across.x * 0.55)} ${n(far.y + across.y * 0.55)} ${n(tip.x)} ${n(tip.y)}`
	const back = `C${n(far.x - across.x * 0.55)} ${n(far.y - across.y * 0.55)} ${n(near.x - across.x)} ${n(near.y - across.y)} ${n(base.x)} ${n(base.y)}`
	return `M${n(base.x)} ${n(base.y)}${out}${back}Z`
}

const SLIVER = { belly: 0.11, swell: 0.3 }
const BROAD = { belly: 0.42, swell: 0.22 }

/**
 * A frond: a stem bending from `from`, with leaflets down both sides that are longest a third of the way
 * along and taper to the tip.
 */
const frond = (
	random: () => number,
	from: Point,
	growth: {
		readonly angle: number
		readonly length: number
		readonly bend: number
		readonly leaflets: number
	},
) => {
	const stem = stemOf(from, growth)
	const leaflets: Array<string> = []
	for (let index = 0; index < growth.leaflets; index++) {
		const t = 0.14 + (0.86 * index) / (growth.leaflets - 1)
		// Longest a third of the way along, short at the stem's foot and at its tip.
		const reach =
			growth.length * 0.3 * Math.sin(Math.PI * (0.12 + 0.88 * t) ** 0.7) * (0.85 + random() * 0.3)
		for (const side of [-1, 1]) {
			const lean = stem.heading(t) + (side * ((62 - 34 * t + (random() - 0.5) * 12) * Math.PI)) / 180
			leaflets.push(leaf(stem.at(t), lean, reach, SLIVER))
		}
	}
	return `<path d="${leaflets.join("")}"/>${stem.path}`
}

/** A spray: a twig bending from `from` with broad leaves to either side in turn, and one at its tip. */
const spray = (
	random: () => number,
	from: Point,
	growth: {
		readonly angle: number
		readonly length: number
		readonly bend: number
		readonly leaves: number
		/** A leaf's length, in canvas pixels. */
		readonly leaf: number
	},
) => {
	const stem = stemOf(from, growth)
	const leaves: Array<string> = []
	for (let index = 0; index < growth.leaves; index++) {
		const t = 0.2 + (0.8 * index) / growth.leaves + (random() - 0.5) * 0.04
		const side = index % 2 === 0 ? 1 : -1
		const lean = stem.heading(t) + (side * ((48 + (random() - 0.5) * 26) * Math.PI)) / 180
		leaves.push(leaf(stem.at(t), lean, growth.leaf * (0.75 + random() * 0.4), BROAD))
	}
	leaves.push(leaf(stem.at(1), stem.heading(1) + (random() - 0.5) * 0.3, growth.leaf, BROAD))
	return `<path d="${leaves.join("")}"/>${stem.path}`
}

/** Palm fronds reaching in from the top left and the right edge, the nearer ones sharper. */
const palm = (cast: Cast): Scene => {
	const { width, height } = cast
	const side = Math.max(width, height)
	const random = seeded(7)
	const near = [
		frond(
			random,
			{ x: -0.06 * width, y: 0.08 * height },
			{ angle: 24, length: side * 0.62, bend: 0.16, leaflets: 15 },
		),
		frond(
			random,
			{ x: 0.16 * width, y: -0.12 * height },
			{ angle: 62, length: side * 0.5, bend: -0.14, leaflets: 13 },
		),
	]
	const far = [
		frond(
			random,
			{ x: -0.1 * width, y: 0.5 * height },
			{ angle: -18, length: side * 0.46, bend: 0.2, leaflets: 12 },
		),
		frond(
			random,
			{ x: 1.08 * width, y: 0.3 * height },
			{ angle: 152, length: side * 0.52, bend: -0.18, leaflets: 14 },
		),
	]
	return {
		drawn: "shadow",
		depths: [
			{ body: far.join(""), blur: 13, weight: 0.65 },
			{ body: near.join(""), blur: 6, weight: 1 },
		],
		shade: 0.24,
		light: 0.16,
	}
}

/** One bough with large leaves, close to the lens and out of focus, hanging in from the top left. */
const branch = (cast: Cast): Scene => {
	const { width, height } = cast
	const side = Math.max(width, height)
	const random = seeded(23)
	return {
		drawn: "shadow",
		depths: [
			{
				body: spray(
					random,
					{ x: 1.06 * width, y: 0.72 * height },
					{ angle: 196, length: side * 0.42, bend: 0.2, leaves: 5, leaf: side * 0.12 },
				),
				blur: 20,
				weight: 0.6,
			},
			{
				body:
					spray(
						random,
						{ x: -0.08 * width, y: -0.06 * height },
						{ angle: 30, length: side * 0.66, bend: 0.18, leaves: 7, leaf: side * 0.17 },
					) +
					spray(
						random,
						{ x: 0.2 * width, y: -0.14 * height },
						{ angle: 74, length: side * 0.36, bend: -0.2, leaves: 4, leaf: side * 0.14 },
					),
				blur: 11,
				weight: 1,
			},
		],
		shade: 0.26,
		light: 0.16,
	}
}

/** Leaves all across the picture, sprays of them at two distances, as under a hedge. */
const foliage = (cast: Cast): Scene => {
	const { width, height } = cast
	const side = Math.max(width, height)
	const random = seeded(41)
	const twig = (x: number, y: number, angle: number, reach: number) =>
		spray(
			random,
			{ x: x * width, y: y * height },
			{ angle, length: side * reach, bend: (random() - 0.5) * 0.5, leaves: 6, leaf: side * 0.075 },
		)
	return {
		drawn: "shadow",
		depths: [
			{
				body:
					twig(-0.05, 0.62, -24, 0.5) +
					twig(0.5, 1.08, -70, 0.42) +
					twig(1.05, 0.15, 160, 0.46) +
					twig(0.72, -0.08, 112, 0.4),
				blur: 15,
				weight: 0.6,
			},
			{
				body:
					twig(-0.06, 0.1, 22, 0.52) +
					twig(0.34, -0.1, 68, 0.44) +
					twig(1.06, 0.6, 204, 0.5) +
					twig(0.14, 1.08, -52, 0.4),
				blur: 6,
				weight: 1,
			},
		],
		shade: 0.24,
		light: 0.16,
	}
}

/** A tree's crown over the top right: boughs with thick clusters of small leaves, and gaps of sky between. */
const canopy = (cast: Cast): Scene => {
	const { width, height } = cast
	const side = Math.max(width, height)
	const random = seeded(59)
	const root = { x: 1.08 * width, y: -0.1 * height }
	const bough = (angle: number, reach: number, bend: number) => {
		const stem = stemOf(root, { angle, length: side * reach, bend })
		const leaves: Array<string> = []
		for (let cluster = 0; cluster < 6; cluster++) {
			const middle = stem.at(0.28 + cluster * 0.145)
			for (let index = 0; index < 34; index++) {
				// Two throws of the dice put more leaves near the middle of a cluster than at its edge.
				const away = ((random() + random()) / 2) * side * 0.11
				const round = random() * Math.PI * 2
				leaves.push(
					leaf(
						{ x: middle.x + Math.cos(round) * away, y: middle.y + Math.sin(round) * away },
						random() * Math.PI * 2,
						side * (0.022 + random() * 0.018),
						BROAD,
					),
				)
			}
		}
		return `<path d="${leaves.join("")}"/>${stem.path}`
	}
	return {
		drawn: "shadow",
		depths: [
			{ body: bough(128, 0.74, -0.1) + bough(172, 0.5, 0.08), blur: 12, weight: 0.6 },
			{ body: bough(150, 0.66, 0.12) + bough(106, 0.52, -0.14), blur: 4.5, weight: 1 },
		],
		shade: 0.26,
		light: 0.16,
	}
}

/** Spots of sun that have come down through leaves a long way up: round, soft, run together in patches. */
const dapple = (cast: Cast): Scene => {
	const { width, height } = cast
	const side = Math.max(width, height)
	const random = seeded(71)
	const spots: Array<string> = []
	for (let patch = 0; patch < 26; patch++) {
		const middle = { x: random() * width, y: random() * height }
		const count = 5 + Math.floor(random() * 7)
		for (let index = 0; index < count; index++) {
			const away = random() * side * 0.12
			const round = random() * Math.PI * 2
			spots.push(
				`<circle cx="${n(middle.x + Math.cos(round) * away)}" cy="${n(middle.y + Math.sin(round) * away)}" r="${n(side * (0.016 + random() * 0.04))}"/>`,
			)
		}
	}
	return { drawn: "sun", depths: [{ body: spots.join(""), blur: 15, weight: 1 }], shade: 0.22, light: 0.2 }
}

const wash = (blend: string, opacity: number, background: string) =>
	`<div class="cast" style="mix-blend-mode:${blend};opacity:${Number(Math.min(1, opacity).toFixed(3))};background:${background}"></div>`

/** Light from the top left corner; as shade, the corner opposite falls away into shadow too. */
const spotlight = (cast: Cast) => {
	const light = wash(
		"soft-light",
		0.6 * cast.strength,
		"radial-gradient(circle at 14% 0, #fff 0, transparent 62%)",
	)
	return Match.value(cast.mode).pipe(
		Match.when(
			"shade",
			() =>
				light +
				wash(
					"multiply",
					0.22 * cast.strength,
					`radial-gradient(circle at 96% 104%, ${SHADE} 0, transparent 68%)`,
				),
		),
		Match.when("light", () => light),
		Match.exhaustive,
	)
}

/** Darkened edges; as light, a glow in the middle instead. */
const vignette = (cast: Cast) =>
	Match.value(cast.mode).pipe(
		Match.when("shade", () =>
			wash(
				"multiply",
				0.55 * cast.strength,
				"radial-gradient(ellipse 75% 75% at 50% 50%, transparent 52%, #05060f 130%)",
			),
		),
		Match.when("light", () =>
			wash(
				"screen",
				0.3 * cast.strength,
				`radial-gradient(ellipse 70% 70% at 50% 50%, ${SUN} 0, transparent 75%)`,
			),
		),
		Match.exhaustive,
	)

const scene = (drawn: (cast: Cast) => Scene) => (cast: Cast) => laid(cast, drawn(cast))

const CASTS = {
	none: () => "",
	window: scene(windowPanes),
	blinds: scene(blinds),
	stripes: scene(stripes),
	beams: scene(beams),
	palm: scene(palm),
	branch: scene(branch),
	foliage: scene(foliage),
	canopy: scene(canopy),
	dapple: scene(dapple),
	spotlight,
	vignette,
} satisfies { readonly [Kind in ShotOverlay]: (cast: Cast) => string }

/** The overlay's layers, drawn over everything else on the canvas. */
export const overlayOf = (cast: Cast): string => (cast.strength <= 0 ? "" : CASTS[cast.kind](cast))

/**
 * Film grain over the background: it gives a flat gradient texture, and hides the banding in one. The
 * noise is grey with its contrast raised, laid on so that it lightens and darkens what is under it evenly.
 */
export const grainOf = (amount: number): string =>
	amount <= 0
		? ""
		: `<svg class="cast" style="mix-blend-mode:overlay;opacity:${Number(Math.min(1, amount).toFixed(3))}"><filter id="grain"><feTurbulence type="fractalNoise" baseFrequency="0.8" numOctaves="2" stitchTiles="stitch"/><feColorMatrix type="saturate" values="0"/><feComponentTransfer><feFuncR type="linear" slope="1.8" intercept="-0.4"/><feFuncG type="linear" slope="1.8" intercept="-0.4"/><feFuncB type="linear" slope="1.8" intercept="-0.4"/><feFuncA type="linear" slope="0" intercept="1"/></feComponentTransfer></filter><rect width="100%" height="100%" filter="url(#grain)"/></svg>`
