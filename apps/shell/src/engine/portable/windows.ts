/**
 * The browser's windows on a portable host (`WindowHost`), which its chrome draws (`ChromeTransport`):
 * each is a frame of views, stacked back to front, that the chrome tells of its size, its focus and its
 * closing.
 */
import { Deferred, Effect, Layer, Option } from "effect"
import {
	type HostWindow,
	type View,
	WindowEvent,
	WindowHost,
	type WindowShortcut,
	type WindowSight,
} from "@bark/engine"
import { constVoid } from "effect/Function"
import { ChromeTransport, events, Event } from "./transport.ts"
import { HostViews, isViewEvent } from "./views.ts"

/** The window's keys as the native host takes them: all of them, and which wait for the page. */
const shortcutLists = (shortcuts: ReadonlyMap<string, WindowShortcut>) => {
	const keys = (priority: WindowShortcut["priority"]) =>
		Array.from(shortcuts).flatMap(([key, each]) => (each.priority === priority ? [key] : []))
	return {
		shortcuts: Array.from(shortcuts.keys()),
		pageFirst: keys("PreferWebsites"),
		useBoth: keys("UseBoth"),
	}
}
/** How long a look at the window waits for the window server's answer (`Sight`) before going without. */
const SIGHT_WAIT = "1 second"

export const portableWindows = Layer.effect(
	WindowHost,
	Effect.gen(function* () {
		const chrome = yield* ChromeTransport
		const views = yield* HostViews
		const windows = new Map<number, (event: Event) => void>()
		const stop = chrome.listen((event) => {
			if (isViewEvent(event)) windows.get(event.id)?.(event)
		})
		yield* Effect.addFinalizer(() => Effect.sync(stop))
		let focused: HostWindow | undefined
		const focusing: Array<(window: HostWindow) => void> = []
		return WindowHost.of({
			focusedWindow: () => focused,
			hasFocus: () => focused !== undefined,
			onFocused: (listener) => void focusing.push(listener),
			createWindow: (options) => {
				const id = views.nextId()
				const bus = events<WindowEvent>()
				const shown: View[] = []
				let bounds = { x: 0, y: 0, ...options.size }
				let visible = false
				let closed = false
				let full = false
				let minimized = false
				const guards: Array<() => boolean> = []
				const closing: Array<() => void> = []
				const resizing: Array<() => void> = []
				/** The looks at the window (`sight`) waiting for the window server's answer. */
				const looking = new Set<Deferred.Deferred<WindowSight>>()
				const stack = () => chrome.send({ op: "stack", id, pages: shown.map((v) => v.page.id) })
				const close = () => {
					if (closed || !guards.every((guard) => guard())) return
					closing.forEach((listener) => listener())
					closed = true
					windows.delete(id)
					chrome.send({ op: "close", id })
					if (focused === host) focused = undefined
					bus.end(WindowEvent.Closed())
				}
				const show = (op: "show" | "showInactive") => {
					visible = true
					chrome.send({ op, id })
				}
				let shortcuts: ReadonlyMap<string, WindowShortcut> = options.shortcuts ?? new Map()
				const host: HostWindow = {
					events: bus.stream,
					guardClose: (fn) => guards.push(fn),
					beforeClose: (fn) => closing.push(fn),
					giveFocusBack: (app) => chrome.send({ op: "giveFocusBack", id, app }),
					onResize: (fn) => resizing.push(fn),
					addView: (view, index) => {
						const at = shown.indexOf(view)
						if (at >= 0) shown.splice(at, 1)
						shown.splice(index ?? shown.length, 0, view)
						stack()
					},
					removeView: (view) => {
						const at = shown.indexOf(view)
						if (at >= 0) {
							shown.splice(at, 1)
							stack()
						}
					},
					views: () => [...shown],
					contentSize: () => bounds,
					contentBounds: () => bounds,
					setContentBounds: (rect) => {
						bounds = rect
						chrome.send({ op: "frame", id, rect })
					},
					isMinimized: () => minimized,
					isFullScreen: () => full,
					setFullScreen: (value) => chrome.send({ op: "fullscreen", id, value }),
					setButtonsVisible: (value) => chrome.send({ op: "buttons", id, value }),
					setFloatingSidebar: (cover) => chrome.send({ op: "floatingSidebar", id, cover }),
					// The host's window is always clear when supported; this puts the desktop's blur behind it or not.
					setTranslucent: (value) => {
						if ((chrome.translucency ?? "Live") !== "Unsupported")
							chrome.send({ op: "translucent", id, value })
					},
					translucency: () => chrome.translucency ?? "Live",
					minimize: () => chrome.send({ op: "minimize", id }),
					toggleMaximized: () => chrome.send({ op: "maximize", id }),
					setProgress: (progress) =>
						chrome.send({
							op: "dockProgress",
							id,
							shown: progress !== null,
							value: typeof progress === "number" ? progress : null,
						}),
					show: () => show("show"),
					showInactive: () => show("showInactive"),
					hide: () => {
						visible = false
						chrome.send({ op: "hide", id })
					},
					activate: () => show("show"),
					focus: () => chrome.send({ op: "focusWindow", id }),
					close,
					isDestroyed: () => closed,
					isVisible: () => visible && !closed,
					setShortcuts: (next) => {
						shortcuts = next
						if (!closed) chrome.send({ op: "shortcuts", id, ...shortcutLists(next) })
					},
					offerShortcut: (key, ms) => chrome.send({ op: "offerShortcut", id, key, ms }),
					recordKeys: (value) => chrome.send({ op: "recordKeys", id, value }),
					sight:
						chrome.supportsSight === false
							? Option.none()
							: Option.some(() =>
									Effect.gen(function* () {
										const answer = yield* Deferred.make<WindowSight>()
										looking.add(answer)
										chrome.send({ op: "sight", id })
										return yield* Deferred.await(answer).pipe(
											Effect.timeoutOption(SIGHT_WAIT),
											Effect.ensuring(Effect.sync(() => looking.delete(answer))),
										)
									}),
								),
				}
				const onWindow = Event.matchOrElse(
					{
						Close: close,
						Key: ({ active }) => {
							if (active) {
								focused = host
								for (const listener of focusing) listener(host)
							} else if (focused === host) focused = undefined
							bus.emit(active ? WindowEvent.Focused() : WindowEvent.Blurred())
						},
						Maximized: () => bus.emit(WindowEvent.Maximized()),
						Minimized: ({ value }) => {
							minimized = value
							if (value) bus.emit(WindowEvent.Minimized())
						},
						FullScreen: ({ value }) => {
							full = value
							bus.emit(full ? WindowEvent.EnteredFullScreen() : WindowEvent.LeftFullScreen())
						},
						Size: ({ width, height, x, y }) => {
							const changed = width !== bounds.width || height !== bounds.height
							bounds = { x: x ?? bounds.x, y: y ?? bounds.y, width, height }
							if (!changed) return
							resizing.forEach((listener) => listener())
						},
						Shortcut: ({ key }) => shortcuts.get(key)?.run(),
						ShortcutToPage: ({ key }) => shortcuts.get(key)?.toPage?.(host),
						ControlReleased: () => bus.emit(WindowEvent.ControlReleased()),
						Keys: ({ key }) => bus.emit(WindowEvent.KeysRecorded({ keys: key })),
						Sight: ({ onScreen, hidden, frame, inFront, displays }) => {
							for (const answer of looking)
								Deferred.doneUnsafe(
									answer,
									Effect.succeed({ onScreen, hidden, frame, inFront, displays }),
								)
							looking.clear()
						},
					},
					constVoid,
				)
				windows.set(id, onWindow)
				chrome.send({
					op: "window",
					role: options.role,
					...shortcutLists(shortcuts),
					id,
					...options.size,
					minWidth: options.minimumSize.width,
					minHeight: options.minimumSize.height,
					fullScreenable: options.fullScreenable ?? true,
					translucent: options.translucent === true,
				})
				return host
			},
		})
	}),
)
