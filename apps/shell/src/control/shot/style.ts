/**
 * A `screenshot_styled` request's look, with what it left out filled in and what it got wrong said: a
 * canvas nobody has, a number outside its range. The defaults are the look that needs no options.
 */
import { canvasOf, CANVASES, type Device, presetOf, type ShotLook } from "@bark/control"
import { Result } from "effect"
import { isNamedBackground, isPaint } from "./backgrounds.ts"
import type { ShotStyle } from "./compose.ts"
import type { FrameKind } from "./frames.ts"

/** What was pictured, which decides the frame and title a request did not name. */
export interface Pictured {
	/** A page in a window, a page on a phone or tablet, or something with no window of its own. */
	readonly kind: "page" | "phone" | "tablet" | "piece"
	/** The page's address, or "" where there is none. */
	readonly url: string
}

const FRAME_FOR = { page: "browser", phone: "phone", tablet: "tablet", piece: "none" } satisfies {
	readonly [Kind in Pictured["kind"]]: FrameKind
}

/** The address as a browser's bar shows it: the host, without `www.`. */
export const hostOf = (url: string) => {
	if (!URL.canParse(url)) return ""
	return new URL(url).host.replace(/^www\./, "")
}

/**
 * The device a styled shot renders a page on: one of `screenshot_devices`' presets, or a viewport of
 * one's own written `1280x800`, pictured at two image pixels to the CSS pixel so it stays sharp.
 */
export const deviceNamed = (name: string): Device | undefined => {
	const preset = presetOf(name)
	if (preset !== undefined) return preset
	const size = /^(\d{3,4})\s*[x×]\s*(\d{3,4})$/.exec(name.trim().toLowerCase())
	if (size === null) return undefined
	const [width, height] = [Number(size[1]), Number(size[2])]
	if (width > 4000 || height > 4000) return undefined
	return { name: `${width}x${height}`, width, height, pixelRatio: 2, mobile: false }
}

/**
 * What a page on `device` is pictured as: a phone held upright and a tablet get their own frames. A whole
 * page does not: it is many screens long, and no phone is.
 */
export const kindOn = (device: Device, fullPage: boolean): Pictured["kind"] => {
	if (!device.mobile) return "page"
	if (fullPage) return "piece"
	if (Math.min(device.width, device.height) >= 600) return "tablet"
	return device.height > device.width ? "phone" : "piece"
}

interface Range {
	readonly name: string
	readonly low: number
	readonly high: number
}

export interface Resolved {
	readonly style: ShotStyle
	readonly scale: number
	readonly quality: number
}

/** The look a request asked for, or what is wrong with it. */
export const styleOf = (look: ShotLook, pictured: Pictured): Result.Result<Resolved, string> => {
	const problems: Array<string> = []
	const within = (value: number | undefined, fallback: number, range: Range) => {
		if (value === undefined) return fallback
		if (value < range.low || value > range.high)
			problems.push(`${range.name} is ${range.low} to ${range.high}, not ${value}`)
		return value
	}
	const canvas = canvasOf(look.canvas ?? "twitter")
	if (canvas === undefined)
		problems.push(
			`No canvas ${look.canvas}: use ${Object.keys(CANVASES).join(", ")}, auto, or WIDTHxHEIGHT (200 to 4096 a side)`,
		)
	const background = look.background ?? "auto"
	if (!isNamedBackground(background) && !isPaint(background))
		problems.push(
			`No background ${background.slice(0, 60)}: use a name, or a CSS colour or gradient (no url())`,
		)
	const frame = look.frame === undefined || look.frame === "auto" ? FRAME_FOR[pictured.kind] : look.frame
	const style: ShotStyle = {
		canvas: canvas ?? CANVASES.twitter,
		background,
		backgroundBlur: within(look.backgroundBlur, 0, { name: "backgroundBlur", low: 0, high: 100 }),
		noise: within(look.noise, 0, { name: "noise", low: 0, high: 100 }) / 100,
		frame,
		theme: look.theme ?? "auto",
		page: pictured.url !== "",
		title: (look.title ?? (frame === "browser" ? hostOf(pictured.url) : "")).slice(0, 200),
		border: look.border ?? "none",
		radius:
			look.radius === undefined ? null : within(look.radius, 0, { name: "radius", low: 0, high: 400 }),
		shadow: look.shadow ?? "soft",
		shadowStrength: within(look.shadowStrength, 100, { name: "shadowStrength", low: 0, high: 200 }) / 100,
		padding: within(look.padding, 8, { name: "padding", low: 0, high: 45 }),
		fit: look.fit ?? "contain",
		zoom: within(look.zoom, 100, { name: "zoom", low: 10, high: 400 }) / 100,
		position: look.position ?? "center",
		offsetX: within(look.offsetX, 0, { name: "offsetX", low: -100, high: 100 }),
		offsetY: within(look.offsetY, 0, { name: "offsetY", low: -100, high: 100 }),
		tilt: look.tilt ?? "none",
		rotate: within(look.rotate, 0, { name: "rotate", low: -180, high: 180 }),
		overlay: look.overlay ?? "none",
		overlayMode: look.overlayMode ?? "shade",
		overlayStrength:
			within(look.overlayStrength, 100, { name: "overlayStrength", low: 0, high: 200 }) / 100,
		// A shot turned in space, or in a laptop, is a scene: it is photographed unless asked not to be.
		lens:
			look.lens === undefined || look.lens === "auto"
				? (look.tilt ?? "none") !== "none" || frame === "laptop"
					? "portrait"
					: "none"
				: look.lens,
		focus: within(look.focus, 50, { name: "focus", low: 0, high: 100 }) / 100,
		lensStrength: within(look.lensStrength, 100, { name: "lensStrength", low: 0, high: 200 }) / 100,
	}
	const scale = within(look.scale, 2, { name: "scale", low: 1, high: 3 })
	const quality = within(look.quality, 92, { name: "quality", low: 0, high: 100 })
	return problems.length > 0 ? Result.fail(problems.join("; ")) : Result.succeed({ style, scale, quality })
}
