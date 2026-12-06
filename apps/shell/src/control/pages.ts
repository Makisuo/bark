/**
 * What agents do inside a tab's page: read it (snapshot, text, screenshot) and act on it (click, type,
 * wait). Reading and finding elements runs `page-script.ts` in an isolated world, out of the page's
 * reach. Input and screenshots go through the tab's own DevTools protocol client (`Page.devTools`),
 * so they work on a tab in the background and need no open debugging port.
 *
 * A page is more than one document when it has frames. The script reaches into frames of its own origin
 * by itself; every other frame gets the script too, in an isolated world of its own, through the protocol:
 * a frame in another process (an out-of-process iframe) through the session the client auto-attaches to
 * it, a cross-origin frame in the same process through its parent's session. Each ref is kept with the
 * frame it was given in, so whatever is done with it runs in that frame.
 */
import { ControlError, type ControlErrorReason, normalizeRef, type PageStatus } from "@bark/control"
import type { TabId } from "@bark/protocol"
import { Effect, Match, Option, Schedule, Schema, Semaphore, Stream } from "effect"
import { type DevTools, DevToolsEvent, forEachEvent, type Page, PageEvent } from "../engine/Engine.ts"
import { parseChord } from "./keys.ts"
import { lookupExpression, type PageRequest, runPage } from "./page-script.ts"
import { findPattern, renderSnapshot, SnapshotNode } from "./snapshot.ts"

/** The isolated world the page script runs in, made by name in each frame. */
const WORLD = "bark"
const PAGE_SCRIPT = runPage.toString()
const SNAPSHOT_MAX_CHARS = 40_000
const TEXT_MAX_CHARS = 40_000
const DEFAULT_TIMEOUT_MS = 10_000
/** How long an action is retried while its element is hidden, covered or disabled. */
const ACTIONABLE_TIMEOUT_MS = 5_000

const fail = (reason: ControlErrorReason, message: string) => new ControlError({ reason, message })

const PageFailure = Schema.Struct({
	ok: Schema.Literal(false),
	reason: Schema.Literals(["StaleRef", "NotActionable", "Invalid"]),
	message: Schema.String,
})
const Ok = Schema.Struct({ ok: Schema.Literal(true) })
const SnapshotResult = Schema.Struct({
	ok: Schema.Literal(true),
	nodes: Schema.Array(SnapshotNode),
	from: Schema.Int,
	next: Schema.Int,
})
const TextResult = Schema.Struct({ ok: Schema.Literal(true), text: Schema.String, truncated: Schema.Boolean })
const Point = Schema.Struct({
	ok: Schema.Literal(true),
	x: Schema.Finite,
	y: Schema.Finite,
	sensitive: Schema.Boolean,
})
const Focused = Schema.Struct({
	ok: Schema.Literal(true),
	sensitive: Schema.Boolean,
	mode: Schema.Literals(["type", "set"]),
})
const Value = Schema.Struct({ ok: Schema.Literal(true), value: Schema.String })
const Field = Schema.Struct({
	ok: Schema.Literal(true),
	kind: Schema.Literals(["checkbox", "radio", "select", "set", "type"]),
	checked: Schema.Boolean,
	sensitive: Schema.Boolean,
})
const FocusedElement = Schema.Struct({
	ok: Schema.Literal(true),
	sensitive: Schema.Boolean,
	frame: Schema.NullOr(Schema.String),
})
const Box = Schema.Struct({
	ok: Schema.Literal(true),
	x: Schema.Finite,
	y: Schema.Finite,
	width: Schema.Finite,
	height: Schema.Finite,
	scrollX: Schema.Finite,
	scrollY: Schema.Finite,
})
const ThroughFrame = Schema.Struct({
	ok: Schema.Literal(true),
	x: Schema.Finite,
	y: Schema.Finite,
	scrollX: Schema.Finite,
	scrollY: Schema.Finite,
})
const Checked = Schema.Struct({ ok: Schema.Literal(true), done: Schema.Boolean })
const Screenshot = Schema.Struct({ data: Schema.String })
const LayoutMetrics = Schema.Struct({
	cssContentSize: Schema.Struct({ width: Schema.Finite, height: Schema.Finite }),
	cssVisualViewport: Schema.Struct({ clientWidth: Schema.Finite, clientHeight: Schema.Finite }),
})
const DialogOpening = Schema.Struct({ type: Schema.String, message: Schema.String })
const FrameTree = Schema.Struct({ frameTree: Schema.Struct({ frame: Schema.Struct({ id: Schema.String }) }) })
const World = Schema.Struct({ executionContextId: Schema.Int })
const Evaluated = Schema.Struct({
	result: Schema.Struct({
		objectId: Schema.optional(Schema.String),
		value: Schema.optional(Schema.Unknown),
	}),
	exceptionDetails: Schema.optional(
		Schema.Struct({
			text: Schema.String,
			exception: Schema.optional(Schema.Struct({ description: Schema.optional(Schema.String) })),
		}),
	),
})
const Described = Schema.Struct({ node: Schema.Struct({ frameId: Schema.optional(Schema.String) }) })
const AttachedToTarget = Schema.Struct({
	sessionId: Schema.String,
	targetInfo: Schema.Struct({ targetId: Schema.String, type: Schema.String }),
})
const DetachedFromTarget = Schema.Struct({ sessionId: Schema.String })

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

/**
 * Attaches the client to each out-of-process frame as it appears, in the background, and nothing else
 * (no workers). Sent in a frame's own session too, for the frames inside it.
 */
const AUTO_ATTACH: ProtocolParams = {
	autoAttach: true,
	waitForDebuggerOnStart: false,
	flatten: true,
	filter: [{ type: "iframe", exclude: false }],
}

/**
 * A frame the page script runs in: the main frame, which has no parent, or a frame its parent's script
 * cannot reach into, which that script knows by `token` (it is where the frame's iframe element is).
 */
interface Frame {
	/** The protocol's frame id, which an out-of-process frame's target shares and keeps across processes. */
	readonly id: string
	readonly parent: { readonly frame: Frame; readonly token: string } | null
}

/** What the shell knows about one tab an agent works in. */
interface TabControl {
	/** The next ref number: refs are never reused in a tab, even across its documents and frames. */
	nextRef: number
	/** Which frame each ref was given in. A ref not here was never given, or was before a navigation. */
	readonly refs: Map<string, Frame>
	/** The session of each out-of-process frame, by frame id; any other frame shares its parent's. */
	readonly sessions: Map<string, string>
	main: Frame | null
	/** Bumped on every main-frame navigation, to tell whether an action navigated. */
	navigations: number
	/** The open JavaScript dialog, and the session of the frame that opened it (none: the main frame). */
	dialog: { readonly text: string; readonly session: string | undefined } | null
	debugging: boolean
	/**
	 * Held while the page script gives refs or a screenshot is taken: two snapshots at once would number
	 * refs from the same start in different frames, and screenshots at once come out the wrong size.
	 */
	readonly lock: Semaphore.Semaphore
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
	/** A PNG of the tab, the whole page or one element, with how wide what it shows is in CSS pixels. */
	readonly screenshot: (
		id: TabId,
		fullPage: boolean,
		ref: string | null,
	) => Effect.Effect<{ readonly image: Uint8Array; readonly points: number }, ControlError>
	/** Clicks the element; `sensitive` says whether it is a password or card field, before anything happens. */
	readonly click: (
		id: TabId,
		ref: string,
		button: "left" | "right" | "middle",
		count: number,
	) => Effect.Effect<void, ControlError>
	readonly hover: (id: TabId, ref: string) => Effect.Effect<void, ControlError>
	/**
	 * Replaces a field's value: typed, or set as its picker would for a time, a date and the like. Runs
	 * `before` once the field has focus, with whether it is a password or card field, so the caller can
	 * ask first. Fails as `Invalid` when the value did not stay in the field; gives what it holds.
	 */
	readonly fill: (
		id: TabId,
		ref: string,
		text: string,
		before: (sensitive: boolean) => Effect.Effect<void, ControlError>,
	) => Effect.Effect<string, ControlError>
	/** Fills many fields; `before` runs for each, as for `fill`. */
	readonly fillForm: (
		id: TabId,
		fields: ReadonlyArray<{ readonly ref: string; readonly value: string }>,
		before: (ref: string, sensitive: boolean) => Effect.Effect<void, ControlError>,
	) => Effect.Effect<void, ControlError>
	/** Whether what has focus, in whichever frame, is a password or card field: typing would go there. */
	readonly focusedSensitive: (id: TabId) => Effect.Effect<boolean, ControlError>
	/** The URLs of the frames a ref is inside, innermost first; none for a ref in the main frame. */
	readonly frameUrlsOf: (id: TabId, ref: string) => Effect.Effect<ReadonlyArray<string>, ControlError>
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

/** BOUNDARY: a DevTools protocol command, in a frame's session or the tab's own; the caller decodes it. */
const send = (client: DevTools, method: string, params: ProtocolParams, session: string | undefined) =>
	client
		.send(method, params, session)
		.pipe(Effect.mapError(({ message }) => fail("PageError", `${method} failed: ${message}`)))

const decode = <S extends Schema.Top>(schema: S, raw: unknown, what: string) =>
	Schema.decodeUnknownEffect(schema)(raw).pipe(
		Effect.mapError(() => fail("PageError", `Unexpected answer from ${what}`)),
	) as Effect.Effect<S["Type"], ControlError, never>

const sessionOf = (control: TabControl, frame: Frame): string | undefined =>
	control.sessions.get(frame.id) ??
	(frame.parent === null ? undefined : sessionOf(control, frame.parent.frame))

/** A ref as an agent wrote it (`@e12` or `e12`); anything else is not one at all. */
const parseRef = (input: string) =>
	Effect.suspend(() => {
		const ref = normalizeRef(input)
		return /^e\d+$/.test(ref)
			? Effect.succeed(ref)
			: Effect.fail(
					fail(
						"InvalidRef",
						`${JSON.stringify(input)} is not a ref: refs look like e12, from a snapshot`,
					),
				)
	})

const staleRef = (ref: string) =>
	fail(
		"StaleRef",
		`Ref ${ref} is not on this page (it is from an earlier snapshot or another page): take a new snapshot`,
	)

export const makePages = (
	contentsOf: (id: TabId) => Page | undefined,
	/** Runs what the debugger's events start, with the control server's services. */
	runFork: (effect: Effect.Effect<void>) => unknown,
): Pages => {
	const controls = new Map<TabId, TabControl>()

	const contents = (id: TabId) =>
		Effect.suspend(() => {
			const found = contentsOf(id)
			return found === undefined || found.isDestroyed()
				? Effect.fail(fail("NoSuchTab", `No tab ${id}`))
				: Effect.succeed(found)
		})

	/** The tab's DevTools protocol client; an engine without one cannot be driven. */
	const devToolsOf = (tab: Page) =>
		Option.match(tab.devTools, {
			onNone: () => Effect.fail(fail("NotAvailable", "This engine's pages cannot be driven")),
			onSome: Effect.succeed,
		})

	const controlOf = (id: TabId, tab: Page): TabControl => {
		const known = controls.get(id)
		if (known !== undefined) return known
		const control: TabControl = {
			nextRef: 1,
			refs: new Map(),
			sessions: new Map(),
			main: null,
			navigations: 0,
			dialog: null,
			debugging: false,
			lock: Semaphore.makeUnsafe(1),
		}
		controls.set(id, control)
		runFork(
			forEachEvent(
				tab.events,
				(event) =>
					Effect.sync(() => {
						if (!PageEvent.$is("Navigated")(event)) return
						control.navigations++
						// Every document of the page is new: what refs named is gone, and they fail as stale.
						control.refs.clear()
					}),
				"A driven tab's event",
			).pipe(Effect.ensuring(Effect.sync(() => controls.delete(id)))),
		)
		if (Option.isNone(tab.devTools)) return control
		const client = tab.devTools.value
		runFork(
			forEachEvent(
				client.events,
				(event) =>
					Effect.sync(() =>
						DevToolsEvent.$match(event, {
							Detached: () => {
								control.debugging = false
								control.dialog = null
								control.sessions.clear()
							},
							// BOUNDARY: the protocol's event parameters arrive untyped and are decoded here.
							Message: ({ method, params, sessionId: session }) => {
								if (method === "Target.attachedToTarget") {
									const attached = Schema.decodeUnknownOption(AttachedToTarget)(params)
									if (
										attached._tag === "Some" &&
										attached.value.targetInfo.type === "iframe"
									) {
										const frameSession = attached.value.sessionId
										control.sessions.set(attached.value.targetInfo.targetId, frameSession)
										// Frames inside it, and its dialogs; a frame that is already gone again does not
										// matter.
										runFork(
											send(
												client,
												"Target.setAutoAttach",
												AUTO_ATTACH,
												frameSession,
											).pipe(
												Effect.andThen(send(client, "Page.enable", {}, frameSession)),
												Effect.ignore,
											),
										)
									}
								}
								if (method === "Target.detachedFromTarget") {
									const detached = Schema.decodeUnknownOption(DetachedFromTarget)(params)
									if (detached._tag === "Some")
										for (const [frame, each] of control.sessions)
											if (each === detached.value.sessionId)
												control.sessions.delete(frame)
								}
								if (method === "Page.javascriptDialogOpening") {
									const opening = Schema.decodeUnknownOption(DialogOpening)(params)
									if (opening._tag === "Some")
										control.dialog = {
											text: `${opening.value.type}: ${opening.value.message}`,
											session,
										}
								}
								if (method === "Page.javascriptDialogClosed") control.dialog = null
							},
						}),
					),
				"A driven tab's DevTools event",
			),
		)
		return control
	}

	/** Attaches the tab's DevTools protocol client once, and keeps track of its frames and dialogs. */
	const debuggerOf = (id: TabId, tab: Page) =>
		Effect.gen(function* () {
			const control = controlOf(id, tab)
			const client = yield* devToolsOf(tab)
			if (control.debugging && client.isAttached()) return client
			yield* client.attach.pipe(
				Effect.mapError(({ message }) =>
					fail("NotAvailable", `Cannot attach to the tab: ${message}`),
				),
			)
			control.debugging = true
			yield* send(client, "Page.enable", {}, undefined)
			// A tab in the background is not focused; pages that wait for focus still act as if it were.
			yield* send(client, "Emulation.setFocusEmulationEnabled", { enabled: true }, undefined)
			yield* send(client, "Target.setAutoAttach", AUTO_ATTACH, undefined)
			return client
		})

	/** A command in the tab's own session: the main frame's. */
	const cdp = <S extends Schema.Top>(id: TabId, method: string, params: ProtocolParams, schema: S) =>
		Effect.gen(function* () {
			const tab = yield* contents(id)
			const client = yield* debuggerOf(id, tab)
			const raw = yield* send(client, method, params, undefined)
			return yield* decode(schema, raw, method)
		})

	/** A command in the session that reaches `frame`. */
	const inFrame = (id: TabId, frame: Frame, method: string, params: ProtocolParams) =>
		Effect.gen(function* () {
			const tab = yield* contents(id)
			const client = yield* debuggerOf(id, tab)
			return yield* send(client, method, params, sessionOf(controlOf(id, tab), frame))
		})

	const release = (id: TabId, frame: Frame, objectId: string) =>
		inFrame(id, frame, "Runtime.releaseObject", { objectId }).pipe(Effect.ignore)

	const mainFrame = (id: TabId) =>
		Effect.gen(function* () {
			const tab = yield* contents(id)
			const control = controlOf(id, tab)
			if (control.main !== null) return control.main
			// The main frame's id stays the same for the tab's life, whatever it navigates to.
			const tree = yield* cdp(id, "Page.getFrameTree", {}, FrameTree)
			const main: Frame = { id: tree.frameTree.frame.id, parent: null }
			control.main = main
			return main
		})

	/**
	 * Evaluates an expression in the frame's isolated world, made again whenever the frame has a new
	 * document. Gives the protocol's remote object: its value, or an object id when not `byValue`.
	 */
	const evaluateIn = (id: TabId, frame: Frame, expression: string, byValue: boolean) =>
		Effect.gen(function* () {
			const tab = yield* contents(id)
			const control = controlOf(id, tab)
			if (control.dialog !== null)
				return yield* fail(
					"DialogOpen",
					`A dialog is open (${control.dialog.text}): answer it with dialog first`,
				)
			const created = yield* inFrame(id, frame, "Page.createIsolatedWorld", {
				frameId: frame.id,
				worldName: WORLD,
			}).pipe(
				Effect.flatMap((raw) => decode(World, raw, "Page.createIsolatedWorld")),
				Effect.mapError((error) =>
					frame.parent === null
						? error
						: fail(
								"StaleRef",
								"The frame this ref is in has gone from the page: take a new snapshot",
							),
				),
			)
			const raw = yield* inFrame(id, frame, "Runtime.evaluate", {
				expression,
				contextId: created.executionContextId,
				returnByValue: byValue,
			})
			const evaluated = yield* decode(Evaluated, raw, "the page")
			if (evaluated.exceptionDetails !== undefined)
				return yield* fail(
					"PageError",
					`The page script failed: ${evaluated.exceptionDetails.exception?.description ?? evaluated.exceptionDetails.text}`,
				)
			return evaluated.result
		}).pipe(
			// A navigation between making the world and evaluating in it takes the world along: again.
			Effect.retry({
				times: 2,
				while: (error) =>
					error.reason === "PageError" && error.message.includes("Cannot find context"),
			}),
			Effect.timeoutOrElse({
				duration: DEFAULT_TIMEOUT_MS,
				orElse: () => Effect.fail(fail("Timeout", "The page did not answer in time")),
			}),
		)

	/** Runs the page script; a failure it reports (a stale ref, an element it cannot use) becomes the error. */
	const script = <S extends Schema.Top>(id: TabId, frame: Frame, request: PageRequest, schema: S) =>
		Effect.gen(function* () {
			const result = yield* evaluateIn(id, frame, `(${PAGE_SCRIPT})(${JSON.stringify(request)})`, true)
			const failure = Schema.decodeUnknownOption(PageFailure)(result.value)
			if (failure._tag === "Some") return yield* fail(failure.value.reason, failure.value.message)
			return yield* decode(schema, result.value, "the page")
		})

	/** The frame a ref was given in. */
	const frameOf = (id: TabId, ref: string) =>
		Effect.gen(function* () {
			const tab = yield* contents(id)
			const frame = controlOf(id, tab).refs.get(ref)
			return frame === undefined ? yield* staleRef(ref) : frame
		})

	/** Runs the page script in the frame the ref is in. */
	const onRef = <S extends Schema.Top>(id: TabId, ref: string, request: PageRequest, schema: S) =>
		frameOf(id, ref).pipe(Effect.flatMap((frame) => script(id, frame, request, schema)))

	/** The frame behind an iframe its parent's script could not reach into. */
	const childFrame = (id: TabId, parent: Frame, token: string) =>
		Effect.gen(function* () {
			const element = yield* evaluateIn(id, parent, lookupExpression("frames", token), false)
			const objectId = element.objectId
			if (objectId === undefined) return yield* fail("PageError", "The frame has gone from the page")
			const described = yield* inFrame(id, parent, "DOM.describeNode", { objectId }).pipe(
				Effect.flatMap((raw) => decode(Described, raw, "DOM.describeNode")),
				Effect.ensuring(release(id, parent, objectId)),
			)
			const frameId = described.node.frameId
			if (frameId === undefined) return yield* fail("PageError", "The iframe has no document yet")
			const frame: Frame = { id: frameId, parent: { frame: parent, token } }
			return frame
		})

	/**
	 * Snapshots a frame and, in place, each frame in it the script could not reach into, numbering refs
	 * on across all of them.
	 */
	const snapshotFrame = (
		id: TabId,
		control: TabControl,
		frame: Frame,
		ref: string | null,
		urls: boolean,
	): Effect.Effect<ReadonlyArray<SnapshotNode>, ControlError> =>
		Effect.gen(function* () {
			const result = yield* script(
				id,
				frame,
				{ op: "snapshot", base: control.nextRef, ref, urls },
				SnapshotResult,
			)
			for (let number = result.from; number < result.next; number++)
				control.refs.set(`e${number}`, frame)
			control.nextRef = Math.max(control.nextRef, result.next)
			const fill = (node: SnapshotNode): Effect.Effect<SnapshotNode, ControlError> =>
				node.frame === null
					? Effect.forEach(node.children, fill).pipe(
							Effect.map((children) => ({ ...node, children })),
						)
					: childFrame(id, frame, node.frame).pipe(
							Effect.flatMap((child) => snapshotFrame(id, control, child, null, urls)),
							Effect.map((children) => ({ ...node, children })),
							// A frame still loading, or gone since the parent was read: said, and the rest goes on.
							Effect.orElseSucceed(() => ({ ...node, line: `${node.line} (not loaded)` })),
						)
			return yield* Effect.forEach(result.nodes, fill)
		})

	/**
	 * Takes a point in a frame's viewport up to the top window's, adding where each frame is in its
	 * parent; with `hit`, each parent must also have the frame at that point, not covered or off screen.
	 * The scroll is the top window's, once there.
	 */
	const toTop = (
		id: TabId,
		frame: Frame,
		start: { readonly x: number; readonly y: number; readonly scrollX: number; readonly scrollY: number },
		hit: boolean,
	) =>
		Effect.gen(function* () {
			let at = start
			for (let each = frame; each.parent !== null; each = each.parent.frame) {
				const through = yield* script(
					id,
					each.parent.frame,
					{ op: "throughFrame", token: each.parent.token, x: at.x, y: at.y, hit },
					ThroughFrame,
				)
				at = { x: through.x, y: through.y, scrollX: through.scrollX, scrollY: through.scrollY }
			}
			return at
		})

	/** Where to click the element, in the top window's viewport. */
	const locate = (id: TabId, ref: string) =>
		Effect.gen(function* () {
			const frame = yield* frameOf(id, ref)
			const point = yield* script(id, frame, { op: "locate", ref }, Point)
			const top = yield* toTop(id, frame, { x: point.x, y: point.y, scrollX: 0, scrollY: 0 }, true)
			return { x: top.x, y: top.y }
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
				if (tab === undefined || !tab.isLoading()) return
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
	 * Sends input to the page. It goes to the tab, which hands it to the frame under the pointer or with
	 * focus, out-of-process ones included. Chromium answers input only once the page has handled it, and a
	 * page that opened a dialog has not, so the input counts as delivered once a dialog shows.
	 */
	const input = (id: TabId, method: string, params: ProtocolParams) =>
		Effect.raceFirst(cdp(id, method, params, Schema.Unknown).pipe(Effect.asVoid), dialogOpened(id))

	const mouse = (id: TabId, type: string, x: number, y: number, extra: ProtocolParams) =>
		input(id, "Input.dispatchMouseEvent", { type, x, y, ...extra })

	/** The tab's lock (`TabControl.lock`) held around `effect`. */
	const locked = <A>(id: TabId, effect: Effect.Effect<A, ControlError>) =>
		contents(id).pipe(Effect.flatMap((tab) => controlOf(id, tab).lock.withPermit(effect)))

	const click = (id: TabId, ref: string, button: "left" | "right" | "middle", count: number) =>
		Effect.gen(function* () {
			const point = yield* whenActionable(locate(id, yield* parseRef(ref)))
			yield* mouse(id, "mouseMoved", point.x, point.y, {})
			for (let each = 1; each <= count; each++) {
				yield* mouse(id, "mousePressed", point.x, point.y, { button, clickCount: each })
				yield* mouse(id, "mouseReleased", point.x, point.y, { button, clickCount: each })
				if (controls.get(id)?.dialog != null) return
			}
		})

	const insertText = (id: TabId, text: string) =>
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
			: cdp(id, "Input.insertText", { text }, Schema.Unknown).pipe(Effect.asVoid)

	const selectOptions = (id: TabId, ref: string, values: ReadonlyArray<string>) =>
		Effect.gen(function* () {
			const normalized = yield* parseRef(ref)
			yield* whenActionable(onRef(id, normalized, { op: "selectOptions", ref: normalized, values }, Ok))
		})

	const fill = (
		id: TabId,
		ref: string,
		text: string,
		before: (sensitive: boolean) => Effect.Effect<void, ControlError>,
	) =>
		Effect.gen(function* () {
			const normalized = yield* parseRef(ref)
			// Focus is set in the field's own frame; typing then goes to the tab, which hands it to that frame.
			const focused = yield* whenActionable(
				onRef(id, normalized, { op: "focus", ref: normalized }, Focused),
			)
			yield* before(focused.sensitive)
			if (focused.mode === "set") {
				const set = yield* onRef(
					id,
					normalized,
					{ op: "setValue", ref: normalized, value: text },
					Value,
				)
				// The browser leaves a value it does not take empty, or makes it the nearest it does take.
				if (set.value.toLowerCase() !== text.toLowerCase())
					return yield* fail(
						"Invalid",
						`${normalized} did not take ${JSON.stringify(text)}: it holds ${JSON.stringify(set.value)}${set.value === "" ? " (write times as 14:30, dates as 2024-05-31, months as 2024-05, weeks as 2024-W22, colors as #rrggbb)" : ""}`,
					)
				return set.value
			}
			yield* insertText(id, text)
			const now = yield* onRef(id, normalized, { op: "readValue", ref: normalized }, Value)
			// A page may format what was typed, as a phone number field does; nothing at all did not take.
			if ((text === "") !== (now.value === ""))
				return yield* fail(
					"Invalid",
					`${normalized} did not keep ${JSON.stringify(text)}: it holds ${JSON.stringify(now.value)}`,
				)
			return now.value
		})

	/** What has focus in the frame, or in the frame it is in, down to the field itself. */
	const focusedIn = (id: TabId, frame: Frame): Effect.Effect<boolean, ControlError> =>
		script(id, frame, { op: "focused" }, FocusedElement).pipe(
			Effect.flatMap((focused) =>
				focused.frame === null
					? Effect.succeed(focused.sensitive)
					: childFrame(id, frame, focused.frame).pipe(
							Effect.flatMap((child) => focusedIn(id, child)),
							// A frame that cannot be looked in might hold anything: as if it were sensitive.
							Effect.orElseSucceed(() => true),
						),
			),
		)

	/** One field of `fill_form`: ticked or not, an option, or text. */
	const fillField = (
		id: TabId,
		field: { readonly ref: string; readonly value: string },
		before: (ref: string, sensitive: boolean) => Effect.Effect<void, ControlError>,
	) =>
		Effect.gen(function* () {
			const ref = yield* parseRef(field.ref)
			const found = yield* onRef(id, ref, { op: "field", ref }, Field)
			yield* before(ref, found.sensitive)
			const tick = (kind: "checkbox" | "radio") =>
				Effect.gen(function* () {
					if (field.value !== "true" && field.value !== "false")
						return yield* fail("Invalid", `${ref} is a ${kind}: its value is "true" or "false"`)
					const wanted = field.value === "true"
					if (found.checked === wanted) return
					if (kind === "radio" && !wanted)
						return yield* fail("Invalid", `${ref} is a radio: choose another one to clear it`)
					yield* click(id, ref, "left", 1)
					const after = yield* onRef(id, ref, { op: "field", ref }, Field)
					if (after.checked !== wanted)
						return yield* fail(
							"Invalid",
							`${ref} is still ${after.checked ? "checked" : "unchecked"}`,
						)
				})
			yield* Match.value(found.kind).pipe(
				Match.when("checkbox", () => tick("checkbox")),
				Match.when("radio", () => tick("radio")),
				Match.when("select", () => selectOptions(id, ref, [field.value])),
				Match.whenOr("set", "type", () => fill(id, ref, field.value, () => Effect.void)),
				Match.exhaustive,
			)
		})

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
					url: tab.url(),
					title: tab.title(),
					loading: tab.isLoading(),
					navigated: control.navigations !== before,
					dialog: control.dialog?.text ?? null,
				}
			}),
		snapshot: (id, options) =>
			Effect.gen(function* () {
				const tab = yield* contents(id)
				const control = controlOf(id, tab)
				const pattern = options.find === null ? null : findPattern(options.find)
				if (pattern !== null && !(pattern instanceof RegExp))
					return yield* fail("Invalid", pattern.problem)
				const ref = options.ref === null ? null : yield* parseRef(options.ref)
				const frame = ref === null ? yield* mainFrame(id) : yield* frameOf(id, ref)
				const tree = yield* locked(id, snapshotFrame(id, control, frame, ref, options.urls))
				return renderSnapshot(tree, {
					interactive: options.interactive,
					compact: options.compact,
					depth: options.depth,
					find: options.find,
					maxChars: SNAPSHOT_MAX_CHARS,
				})
			}),
		text: (id, ref) =>
			Effect.gen(function* () {
				const request: PageRequest = {
					op: "text",
					ref: ref === null ? null : yield* parseRef(ref),
					maxChars: TEXT_MAX_CHARS,
				}
				// The whole page's text is the main frame's: frames of other origins are not read.
				const frame = request.ref === null ? yield* mainFrame(id) : yield* frameOf(id, request.ref)
				return yield* script(id, frame, request, TextResult)
			}),
		screenshot: (id, fullPage, ref) =>
			Effect.gen(function* () {
				let clip: (ProtocolParams & { readonly width: number }) | undefined
				const metrics = yield* cdp(id, "Page.getLayoutMetrics", {}, LayoutMetrics)
				if (ref !== null) {
					const normalized = yield* parseRef(ref)
					const frame = yield* frameOf(id, normalized)
					const box = yield* script(id, frame, { op: "rect", ref: normalized }, Box)
					const top = yield* toTop(id, frame, box, false)
					clip = {
						x: top.x + top.scrollX,
						y: top.y + top.scrollY,
						width: Math.max(1, box.width),
						height: Math.max(1, box.height),
						scale: 1,
					}
				} else if (fullPage) {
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
				return {
					image: new Uint8Array(Buffer.from(shot.data, "base64")),
					points: clip?.width ?? metrics.cssVisualViewport.clientWidth,
				}
			}).pipe((shooting) => locked(id, shooting)),
		click,
		hover: (id, ref) =>
			Effect.gen(function* () {
				const point = yield* whenActionable(locate(id, yield* parseRef(ref)))
				yield* mouse(id, "mouseMoved", point.x, point.y, {})
			}),
		fill,
		fillForm: (id, fields, before) =>
			Effect.forEach(fields, (field) => fillField(id, field, before), { discard: true }),
		focusedSensitive: (id) => mainFrame(id).pipe(Effect.flatMap((main) => focusedIn(id, main))),
		frameUrlsOf: (id, ref) =>
			Effect.gen(function* () {
				const urls: Array<string> = []
				for (
					let frame = yield* frameOf(id, yield* parseRef(ref));
					frame.parent !== null;
					frame = frame.parent.frame
				) {
					const location = yield* evaluateIn(id, frame, "location.href", true)
					urls.push(yield* decode(Schema.String, location.value, "the frame"))
				}
				return urls
			}),
		insertText,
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
		selectOptions: (id, ref, values) => selectOptions(id, ref, values),
		scroll: (id, ref, dx, dy) =>
			ref !== null
				? parseRef(ref).pipe(
						Effect.flatMap((normalized) =>
							onRef(id, normalized, { op: "scrollInto", ref: normalized }, Ok),
						),
						Effect.asVoid,
					)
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
				const normalized = yield* parseRef(ref)
				const frame = yield* frameOf(id, normalized)
				yield* script(id, frame, { op: "fileInput", ref: normalized }, Ok)
				const input = yield* evaluateIn(id, frame, lookupExpression("byRef", normalized), false)
				const objectId = input.objectId
				if (objectId === undefined) return yield* staleRef(normalized)
				yield* inFrame(id, frame, "DOM.setFileInputFiles", { files, objectId }).pipe(
					Effect.ensuring(release(id, frame, objectId)),
				)
			}),
		wait: (id, until, timeoutMs) =>
			Effect.gen(function* () {
				const started = Date.now()
				const ref = until.ref === null ? null : yield* parseRef(until.ref)
				// Text is looked for in the main frame only, like `text`; a ref is checked in its own frame.
				const textCheck: PageRequest = {
					op: "check",
					text: until.text,
					textGone: until.textGone,
					ref: null,
				}
				const check = Effect.gen(function* () {
					const page = yield* script(id, yield* mainFrame(id), textCheck, Checked)
					if (!page.done || ref === null) return page.done
					const element = yield* onRef(
						id,
						ref,
						{ op: "check", text: null, textGone: null, ref },
						Checked,
					)
					return element.done
				}).pipe(
					// A ref that is gone is "not yet" while waiting: the element may still appear.
					Effect.catchIf(
						(error) => error.reason === "StaleRef" || error.reason === "PageError",
						() => Effect.succeed(false),
					),
				)
				while (Date.now() - started < timeoutMs) {
					const tab = yield* contents(id)
					const loaded = !until.load || !tab.isLoading()
					const done = yield* check
					if (loaded && done) return
					yield* Effect.sleep(100)
				}
				const awaited = [
					...(until.text === null ? [] : [`the text ${JSON.stringify(until.text)} to show`]),
					...(until.textGone === null ? [] : [`the text ${JSON.stringify(until.textGone)} to go`]),
					...(ref === null ? [] : [`${ref} to be visible`]),
					...(until.load ? ["the page to load"] : []),
				]
				return yield* fail(
					"Timeout",
					`Still waiting after ${timeoutMs}ms for ${awaited.join(" and ")}`,
				)
			}),
		evaluate: (id, expression) =>
			Effect.gen(function* () {
				const tab = yield* contents(id)
				const result = yield* tab
					.run(expression, true)
					.pipe(Effect.mapError(({ cause }) => fail("PageError", String(cause))))
				return result === undefined ? "undefined" : JSON.stringify(result)
			}),
		dialog: (id, accept, text) =>
			Effect.gen(function* () {
				const tab = yield* contents(id)
				const control = controlOf(id, tab)
				const dialog = control.dialog
				if (dialog === null) return yield* fail("NoDialog", "No dialog is open")
				const client = yield* debuggerOf(id, tab)
				yield* send(
					client,
					"Page.handleJavaScriptDialog",
					text === null ? { accept } : { accept, promptText: text },
					dialog.session,
				)
				control.dialog = null
			}),
		forget: (id) => {
			const tab = contentsOf(id)
			// The tab keeps its ref numbering: a ref from before must never name another element later.
			if (tab !== undefined) Option.map(tab.devTools, (client) => client.detach())
		},
	}
}
