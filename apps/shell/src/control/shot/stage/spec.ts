/**
 * What the stage is asked to draw (`main.ts`): the thing the shot is shown on, where it is on the canvas,
 * how it is turned, and the lens it is seen through. The shell writes it (`compose.ts`) and the page's
 * script reads it, so it is plain data.
 *
 * Every length is in canvas pixels and every place is as the page's own CSS has it: x to the right, y
 * down, z toward the eye. The stage draws what CSS's `perspective() rotateX() rotateY() rotateZ()` would
 * show of the same thing, so its picture lies exactly over the shadows the page draws under it.
 */

/** A rectangle on a thing's face, from the face's top left. */
export interface Patch {
	readonly left: number
	readonly top: number
	readonly width: number
	readonly height: number
	readonly corner: number
}

/** A button on a device's side: which side, and where along it from the body's top. */
export interface SideButton {
	readonly side: "left" | "right"
	readonly top: number
	readonly height: number
}

/** Whether a device is in its dark finish or its light one. */
export type Finish = "dark" | "light"

/** A window or a picture on its own: a thin sheet with the shot on all of its face. */
export interface Sheet {
	readonly kind: "sheet"
	readonly width: number
	readonly height: number
	readonly corner: number
	readonly depth: number
	readonly finish: Finish
}

/** A phone or a tablet: a metal body, a glass front, and the shot on its screen. */
export interface Slab {
	readonly kind: "slab"
	readonly width: number
	readonly height: number
	readonly corner: number
	readonly depth: number
	/** How far the body's edges are rounded over. */
	readonly round: number
	readonly screen: Patch
	/** The cut-out a phone has in its screen, or `null`. */
	readonly island: Patch | null
	/** The middle of the camera in a tablet's bezel and its radius, or `null`. */
	readonly camera: { readonly x: number; readonly y: number; readonly radius: number } | null
	readonly buttons: ReadonlyArray<SideButton>
	/** How far a button stands out of the side. */
	readonly proud: number
	/** Whether the foot of the body has a phone's port and speakers. */
	readonly port: boolean
	readonly finish: Finish
}

/** A laptop: its lid, which is the thing that is turned, and the deck hinged along the lid's foot. */
export interface Laptop {
	readonly kind: "laptop"
	readonly width: number
	readonly height: number
	readonly corner: number
	readonly depth: number
	readonly screen: Patch
	readonly camera: { readonly x: number; readonly y: number; readonly radius: number }
	readonly deck: {
		readonly length: number
		readonly thick: number
		readonly corner: number
		/** How far the deck is folded up toward the eye from lying flat below the lid, in degrees. */
		readonly fold: number
	}
	readonly finish: Finish
}

export type Model = Sheet | Slab | Laptop

export interface StageSpec {
	/** The canvas. */
	readonly width: number
	readonly height: number
	/** Image pixels per canvas pixel. */
	readonly ratio: number
	/** Where the middle of the model's face is on the canvas. */
	readonly origin: { readonly x: number; readonly y: number }
	/** How far the eye is from the canvas. */
	readonly eye: number
	/** The turn about each axis in degrees, as CSS's `rotateX() rotateY() rotateZ()` take them. */
	readonly turn: { readonly x: number; readonly y: number; readonly z: number }
	readonly model: Model
	/** How wide the lens is open, as the radius of its opening. 0 is a pinhole: everything sharp. */
	readonly aperture: number
	/** How far in front of the canvas (behind it, when negative) is in focus. */
	readonly focus: number
	/** How much what is bright glows, 0 to 1. */
	readonly bloom: number
	/** How far what is furthest behind the focus fades into what is behind the thing, 0 to 1. */
	readonly haze: number
	/** How far the lens pulls colours apart toward the picture's corners, 0 to 1. */
	readonly fringe: number
	/** How much the screen's glass mirrors the room, 0 to 1. */
	readonly sheen: number
}

/** What the stage answers once the picture is on the canvas. */
export interface StageReport {
	/** How many times the scene was drawn to make the picture. */
	readonly passes: number
	readonly ms: number
	/** The graphics card that drew it. */
	readonly drawnBy: string
}
