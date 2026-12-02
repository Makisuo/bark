/**
 * The devices `screenshot_devices` renders a page on: a viewport, a pixel ratio, whether the page is
 * told it is on a phone or tablet (mobile layout, touch, the device's user agent). A request names
 * presets, gives its own sizes, or both.
 */
import { Schema } from "effect"

export const DevicePreset = Schema.Literals([
	"mobile",
	"mobile-small",
	"mobile-landscape",
	"tablet",
	"tablet-landscape",
	"laptop",
	"desktop",
	"desktop-wide",
])
export type DevicePreset = typeof DevicePreset.Type

export const Device = Schema.Struct({
	name: Schema.String,
	width: Schema.Int.annotate({ description: "Viewport width in CSS pixels" }),
	height: Schema.Int.annotate({ description: "Viewport height in CSS pixels" }),
	/** How many device pixels a CSS pixel is on the real device. */
	pixelRatio: Schema.Finite,
	/** Whether the page gets a phone's or tablet's layout, touch and user agent. */
	mobile: Schema.Boolean,
	userAgent: Schema.optionalKey(Schema.String),
})
export type Device = typeof Device.Type

const IPHONE_UA =
	"Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1"
const IPAD_UA =
	"Mozilla/5.0 (iPad; CPU OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1"

/** Common sizes: an iPhone 16, an iPhone SE, an iPad Air, a 14" laptop and 1080p and 1440p screens. */
export const DEVICES = {
	mobile: { name: "mobile", width: 393, height: 852, pixelRatio: 3, mobile: true, userAgent: IPHONE_UA },
	"mobile-small": {
		name: "mobile-small",
		width: 375,
		height: 667,
		pixelRatio: 2,
		mobile: true,
		userAgent: IPHONE_UA,
	},
	"mobile-landscape": {
		name: "mobile-landscape",
		width: 852,
		height: 393,
		pixelRatio: 3,
		mobile: true,
		userAgent: IPHONE_UA,
	},
	tablet: { name: "tablet", width: 820, height: 1180, pixelRatio: 2, mobile: true, userAgent: IPAD_UA },
	"tablet-landscape": {
		name: "tablet-landscape",
		width: 1180,
		height: 820,
		pixelRatio: 2,
		mobile: true,
		userAgent: IPAD_UA,
	},
	laptop: { name: "laptop", width: 1440, height: 900, pixelRatio: 2, mobile: false },
	desktop: { name: "desktop", width: 1920, height: 1080, pixelRatio: 1, mobile: false },
	"desktop-wide": { name: "desktop-wide", width: 2560, height: 1440, pixelRatio: 1, mobile: false },
} satisfies { readonly [Preset in DevicePreset]: Device }

/** What a request asks for when it names nothing: a phone, a tablet, a laptop and a desktop. */
export const DEFAULT_DEVICES: ReadonlyArray<DevicePreset> = ["mobile", "tablet", "laptop", "desktop"]

/** Other names agents reach for, so `iphone` or `ipad` just work. */
const ALIASES = new Map<string, DevicePreset>([
	["phone", "mobile"],
	["iphone", "mobile"],
	["android", "mobile"],
	["iphone-se", "mobile-small"],
	["ipad", "tablet"],
	["ipad-landscape", "tablet-landscape"],
	["macbook", "laptop"],
	["notebook", "laptop"],
	["1080p", "desktop"],
	["monitor", "desktop"],
	["1440p", "desktop-wide"],
])

/** The preset a name means, or `undefined` for a name no preset has. */
export const presetOf = (name: string): Device | undefined => {
	const key = name.trim().toLowerCase()
	const preset = Schema.is(DevicePreset)(key) ? key : ALIASES.get(key)
	return preset === undefined ? undefined : DEVICES[preset]
}

export const ImageFormat = Schema.Literals(["jpeg", "png", "webp"])
export type ImageFormat = typeof ImageFormat.Type

/** One device's picture of the page. */
export const DeviceShot = Schema.Struct({
	device: Schema.String,
	width: Schema.Int,
	height: Schema.Int,
	format: ImageFormat,
	image: Schema.Uint8ArrayFromBase64,
	/** How long the device took, from opening the page to the encoded picture. */
	ms: Schema.Int,
	/** Whether a full-page picture was cut at `maxHeight`. */
	cut: Schema.Boolean,
})
export type DeviceShot = typeof DeviceShot.Type
