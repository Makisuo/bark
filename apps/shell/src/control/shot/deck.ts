/**
 * A laptop's deck: the keyboard and trackpad, hinged along the foot of the lid. The lid is the card,
 * which is what is turned; the deck hangs from it, folded toward the eye.
 *
 * The stage builds the deck itself (`stage/things.ts`); what is here is its size, the room it needs, and
 * its shadow on what it stands on, which the page draws.
 */
import { foldedOn, type Hinge, type Point, type Turn, viewOf } from "./layout.ts"

/** What a laptop's deck is, in whatever pixels its lid is measured in. */
export interface DeckSize {
	readonly width: number
	/** From the hinge to the front edge. */
	readonly length: number
	readonly thick: number
	readonly corner: number
}

/**
 * How far the deck is folded up toward the eye from lying flat below the lid, in degrees: a laptop open
 * a little past upright, as one in use is.
 */
export const FOLD = 72

/** The deck's corners, top and underside, in the lid's terms: what a layout must leave room for. */
export const reachOf = (deck: DeckSize, hinge: Hinge): ReadonlyArray<Point> =>
	[0, -deck.thick].flatMap((z) =>
		(
			[
				[-deck.width / 2, 0, z],
				[deck.width / 2, 0, z],
				[deck.width / 2, deck.length, z],
				[-deck.width / 2, deck.length, z],
			] satisfies ReadonlyArray<Point>
		).map((corner) => foldedOn(hinge, corner)),
	)

export interface Deck extends DeckSize {
	/** Where the lid's middle is on the canvas. */
	readonly origin: { readonly x: number; readonly y: number }
	readonly hinge: Hinge
	readonly turn: Turn
	readonly eye: number
	/** The lid's own turn, as CSS writes it. */
	readonly turnCss: string
}

const px = (value: number) => `${Number(value.toFixed(2))}px`

/**
 * The deck's shadow on what it stands on, as an element under its underside and that element's style.
 * `shadow` is given how a step down the picture lies along the deck, and answers with the shadow's CSS.
 */
export const deckShadow = (
	deck: Deck,
	shadow: (laid: (x: number, y: number) => readonly [number, number]) => string,
) => {
	const { width, length, hinge } = deck
	const cast = shadow(viewOf(deck.turn, deck.eye, hinge).laid)
	if (cast === "") return { html: "", css: "" }
	// The lid's turn, and then the fold about the hinge, which runs along the deck's own top edge.
	const folded = `${deck.turnCss} translateY(${px(hinge.y)}) rotateX(${Number(hinge.fold.toFixed(2))}deg) translateY(${px(-hinge.y)})`
	return {
		html: `<div class="deckground"></div>`,
		css: `
.deckground{position:absolute;left:${px(deck.origin.x - width / 2)};top:${px(deck.origin.y + hinge.y)};width:${px(width)};height:${px(length)};border-radius:${px(deck.corner)};transform-origin:${px(width / 2)} ${px(-hinge.y)};box-shadow:${cast};transform:${folded} translateZ(${px(-deck.thick)})}`,
	}
}
