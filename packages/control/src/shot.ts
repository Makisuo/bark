/**
 * What `screenshot_styled` can be asked for: a picture made to be shared, with the page's screenshot set
 * in a frame on a background, lit and shadowed. The names here are the request's vocabulary, which the
 * CLI's flags and the MCP tool's schema are made from; the shell draws them (`apps/shell/src/control/shot`).
 */
import { Schema } from "effect"
import { ImageFormat } from "./devices.ts"

/**
 * The largest picture taken in to style or to stand behind a shot, and the largest shot given back. Both
 * cross the socket as base64 in one message: two pictures in, or a shot and its preview out, stay under
 * `MAX_MESSAGE_CHARS`.
 */
export const MAX_PICTURE_BYTES = 20 * 1024 * 1024
export const MAX_SHOT_BYTES = 40 * 1024 * 1024

export const ShotCanvasPreset = Schema.Literals([
	"twitter",
	"linkedin",
	"og",
	"instagram",
	"instagram-portrait",
	"story",
	"product-hunt",
	"dribbble",
	"youtube",
	"github",
])
export type ShotCanvasPreset = typeof ShotCanvasPreset.Type

export interface CanvasSize {
	readonly width: number
	readonly height: number
}

/** Where pictures get posted, at the size each shows them best, in CSS pixels. */
export const CANVASES = {
	twitter: { width: 1600, height: 900 },
	linkedin: { width: 1200, height: 627 },
	og: { width: 1200, height: 630 },
	instagram: { width: 1080, height: 1080 },
	"instagram-portrait": { width: 1080, height: 1350 },
	story: { width: 1080, height: 1920 },
	"product-hunt": { width: 1270, height: 760 },
	dribbble: { width: 1600, height: 1200 },
	youtube: { width: 1280, height: 720 },
	github: { width: 1280, height: 640 },
} satisfies { readonly [Preset in ShotCanvasPreset]: CanvasSize }

/** Other names agents reach for. */
const CANVAS_ALIASES = new Map<string, ShotCanvasPreset>([
	["x", "twitter"],
	["tweet", "twitter"],
	["16:9", "twitter"],
	["opengraph", "og"],
	["open-graph", "og"],
	["facebook", "og"],
	["square", "instagram"],
	["1:1", "instagram"],
	["portrait", "instagram-portrait"],
	["4:5", "instagram-portrait"],
	["tiktok", "story"],
	["reel", "story"],
	["9:16", "story"],
	["producthunt", "product-hunt"],
	["4:3", "dribbble"],
	["thumbnail", "youtube"],
])

/** The smallest and largest side a canvas of one's own may have, in CSS pixels. */
export const CANVAS_MIN = 200
export const CANVAS_MAX = 4096

/**
 * The canvas a name means: a preset's size, `"auto"` for one that wraps the shot, a size of one's own
 * written `1600x900`, or `undefined` for anything else.
 */
export const canvasOf = (name: string): CanvasSize | "auto" | undefined => {
	const key = name.trim().toLowerCase()
	if (key === "auto") return "auto"
	const preset = Schema.is(ShotCanvasPreset)(key) ? key : CANVAS_ALIASES.get(key)
	if (preset !== undefined) return CANVASES[preset]
	const size = /^(\d{2,5})\s*[x×]\s*(\d{2,5})$/.exec(key)
	if (size === null) return undefined
	const [width, height] = [Number(size[1]), Number(size[2])]
	const fits = (side: number) => side >= CANVAS_MIN && side <= CANVAS_MAX
	return fits(width) && fits(height) ? { width, height } : undefined
}

/**
 * The backgrounds with a name. `auto` is made from the shot's own colours and `transparent` leaves the
 * canvas clear; the rest are meshes of colour, plain tones and patterns.
 */
export const ShotBackground = Schema.Literals([
	"auto",
	"transparent",
	"aurora",
	"sunset",
	"ocean",
	"candy",
	"peach",
	"mint",
	"lavender",
	"sky",
	"ember",
	"forest",
	"midnight",
	"graphite",
	"ink",
	"paper",
	"snow",
	"sand",
	"grid",
	"grid-light",
	"dots",
	"dots-dark",
])
export type ShotBackground = typeof ShotBackground.Type

/**
 * What the shot sits in: a macOS window, a browser window with the page's address, or a phone, tablet or
 * laptop drawn around it. `auto` picks by what was pictured: a browser for a page, a phone or tablet for a
 * mobile device, nothing for an element or an image.
 */
export const ShotFrame = Schema.Literals(["auto", "none", "window", "browser", "phone", "tablet", "laptop"])
export type ShotFrame = typeof ShotFrame.Type

/** Whether the frame is light or dark; `auto` goes by the shot. */
export const ShotTheme = Schema.Literals(["auto", "light", "dark"])
export type ShotTheme = typeof ShotTheme.Type

/** A band around the shot, inside its shadow: frosted glass over the background, or a solid mat. */
export const ShotBorder = Schema.Literals(["none", "glass", "solid"])
export type ShotBorder = typeof ShotBorder.Type

/**
 * The shadow under the shot. `soft` is wide and diffuse, `hug` stays close, `deep` falls far below, `hard`
 * is a solid offset block, and `glow` is light in the shot's own colour.
 */
export const ShotShadow = Schema.Literals(["none", "soft", "hug", "deep", "hard", "glow"])
export type ShotShadow = typeof ShotShadow.Type

/** Which edge or corner of the canvas the shot is held to; one larger than the canvas bleeds off the other side. */
export const ShotPosition = Schema.Literals([
	"center",
	"top",
	"bottom",
	"left",
	"right",
	"top-left",
	"top-right",
	"bottom-left",
	"bottom-right",
])
export type ShotPosition = typeof ShotPosition.Type

/** How the shot is sized to the canvas inside its padding: all of it, or its full width or height. */
export const ShotFit = Schema.Literals(["contain", "width", "height"])
export type ShotFit = typeof ShotFit.Type

/**
 * The shot turned in space: toward a side, leaning back, or lying flat seen from above. A laptop is
 * walked round instead, since its lid cannot lie back without its deck being seen from underneath.
 */
export const ShotTilt = Schema.Literals(["none", "left", "right", "up", "down", "iso-left", "iso-right"])
export type ShotTilt = typeof ShotTilt.Type

/**
 * Light and shadow cast over the whole picture: sun through a window or blinds, soft stripes or hard
 * beams of it, through a palm, a branch, a hedge's foliage or a tree's canopy, dappled spots of it, a
 * spotlight from a corner, or darkened edges.
 */
export const ShotOverlay = Schema.Literals([
	"none",
	"window",
	"blinds",
	"stripes",
	"beams",
	"palm",
	"branch",
	"foliage",
	"canopy",
	"dapple",
	"spotlight",
	"vignette",
])
export type ShotOverlay = typeof ShotOverlay.Type

/**
 * How an overlay is laid on: as `shade` it darkens what is in shadow; as `light` it leaves the shadow
 * alone and brightens what the sun reaches, washing the picture in light with the shapes kept in it.
 */
export const ShotOverlayMode = Schema.Literals(["shade", "light"])
export type ShotOverlayMode = typeof ShotOverlayMode.Type

/**
 * The lens the shot is taken through, which is what makes it read as a photograph: `portrait` is a short
 * telephoto opened up, with focus falling gently away; `macro` is close in, with hard perspective and a
 * thin slice in focus; `wide` is closer still, nearly all of it in focus; `tele` is from far off, flat,
 * with a soft falloff. The blur is a real one, of a thing drawn in space, and each lens leaves darker
 * corners, a glow round what is bright, and grain. `auto` is
 * `portrait` for a shot turned in space or in a laptop, which is a scene to photograph, and `none` for a
 * shot facing the eye, which is left as it was drawn.
 */
export const ShotLens = Schema.Literals(["auto", "none", "portrait", "macro", "wide", "tele"])
export type ShotLens = typeof ShotLens.Type

/** A styled shot: the picture, a small JPEG of it to look at, and its size in image pixels. */
export const StyledShot = Schema.Struct({
	image: Schema.Uint8ArrayFromBase64,
	format: ImageFormat,
	width: Schema.Int,
	height: Schema.Int,
	/** The same picture as a JPEG at most 1200 pixels a side: small enough for an agent to look at. */
	preview: Schema.Uint8ArrayFromBase64,
	/** Whether a full page rendered on a device was longer than can be drawn, and was cut. */
	cut: Schema.Boolean,
	ms: Schema.Int,
})
export type StyledShot = typeof StyledShot.Type

const optional = <S extends Schema.Top>(schema: S, description: string) =>
	Schema.optionalKey(schema.annotate({ description }))

/**
 * How a styled shot looks. Every field has a default that looks right with nothing asked for: the page in
 * a browser window on a background made from its own colours, softly shadowed, on a 16:9 canvas.
 */
export const ShotLook = Schema.Struct({
	canvas: optional(
		Schema.String,
		`Where it will be posted: ${ShotCanvasPreset.literals.join(", ")}; auto to wrap the shot; or WIDTHxHEIGHT. Default twitter (1600x900)`,
	),
	background: optional(
		Schema.String,
		`${ShotBackground.literals.join(", ")}, or a CSS colour or gradient. Default auto: a mesh of the shot's own colours`,
	),
	backgroundImage: optional(Schema.Uint8ArrayFromBase64, "A picture to use as the background, base64"),
	backgroundBlur: optional(Schema.Finite, "Blur of backgroundImage, 0-100, default 0"),
	noise: optional(Schema.Finite, "Film grain over the background, 0-100, default 0"),
	frame: optional(
		ShotFrame,
		"What the shot sits in; phone, tablet and laptop are 3D devices, lit and shadowed. Default auto: browser for a page, phone or tablet for a mobile device, none for an element or image",
	),
	theme: optional(ShotTheme, "Light or dark frame; default auto, which goes by the shot"),
	title: optional(
		Schema.String,
		"A window's title or a browser's address; default the page's host in a browser",
	),
	border: optional(
		ShotBorder,
		"A band around the shot: frosted glass or a solid mat. Default none; a device has its own edge",
	),
	radius: optional(
		Schema.Finite,
		"Corner radius in canvas pixels; default 12 to 14 by frame; a device has its own corners",
	),
	shadow: optional(ShotShadow, "Default soft"),
	shadowStrength: optional(Schema.Finite, "0-200, default 100"),
	padding: optional(
		Schema.Finite,
		"Room around the shot, percent of the canvas's shorter side, 0-45, default 8",
	),
	fit: optional(
		ShotFit,
		"contain shows all of it (default); width or height fills that side and lets the rest bleed off the canvas",
	),
	zoom: optional(Schema.Finite, "Percent of the fitted size, 10-400, default 100"),
	position: optional(
		ShotPosition,
		"The edge or corner the shot is held to; one larger than the canvas bleeds off the other side. Default center",
	),
	offsetX: optional(Schema.Finite, "Nudge right, percent of the canvas's width"),
	offsetY: optional(Schema.Finite, "Nudge down, percent of the canvas's height"),
	tilt: optional(ShotTilt, "Turn the shot in space; with zoom and position, a close-up. Default none"),
	rotate: optional(Schema.Finite, "Degrees clockwise"),
	overlay: optional(ShotOverlay, "Light and shadow cast over the whole picture. Default none"),
	overlayMode: optional(
		ShotOverlayMode,
		"shade darkens what is in shadow (default); light brightens what the sun reaches instead",
	),
	overlayStrength: optional(Schema.Finite, "0-200, default 100"),
	lens: optional(
		ShotLens,
		"The lens it is taken through, for a photographed look: perspective, a falloff of focus on a tilted shot, darker corners, glow and grain. Default auto: portrait for a tilted shot or a laptop, none otherwise",
	),
	focus: optional(
		Schema.Finite,
		"Where along a tilted shot the lens is focused, 0 (its nearest edge) to 100 (its furthest). Default 50",
	),
	lensStrength: optional(Schema.Finite, "How strong the lens's blur and finish are, 0-200, default 100"),
	scale: optional(Schema.Finite, "Image pixels per canvas pixel, 1-3, default 2"),
	format: optional(ImageFormat, "Default png"),
	quality: optional(Schema.Int, "0-100 for jpeg and webp, default 92"),
})
export type ShotLook = typeof ShotLook.Type
