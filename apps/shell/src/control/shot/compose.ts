/**
 * The page a styled shot is pictured from: the canvas with its background, the shot in its frame placed
 * on it, its shadow, and whatever is cast over the lot. It is one HTML document with the pictures in it
 * as data, which loads nothing: its policy allows only its own styles and data images, so neither a
 * page's title nor a paint an agent wrote can reach the network.
 *
 * A window facing the eye is drawn by the page alone (`Flat`). Anything turned in space, any device, and
 * anything seen through a lens is `Staged`: the page keeps the background, the shadows and what is cast
 * over the picture, and leaves a canvas where the thing itself goes, which the stage draws in space
 * (`stage/main.ts`) with the shot's face, pictured first on its own, on its screen.
 */
import type {
	CanvasSize,
	ShotBorder,
	ShotFit,
	ShotOverlay,
	ShotOverlayMode,
	ShotPosition,
	ShotShadow,
	ShotTheme,
	ShotTilt,
} from "@bark/control"
import { Match } from "effect"
import { backgroundOf } from "./backgrounds.ts"
import { oklch, type Palette } from "./color.ts"
import { deckShadow, FOLD, reachOf } from "./deck.ts"
import { type Frame, type FrameKind, frameOf } from "./frames.ts"
import { LAPTOP_TILTS, type Layout, layoutOf, TILTS, viewOf } from "./layout.ts"
import { finishOf, type LensKind, LENSES } from "./lens.ts"
import { grainOf, overlayOf } from "./overlays.ts"
import type { Model, StageSpec } from "./stage/spec.ts"

/** Everything a styled shot was asked to look like, with the defaults filled in. */
export interface ShotStyle {
	readonly canvas: CanvasSize | "auto"
	/** A named background, `auto`, `transparent`, or a CSS colour or gradient that passed `isPaint`. */
	readonly background: string
	/** How far the background's own picture is blurred, in the design's pixels. */
	readonly backgroundBlur: number
	/** Film grain over the background, 0 to 1. */
	readonly noise: number
	readonly frame: FrameKind
	readonly theme: ShotTheme
	/** A window's title or a browser's address. */
	readonly title: string
	/** Whether the shot is a web page's viewport, which a phone shows under its status bar. */
	readonly page: boolean
	readonly border: ShotBorder
	/** The shot's corner radius in canvas pixels, or `null` for the frame's own. */
	readonly radius: number | null
	readonly shadow: ShotShadow
	/** 1 is the shadow as designed. */
	readonly shadowStrength: number
	/** Room around the shot, as a percentage of the canvas's shorter side. */
	readonly padding: number
	readonly fit: ShotFit
	readonly zoom: number
	readonly position: ShotPosition
	readonly offsetX: number
	readonly offsetY: number
	readonly tilt: ShotTilt
	/** Degrees clockwise, on top of the tilt. */
	readonly rotate: number
	readonly overlay: ShotOverlay
	readonly overlayMode: ShotOverlayMode
	readonly overlayStrength: number
	readonly lens: LensKind
	/** Where along a turned shot is in focus: 0 its nearest edge, 1 its furthest. */
	readonly focus: number
	/** 1 is the lens as it is. */
	readonly lensStrength: number
}

/** What the page read off the shot before it is composed (`measure.ts`). */
export interface Measured {
	/** The shot's size as it was pictured, in CSS pixels. */
	readonly width: number
	readonly height: number
	readonly palette: Palette
}

/** A shot the page draws all of. */
interface Flat {
	readonly kind: "flat"
	readonly html: string
	/** The canvas, in CSS pixels. */
	readonly width: number
	readonly height: number
}

/** A shot whose thing the stage draws in space. */
interface Staged {
	readonly kind: "staged"
	readonly width: number
	readonly height: number
	/**
	 * The shot's face, to be pictured first on a page of its own: what is on the thing's screen, at
	 * `scale` image pixels to the CSS pixel.
	 */
	readonly face: {
		readonly html: string
		readonly width: number
		readonly height: number
		readonly scale: number
	}
	/** The page, with `face` (that picture, as a data URL) in it for the stage to take. */
	readonly page: (face: string) => string
	readonly spec: StageSpec
}

export type Composed = Flat | Staged

const px = (value: number) => `${Number(value.toFixed(2))}px`

const escapeHtml = (text: string) =>
	text
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;")
		.replaceAll("'", "&#39;")

/** The policy every page of a styled shot has: its own styles and data images, and nothing else. */
export const POLICY = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">`

/**
 * How much further off a laptop is seen from than a card: its deck comes toward the eye, and from a
 * card's distance its front edge would be drawn as through a wide lens.
 */
const DECK_DISTANCE = 1.5
/** How thick a window or a picture on its own is once it is in space, in the design's pixels. */
const SHEET_DEPTH = 7
/** How much of the room a device's glass shows over its screen, and a sheet's over its face. */
const SHEEN = { device: 0.09, sheet: 0.13 }
/** The face is pictured this much finer than it will be seen, so it is still sharp once it is turned. */
const FACE_FINER = 1.2
/** The most pixels along a side the face is pictured at, and the most in all. */
const FACE_SIDE = 8192
const FACE_PIXELS = 16_000_000

/** The band a border puts around the card, in the design's pixels. */
const BAND = { none: 0, glass: 12, solid: 10 } satisfies { readonly [Border in ShotBorder]: number }

interface Shade {
	readonly x: number
	readonly y: number
	readonly blur: number
	readonly spread: number
	readonly color: string
}

/** The shadow's layers at `unit` canvas pixels to the design's: several, as one alone looks painted on. */
const shadeOf = (
	shadow: ShotShadow,
	strength: number,
	unit: number,
	palette: Palette,
): ReadonlyArray<Shade> => {
	const black = (alpha: number) => `rgb(0 0 0 / ${Number(Math.min(1, alpha * strength).toFixed(3))})`
	const at = (x: number, y: number, blur: number, spread: number, color: string): Shade => ({
		x: x * unit,
		y: y * unit,
		blur: blur * unit,
		spread: spread * unit,
		color,
	})
	const lit =
		palette.accent === null ? { l: 0.72, c: 0.14, h: 265 } : { l: 0.72, c: 0.19, h: palette.accent.hue }
	const glow = (alpha: number) => oklch(lit.l, lit.c, lit.h, Math.min(1, alpha * strength))
	const layers = {
		none: [],
		soft: [
			at(0, 1, 2, 0, black(0.1)),
			at(0, 8, 16, -2, black(0.1)),
			at(0, 24, 48, -6, black(0.16)),
			at(0, 56, 110, -14, black(0.26)),
		],
		hug: [at(0, 1, 3, 0, black(0.18)), at(0, 6, 14, -3, black(0.28)), at(0, 14, 24, -10, black(0.22))],
		deep: [at(0, 2, 4, 0, black(0.1)), at(0, 28, 56, -12, black(0.3)), at(0, 90, 130, -28, black(0.5))],
		hard: [at(14 * strength, 14 * strength, 0, 0, "rgb(12 12 16)")],
		glow: [at(0, 0, 36, 0, glow(0.55)), at(0, 0, 130, 12, glow(0.4)), at(0, 22, 60, -10, black(0.22))],
	} satisfies { readonly [Shadow in ShotShadow]: ReadonlyArray<Shade> }
	return layers[shadow]
}

const boxShadow = (shades: ReadonlyArray<Shade>) =>
	shades.map((each) => `${px(each.x)} ${px(each.y)} ${px(each.blur)} ${px(each.spread)} ${each.color}`)

/** The thing the stage is to build for `frame`, at its size on the canvas. */
const modelOf = (frame: Frame, layout: Layout, radius: number): Model => {
	const { scale } = layout
	const finish = frame.dark ? "dark" : "light"
	const [width, height] = [frame.width * scale, frame.height * scale]
	const scaled = <
		Patched extends { left: number; top: number; width: number; height: number; corner: number },
	>(
		patch: Patched,
	) => ({
		left: patch.left * scale,
		top: patch.top * scale,
		width: patch.width * scale,
		height: patch.height * scale,
		corner: patch.corner * scale,
	})
	const { body } = frame
	if (body === null)
		return { kind: "sheet", width, height, corner: radius, depth: SHEET_DEPTH * layout.unit, finish }
	const camera =
		body.camera === null
			? null
			: { x: body.camera.x * scale, y: body.camera.y * scale, radius: body.camera.radius * scale }
	if (body.kind === "slab")
		return {
			kind: "slab",
			width,
			height,
			corner: radius,
			depth: body.depth * scale,
			round: body.round * scale,
			screen: scaled(frame.screen),
			island: body.island === null ? null : scaled(body.island),
			camera,
			buttons: body.buttons.map((button) => ({
				side: button.side,
				top: button.top * scale,
				height: button.height * scale,
			})),
			proud: body.proud * scale,
			port: body.port,
			finish,
		}
	return {
		kind: "laptop",
		width,
		height,
		corner: radius,
		depth: body.depth * scale,
		screen: scaled(frame.screen),
		camera: { x: body.camera.x * scale, y: body.camera.y * scale, radius: body.camera.radius * scale },
		deck: {
			length: body.deck.length * scale,
			thick: body.deck.thick * scale,
			corner: body.deck.corner * scale,
			fold: FOLD,
		},
		finish,
	}
}

/**
 * The page for `style`, with `shot` and, behind it, `backdrop` as data URLs. `ratio` is how many image
 * pixels the picture has to the canvas pixel.
 */
export const composeShot = (
	style: ShotStyle,
	measured: Measured,
	pictures: { readonly shot: string; readonly backdrop: string | null },
	ratio: number,
): Composed => {
	const frame = frameOf({
		kind: style.frame,
		theme: style.theme,
		image: measured,
		palette: measured.palette,
		title: escapeHtml(style.title),
		page: style.page,
	})
	// A device has its own edge: a band around it would be a second one.
	const border = frame.corner === null ? style.border : "none"
	const deckSize = frame.body?.kind === "laptop" ? frame.body.deck : null
	const tilt = (deckSize === null ? TILTS : LAPTOP_TILTS)[style.tilt]
	const turn = {
		...tilt,
		z: tilt.z + style.rotate,
		distance: tilt.distance * LENSES[style.lens].distance * (deckSize === null ? 1 : DECK_DISTANCE),
	}
	// What is turned out of the page, is a thing with sides, or is seen through a lens is drawn in space.
	const staged = frame.body !== null || turn.x !== 0 || turn.y !== 0 || style.lens !== "none"
	const layout = layoutOf({
		canvas: style.canvas,
		card: frame,
		depth: frame.body?.depth ?? 0,
		reach: deckSize === null ? [] : reachOf(deckSize, { y: frame.height / 2, fold: FOLD }),
		band: BAND[border],
		padding: style.padding,
		fit: style.fit,
		zoom: style.zoom,
		position: style.position,
		offsetX: style.offsetX,
		offsetY: style.offsetY,
		turn,
	})
	const { unit, scale, band } = layout
	const radius =
		frame.corner === null
			? (style.radius ?? (style.frame === "none" ? 14 : 12) * unit)
			: frame.corner * scale
	const shades = shadeOf(style.shadow, style.shadowStrength, unit, measured.palette)
	const hairline = px(Math.max(0.5, unit * 0.75))
	const darkBand =
		style.theme === "dark" || (style.theme === "auto" && border === "solid" && measured.palette.dark)
	const bandCss = Match.value(border).pipe(
		Match.when("none", () => ""),
		Match.when(
			"glass",
			() =>
				`background:rgb(${darkBand ? "0 0 0 / 0.3" : "255 255 255 / 0.22"});backdrop-filter:blur(${px(24 * unit)}) saturate(1.5);box-shadow:${[...boxShadow(shades), `inset 0 0 0 ${hairline} rgb(255 255 255 / ${darkBand ? 0.14 : 0.42})`, `inset 0 ${px(unit)} 0 rgb(255 255 255 / ${darkBand ? 0.1 : 0.35})`].join(",")}`,
		),
		Match.when(
			"solid",
			() =>
				`background:${darkBand ? "#131315" : "#ffffff"};box-shadow:${[...boxShadow(shades), `inset 0 0 0 ${hairline} rgb(${darkBand ? "255 255 255 / 0.1" : "0 0 0 / 0.06"})`].join(",")}`,
		),
		Match.exhaustive,
	)
	const clear = style.background.trim().toLowerCase() === "transparent" && pictures.backdrop === null
	const blur = style.backgroundBlur * unit
	const backdrop =
		pictures.backdrop === null
			? ""
			: `<img class="backdrop" src="${pictures.backdrop}" style="left:${px(-blur * 2)};top:${px(-blur * 2)};width:${px(layout.width + blur * 4)};height:${px(layout.height + blur * 4)};${blur > 0 ? `filter:blur(${px(blur)})` : ""}">`
	const picture = `<img class="shot" id="shot" src="${pictures.shot}">`
	const base = `
*{box-sizing:border-box;margin:0;padding:0}
html,body{width:${px(layout.width)};height:${px(layout.height)};overflow:hidden;background:transparent}
.stage{position:relative;width:${px(layout.width)};height:${px(layout.height)};overflow:hidden;isolation:isolate}
.back{position:absolute;inset:0;${backgroundOf(style.background, measured.palette, unit)}}
.backdrop{position:absolute;object-fit:cover}
.cast{position:absolute;inset:0;width:100%;height:100%;pointer-events:none}
.band{width:100%;height:100%;padding:${px(band)};border-radius:${px(radius + band)};${bandCss}}`
	const over = overlayOf({
		kind: style.overlay,
		mode: style.overlayMode,
		strength: style.overlayStrength,
		width: layout.width,
		height: layout.height,
		unit,
	})
	const mover = `position:absolute;left:${px(layout.box.left)};top:${px(layout.box.top)};width:${px(layout.box.width)};height:${px(layout.box.height)}`

	if (!staged) {
		const clipped = frame.corner === null
		const edge = frame.dark || measured.palette.dark ? "255 255 255 / 0.1" : "0 0 0 / 0.08"
		// With a band the shadow is the band's; otherwise it is the card's.
		const cardShadow =
			border !== "none" || shades.length === 0 ? "" : `box-shadow:${boxShadow(shades).join(",")};`
		return {
			kind: "flat",
			width: layout.width,
			height: layout.height,
			html: `<!doctype html><html><head><meta charset="utf-8">${POLICY}<style>${base}
.mover{${mover};${turn.z === 0 ? "" : `transform:rotate(${Number(turn.z.toFixed(2))}deg);`}}
.card{position:relative;width:${px(frame.width * scale)};height:${px(frame.height * scale)};border-radius:${px(radius)};${clipped ? "overflow:hidden;" : ""}${cardShadow}}
${clipped ? `.card::after{content:"";position:absolute;inset:0;border-radius:inherit;box-shadow:inset 0 0 0 ${hairline} rgb(${edge});pointer-events:none}` : ""}
.unit{width:${px(frame.width)};height:${px(frame.height)};transform:scale(${Number(scale.toFixed(5))});transform-origin:0 0}
.shot{width:${px(measured.width)};height:${px(measured.height)}}
${frame.css}
</style></head><body><div class="stage"><div class="back"></div>${backdrop}${clear ? "" : grainOf(style.noise)}<div class="mover"><div class="band"><div class="card"><div class="unit">${frame.html(picture)}</div></div></div></div>${over}</div></body></html>`,
		}
	}

	const turnCss = `perspective(${px(layout.eye)}) rotateX(${turn.x}deg) rotateY(${turn.y}deg) rotateZ(${Number(turn.z.toFixed(2))}deg)`
	const middle = { x: layout.box.left + layout.box.width / 2, y: layout.box.top + layout.box.height / 2 }
	const view = viewOf(turn, layout.eye)
	const depth = frame.body === null ? SHEET_DEPTH * unit : layout.depth
	/**
	 * The shadow of a thing in space, on what it lies on: it falls straight down the picture, as every
	 * other shadow here does, and there is a tighter one where the thing meets the ground.
	 */
	const cast = (laid: (x: number, y: number) => readonly [number, number]) =>
		boxShadow(
			shades.length === 0
				? []
				: [
						{ x: 0, y: unit, blur: 5 * unit, spread: 0, color: "rgb(0 0 0 / 0.32)" },
						{ x: 0, y: 5 * unit, blur: 20 * unit, spread: 0, color: "rgb(0 0 0 / 0.3)" },
						...shades,
					].map((each) => {
						const [x, y] = laid(each.x, each.y)
						return { ...each, x, y }
					}),
		).join(",")
	const deck =
		deckSize === null
			? null
			: deckShadow(
					{
						width: deckSize.width * scale,
						length: deckSize.length * scale,
						thick: deckSize.thick * scale,
						corner: deckSize.corner * scale,
						origin: middle,
						hinge: { y: layout.box.height / 2, fold: FOLD },
						turn,
						eye: layout.eye,
						turnCss,
					},
					cast,
				)
	// A thing stands on its back, or a laptop on its deck, and its shadow is cast from there. A band has
	// the shadow itself.
	const ground =
		border !== "none" || deck !== null || shades.length === 0 ? "" : `<div class="ground"></div>`
	// What is in focus is a depth along the card: its nearest edge, its furthest, or between.
	const [across, down] = [view.facing(1, 0, 0)[2], view.facing(0, 1, 0)[2]]
	const reach = (layout.box.width * Math.abs(across) + layout.box.height * Math.abs(down)) / 2
	const glass = LENSES[style.lens]
	const spec: StageSpec = {
		width: layout.width,
		height: layout.height,
		ratio,
		origin: middle,
		eye: layout.eye,
		turn: { x: turn.x, y: turn.y, z: turn.z },
		model: modelOf(frame, layout, radius),
		aperture: glass.aperture * Math.max(layout.box.width, layout.box.height) * style.lensStrength,
		focus: reach * (1 - 2 * style.focus),
		bloom: Math.min(1, glass.bloom * style.lensStrength),
		haze: Math.min(0.9, glass.haze * style.lensStrength),
		fringe: Math.min(1, glass.fringe * style.lensStrength),
		sheen: frame.body === null ? SHEEN.sheet : SHEEN.device,
	}
	// The face is pictured as fine as its nearest part will be seen, which is nearer than the canvas.
	const face = { width: frame.screen.width, height: frame.screen.height }
	const finest = scale * ratio * FACE_FINER * (layout.eye / Math.max(layout.eye * 0.3, layout.eye - reach))
	return {
		kind: "staged",
		width: layout.width,
		height: layout.height,
		face: {
			...face,
			scale: Math.max(
				0.1,
				Math.min(
					finest,
					FACE_SIDE / Math.max(face.width, face.height),
					Math.sqrt(FACE_PIXELS / (face.width * face.height)),
				),
			),
			html: `<!doctype html><html><head><meta charset="utf-8">${POLICY}<style>
*{box-sizing:border-box;margin:0;padding:0}
html,body{width:${px(face.width)};height:${px(face.height)};overflow:hidden;background:transparent}
.card{position:relative;width:${px(face.width)};height:${px(face.height)};overflow:hidden}
.shot{width:${px(measured.width)};height:${px(measured.height)}}
${frame.css}
</style></head><body><div class="card">${frame.html(picture)}</div></body></html>`,
		},
		spec,
		page: (pictured) => `<!doctype html><html><head><meta charset="utf-8">${POLICY}<style>${base}
.ground{${mover};border-radius:${px(radius)};box-shadow:${cast(view.laid)};transform:${turnCss} translateZ(${px(-depth)})}
.mover{${mover};transform:${turnCss}}
#stage{position:absolute;left:0;top:0;width:${px(layout.width)};height:${px(layout.height)}}
#face{display:none}
${deck?.css ?? ""}
</style></head><body><div class="stage"><div class="back"></div>${backdrop}${clear ? "" : grainOf(style.noise)}${deck?.html ?? ""}${ground}${border === "none" ? "" : `<div class="mover"><div class="band"></div></div>`}<canvas id="stage"></canvas>${clear ? "" : finishOf(style.lens, style.lensStrength)}${over}<img id="face" src="${pictured}"></div></body></html>`,
	}
}
