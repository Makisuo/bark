/**
 * What agents do inside a tab's page: read it (snapshot, text, screenshot) and act on it (click, type,
 * wait). Reading and finding elements runs `page-script.ts` in an isolated world, out of the page's
 * reach. Input and screenshots go through the tab's own DevTools protocol client (`webContents.debugger`),
 * so they work on a tab in the background and need no open debugging port.
 */
import { ControlError, type ControlErrorReason, normalizeRef, type PageStatus } from "@bark/control"
import type { TabId } from "@bark/protocol"
import { Effect, Schedule, Schema } from "effect"
import { randomUUID } from "node:crypto"
import { parseChord } from "./keys.ts"
import { type PageRequest, runPage } from "./page-script.ts"

/** The isolated world the page script runs in; any id other than the main world's (0) and Electron's. */
const WORLD = 4242
const PAGE_SCRIPT = runPage.toString()
const SNAPSHOT_MAX_CHARS = 40_000
const TEXT_MAX_CHARS = 40_000
const DEFAULT_TIMEOUT_MS = 10_000
/** How long an action is retried while its element is hidden, covered or disabled. */
const ACTIONABLE_TIMEOUT_MS = 5_000

const fail = (reason: ControlErrorReason, message: string) => new ControlError({ reason, message })

const PageFailure = Schema.Struct({
	ok: Schema.Literal(false),
	reason: Schema.Literals(["StaleRef", "NotActionable"]),
	message: Schema.String,
})
const Ok = Schema.Struct({ ok: Schema.Literal(true) })
const SnapshotResult = Schema.Struct({
	ok: Schema.Literal(true),
	snapshot: Schema.String,
	truncated: Schema.Boolean,
	next: Schema.Int,
})
const TextResult = Schema.Struct({ ok: Schema.Literal(true), text: Schema.String, truncated: Schema.Boolean })
const Point = Schema.Struct({
	ok: Schema.Literal(true),
	x: Schema.Finite,
	y: Schema.Finite,
	sensitive: Schema.Boolean,
})
const Focused = Schema.Struct({ ok: Schema.Literal(true), sensitive: Schema.Boolean })
const Box = Schema.Struct({
	ok: Schema.Literal(true),
	x: Schema.Finite,
	y: Schema.Finite,
	width: Schema.Finite,
	height: Schema.Finite,
})
const Checked = Schema.Struct({ ok: Schema.Literal(true), done: Schema.Boolean })
const Screenshot = Schema.Struct({ data: Schema.String })
const LayoutMetrics = Schema.Struct({
	cssContentSize: Schema.Struct({ width: Schema.Finite, height: Schema.Finite }),
	cssVisualViewport: Schema.Struct({ clientWidth: Schema.Finite, clientHeight: Schema.Finite }),
})
const DocumentRoot = Schema.Struct({ root: Schema.Struct({ nodeId: Schema.Int }) })
const NodeResult = Schema.Struct({ nodeId: Schema.Int })
const DialogOpening = Schema.Struct({ type: Schema.String, message: Schema.String })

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

/** What the shell knows about one tab an agent works in. */
interface TabControl {
	/** The next ref number: refs are never reused in a tab, even across its documents. */
	nextRef: number
	/** Bumped on every main-frame navigation, to tell whether an action navigated. */
	navigations: number
	dialog: string | null
	debugging: boolean
}

export interface Pages {
	/** Starts following the tab: its navigations and dialogs, from now on. */
	readonly attach: (id: TabId) => Effect.Effect<void, ControlError>
	readonly status: (id: TabId, before: number) => Effect.Effect<PageStatus, ControlError>
	readonly navigations: (id: TabId) => number
	readonly settle: (id: TabId, timeoutMs: number) => Effect.Effect<void>
	readonly snapshot: (
		id: TabId,
		options: {
			readonly interactive: boolean
			readonly compact: boolean
			readonly depth: number
			readonly ref: string | null
			readonly urls: boolean
			readonly find: string | null
		},
	) => Effect.Effect<{ readonly snapshot: string; readonly truncated: boolean }, ControlError>
	readonly text: (
		id: TabId,
		ref: string | null,
	) => Effect.Effect<{ readonly text: string; readonly truncated: boolean }, ControlError>
	readonly screenshot: (
		id: TabId,
		fullPage: boolean,
		ref: string | null,
	) => Effect.Effect<Uint8Array, ControlError>
	/** Clicks the element; `sensitive` says whether it is a password or card field, before anything happens. */
	readonly click: (
		id: TabId,
		ref: string,
		button: "left" | "right" | "middle",
		count: number,
	) => Effect.Effect<void, ControlError>
	readonly hover: (id: TabId, ref: string) => Effect.Effect<void, ControlError>
	/** Focuses and selects a field's text; gives whether it is sensitive, so the caller can ask first. */
	readonly focus: (id: TabId, ref: string) => Effect.Effect<boolean, ControlError>
	readonly insertText: (id: TabId, text: string) => Effect.Effect<void, ControlError>
	readonly press: (id: TabId, chord: string) => Effect.Effect<void, ControlError>
	readonly selectOptions: (
		id: TabId,
		ref: string,
		values: ReadonlyArray<string>,
	) => Effect.Effect<void, ControlError>
	readonly scroll: (
		id: TabId,
		ref: string | null,
		dx: number,
		dy: number,
	) => Effect.Effect<void, ControlError>
	readonly upload: (
		id: TabId,
		ref: string,
		files: ReadonlyArray<string>,
	) => Effect.Effect<void, ControlError>
	readonly wait: (
		id: TabId,
		until: {
			readonly text: string | null
			readonly textGone: string | null
			readonly ref: string | null
			readonly load: boolean
		},
		timeoutMs: number,
	) => Effect.Effect<void, ControlError>
	readonly evaluate: (id: TabId, expression: string) => Effect.Effect<string, ControlError>
	readonly dialog: (id: TabId, accept: boolean, text: string | null) => Effect.Effect<void, ControlError>
	readonly forget: (id: TabId) => void
}

export const makePages = (contentsOf: (id: TabId) => Electron.WebContents | undefined): Pages => {
	const controls = new Map<TabId, TabControl>()

	const contents = (id: TabId) =>
		Effect.suspend(() => {
			const found = contentsOf(id)
			return found === undefined || found.isDestroyed()
				? Effect.fail(fail("NoSuchTab", `No tab ${id}`))
				: Effect.succeed(found)
		})

	const controlOf = (id: TabId, tab: Electron.WebContents): TabControl => {
		const known = controls.get(id)
		if (known !== undefined) return known
		const control: TabControl = { nextRef: 1, navigations: 0, dialog: null, debugging: false }
		controls.set(id, control)
		tab.on("did-navigate", () => {
			control.navigations++
		})
		tab.once("destroyed", () => controls.delete(id))
		tab.debugger.on("detach", () => {
			control.debugging = false
			control.dialog = null
		})
		// BOUNDARY: the protocol's event parameters arrive untyped and are decoded here.
		tab.debugger.on("message", (_event, method, params: unknown) => {
			if (method === "Page.javascriptDialogOpening") {
				const opening = Schema.decodeUnknownOption(DialogOpening)(params)
				if (opening._tag === "Some")
					control.dialog = `${opening.value.type}: ${opening.value.message}`
			}
			if (method === "Page.javascriptDialogClosed") control.dialog = null
		})
		return control
	}

	/** Attaches the tab's DevTools protocol client once, and keeps track of its JavaScript dialogs. */
	const debuggerOf = (id: TabId, tab: Electron.WebContents) =>
		Effect.gen(function* () {
			const control = controlOf(id, tab)
			if (control.debugging && tab.debugger.isAttached()) return tab.debugger
			yield* Effect.try({
				try: () => tab.debugger.attach("1.3"),
				catch: (error) => fail("NotAvailable", `Cannot attach to the tab: ${String(error)}`),
			})
			control.debugging = true
			yield* send(tab.debugger, "Page.enable", {})
			// A tab in the background is not focused; pages that wait for focus still act as if it were.
			yield* send(tab.debugger, "Emulation.setFocusEmulationEnabled", { enabled: true })
			return tab.debugger
		})

	/** BOUNDARY: a DevTools protocol command; its result is decoded by the caller. */
	const send = (client: Electron.Debugger, method: string, params: ProtocolParams) =>
		Effect.tryPromise({
			try: (): Promise<unknown> => client.sendCommand(method, params),
			catch: (error) => fail("PageError", `${method} failed: ${String(error)}`),
		})

	const cdp = <S extends Schema.Top>(id: TabId, method: string, params: ProtocolParams, schema: S) =>
		Effect.gen(function* () {
			const tab = yield* contents(id)
			const client = yield* debuggerOf(id, tab)
			const raw = yield* send(client, method, params)
			return yield* decode(schema, raw, method)
		})

	const decode = <S extends Schema.Top>(schema: S, raw: unknown, what: string) =>
		Schema.decodeUnknownEffect(schema)(raw).pipe(
			Effect.mapError(() => fail("PageError", `Unexpected answer from ${what}`)),
		) as Effect.Effect<S["Type"], ControlError, never>

	/** Runs the page script; a failure it reports (a stale ref, an element it cannot use) becomes the error. */
	const script = <S extends Schema.Top>(id: TabId, request: PageRequest, schema: S) =>
		Effect.gen(function* () {
			const tab = yield* contents(id)
			const control = controlOf(id, tab)
			if (control.dialog !== null)
				return yield* fail(
					"DialogOpen",
					`A dialog is open (${control.dialog}): answer it with dialog first`,
				)
			const raw = yield* Effect.tryPromise({
				try: (): Promise<unknown> =>
					tab.executeJavaScriptInIsolatedWorld(WORLD, [
						{ code: `(${PAGE_SCRIPT})(${JSON.stringify(request)})` },
					]),
				catch: (error) => fail("PageError", `The page did not answer: ${String(error)}`),
			}).pipe(
				Effect.timeoutOrElse({
					duration: DEFAULT_TIMEOUT_MS,
					orElse: () => Effect.fail(fail("Timeout", "The page did not answer in time")),
				}),
			)
			const failure = Schema.decodeUnknownOption(PageFailure)(raw)
			if (failure._tag === "Some") return yield* fail(failure.value.reason, failure.value.message)
			return yield* decode(schema, raw, "the page")
		})

	/** Retries while the element is there but not yet usable, as a person would wait for it. */
	const whenActionable = <A>(attempt: Effect.Effect<A, ControlError>) =>
		attempt.pipe(
			Effect.retry({
				while: (error) => error.reason === "NotActionable",
				schedule: Schedule.spaced(100),
				times: ACTIONABLE_TIMEOUT_MS / 100,
			}),
		)

	const settle = (id: TabId, timeoutMs: number) =>
		Effect.gen(function* () {
			// Long enough for a click's navigation or fetch to start.
			yield* Effect.sleep(150)
			const started = Date.now()
			while (Date.now() - started < timeoutMs) {
				const tab = contentsOf(id)
				if (tab === undefined || tab.isDestroyed() || !tab.isLoading()) return
				if (controls.get(id)?.dialog != null) return
				yield* Effect.sleep(100)
			}
		})

	/** Waits until the tab shows a JavaScript dialog. */
	const dialogOpened = (id: TabId) =>
		Effect.gen(function* () {
			while (controls.get(id)?.dialog == null) yield* Effect.sleep(50)
		})

	/**
	 * Sends input to the page. Chromium answers input only once the page has handled it, and a page that
	 * opened a dialog has not, so the input counts as delivered once a dialog shows.
	 */
	const input = (id: TabId, method: string, params: ProtocolParams) =>
		Effect.raceFirst(cdp(id, method, params, Schema.Unknown).pipe(Effect.asVoid), dialogOpened(id))

	const mouse = (id: TabId, type: string, x: number, y: number, extra: ProtocolParams) =>
		input(id, "Input.dispatchMouseEvent", { type, x, y, ...extra })

	return {
		attach: (id) =>
			contents(id).pipe(
				Effect.flatMap((tab) => debuggerOf(id, tab)),
				Effect.asVoid,
			),
		navigations: (id) => controls.get(id)?.navigations ?? 0,
		settle,
		status: (id, before) =>
			Effect.gen(function* () {
				const tab = yield* contents(id)
				const control = controlOf(id, tab)
				return {
					tab: id,
					url: tab.getURL(),
					title: tab.getTitle(),
					loading: tab.isLoading(),
					navigated: control.navigations !== before,
					dialog: control.dialog,
				}
			}),
		snapshot: (id, options) =>
			Effect.gen(function* () {
				const tab = yield* contents(id)
				const control = controlOf(id, tab)
				const result = yield* script(
					id,
					{
						op: "snapshot",
						base: control.nextRef,
						interactive: options.interactive,
						compact: options.compact,
						// JSON has no Infinity: no depth limit is a depth no page reaches.
						depth: Number.isFinite(options.depth) ? options.depth : 10_000,
						ref: options.ref === null ? null : normalizeRef(options.ref),
						urls: options.urls,
						find: options.find,
						maxChars: SNAPSHOT_MAX_CHARS,
					},
					SnapshotResult,
				)
				control.nextRef = Math.max(control.nextRef, result.next)
				return { snapshot: result.snapshot, truncated: result.truncated }
			}),
		text: (id, ref) =>
			script(
				id,
				{ op: "text", ref: ref === null ? null : normalizeRef(ref), maxChars: TEXT_MAX_CHARS },
				TextResult,
			),
		screenshot: (id, fullPage, ref) =>
			Effect.gen(function* () {
				let clip: ProtocolParams | undefined
				if (ref !== null) {
					const box = yield* script(id, { op: "rect", ref: normalizeRef(ref) }, Box)
					clip = {
						x: box.x,
						y: box.y,
						width: Math.max(1, box.width),
						height: Math.max(1, box.height),
						scale: 1,
					}
				} else if (fullPage) {
					const metrics = yield* cdp(id, "Page.getLayoutMetrics", {}, LayoutMetrics)
					const { width, height } = metrics.cssContentSize
					clip = { x: 0, y: 0, width, height, scale: 1 }
				}
				const shot = yield* cdp(
					id,
					"Page.captureScreenshot",
					clip === undefined
						? { format: "png" }
						: { format: "png", clip, captureBeyondViewport: true },
					Screenshot,
				)
				return new Uint8Array(Buffer.from(shot.data, "base64"))
			}),
		click: (id, ref, button, count) =>
			Effect.gen(function* () {
				const point = yield* whenActionable(
					script(id, { op: "locate", ref: normalizeRef(ref) }, Point),
				)
				yield* mouse(id, "mouseMoved", point.x, point.y, {})
				for (let click = 1; click <= count; click++) {
					yield* mouse(id, "mousePressed", point.x, point.y, { button, clickCount: click })
					yield* mouse(id, "mouseReleased", point.x, point.y, { button, clickCount: click })
					if (controls.get(id)?.dialog != null) return
				}
			}),
		hover: (id, ref) =>
			Effect.gen(function* () {
				const point = yield* whenActionable(
					script(id, { op: "locate", ref: normalizeRef(ref) }, Point),
				)
				yield* mouse(id, "mouseMoved", point.x, point.y, {})
			}),
		focus: (id, ref) =>
			whenActionable(script(id, { op: "focus", ref: normalizeRef(ref) }, Focused)).pipe(
				Effect.map((focused) => focused.sensitive),
			),
		insertText: (id, text) =>
			text === ""
				? cdp(
						id,
						"Input.dispatchKeyEvent",
						{ type: "rawKeyDown", key: "Delete", code: "Delete", windowsVirtualKeyCode: 46 },
						Schema.Unknown,
					).pipe(
						Effect.andThen(
							cdp(
								id,
								"Input.dispatchKeyEvent",
								{ type: "keyUp", key: "Delete", code: "Delete", windowsVirtualKeyCode: 46 },
								Schema.Unknown,
							),
						),
						Effect.asVoid,
					)
				: cdp(id, "Input.insertText", { text }, Schema.Unknown).pipe(Effect.asVoid),
		press: (id, chord) =>
			Effect.gen(function* () {
				const key = yield* Effect.try({
					try: () => parseChord(chord),
					catch: (error) => fail("PageError", String(error)),
				})
				const common = {
					key: key.key,
					code: key.code,
					windowsVirtualKeyCode: key.windowsVirtualKeyCode,
					modifiers: key.modifiers,
				}
				yield* input(id, "Input.dispatchKeyEvent", {
					...common,
					type: key.text === undefined ? "rawKeyDown" : "keyDown",
					text: key.text,
					commands: key.commands,
				})
				if (controls.get(id)?.dialog == null)
					yield* input(id, "Input.dispatchKeyEvent", { ...common, type: "keyUp" })
			}),
		selectOptions: (id, ref, values) =>
			whenActionable(script(id, { op: "selectOptions", ref: normalizeRef(ref), values }, Ok)).pipe(
				Effect.asVoid,
			),
		scroll: (id, ref, dx, dy) =>
			ref !== null
				? script(id, { op: "scrollInto", ref: normalizeRef(ref) }, Ok).pipe(Effect.asVoid)
				: Effect.gen(function* () {
						const metrics = yield* cdp(id, "Page.getLayoutMetrics", {}, LayoutMetrics)
						const { clientWidth, clientHeight } = metrics.cssVisualViewport
						yield* mouse(id, "mouseWheel", clientWidth / 2, clientHeight / 2, {
							deltaX: dx,
							deltaY: dy,
						})
					}),
		upload: (id, ref, files) =>
			Effect.gen(function* () {
				const token = randomUUID()
				yield* script(id, { op: "mark", ref: normalizeRef(ref), token }, Ok)
				const document = yield* cdp(id, "DOM.getDocument", { depth: 0 }, DocumentRoot)
				const node = yield* cdp(
					id,
					"DOM.querySelector",
					{ nodeId: document.root.nodeId, selector: `[data-bark-upload="${token}"]` },
					NodeResult,
				)
				yield* cdp(id, "DOM.setFileInputFiles", { files, nodeId: node.nodeId }, Schema.Unknown)
				yield* script(id, { op: "unmark", token }, Ok)
			}),
		wait: (id, until, timeoutMs) =>
			Effect.gen(function* () {
				const started = Date.now()
				const request: PageRequest = {
					op: "check",
					text: until.text,
					textGone: until.textGone,
					ref: until.ref === null ? null : normalizeRef(until.ref),
				}
				while (Date.now() - started < timeoutMs) {
					const tab = yield* contents(id)
					const loaded = !until.load || !tab.isLoading()
					// A ref that is gone is "not yet" while waiting: the element may still appear.
					const check = yield* script(id, request, Checked).pipe(
						Effect.catchIf(
							(error) => error.reason === "StaleRef" || error.reason === "PageError",
							() => Effect.succeed({ ok: true as const, done: false }),
						),
					)
					if (loaded && check.done) return
					yield* Effect.sleep(100)
				}
				return yield* fail("Timeout", `Still waiting after ${timeoutMs}ms`)
			}),
		evaluate: (id, expression) =>
			Effect.gen(function* () {
				const tab = yield* contents(id)
				const result = yield* Effect.tryPromise({
					try: (): Promise<unknown> => tab.executeJavaScript(expression, true),
					catch: (error) => fail("PageError", String(error)),
				})
				return result === undefined ? "undefined" : JSON.stringify(result)
			}),
		dialog: (id, accept, text) =>
			Effect.gen(function* () {
				const tab = yield* contents(id)
				const control = controlOf(id, tab)
				if (control.dialog === null) return yield* fail("NoDialog", "No dialog is open")
				yield* cdp(
					id,
					"Page.handleJavaScriptDialog",
					text === null ? { accept } : { accept, promptText: text },
					Schema.Unknown,
				)
				control.dialog = null
			}),
		forget: (id) => {
			const tab = contentsOf(id)
			// The tab keeps its ref numbering: a ref from before must never name another element later.
			if (tab !== undefined && !tab.isDestroyed() && tab.debugger.isAttached()) tab.debugger.detach()
		},
	}
}
