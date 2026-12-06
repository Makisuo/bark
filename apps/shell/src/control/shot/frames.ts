/**
 * What the shot sits in: a window's bar, a browser's bar with the page's address, or a phone, tablet or
 * laptop around it. A frame is measured at the size the shot was pictured at, so a window's bar is as
 * tall against the page as a real one's, and the whole card is scaled onto the canvas after.
 *
 * A window is drawn here, in the page. A device is not: this says how large it is and where its screen,
 * buttons and camera are, from a real one's proportions (an iPhone's screen is 393 points across, an
 * iPad's 820, a MacBook's 1440), and the stage builds it in space around what is drawn on its screen.
 */
import type { ShotFrame, ShotTheme } from "@bark/control"
import { Match } from "effect"
import type { DeckSize } from "./deck.ts"
import type { Patch, SideButton } from "./stage/spec.ts"
import { luminance, type Palette, rgb, type Rgb } from "./color.ts"

export type FrameKind = Exclude<ShotFrame, "auto">

export interface Frame {
	/** The card: the shot with its frame around it, at the size the shot was pictured. */
	readonly width: number
	readonly height: number
	/**
	 * The card's corners, when the frame has its own (a device's body): then the card is not clipped, and
	 * neither a radius nor a band of one's own applies. `null` for a window, which takes the radius asked for.
	 */
	readonly corner: number | null
	/** Whether the frame is drawn dark. */
	readonly dark: boolean
	/**
	 * Where on the card the shot's face is: all of a window, and a device's screen. What `html` draws is
	 * what is there.
	 */
	readonly screen: Patch
	/**
	 * What makes the card a device, which the stage builds in space (`stage/things.ts`), at the size the
	 * shot was pictured. `null` for a window or a picture on its own, which is a flat sheet.
	 */
	readonly body:
		| {
				readonly kind: "slab"
				readonly depth: number
				readonly round: number
				readonly buttons: ReadonlyArray<SideButton>
				readonly proud: number
				readonly island: Patch | null
				readonly camera: { readonly x: number; readonly y: number; readonly radius: number } | null
				readonly port: boolean
		  }
		| {
				readonly kind: "laptop"
				readonly depth: number
				readonly camera: { readonly x: number; readonly y: number; readonly radius: number }
				/** The deck, hanging from the card's foot. */
				readonly deck: DeckSize
		  }
		| null
	/** What is on the screen, with `shot` (the picture's element) in it. */
	readonly html: (shot: string) => string
	readonly css: string
}

export interface FrameInput {
	readonly kind: FrameKind
	readonly theme: ShotTheme
	/** The shot's size as it was pictured, in CSS pixels. */
	readonly image: { readonly width: number; readonly height: number }
	readonly palette: Palette
	/** What the bar says: a window's title, or the address in a browser's. Already escaped for HTML. */
	readonly title: string
	/**
	 * Whether the shot is a web page's viewport rather than a picture of a whole screen. A phone shows a
	 * page under its status bar, where a screenshot of the phone already has one.
	 */
	readonly page: boolean
}

const px = (value: number) => `${Number(value.toFixed(2))}px`

const LIGHT_BAR: Rgb = { r: 245, g: 245, b: 246 }
const DARK_BAR: Rgb = { r: 38, g: 38, b: 42 }

/**
 * The bar's colour: the shot's own top edge where that is one colour, so the bar and the page read as one
 * surface; otherwise, or when a theme is asked for, a plain light or dark bar.
 */
const barColor = (theme: ShotTheme, palette: Palette): Rgb =>
	Match.value(theme).pipe(
		Match.when("light", () => LIGHT_BAR),
		Match.when("dark", () => DARK_BAR),
		Match.when("auto", () => (palette.topUniform ? palette.top : palette.dark ? DARK_BAR : LIGHT_BAR)),
		Match.exhaustive,
	)

/** How large a bar's parts are: 1 for a shot 1280 points wide, held between a narrow window's and a 5K one's. */
const barUnit = (width: number) => Math.min(2.25, Math.max(0.8, width / 1280))

const LIGHTS = `<div class="lights"><i style="background:#ff5f57"></i><i style="background:#febc2e"></i><i style="background:#28c840"></i></div>`

const icon = (path: string) =>
	`<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${path}</svg>`
const BACK = icon(`<path d="M10 3 5 8l5 5"/>`)
const FORWARD = icon(`<path d="m6 3 5 5-5 5"/>`)
const LOCK = icon(
	`<rect x="3.5" y="7" width="9" height="6.5" rx="1.5"/><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2"/>`,
)
const SHARE = icon(`<path d="M8 10V2.5M5.5 4.5 8 2l2.5 2.5M4 8v4.5a1 1 0 0 0 1 1h6a1 1 0 0 0 1-1V8"/>`)
const PLUS = icon(`<path d="M8 3v10M3 8h10"/>`)

const barCss = (unit: number, height: number, color: Rgb) => {
	const dark = luminance(color) < 0.3
	const ink = dark ? "255 255 255" : "0 0 0"
	return `
.card{background:${rgb(color)}}
.bar{position:relative;display:grid;align-items:center;height:${px(height * unit)};padding:0 ${px(16 * unit)};background:${rgb(color)};color:rgb(${ink} / 0.72);box-shadow:inset 0 ${px(-Math.max(0.5, unit * 0.75))} 0 rgb(${ink} / ${dark ? 0.1 : 0.08});font:500 ${px(13 * unit)}/1 -apple-system,BlinkMacSystemFont,"SF Pro Text","Segoe UI",Roboto,Helvetica,Arial,sans-serif;letter-spacing:-0.01em}
.lights{display:flex;gap:${px(8 * unit)}}
.lights i{width:${px(12 * unit)};height:${px(12 * unit)};border-radius:50%;box-shadow:inset 0 0 0 ${px(0.5 * unit)} rgb(0 0 0 / 0.14)}
.bar svg{width:${px(16 * unit)};height:${px(16 * unit)};flex:none}
.shot{display:block}`
}

const appWindow = (input: FrameInput): Frame => {
	const unit = barUnit(input.image.width)
	const color = barColor(input.theme, input.palette)
	const height = 40
	return {
		width: input.image.width,
		height: input.image.height + height * unit,
		corner: null,
		dark: luminance(color) < 0.3,
		screen: {
			left: 0,
			top: 0,
			width: input.image.width,
			height: input.image.height + height * unit,
			corner: 0,
		},
		body: null,
		html: (shot) =>
			`<div class="bar window">${LIGHTS}<div class="title">${input.title}</div><div></div></div>${shot}`,
		css: `${barCss(unit, height, color)}
.window{grid-template-columns:1fr auto 1fr}
.title{font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:${px(input.image.width * 0.6)}}`,
	}
}

const browser = (input: FrameInput): Frame => {
	const unit = barUnit(input.image.width)
	const color = barColor(input.theme, input.palette)
	const dark = luminance(color) < 0.3
	const height = 52
	// A narrow window has room for the lights and the address, and nothing else.
	const roomy = input.image.width / unit >= 640
	const address = `<div class="address">${input.title === "" ? "" : `${LOCK}<span>${input.title}</span>`}</div>`
	return {
		width: input.image.width,
		height: input.image.height + height * unit,
		corner: null,
		dark,
		screen: {
			left: 0,
			top: 0,
			width: input.image.width,
			height: input.image.height + height * unit,
			corner: 0,
		},
		body: null,
		html: (shot) =>
			roomy
				? `<div class="bar browser"><div class="side">${LIGHTS}<div class="tools">${BACK}${FORWARD}</div></div>${address}<div class="side end"><div class="tools">${SHARE}${PLUS}</div></div></div>${shot}`
				: `<div class="bar browser narrow">${LIGHTS}${address}</div>${shot}`,
		css: `${barCss(unit, height, color)}
.browser{grid-template-columns:1fr minmax(0,${px(Math.min(input.image.width * 0.44, 620 * unit))}) 1fr;column-gap:${px(16 * unit)}}
.browser.narrow{grid-template-columns:auto 1fr}
.side{display:flex;align-items:center;gap:${px(22 * unit)}}
.side.end{justify-content:flex-end}
.tools{display:flex;gap:${px(14 * unit)};opacity:0.55}
.address{display:flex;align-items:center;justify-content:center;gap:${px(6 * unit)};height:${px(30 * unit)};padding:0 ${px(12 * unit)};border-radius:${px(8 * unit)};background:rgb(${dark ? "255 255 255 / 0.09" : "0 0 0 / 0.055"});min-width:0}
.address span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.address svg{width:${px(12 * unit)};height:${px(12 * unit)};opacity:0.6}`,
	}
}

interface Device {
	/** How many points across the device's screen is. */
	readonly points: number
	/** The metal seen round the glass from the front, and the black round the screen, in points. */
	readonly edge: number
	readonly bezel: number
	readonly corner: number
	/** How thick the device is, and how far its edges are rounded over, in points. */
	readonly depth: number
	readonly round: number
	/** The buttons on its sides, in points from the top of its body. */
	readonly buttons: ReadonlyArray<SideButton>
	/** The cut-out in its screen, in points from the top of its body, or `null`. */
	readonly island: { readonly top: number; readonly width: number; readonly height: number } | null
	/** How far down its bezel its camera is, and the camera's radius, in points; or `null`. */
	readonly camera: { readonly top: number; readonly radius: number } | null
	readonly port: boolean
	/** How tall the strip the device draws above the shot is, in points: a phone's status bar. */
	readonly header: number
	/** What is drawn on the screen besides the shot. */
	readonly parts: (unit: number) => { readonly screen: string; readonly css: string }
}

/** How far a button stands out of a device's side, in points. */
const BUTTON_PROUD = 3.2

/** A phone or tablet: the stage builds its body (`stage/things.ts`), and this is what is on its screen. */
const device = (input: FrameInput, made: Device): Frame => {
	const unit = input.image.width / made.points
	const rim = (made.edge + made.bezel) * unit
	const screen = { width: input.image.width, height: input.image.height + made.header * unit }
	const [width, height] = [screen.width + rim * 2, screen.height + rim * 2]
	// A shot shorter than the device's corners are round still gets a screen, with tighter corners.
	const corner = Math.min(made.corner * unit, Math.min(width, height) / 2)
	const parts = made.parts(unit)
	return {
		width,
		height,
		corner,
		dark: input.theme !== "light",
		screen: { left: rim, top: rim, ...screen, corner: Math.max(0, corner - rim) },
		body: {
			kind: "slab",
			depth: made.depth * unit,
			round: made.round * unit,
			buttons: made.buttons.map((button) => ({
				side: button.side,
				top: button.top * unit,
				height: button.height * unit,
			})),
			proud: BUTTON_PROUD * unit,
			island:
				made.island === null
					? null
					: {
							left: (width - made.island.width * unit) / 2,
							top: made.island.top * unit,
							width: made.island.width * unit,
							height: made.island.height * unit,
							corner: (made.island.height * unit) / 2,
						},
			camera:
				made.camera === null
					? null
					: { x: width / 2, y: made.camera.top * unit, radius: made.camera.radius * unit },
			port: made.port,
		},
		html: (shot) => `<div class="screen">${parts.screen}${shot}</div>`,
		css: `
.screen{position:relative;overflow:hidden;background:#000}
.shot{display:block}
${parts.css}`,
	}
}

const SIGNAL = `<svg viewBox="0 0 18 12" fill="currentColor"><rect x="0" y="8" width="3" height="4" rx="0.8"/><rect x="5" y="5.5" width="3" height="6.5" rx="0.8"/><rect x="10" y="3" width="3" height="9" rx="0.8"/><rect x="15" y="0" width="3" height="12" rx="0.8"/></svg>`
const WIFI = `<svg viewBox="0 0 16 12" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><path d="M1.2 4.3a9.7 9.7 0 0 1 13.6 0"/><path d="M3.7 7a6.1 6.1 0 0 1 8.6 0"/><circle cx="8" cy="10.2" r="1.1" fill="currentColor" stroke="none"/></svg>`
const BATTERY = `<svg viewBox="0 0 27 13" fill="currentColor"><rect x="0.5" y="0.5" width="23" height="12" rx="3.8" fill="none" stroke="currentColor" opacity="0.4"/><rect x="2" y="2" width="20" height="9" rx="2.4"/><path d="M25 4.3v4.4c.9-.3 1.5-1.2 1.5-2.2s-.6-1.9-1.5-2.2z" opacity="0.45"/></svg>`

const phone = (input: FrameInput): Frame => {
	// The island and the buttons are where an iPhone has them; a shot too short for them goes without.
	const tall = (input.image.height / input.image.width) * 393 >= 420
	// A page is shown under the status bar, as a phone's browser shows it; its colour is the page's top edge.
	const bar = tall && input.page
	const ink = luminance(input.palette.top) < 0.3 ? "#ffffff" : "#000000"
	return device(input, {
		points: 393,
		edge: 4,
		bezel: 10,
		corner: 63,
		// An iPhone is 8.25 mm thick, and 6.1 points of its screen are a millimetre.
		depth: 50,
		round: 6,
		buttons: tall
			? [
					{ side: "left", top: 122, height: 30 },
					{ side: "left", top: 178, height: 56 },
					{ side: "left", top: 246, height: 56 },
					{ side: "right", top: 208, height: 92 },
				]
			: [],
		island: tall ? { top: 25, width: 122, height: 35 } : null,
		camera: null,
		port: true,
		header: bar ? 54 : 0,
		parts: (unit) => ({
			screen: bar
				? `<div class="status"><b>9:41</b><span>${SIGNAL}${WIFI}${BATTERY}</span></div><i class="home"></i>`
				: "",
			css: `
.status{display:flex;align-items:center;justify-content:space-between;height:${px(54 * unit)};padding:${px(8 * unit)} ${px(30 * unit)} 0 ${px(46 * unit)};background:${rgb(input.palette.top)};color:${ink};font:600 ${px(16.5 * unit)}/1 -apple-system,BlinkMacSystemFont,"SF Pro Text","Segoe UI",Roboto,Helvetica,Arial,sans-serif;letter-spacing:-0.01em}
.status span{display:flex;align-items:center;gap:${px(6 * unit)}}
.status svg{height:${px(12 * unit)};width:auto}
.home{position:absolute;left:50%;bottom:${px(8 * unit)};width:${px(138 * unit)};height:${px(5 * unit)};margin-left:${px(-69 * unit)};border-radius:${px(3 * unit)};background:${input.palette.dark ? "#ffffff" : "#000000"};opacity:0.85;z-index:1}`,
		}),
	})
}

const tablet = (input: FrameInput): Frame =>
	device(input, {
		points: 820,
		edge: 3,
		bezel: 21,
		corner: 42,
		// An iPad is 6.1 mm thick, and 5.1 points of its screen are a millimetre.
		depth: 31,
		round: 3.5,
		buttons: [],
		island: null,
		camera: { top: 13.5, radius: 3 },
		port: false,
		header: 0,
		parts: () => ({ screen: "", css: "" }),
	})

/**
 * A laptop: its lid, with the screen in it. The deck is not part of the card; it hangs from the lid's foot
 * and is as wide as the lid, and as deep as a laptop's is whatever the shot's own height.
 */
const laptop = (input: FrameInput): Frame => {
	const unit = input.image.width / 1440
	const bezel = { top: 22 * unit, side: 16 * unit, bottom: 24 * unit }
	const corner = 20 * unit
	const [width, height] = [
		input.image.width + bezel.side * 2,
		input.image.height + bezel.top + bezel.bottom,
	]
	return {
		width,
		height,
		corner,
		dark: input.theme === "dark",
		screen: { left: bezel.side, top: bezel.top, ...input.image, corner: 5 * unit },
		body: {
			kind: "laptop",
			// A laptop's lid is 4 mm thick and its deck 11, where 5 points of its screen are a millimetre.
			depth: 18 * unit,
			camera: { x: width / 2, y: 11 * unit, radius: 2.6 * unit },
			deck: { width, length: width * 0.7, thick: 46 * unit, corner: corner * 1.1 },
		},
		html: (shot) => `<div class="screen">${shot}</div>`,
		css: `
.screen{overflow:hidden;background:#000}
.shot{display:block}`,
	}
}

const bare = (input: FrameInput): Frame => ({
	width: input.image.width,
	height: input.image.height,
	corner: null,
	dark: input.theme === "dark" || (input.theme === "auto" && input.palette.dark),
	screen: { left: 0, top: 0, ...input.image, corner: 0 },
	body: null,
	html: (shot) => shot,
	css: `.card{background:${input.palette.dark ? "#111113" : "#ffffff"}}.shot{display:block}`,
})

const FRAMES = { none: bare, window: appWindow, browser, phone, tablet, laptop } satisfies {
	readonly [Kind in FrameKind]: (input: FrameInput) => Frame
}

export const frameOf = (input: FrameInput): Frame => FRAMES[input.kind](input)
