/**
 * The stage: the script a styled shot's page runs to draw a thing in space, built on its own into
 * `dist/shot-stage.js` and put into the page by the shell (`render.ts`). The page has a canvas (`#stage`)
 * over its background and the shot's face as a picture (`#face`); this draws the thing the shot is shown
 * on onto the canvas, lit and photographed, and leaves everything else of the page as it was.
 *
 * It is the only part of a shot that runs in the page, and it is given nothing but the page's own
 * pictures: the page's policy still loads nothing.
 */
import * as THREE from "three"
import { turnOf } from "./camera.ts"
import { drawStage } from "./draw.ts"
import type { StageReport, StageSpec } from "./spec.ts"
import { roomOf } from "./studio.ts"
import { thingOf } from "./things.ts"

/** The name the shell calls the stage by. */
const NAME = "barkStage"

/** How many pixels a side the page's picture is looked at to tell what room the thing is in. */
const GLANCE = 24

/** How much more what is bright glows in a dark room, where there is nothing to wash it out. */
const DARK_GLOW = 2.4

/**
 * What the thing is standing in front of, from `behind`, a small picture of the page without it: its
 * colour on the whole as light, and how bright that is, 0 to 1. A page that is clear there says nothing:
 * it counts as bright, and has no colour to fade anything into.
 */
const roomBehind = async (behind: string) => {
	const picture = new Image()
	picture.src = behind
	await picture.decode()
	const canvas = document.createElement("canvas")
	canvas.width = GLANCE
	canvas.height = GLANCE
	const pen = canvas.getContext("2d", { willReadFrequently: true })
	if (pen === null) return { level: 1, colour: null }
	pen.drawImage(picture, 0, 0, GLANCE, GLANCE)
	const pixels = pen.getImageData(0, 0, GLANCE, GLANCE).data
	let [red, green, blue, cover] = [0, 0, 0, 0]
	for (let at = 0; at < pixels.length; at += 4) {
		const alpha = (pixels[at + 3] ?? 0) / 255
		red += alpha * (pixels[at] ?? 0)
		green += alpha * (pixels[at + 1] ?? 0)
		blue += alpha * (pixels[at + 2] ?? 0)
		cover += alpha
	}
	if (cover < GLANCE * GLANCE * 0.5) return { level: 1, colour: null }
	const [r, g, b] = [red / cover / 255, green / cover / 255, blue / cover / 255]
	return {
		level: 0.2126 * r + 0.7152 * g + 0.0722 * b,
		colour: new THREE.Color().setRGB(r, g, b, THREE.SRGBColorSpace),
	}
}

/** How much of a screen's own light falls on the deck under it in a dark room. */
const SPILL = 0.2

/** The colour of the shot on the whole, as light: what its screen throws on what is near it. */
const lightOf = (face: HTMLImageElement) => {
	const canvas = document.createElement("canvas")
	canvas.width = GLANCE
	canvas.height = GLANCE
	const pen = canvas.getContext("2d", { willReadFrequently: true })
	if (pen === null) return new THREE.Color(0, 0, 0)
	// The foot of the screen is what is nearest the deck.
	pen.drawImage(
		face,
		0,
		face.naturalHeight / 2,
		face.naturalWidth,
		face.naturalHeight / 2,
		0,
		0,
		GLANCE,
		GLANCE,
	)
	const pixels = pen.getImageData(0, 0, GLANCE, GLANCE).data
	const sum = new THREE.Color(0, 0, 0)
	const each = new THREE.Color()
	for (let at = 0; at < pixels.length; at += 4)
		sum.add(
			each.setRGB(
				(pixels[at] ?? 0) / 255,
				(pixels[at + 1] ?? 0) / 255,
				(pixels[at + 2] ?? 0) / 255,
				THREE.SRGBColorSpace,
			),
		)
	return sum.multiplyScalar(SPILL / (GLANCE * GLANCE))
}

const stage = async (spec: StageSpec, behind: string): Promise<StageReport> => {
	const started = performance.now()
	const canvas = document.querySelector("canvas#stage")
	const face = document.querySelector("img#face")
	if (!(canvas instanceof HTMLCanvasElement) || !(face instanceof HTMLImageElement))
		throw new Error("the page has no stage to draw on")
	await face.decode()
	const room = await roomBehind(behind)
	const bright = room.level > 0.3

	const renderer = new THREE.WebGLRenderer({
		canvas,
		alpha: true,
		premultipliedAlpha: true,
		antialias: false,
		preserveDrawingBuffer: true,
		powerPreference: "high-performance",
	})
	renderer.autoClear = false
	renderer.toneMapping = THREE.NoToneMapping

	const shot = new THREE.Texture(face)
	shot.colorSpace = THREE.SRGBColorSpace
	shot.anisotropy = renderer.capabilities.getMaxAnisotropy()
	shot.generateMipmaps = true
	shot.minFilter = THREE.LinearMipmapLinearFilter
	shot.needsUpdate = true

	const scene = new THREE.Scene()
	const lights = roomOf(renderer, bright)
	const thing = thingOf(spec.model, { shot, sheen: spec.sheen, glow: bright ? null : lightOf(face) })
	// Every surface shows the room, each as much of it as its own material says.
	thing.traverse((part) => {
		if (part instanceof THREE.Mesh && part.material instanceof THREE.MeshStandardMaterial)
			part.material.envMap = lights
	})
	thing.applyMatrix4(turnOf(spec.turn))
	scene.add(thing)
	scene.updateMatrixWorld(true)
	// What is behind the focus fades toward what is behind the thing, by more the further back it is: the
	// air between, which is what sets the part in focus forward of the rest.
	const furthest = spec.eye - new THREE.Box3().setFromObject(thing).min.z
	const focused = spec.eye - spec.focus
	if (spec.haze > 0 && room.colour !== null && furthest > focused)
		scene.fog = new THREE.Fog(room.colour, focused, focused + (furthest - focused) / spec.haze)

	const passes = drawStage(renderer, scene, { ...spec, bloom: spec.bloom * (bright ? 1 : DARK_GLOW) })
	const gl = renderer.getContext()
	// The drawing is done when the card says so, not when it was asked for.
	gl.finish()
	const card = gl.getExtension("WEBGL_debug_renderer_info")
	const failed = gl.getError()
	// A card out of memory drops the drawing and says so only if asked: a blank canvas is not a picture.
	if (gl.isContextLost() || failed !== gl.NO_ERROR)
		throw new Error(`the graphics card gave the drawing up (${gl.isContextLost() ? "lost" : failed})`)
	// The page shows the canvas from its next frame on: a picture taken before that has none of it.
	// The page is pictured with the drawing in it as a picture, not as the canvas: a page out of sight
	// does not always show a canvas's latest drawing, and a picture it has decoded it always shows.
	const drawing = new Image()
	drawing.src = canvas.toDataURL("image/png")
	await drawing.decode()
	drawing.id = canvas.id
	canvas.replaceWith(drawing)
	renderer.dispose()
	renderer.forceContextLoss()
	return {
		passes,
		ms: Math.round(performance.now() - started),
		drawnBy: card === null ? "" : String(gl.getParameter(card.UNMASKED_RENDERER_WEBGL)),
	}
}

Object.defineProperty(globalThis, NAME, { value: stage, configurable: true })
