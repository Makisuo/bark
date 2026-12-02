/**
 * Pictures of one page on several devices at once (`screenshot_devices`). Each device gets a hidden,
 * offscreen window of its own in the tab's session, so the page sees the same sign-ins; the window's
 * DevTools protocol client emulates the device (viewport, pixel ratio, mobile layout, touch, user agent)
 * before the page loads, so the page lays out as it would there. The devices render side by side and
 * their windows are gone again once they are pictured.
 */
import { ControlError, type Device, type DeviceShot, type ImageFormat } from "@bark/control"
import { Effect, Schema } from "effect"
import { BrowserWindow } from "electron"

/** How many devices render at once: each is a renderer process. */
const CONCURRENCY = 6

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
interface ProtocolParams {
	readonly [field: string]: ProtocolValue
}

export interface DeviceCapture {
	readonly url: string
	readonly session: Electron.Session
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
const send = (client: Electron.Debugger, method: string, params: ProtocolParams) =>
	Effect.tryPromise({
		try: (): Promise<unknown> => client.sendCommand(method, params),
		catch: (error) => fail("PageError", `${method} failed: ${String(error)}`),
	})

const decode = <S extends Schema.Top>(schema: S, raw: unknown, what: string) =>
	Schema.decodeUnknownEffect(schema)(raw).pipe(
		Effect.mapError(() => fail("PageError", `Unexpected answer from ${what}`)),
	) as Effect.Effect<S["Type"], ControlError, never>

const shoot = (capture: DeviceCapture, device: Device) =>
	Effect.acquireUseRelease(
		Effect.sync(
			() =>
				new BrowserWindow({
					show: false,
					width: device.width,
					height: device.height,
					webPreferences: {
						session: capture.session,
						offscreen: true,
						sandbox: true,
						contextIsolation: true,
						backgroundThrottling: false,
					},
				}),
		),
		(window) =>
			Effect.gen(function* () {
				const started = Date.now()
				const contents = window.webContents
				const scale = capture.scale ?? device.pixelRatio
				// The protocol answers only once the window has a page: give it an empty one to emulate on.
				yield* Effect.promise(() => contents.loadURL("about:blank").catch(() => undefined))
				yield* Effect.try({
					try: () => contents.debugger.attach("1.3"),
					catch: (error) => fail("NotAvailable", `Cannot emulate ${device.name}: ${String(error)}`),
				})
				const client = contents.debugger
				yield* send(client, "Emulation.setDeviceMetricsOverride", {
					width: device.width,
					height: device.height,
					deviceScaleFactor: scale,
					mobile: device.mobile,
				})
				if (device.userAgent !== undefined)
					yield* send(client, "Emulation.setUserAgentOverride", { userAgent: device.userAgent })
				if (device.mobile)
					yield* send(client, "Emulation.setTouchEmulationEnabled", {
						enabled: true,
						maxTouchPoints: 5,
					})
				// A page that fails to load is still pictured: its error page is what the device would show.
				yield* Effect.promise(() => contents.loadURL(capture.url).catch(() => undefined)).pipe(
					Effect.timeoutOrElse({ duration: capture.timeoutMs, orElse: () => Effect.void }),
				)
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
					height = Math.max(device.height, Math.min(content, capture.maxHeight))
					cut = content > capture.maxHeight
				}
				const quality = capture.format === "png" ? undefined : capture.quality
				const shot = yield* decode(
					Screenshot,
					yield* send(client, "Page.captureScreenshot", {
						format: capture.format,
						quality,
						optimizeForSpeed: true,
						captureBeyondViewport: capture.fullPage,
						clip: { x: 0, y: 0, width: device.width, height, scale: 1 },
					}),
					"Page.captureScreenshot",
				)
				return {
					device: device.name,
					width: Math.round(device.width * scale),
					height: Math.round(height * scale),
					format: capture.format,
					image: new Uint8Array(Buffer.from(shot.data, "base64")),
					ms: Date.now() - started,
					cut,
				} satisfies DeviceShot
			}),
		(window) => Effect.sync(() => window.destroy()),
	)

/** Pictures the page on every device, side by side, in the order the devices were asked for. */
export const captureDevices = (capture: DeviceCapture) =>
	Effect.forEach(capture.devices, (device) => shoot(capture, device), { concurrency: CONCURRENCY })
