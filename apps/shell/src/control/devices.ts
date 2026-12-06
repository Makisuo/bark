/**
 * Pictures of one page on several devices at once (`screenshot_devices`). Each device gets a hidden,
 * offscreen window of its own in the tab's session, so the page sees the same sign-ins; the window's
 * DevTools protocol client emulates the device (viewport, pixel ratio, mobile layout, touch, user agent)
 * before the page loads, so the page lays out as it would there. The devices render side by side and
 * their windows are gone again once they are pictured.
 */
import { ControlError, type Device, type DeviceShot, type ImageFormat } from "@bark/control"
import { Effect, Option, Schema } from "effect"
import { type DevTools, Engine, type Page, type Session } from "../engine/Engine.ts"

/** How many devices render at once: each is a renderer process. */
const CONCURRENCY = 6
/** How long one try at a picture may wait for the page's frame, and how many tries it gets. */
const CAPTURE_TRY_MS = 3_000
const CAPTURE_TRIES = 3
/**
 * The tallest picture Chromium draws in one frame, in device pixels (its largest texture). Past it the
 * frame is not drawn and the picture waits for it, so a full page is cut there.
 */
const MAX_SURFACE_PX = 16_384

const fail = (reason: ControlError["reason"], message: string) => new ControlError({ reason, message })

const LayoutMetrics = Schema.Struct({
	cssContentSize: Schema.Struct({ width: Schema.Finite, height: Schema.Finite }),
})
const Screenshot = Schema.Struct({ data: Schema.String })

/** A DevTools protocol command's parameters, as JSON. */
type ProtocolValue =
	| string
	| number
	| boolean
	| null
	| undefined
	| ReadonlyArray<ProtocolValue>
	| ProtocolParams
export interface ProtocolParams {
	readonly [field: string]: ProtocolValue
}

export interface DeviceCapture {
	readonly url: string
	readonly session: Session
	readonly devices: ReadonlyArray<Device>
	readonly fullPage: boolean
	readonly format: ImageFormat
	/** 0–100, for JPEG and WebP. */
	readonly quality: number
	/** Device pixels per CSS pixel in the picture; `null` uses each device's own. */
	readonly scale: number | null
	/** The tallest a full-page picture gets, in CSS pixels; longer pages are cut there. */
	readonly maxHeight: number
	/** How long to let the page settle after it loads (fonts, late layout), in milliseconds. */
	readonly settleMs: number
	readonly timeoutMs: number
}

/** BOUNDARY: a DevTools protocol command; its result is decoded by the caller. */
export const send = (client: DevTools, method: string, params: ProtocolParams) =>
	client
		.send(method, params)
		.pipe(Effect.mapError(({ message }) => fail("PageError", `${method} failed: ${message}`)))

export const decode = <S extends Schema.Top>(schema: S, raw: unknown, what: string) =>
	Schema.decodeUnknownEffect(schema)(raw).pipe(
		Effect.mapError(() => fail("PageError", `Unexpected answer from ${what}`)),
	) as Effect.Effect<S["Type"], ControlError, never>

/**
 * A picture of an offscreen page, as `Page.captureScreenshot` takes it with `params`. The picture is
 * taken from the page's next frame, and an offscreen page draws only when something in it changes: one
 * that has settled may never draw again, and the picture waits for good. Each try asks for a frame first,
 * and one that still gets none asks again.
 */
export const pictureFrame = (page: Page, client: DevTools, params: ProtocolParams, what: string) =>
	Effect.suspend(() => {
		page.invalidate()
		return send(client, "Page.captureScreenshot", params)
	}).pipe(
		Effect.timeoutOrElse({
			duration: CAPTURE_TRY_MS,
			orElse: () => Effect.fail(fail("Timeout", `${what} drew no frame to picture`)),
		}),
		Effect.retry({ times: CAPTURE_TRIES - 1, while: (error) => error.reason === "Timeout" }),
		Effect.flatMap((raw) => decode(Screenshot, raw, "Page.captureScreenshot")),
		Effect.map((shot) => new Uint8Array(Buffer.from(shot.data, "base64"))),
	)

const shoot = (capture: DeviceCapture, device: Device) =>
	Effect.scoped(
		Effect.gen(function* () {
			const engine = yield* Engine
			const page = yield* engine.createOffscreenPage(capture.session, {
				width: device.width,
				height: device.height,
			})
			const started = Date.now()
			const scale = capture.scale ?? device.pixelRatio
			// The protocol answers only once the page has a document: give it an empty one to emulate on.
			yield* page.loadAndWait("about:blank")
			if (Option.isNone(page.devTools))
				return yield* fail(
					"NotAvailable",
					`Cannot emulate ${device.name}: the engine has no DevTools`,
				)
			const client = page.devTools.value
			yield* client.attach.pipe(
				Effect.mapError(({ message }) =>
					fail("NotAvailable", `Cannot emulate ${device.name}: ${message}`),
				),
			)
			yield* send(client, "Emulation.setDeviceMetricsOverride", {
				width: device.width,
				height: device.height,
				deviceScaleFactor: scale,
				mobile: device.mobile,
			})
			if (device.userAgent !== undefined)
				yield* send(client, "Emulation.setUserAgentOverride", { userAgent: device.userAgent })
			if (device.mobile) {
				yield* send(client, "Emulation.setTouchEmulationEnabled", {
					enabled: true,
					maxTouchPoints: 5,
				})
				// Phones and tablets draw no scrollbar over the page; a desktop one down the edge is not theirs.
				yield* send(client, "Emulation.setScrollbarsHidden", { hidden: true })
			}
			// A page that fails to load is still pictured: its error page is what the device would show.
			yield* page
				.loadAndWait(capture.url)
				.pipe(Effect.timeoutOrElse({ duration: capture.timeoutMs, orElse: () => Effect.void }))
			yield* send(client, "Runtime.evaluate", {
				expression: "document.fonts ? document.fonts.ready.then(() => true) : true",
				awaitPromise: true,
			}).pipe(Effect.timeoutOrElse({ duration: 2_000, orElse: () => Effect.void }), Effect.ignore)
			if (capture.settleMs > 0) yield* Effect.sleep(capture.settleMs)
			let height = device.height
			let cut = false
			if (capture.fullPage) {
				const metrics = yield* decode(
					LayoutMetrics,
					yield* send(client, "Page.getLayoutMetrics", {}),
					"Page.getLayoutMetrics",
				)
				const content = Math.ceil(metrics.cssContentSize.height)
				const tallest = Math.min(capture.maxHeight, Math.floor(MAX_SURFACE_PX / scale))
				height = Math.max(device.height, Math.min(content, tallest))
				cut = content > tallest
			}
			const image = yield* pictureFrame(
				page,
				client,
				{
					format: capture.format,
					quality: capture.format === "png" ? undefined : capture.quality,
					optimizeForSpeed: true,
					captureBeyondViewport: capture.fullPage,
					clip: { x: 0, y: 0, width: device.width, height, scale: 1 },
				},
				device.name,
			)
			return {
				device: device.name,
				width: Math.round(device.width * scale),
				height: Math.round(height * scale),
				format: capture.format,
				image,
				ms: Date.now() - started,
				cut,
			} satisfies DeviceShot
		}),
	)

/** Pictures the page on every device, side by side, in the order the devices were asked for. */
export const captureDevices = (capture: DeviceCapture) =>
	Effect.forEach(capture.devices, (device) => shoot(capture, device), { concurrency: CONCURRENCY })
