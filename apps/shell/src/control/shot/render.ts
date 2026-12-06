/**
 * Draws a styled shot (`screenshot_styled`): the composed page (`compose.ts`) is loaded in a hidden,
 * offscreen window and pictured, as the devices of `screenshot_devices` are. Bark is a browser, so the
 * gradients, glass, shadows and text of a shot are drawn by the same engine that draws the web, at
 * whatever pixel ratio is asked for, with nothing to install.
 *
 * The page is given its pictures as data and is allowed nothing else (`POLICY`): it is measured first
 * (the shot's size and colours), then composed for what was measured, then pictured. A shot that is a
 * thing in space takes two more steps between: its face is pictured on its own, and the stage's script
 * is run in the page to draw the thing with that face on it (`stage/main.ts`).
 */
import {
	ControlError,
	type ImageFormat,
	MAX_PICTURE_BYTES,
	MAX_SHOT_BYTES,
	type StyledShot,
} from "@bark/control"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { Effect, Option, Schema, Semaphore } from "effect"
import { Engine, type Session } from "../../engine/Engine.ts"
import { decode, pictureFrame, send } from "../devices.ts"
import { isNamedBackground } from "./backgrounds.ts"
import { paletteOf } from "./color.ts"
import { composeShot, POLICY, type ShotStyle } from "./compose.ts"
import { measurePage, type MeasureRequest } from "./measure.ts"

/** The shot's pixels are sampled this many a side to find its colours. */
const SAMPLE = 96
/** The shot's top edge is this many of its rows of pixels. */
const EDGE_ROWS = 3
/** The preview is at most this many image pixels on its longer side. */
const PREVIEW_SIDE = 1200
/** Waits for every picture in the page to be ready to draw. */
const PICTURES_READY =
	"Promise.all([...document.images].map((image) => image.decode().catch(() => undefined))).then(() => true)"
/**
 * The script that draws a thing in space (`stage/main.ts`), which the build puts next to `main.js`. The
 * page loads no script of its own: this one is run in it over the protocol.
 */
const STAGE_SCRIPT = join(import.meta.dirname, "shot-stage.js")
/** The page is looked at this many pixels a side to tell the stage what room its thing is in. */
const GLANCE = 48
/** The largest shot drawn: past it, one frame takes longer to draw and encode than a picture waits. */
const MAX_MEGAPIXELS = 48
const MEASURE_SCRIPT = measurePage.toString()
/**
 * One shot is drawn at a time. A thing in space is drawn on the graphics card, in pictures as large as
 * the shot several times over, and a card asked for several at once runs out and draws none of them.
 */
const TURN = Semaphore.makeUnsafe(1)

const fail = (reason: ControlError["reason"], message: string) => new ControlError({ reason, message })
const megabytes = (bytes: number) => Math.round(bytes / (1024 * 1024))

const FrameTree = Schema.Struct({ frameTree: Schema.Struct({ frame: Schema.Struct({ id: Schema.String }) }) })
const Evaluated = Schema.Struct({
	result: Schema.Struct({ value: Schema.optionalKey(Schema.Unknown) }),
	exceptionDetails: Schema.optionalKey(
		Schema.Struct({
			text: Schema.String,
			exception: Schema.optionalKey(Schema.Struct({ description: Schema.optionalKey(Schema.String) })),
		}),
	),
})
const StageReport = Schema.Struct({ passes: Schema.Int, ms: Schema.Int, drawnBy: Schema.String })
const MeasuredPage = Schema.Union([
	Schema.Struct({ ok: Schema.Literal(false) }),
	Schema.Struct({
		ok: Schema.Literal(true),
		width: Schema.Int,
		height: Schema.Int,
		pixels: Schema.Uint8ArrayFromBase64,
		edge: Schema.Uint8ArrayFromBase64,
		backdrop: Schema.Boolean,
		paint: Schema.Boolean,
	}),
])

export interface ShotRender {
	readonly session: Session
	/** The picture to style: a PNG, JPEG or WebP. */
	readonly image: Uint8Array
	/**
	 * How wide the picture is in CSS pixels, where that is known (a page pictured at two image pixels to
	 * the CSS pixel is half as wide as its image). `null` takes the image's own pixels.
	 */
	readonly points: number | null
	/** A picture to stand behind the shot, or `null`. */
	readonly backdrop: Uint8Array | null
	readonly style: ShotStyle
	/** Image pixels per canvas pixel. */
	readonly scale: number
	readonly format: ImageFormat
	/** 0 to 100, for JPEG and WebP. */
	readonly quality: number
	/** Whether the picture to style is a page that was cut short. */
	readonly cut: boolean
}

/** The picture as a data URL, by what its first bytes say it is; `null` for anything not a picture. */
export const dataUrlOf = (bytes: Uint8Array): string | null => {
	const starts = (...magic: ReadonlyArray<number>) => magic.every((byte, index) => bytes[index] === byte)
	const type = starts(0x89, 0x50, 0x4e, 0x47)
		? "image/png"
		: starts(0xff, 0xd8)
			? "image/jpeg"
			: starts(0x52, 0x49, 0x46, 0x46) && bytes[8] === 0x57 && bytes[9] === 0x45
				? "image/webp"
				: null
	return type === null ? null : `data:${type};base64,${Buffer.from(bytes).toString("base64")}`
}

export const renderShot = (render: ShotRender) => TURN.withPermit(drawShot(render))

const drawShot = (render: ShotRender) =>
	Effect.scoped(
		Effect.gen(function* () {
			const started = Date.now()
			const { style } = render
			if (render.image.length > MAX_PICTURE_BYTES || (render.backdrop?.length ?? 0) > MAX_PICTURE_BYTES)
				return yield* fail(
					"Invalid",
					`A picture to style is at most ${megabytes(MAX_PICTURE_BYTES)} MB`,
				)
			const shot = dataUrlOf(render.image)
			if (shot === null)
				return yield* fail("Invalid", "The picture to style is not a PNG, JPEG or WebP")
			const backdrop = render.backdrop === null ? null : dataUrlOf(render.backdrop)
			if (render.backdrop !== null && backdrop === null)
				return yield* fail("Invalid", "The background's picture is not a PNG, JPEG or WebP")
			const named = isNamedBackground(style.background)

			const engine = yield* Engine
			const first = style.canvas === "auto" ? { width: 1600, height: 900 } : style.canvas
			const page = yield* engine.createOffscreenPage(render.session, first)
			yield* page.loadAndWait("about:blank")
			if (Option.isNone(page.devTools))
				return yield* fail("NotAvailable", "Cannot draw the shot: the engine has no DevTools")
			const client = page.devTools.value
			yield* client.attach.pipe(
				Effect.mapError(({ message }) => fail("NotAvailable", `Cannot draw the shot: ${message}`)),
			)
			const tree = yield* decode(
				FrameTree,
				yield* send(client, "Page.getFrameTree", {}),
				"Page.getFrameTree",
			)
			const frameId = tree.frameTree.frame.id
			/** Runs `expression` in the page and gives what it settled to. */
			const evaluate = (expression: string) =>
				Effect.gen(function* () {
					const evaluated = yield* decode(
						Evaluated,
						yield* send(client, "Runtime.evaluate", {
							expression,
							awaitPromise: true,
							returnByValue: true,
						}),
						"the shot's page",
					)
					if (evaluated.exceptionDetails !== undefined)
						return yield* fail(
							"PageError",
							`Drawing the shot failed: ${(evaluated.exceptionDetails.exception?.description ?? evaluated.exceptionDetails.text).slice(0, 300)}`,
						)
					return evaluated.result.value
				})

			yield* send(client, "Page.setDocumentContent", {
				frameId,
				html: `<!doctype html><html><head>${POLICY}</head><body><img id="shot" src="${shot}">${backdrop === null ? "" : `<img id="backdrop" src="${backdrop}">`}</body></html>`,
			})
			const request: MeasureRequest = {
				sample: SAMPLE,
				edge: EDGE_ROWS,
				paint: named ? null : style.background,
			}
			const measured = yield* decode(
				MeasuredPage,
				yield* evaluate(`(${MEASURE_SCRIPT})(${JSON.stringify(request)})`),
				"the shot's page",
			)
			if (!measured.ok)
				return yield* fail("Invalid", "The picture to style could not be read as an image")
			if (!measured.paint)
				return yield* fail(
					"Invalid",
					`No background ${style.background.slice(0, 60)}: CSS does not take it as a colour or gradient`,
				)
			if (backdrop !== null && !measured.backdrop)
				return yield* fail("Invalid", "The background's picture could not be read as an image")

			const points = render.points ?? measured.width
			const composed = composeShot(
				style,
				{
					width: points,
					height: (measured.height * points) / measured.width,
					palette: paletteOf({ pixels: measured.pixels, edge: measured.edge, side: SAMPLE }),
				},
				{ shot, backdrop },
				render.scale,
			)
			const megapixels = (composed.width * composed.height * render.scale ** 2) / 1_000_000
			if (megapixels > MAX_MEGAPIXELS)
				return yield* fail(
					"Invalid",
					`The shot would be ${Math.round(megapixels)} megapixels, and the most drawn is ${MAX_MEGAPIXELS}: lower scale or the canvas`,
				)
			// Clear where nothing is drawn, so a transparent background is one in the PNG.
			yield* send(client, "Emulation.setDefaultBackgroundColorOverride", {
				color: { r: 0, g: 0, b: 0, a: 0 },
			})
			const sized = (width: number, height: number, deviceScaleFactor: number) =>
				send(client, "Emulation.setDeviceMetricsOverride", {
					width: Math.ceil(width),
					height: Math.ceil(height),
					deviceScaleFactor,
					mobile: false,
				})
			const clip = { x: 0, y: 0, width: composed.width, height: composed.height }
			if (composed.kind === "flat") {
				yield* sized(composed.width, composed.height, render.scale)
				yield* send(client, "Page.setDocumentContent", { frameId, html: composed.html })
				yield* evaluate(PICTURES_READY)
			} else {
				// The thing's face first, on a page of its own: the stage puts that picture on its screen.
				const { face } = composed
				yield* sized(face.width, face.height, face.scale)
				yield* send(client, "Page.setDocumentContent", { frameId, html: face.html })
				yield* evaluate(PICTURES_READY)
				const pictured = yield* pictureFrame(
					page,
					client,
					{
						format: "png",
						optimizeForSpeed: true,
						captureBeyondViewport: true,
						clip: { x: 0, y: 0, width: face.width, height: face.height, scale: 1 },
					},
					"The shot's face",
				)
				yield* sized(composed.width, composed.height, render.scale)
				yield* send(client, "Page.setDocumentContent", {
					frameId,
					html: composed.page(`data:image/png;base64,${Buffer.from(pictured).toString("base64")}`),
				})
				yield* evaluate(PICTURES_READY)
				// What the thing will stand in front of, small: the stage lights it for that room.
				const behind = yield* pictureFrame(
					page,
					client,
					{
						format: "png",
						optimizeForSpeed: true,
						captureBeyondViewport: true,
						clip: { ...clip, scale: GLANCE / Math.max(composed.width, composed.height) },
					},
					"The shot's background",
				)
				const script = yield* Effect.tryPromise({
					try: () => readFile(STAGE_SCRIPT, "utf8"),
					catch: () =>
						fail("NotAvailable", "Cannot draw the shot in space: this build has no stage"),
				})
				yield* evaluate(`${script}\n;true`)
				yield* decode(
					StageReport,
					yield* evaluate(
						`barkStage(${JSON.stringify(composed.spec)}, "data:image/png;base64,${Buffer.from(behind).toString("base64")}")`,
					),
					"the shot's stage",
				)
			}
			const image = yield* pictureFrame(
				page,
				client,
				{
					format: render.format,
					quality: render.format === "png" ? undefined : render.quality,
					captureBeyondViewport: true,
					clip: { ...clip, scale: 1 },
				},
				"The shot",
			)
			// Grain does not compress: a large grainy PNG can be more than an answer carries.
			if (image.length > MAX_SHOT_BYTES)
				return yield* fail(
					"Invalid",
					`The shot is ${megabytes(image.length)} MB as ${render.format}, and the most given back is ${megabytes(MAX_SHOT_BYTES)}: use jpeg or webp, a lower scale, or less noise`,
				)
			const preview = yield* pictureFrame(
				page,
				client,
				{
					format: "jpeg",
					quality: 82,
					captureBeyondViewport: true,
					clip: {
						...clip,
						scale: Math.min(
							1,
							PREVIEW_SIDE / (Math.max(composed.width, composed.height) * render.scale),
						),
					},
				},
				"The shot's preview",
			)
			return {
				image,
				format: render.format,
				width: Math.round(composed.width * render.scale),
				height: Math.round(composed.height * render.scale),
				preview,
				cut: render.cut,
				ms: Date.now() - started,
			} satisfies StyledShot
		}),
	)
