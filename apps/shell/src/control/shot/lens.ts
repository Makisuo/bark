/**
 * The lens a shot is taken through, which is what makes a drawn picture read as a photographed one: how
 * far it stands from the subject (and so how hard the perspective is), how wide it is open (and so how
 * thin the slice in focus is), and what the glass and the sensor leave on every picture: darker corners,
 * a glow round what is bright, and grain.
 *
 * The stage does the focus, the haze, the glow and the fringes of colour, on the thing itself
 * (`stage/main.ts`, `stage/draw.ts`). The corners and the grain
 * are the whole picture's, and are laid over the page (`finishOf`).
 */
import type { ShotLens } from "@bark/control"

/** A lens there is, where `auto` has been settled to one. */
export type LensKind = Exclude<ShotLens, "auto">

interface Glass {
	/** How much further off than a card is usually seen from; under 1 is closer, and harder perspective. */
	readonly distance: number
	/** The radius of the lens's opening, as a share of the shot's longer side. */
	readonly aperture: number
	/** How dark the corners go, 0 to 1. */
	readonly vignette: number
	/** How much what is bright glows, 0 to 1. */
	readonly bloom: number
	/** The sensor's grain, 0 to 1. */
	readonly grain: number
	/** How far what is furthest behind the focus fades into what is behind the shot, 0 to 1. */
	readonly haze: number
	/** How far the glass pulls colours apart toward the corners, 0 to 1. */
	readonly fringe: number
}

export const LENSES = {
	none: { distance: 1, aperture: 0, vignette: 0, bloom: 0, grain: 0, haze: 0, fringe: 0 },
	portrait: {
		distance: 1.1,
		aperture: 0.022,
		vignette: 0.22,
		bloom: 0.5,
		grain: 0.16,
		haze: 0.18,
		fringe: 0.3,
	},
	macro: {
		distance: 0.72,
		aperture: 0.036,
		vignette: 0.3,
		bloom: 0.6,
		grain: 0.2,
		haze: 0.42,
		fringe: 0.55,
	},
	wide: { distance: 0.5, aperture: 0.008, vignette: 0.4, bloom: 0.4, grain: 0.2, haze: 0.12, fringe: 0.8 },
	tele: { distance: 2.4, aperture: 0.07, vignette: 0.16, bloom: 0.5, grain: 0.16, haze: 0.26, fringe: 0.2 },
} satisfies { readonly [Kind in LensKind]: Glass }

/** What `kind` leaves over the whole picture at `strength`: its darker corners and its grain. */
export const finishOf = (kind: LensKind, strength: number): string => {
	const glass = LENSES[kind]
	const dark = Number(Math.min(1, glass.vignette * strength).toFixed(3))
	const grain = Number(Math.min(1, glass.grain * strength).toFixed(3))
	return `${
		dark > 0
			? `<div class="cast" style="background:radial-gradient(ellipse 72% 72% at 50% 50%,rgb(0 0 0 / 0) 55%,rgb(0 0 0 / ${dark}) 140%)"></div>`
			: ""
	}${
		grain > 0
			? `<svg class="cast" style="mix-blend-mode:overlay;opacity:${grain}"><filter id="sensor" color-interpolation-filters="sRGB"><feTurbulence type="fractalNoise" baseFrequency="1.1" numOctaves="2" seed="7" stitchTiles="stitch"/><feColorMatrix type="saturate" values="0"/><feComponentTransfer><feFuncR type="linear" slope="1.6" intercept="-0.3"/><feFuncG type="linear" slope="1.6" intercept="-0.3"/><feFuncB type="linear" slope="1.6" intercept="-0.3"/><feFuncA type="linear" slope="0" intercept="1"/></feComponentTransfer></filter><rect width="100%" height="100%" filter="url(#sensor)"/></svg>`
			: ""
	}`
}
