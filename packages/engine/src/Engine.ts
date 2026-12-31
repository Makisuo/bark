/**
 * Shared contracts for Engine, WindowHost, UiHost and the sessions they create.
 * Views have stable identities. Commands issued before readiness are ordered by the adapter.
 *
 * How it speaks:
 * - What can be read at once (a page's URL, a window's size) is a plain method: a snapshot, never failing.
 * - What the engine does at once and cannot fail (reload, focus, lay out a view) is a plain method too,
 *   so the browser's layout runs in order, within one frame.
 * - What takes time or can fail (capturing a page, running a script, clearing a site's data, installing
 *   an extension) is an `Effect`, failing with the tagged errors below.
 * - What a page, window or download says happened is a `Stream` of tagged events, in order. Each run of
 *   the stream listens afresh, so several can watch the same page; a page's ends once it is destroyed.
 * - What the engine must ask the browser before it goes on (whether a link opens a window, whether a page
 *   may leave) is a handler: a plain function where the engine needs the answer at once, an `Effect` for
 *   one the person is asked (a permission, a sign-in, a device).
 */
import type {
	Credentials,
	HostFeature,
	ModProvider,
	PageUse,
	ProfileId,
	Rect,
	ShortcutPriority,
	SitePermission,
	StorageKind,
	StorageLocation,
	WindowTranslucency,
} from "@bark/protocol"
import { Context, Data, Effect, type Option, Schema, type Scope, Stream } from "effect"
import type { MenuItem } from "./Desktop.ts"
import type { DevToolsMethod, DevToolsParams, DevToolsResult } from "./DevToolsProtocol.ts"

/** Stable adapter identity in site rules, cookie checkpoints and native channels. */
export const EngineName = Schema.String.check(Schema.isPattern(/^[A-Za-z][A-Za-z0-9._-]{0,63}$/))
export type EngineName = typeof EngineName.Type

/** What a native line calls an engine: its name in lower case (`"engine": "chromium"`). */
export const engineTag = <N extends EngineName>(name: N) =>
	// SAFETY: `toLowerCase` of a literal is that literal in lower case, which is what `Lowercase` names.
	name.toLowerCase() as Lowercase<N>

/** A page's id, which the engine gives it for as long as it lives (also once destroyed). */
export const PageId = Schema.Int.pipe(Schema.brand("PageId"))
export type PageId = typeof PageId.Type

export interface CookieDetails {
	readonly url: string
	readonly name: string
	readonly value: string
	readonly domain?: string
	readonly path: string
	readonly secure: boolean
	readonly httpOnly: boolean
	readonly expirationDate?: number
	readonly sameSite: "unspecified" | "no_restriction" | "lax" | "strict"
	/**
	 * Set inside another site's page and kept for that site alone (CHIPS), where the engine can say: WebKit
	 * does, and CEF's cookie API does not.
	 */
	readonly partitioned?: boolean
}

interface Rectangle {
	readonly x: number
	readonly y: number
	readonly width: number
	readonly height: number
}

interface Size {
	readonly width: number
	readonly height: number
}

/** A page's Back and Forward, and where it is among them. */
export interface PageHistory {
	readonly entries: ReadonlyArray<HistoryEntry>
	readonly index: number
}

interface HistoryEntry {
	readonly url: string
	readonly title: string
	/** What the engine keeps of the page there (its scroll, its form), opaque; not saved to disk. */
	readonly state?: string
}

export class ViewFailed extends Data.TaggedError("ViewFailed")<{ readonly cause: unknown }> {}
export class ScriptFailed extends Data.TaggedError("ScriptFailed")<{ readonly cause: unknown }> {}

/** The page did not answer in time: it is stuck, unlike one whose script failed (`ScriptFailed`). */
export class PageSilent extends Data.TaggedError("PageSilent")<{}> {}
export class CaptureFailed extends Data.TaggedError("CaptureFailed")<{ readonly cause: unknown }> {}
export class SessionFailed extends Data.TaggedError("SessionFailed")<{ readonly cause: unknown }> {}
export class ExtensionInstallFailed extends Data.TaggedError("ExtensionInstallFailed")<{
	readonly id: string
	readonly cause: unknown
}> {}
export class DevToolsFailed extends Data.TaggedError("DevToolsFailed")<{
	readonly method: string
	readonly message: string
}> {}

/** A frame of a page: the main one, or one in it. */
export interface Frame {
	readonly url: () => string
	readonly isDestroyed: () => boolean
	/**
	 * Runs `code` in the frame's page world and gives what it evaluated to. With `userGesture`, as if the
	 * person had clicked, which Picture in Picture and playing media ask for.
	 */
	// BOUNDARY: what the page's script evaluated to; callers decode it.
	readonly run: (code: string, userGesture?: boolean) => Effect.Effect<unknown, ScriptFailed>
	/** Waits for the frame's document to be ready. */
	readonly domReady: Effect.Effect<void>
}

/** Where a page asked to open a link: Chromium's dispositions, as Electron names them. */
export type OpenDisposition = "NewWindow" | "ForegroundTab" | "BackgroundTab" | "Other"

/** What the page's menu is for: where it was asked for, and what is there. */
export interface ContextMenuRequest {
	readonly x: number
	readonly y: number
	/** The link under the pointer, or "". */
	readonly linkUrl: string
	/** The image's or the media's address, or "". */
	readonly sourceUrl: string
	/** Whether an image with its contents loaded is under the pointer. */
	readonly image: boolean
	readonly editable: boolean
	/** The misspelled word under the pointer, or "". */
	readonly misspelledWord: string
	/** The engine's guesses for the misspelled word. */
	readonly suggestions: ReadonlyArray<string>
	/** The selected text, or "". */
	readonly selection: string
}

/** The modifier keys held as a mouse button went down, named as a Mac's are. */
export interface PressKeys {
	readonly shift: boolean
	readonly alt: boolean
	readonly meta: boolean
	readonly ctrl: boolean
}

export type PageEvent = Data.TaggedEnum<{
	StartedLoading: {}
	StoppedLoading: {}
	/** The page's document finished loading. */
	FinishedLoad: {}
	/** The main frame's document is parsed: the page is about to draw what it has. */
	DomReady: {}
	/** `explicit` is false for a title the engine made up from the address. */
	TitleChanged: { readonly title: string; readonly explicit: boolean }
	/**
	 * The main frame went to a new document at `url`. `traversal`: by moving along its history (Back or
	 * Forward, a swipe), where the host can say. `post`: the document answered a form's POST, which its
	 * address alone does not load again, where the host can say.
	 */
	Navigated: { readonly url: string; readonly traversal?: boolean; readonly post?: boolean }
	/** A frame moved within its document (a fragment, `pushState`, `replaceState`). */
	NavigatedInPage: { readonly url: string; readonly mainFrame: boolean; readonly replace?: boolean }
	StartedNavigation: { readonly mainFrame: boolean; readonly sameDocument: boolean }
	/** A frame committed a navigation; `frame` is gone already when it went at once. */
	FrameNavigated: { readonly url: string; readonly mainFrame: boolean; readonly frame: Frame | undefined }
	LoadFailed: {
		readonly code: number
		readonly description: string
		readonly mainFrame: boolean
		/** The load was stopped, or became a download: there is nothing to say. */
		readonly aborted: boolean
	}
	/** The page's renderer went; `crashed` is false for one that ended cleanly. */
	RendererGone: { readonly crashed: boolean }
	/** The page has stopped answering input: its renderer is busy or stuck. */
	Unresponsive: {}
	/** A page that stopped answering answers again. */
	Responsive: {}
	AudioChanged: { readonly audible: boolean }
	FaviconsChanged: { readonly favicons: ReadonlyArray<string> }
	/**
	 * `uncounted` is an engine that can only say whether the text is there: `matches` is then 1 or 0, and
	 * `active` means nothing.
	 */
	FoundInPage: {
		readonly requestId: number
		readonly matches: number
		readonly active: number
		readonly uncounted?: boolean
		/**
		 * Where the active match is in the page's viewport, from an engine that finds it but does not scroll to
		 * it (Chromium): the shell does. In the view's pixels: the page's CSS pixels times its zoom.
		 */
		readonly rect?: { readonly top: number; readonly bottom: number }
	}
	ContextMenu: { readonly request: ContextMenuRequest }
	/** A link the page opened as a real window (`OpenDisposition` "NewWindow") has its page. */
	OpenedWindow: { readonly popup: Page }
	/**
	 * A mouse button went down in the page. `keys` are the modifier keys held, where the host says: a
	 * person's press, which no script of the page can make (`Pressed`).
	 */
	MouseDown: { readonly keys?: PressKeys }
	/** The engine blocked a request of the page's to `url` (`ContentRules`). */
	RequestBlocked: { readonly url: string }
	Focused: {}
	EnteredFullScreen: {}
	LeftFullScreen: {}
	/** The page is gone; its stream ends after this. */
	Destroyed: {}
}>
export const PageEvent = Data.taggedEnum<PageEvent>()

/**
 * Whether the page may open the window it asks for. A page whose owner never said opens it, as a window a
 * site opened does for its own sign-in or payment step; the pages that must put no window on screen, an
 * offscreen page and a script's, say so when they are made.
 */
export const openWindowAnswer = (
	handlers: PageHandlers,
	url: string,
	disposition: OpenDisposition,
): "Allow" | "Deny" => handlers.openWindow?.(url, disposition) ?? "Allow"

/**
 * What the engine asks of a page's owner before it goes on, at once. Each one not given keeps the
 * engine's own answer: the page may open windows, keys go to the page, and a page that asks to stay,
 * stays.
 */
export interface PageHandlers {
	/** Main-frame navigation or redirect initiated by the page. A panel must stay in its extension. */
	readonly navigate?: (url: string) => "Allow" | "Deny"
	/** A link or `window.open` asking for a window or tab; without this a popup may open. */
	readonly openWindow?: (url: string, disposition: OpenDisposition) => "Allow" | "Deny"
	/** A key pressed in the page; `true` takes it from the page. */
	readonly keyDown?: (key: string) => boolean
	/**
	 * The page's `beforeunload` asks to stay ("Leave site?") as it closes (`close("Ask")`): `true` leaves
	 * anyway, `false` keeps the page. The person is asked, so it is an `Effect`.
	 */
	readonly beforeUnload?: () => Effect.Effect<boolean>
}

/**
 * How a page closes:
 * - `Now`: at once, running none of the page's handlers.
 * - `Unload`: at once for its owner, while the engine lets the page run its `beforeunload` (answered
 *   Leave, never asked) and `unload` before it goes, for a little while at most. What a site saves as it
 *   closes is saved: Discord puts back its sign-in.
 * - `Ask`: as a person closing it: its `beforeunload` may ask to stay (`PageHandlers.beforeUnload`), and
 *   the page is destroyed once it may go.
 */
export type PageClose = "Now" | "Unload" | "Ask"

export * from "./DevToolsProtocol.ts"

/**
 * The engine's DevTools protocol for a page, where it has one: the commands Bark sends it
 * (`DevToolsProtocol.ts`), which Chromium passes through and WebKit does with what it has.
 */
export interface DevTools {
	readonly isAttached: () => boolean
	readonly attach: Effect.Effect<void, DevToolsFailed>
	readonly detach: () => void
	/**
	 * Sends `method`, in a frame's or popup's session or, without one, the page's own; its answer is
	 * decoded by the engine, and one that is not what the method answers fails.
	 */
	readonly send: <M extends DevToolsMethod>(
		method: M,
		params: DevToolsParams<M>,
		sessionId?: string,
	) => Effect.Effect<DevToolsResult<M>, DevToolsFailed>
	/** The protocol's events, across attaches; ends when the page is destroyed. */
	readonly events: Stream.Stream<DevToolsEvent>
}

export type DevToolsEvent = Data.TaggedEnum<{
	Message: {
		readonly method: string
		// BOUNDARY: the event's parameters, which callers decode.
		readonly params: unknown
		/** The session of the target it is from; none for the page's own. */
		readonly sessionId: string | undefined
	}
	Detached: {}
}>
export const DevToolsEvent = Data.taggedEnum<DevToolsEvent>()

/** Suspending a page in place and resuming it (`Page.freezing`). */
export interface PageFreezing {
	readonly isFrozen: () => boolean
	readonly freeze: () => void
	readonly resume: () => void
}

/** A page: what a view shows, or a window an extension or a page opened. */
export interface Page {
	readonly id: PageId
	readonly events: Stream.Stream<PageEvent>
	/** Replaces the page's handlers; see `PageHandlers`. */
	readonly handle: (handlers: PageHandlers) => void

	readonly isDestroyed: () => boolean
	/** Its address, or "" before its first navigation commits. */
	readonly url: () => string
	readonly title: () => string
	readonly isLoading: () => boolean
	readonly isAudible: () => boolean
	/**
	 * Asks the page what it is in the middle of that sleeping it would lose (`PageUse`), through the page's
	 * activity script (`activity-page.ts`). It fails with `PageSilent` when the page does not answer in time,
	 * and with `ScriptFailed` when it cannot be asked (its renderer is gone, or its script failed).
	 */
	readonly inUse: Effect.Effect<ReadonlyArray<PageUse>, ScriptFailed | PageSilent>
	/**
	 * Answers the page's `Unresponsive`: `Wait` gives it longer (and it is reported again if it still hangs),
	 * `Kill` ends its renderer, which then goes as a crash does (`RendererGone`).
	 */
	readonly answerHang: (answer: "Wait" | "Kill") => void
	/** The OS process its page renders in, or none where the host cannot say, to weigh its memory (`Desktop.processMemory`). */
	readonly processId: () => number | undefined
	/**
	 * Suspending the page in place, on hosts that can and resume it synchronously before use, without taking
	 * over its debugger; none elsewhere. Ordinary background throttling leaves the page running.
	 */
	readonly freezing: Option.Option<PageFreezing>
	readonly isMuted: () => boolean
	readonly setMuted: (muted: boolean) => void
	/**
	 * On engines that can (`AutoDarkMode`), none elsewhere: draws the page dark wherever `rule` says, as
	 * Chrome's dark mode for web contents does, and as it draws itself elsewhere. The page asks `rule` of where
	 * it is now, before each load it is sent on, so a dark site's first frame is dark, and as each load
	 * commits. Given again when what `rule` says has changed.
	 */
	readonly setAutoDarkMode: Option.Option<(rule: (address: string) => boolean) => void>
	/** Its zoom, 1 at actual size. */
	readonly zoom: () => number
	readonly setZoom: (factor: number) => void

	/** Loads `url`; a load that fails says so as `LoadFailed`. */
	readonly load: (url: string) => void
	/** Loads `url` and waits until it has loaded, or failed to. */
	readonly loadAndWait: (url: string) => Effect.Effect<void>
	/**
	 * Says the page is about to be sent somewhere, once what it needs there is in: it is loading from now.
	 * Gives back what sends it, which does nothing when the page went somewhere else or was stopped meanwhile.
	 * One whose `load` sends it nowhere is done loading. Reload sends one that was stopped after all,
	 * and leaves one still coming be: without the cache or not, the page has nothing yet to load again.
	 */
	readonly expectLoad: () => (load: () => void) => void
	/** Loads the history's current entry, with Back and Forward as they were. */
	readonly restore: (history: PageHistory) => void
	readonly history: () => PageHistory
	/** Forgets Back and Forward: the page it shows stays, as the history's only entry. */
	readonly forgetHistory: () => void
	readonly canGoBack: () => boolean
	readonly canGoForward: () => boolean
	readonly goBack: () => void
	readonly goForward: () => void
	readonly reload: () => void
	readonly reloadIgnoringCache: () => void
	/** Ends the load under way, as `StoppedLoading` then says: what came of the page stays. */
	readonly stop: () => void
	/** Ends the page's renderer, stuck or not, and loads the page again in a new one. */
	readonly forceReload: () => void

	readonly focus: () => void
	/** Closes the page, `Now` unless told otherwise (`PageClose`). */
	readonly close: (how?: PageClose) => void
	/** Whether the engine slows it while it is out of sight. */
	readonly setBackgroundThrottling: (throttled: boolean) => void
	/** Sends a message to the page's preload: the UI's bridge, or the media preload. */
	readonly send: (channel: string, payload: unknown) => void

	/** Starts a search, or steps to the next or previous match; gives the request's id. */
	readonly find: (text: string, forward: boolean, findNext: boolean) => number
	readonly stopFinding: (selection: "Keep" | "Clear") => void
	readonly print: () => void
	readonly isDevToolsOpen: () => boolean
	readonly openDevTools: (detached?: boolean) => void
	readonly inspectElement: (x: number, y: number) => void
	readonly copyImageAt: (x: number, y: number) => void
	readonly replaceMisspelling: (word: string) => void
	readonly learnSpelling: (word: string) => void
	/** Drags the file out of the window, from this page, with `icon` (a PNG) under the pointer. */
	readonly startDrag: (file: string, icon: Uint8Array | undefined) => void

	/**
	 * Asks the page to draw its next frame even when nothing in it changed. An offscreen page draws only
	 * when something does, so a picture that waits for a frame could otherwise wait forever.
	 */
	readonly invalidate: () => void
	/** A PNG of the page as it shows now, or none when it shows nothing. */
	readonly capture: Effect.Effect<Option.Option<Uint8Array>, CaptureFailed>
	/**
	 * A JPEG of the page as it shows now, at most `maxWidth` pixels wide, or none when it shows nothing:
	 * what the tab is drawn with while it wakes again (`snapshots.ts`).
	 */
	readonly snapshot: (maxWidth: number) => Effect.Effect<Option.Option<Uint8Array>, CaptureFailed>
	/** The page's frames, the main one first. */
	readonly frames: () => ReadonlyArray<Frame>
	/**
	 * Runs code in the main frame. Passing true simulates a click. "await" waits for a
	 * promise without granting a user gesture, for example in an extension document.
	 */
	// BOUNDARY: what the script evaluated to; callers decode it.
	readonly run: (code: string, mode?: boolean | "await") => Effect.Effect<unknown, ScriptFailed>
	/** Runs `code` in an isolated world of the page's main frame, apart from the page's own scripts. */
	// BOUNDARY: what the script evaluated to; callers decode it.
	readonly runIsolated: (
		world: number,
		code: string,
		mode?: "await" | "nextDocument",
	) => Effect.Effect<unknown, ScriptFailed>
	/**
	 * Runs `code`, an expression, in every frame of the page the engine reaches, each in a world of Bark's
	 * own apart from the page's scripts, which can neither see it nor call it, and waits for the promise it
	 * may give. With `gesture`, as if the person had clicked (a play needs it; a pause should not give every
	 * frame a click's activation). Gives what each frame evaluated to, or `null` for a frame where it could
	 * not run: one answer a frame. WebKit reaches every frame, and runs every script as a click; Chromium
	 * reaches those in the page's own process.
	 */
	// BOUNDARY: what each frame's script evaluated to; callers decode it.
	readonly runInFrames: (
		code: string,
		gesture: boolean,
	) => Effect.Effect<ReadonlyArray<unknown>, ScriptFailed>
	/** The engine's DevTools protocol for the page, where it has one. */
	readonly devTools: Option.Option<DevTools>
}

/** A view in a window, showing its page. */
export interface View {
	readonly page: Page
	/** Pending hosts buffer commands until the native view exists. Closing cancels pending work. */
	readonly ready: Effect.Effect<void, ViewFailed>
	readonly setBounds: (bounds: Rectangle) => void
	readonly setVisible: (visible: boolean) => void
	readonly setBorderRadius: (radius: number) => void
	readonly setBackgroundColor: (color: string) => void
	/**
	 * The page's top `height` points as it shows now, across its width, as BGRA pixels at the screen's
	 * scale, or none when it shows nothing: what the top bar takes its colour from (`page-color.ts`).
	 */
	readonly captureTop: (height: number) => Effect.Effect<Option.Option<Uint8Array>, CaptureFailed>
}

export type WindowEvent = Data.TaggedEnum<{
	Maximized: {}
	Focused: {}
	Blurred: {}
	Minimized: {}
	Hidden: {}
	EnteredFullScreen: {}
	LeftFullScreen: {}
	/** The window is gone; its stream ends after this. */
	Closed: {}
	/** ⌃ was let go after a shortcut held it: the tab switcher (⌃⇥) goes where it is. */
	ControlReleased: {}
	/** The keys pressed while the window listened for them (`recordKeys`), as macOS writes them; `⎋` alone is Escape. */
	KeysRecorded: { readonly keys: string }
}>
export const WindowEvent = Data.taggedEnum<WindowEvent>()

/**
 * A shortcut of the window's, and who gets its keys first while a page has the keyboard (`ShortcutPriority`).
 * `Always` keys are the browser's before the page whatever the user chose: ⌘1 to ⌘9, ⌃1 to ⌃9.
 */
export interface WindowShortcut {
	readonly run: () => void
	readonly priority: ShortcutPriority | "Always"
	/**
	 * A Use Both press or macOS Undo went to the page first. If a Use Both key stays there, the browser may
	 * offer the window the next press (`offerShortcut`). Called as the press goes, before `run` can be.
	 */
	readonly toPage?: (window: HostWindow) => void
}

export interface WindowOptions {
	readonly role: "main" | "little" | "mod"
	/** Only bindings the browser can run, by their keys (`⇧⌘K`). Other keys stay with the page. */
	readonly shortcuts?: ReadonlyMap<string, WindowShortcut>
	readonly size: Size
	readonly minimumSize: Size
	readonly center?: boolean
	/** False for one whose green button zooms rather than going full screen. */
	readonly fullScreenable?: boolean
	/** Where the window's buttons sit over its translucent sidebar. */
	readonly buttons: { readonly x: number; readonly y: number }
	/**
	 * Whether the window opens able to show the desktop through its views' clear parts. Linux can only make
	 * a window see-through as it opens; macOS always can, and Windows 11 turns it on and off (`setTranslucent`).
	 */
	readonly translucent?: boolean
	/**
	 * Off macOS, whether the window's UI draws its own minimize, maximize and close (`windowButtons` in
	 * `BrowserState`) rather than the system's over its top right. On macOS the traffic lights stay.
	 */
	readonly drawsButtons?: boolean
}

/**
 * A window in front of a browser window, as the window server lists it: its frame in the same space as the
 * browser window's (points, from the top left of the main display), how opaque it is, its layer (0 for an
 * app's normal windows, 20 for the Dock, more for the menu bar and overlays), whose it is, and whether it is
 * one of Bark's own (a panel, a Little Arc, the floating player).
 */
export interface WindowInFront {
	readonly frame: Rectangle
	readonly alpha: number
	readonly layer: number
	readonly owner: string
	readonly own: boolean
}

/**
 * What the window server says of a browser window, for automatic Picture in Picture (`picture-in-picture.ts`):
 * whether it is on screen at all (not minimized, not on another desktop), whether the app is hidden (⌘H),
 * its frame, the windows in front of it, front last, and the displays' frames.
 */
export interface WindowSight {
	readonly onScreen: boolean
	readonly hidden: boolean
	readonly frame: Rectangle
	readonly inFront: ReadonlyArray<WindowInFront>
	readonly displays: ReadonlyArray<Rectangle>
}

/** A window of the browser's: a translucent frame the browser lays its views in. It starts hidden. */
/** The floating sidebar's box in the window, in points, and its corners' radius. */
export interface FloatingCover {
	readonly x: number
	readonly y: number
	readonly width: number
	readonly height: number
	readonly radius: number
	/** Pages over the sidebar that stay whole and take the pointer, as an extension's popup opened from it. */
	readonly whole: readonly Rectangle[]
}

export interface HostWindow {
	readonly events: Stream.Stream<WindowEvent>
	/**
	 * Asked as the window is closed by itself, not by the app quitting: `false` keeps it open, and the
	 * `beforeClose` listeners are not called.
	 */
	readonly guardClose: (guard: () => boolean) => void
	/** Called as the window starts to close, while its pages still answer. */
	readonly beforeClose: (listener: () => void) => void
	/**
	 * Gives the focus back to `app`, the app the link this window opened came from, as the host named it
	 * (`LinkInbox`), just before the window closes; Bark's other windows stay where they are. The host does it
	 * only while Bark is the active app with no other of its windows key, `app` still runs and the person went
	 * to no other app since. Only macOS's host names one.
	 */
	readonly giveFocusBack: (app: string) => void
	/** Called as the window's size changes, at once, so its views keep up with a live resize. */
	readonly onResize: (listener: () => void) => void
	/** Puts the view at `index` among the window's views, or on top of them. */
	readonly addView: (view: View, index?: number) => void
	readonly removeView: (view: View) => void
	/** The window's views, the bottom one first. */
	readonly views: () => ReadonlyArray<View>
	readonly contentSize: () => Size
	/** Where the window's content is on screen, in points. */
	readonly contentBounds: () => Rectangle
	/** Moves and sizes the window so its content is at `bounds` on screen. */
	readonly setContentBounds: (bounds: Rectangle) => void
	readonly isMinimized: () => boolean
	readonly isFullScreen: () => boolean
	readonly setFullScreen: (fullScreen: boolean) => void
	readonly setButtonsVisible: (visible: boolean) => void
	/**
	 * Where the floating sidebar covers the window (`floating-sidebar.ts`), or `null` while none does: the
	 * pages there show what the UI draws under them and let the pointer through to it, and a soft shadow
	 * edges it.
	 */
	readonly setFloatingSidebar: (cover: FloatingCover | null) => void
	/** Lets the desktop show through the window's clear parts, or not, where that can change while it is open. */
	readonly setTranslucent: (translucent: boolean) => void
	/** Whether the window shows the desktop through its clear parts now, after a restart, or never. */
	readonly translucency: () => WindowTranslucency
	readonly minimize: () => void
	/** Maximizes the window, or restores it when it is maximized. */
	readonly toggleMaximized: () => void
	/** The progress under the app's icon, from 0 to 1; `"Indeterminate"`, or `null` for none. */
	readonly setProgress: (progress: number | "Indeterminate" | null) => void
	readonly show: () => void
	readonly showInactive: () => void
	/** Takes the window off screen, as a quit does while its pages run their `unload`; `show` brings it back. */
	readonly hide: () => void
	/**
	 * Restores, shows and focuses the window, bringing Bark in front of the app that was, as a click on its
	 * Dock icon does: for a request from outside the window, like the Picture in Picture player's.
	 */
	readonly activate: () => void
	readonly focus: () => void
	readonly close: () => void
	readonly isDestroyed: () => boolean
	readonly isVisible: () => boolean
	/** The window's shortcuts from now on, after the user changed them. */
	readonly setShortcuts: (shortcuts: ReadonlyMap<string, WindowShortcut>) => void
	/**
	 * The next press of `keys` within `ms` is the browser's before the page sees it: the page kept the last one
	 * of a Use Both shortcut, and a toast says to press it again.
	 */
	readonly offerShortcut: (keys: string, ms: number) => void
	/** While on, every key with ⌘ or ⌃, and Escape, is `KeysRecorded` and does nothing else. */
	readonly recordKeys: (on: boolean) => void
	/**
	 * Asking the window server what it says of the window now, on a host that can (macOS), none elsewhere.
	 * The answer is none when it could not say in time.
	 */
	readonly sight: Option.Option<() => Effect.Effect<Option.Option<WindowSight>>>
}

/** A message a page's preload sent the browser: the UI's commands, a page's media report. */
export interface PageMessage {
	readonly page: Page
	readonly fromMainFrame: boolean
	/**
	 * Whether it came from the UI's own document in a UI view's top frame (`createUiView`): only that may
	 * speak for the UI, not a frame in it or a page it was somehow sent to.
	 */
	readonly fromUiDocument: boolean
	// BOUNDARY: what the page sent, decoded by whoever listens on the channel.
	readonly payload: unknown
}

/** A page asking for permissions, as the site controls name them. */
export interface PermissionRequest {
	readonly page: Page
	readonly requestingUrl: string
	readonly mainFrame: boolean
	readonly permissions: ReadonlyArray<SitePermission>
	/** The link to open, when the page asks to open one in another app (`Apps`). */
	readonly link: { readonly url: string; readonly app: string | undefined } | null
}

interface PermissionCheck {
	readonly page: Page | undefined
	readonly requestingOrigin: string
	readonly permissions: ReadonlyArray<SitePermission>
}

interface DeviceChoice {
	readonly id: string
	readonly label: string
}

/**
 * A page asking which device to connect to, or which passkey to sign in with; `asker` is who asks, as a
 * chooser names them.
 */
export interface DeviceRequest {
	readonly kind: "Bluetooth" | "Hid" | "Usb" | "Serial" | "Passkey"
	readonly asker: string
	readonly devices: ReadonlyArray<DeviceChoice>
}

/** A page asking to share the screen, with what there is to share. */
export interface DisplayRequest {
	readonly screens: ReadonlyArray<DeviceChoice>
	readonly windows: ReadonlyArray<DeviceChoice>
}

/** A request to sign in (HTTP authentication) to a site or a proxy. */
export interface SignInRequest {
	readonly page: Page
	readonly host: string
	readonly realm: string
	readonly proxy: boolean
}

type DownloadState = "Progressing" | "Paused" | "Interrupted" | "Completed" | "Cancelled"

export type DownloadEvent = Data.TaggedEnum<{
	Updated: {}
	/** It ended; its stream ends after this. */
	Done: { readonly state: "Completed" | "Cancelled" | "Interrupted" }
}>
export const DownloadEvent = Data.taggedEnum<DownloadEvent>()

/** A download starting in a session. Its file is where `saveTo` put it, which must be said at once. */
export interface Download {
	/** The page it came from; none for one the session started. */
	readonly page: Page | undefined
	readonly url: string
	/** The address it was asked for: `url`, unless a redirect took it there. */
	readonly originalUrl: string
	/** Whether Chrome's installer asked for it, for the Web Store's button, rather than a page or the person. */
	readonly installer: boolean
	readonly suggestedName: string
	readonly events: Stream.Stream<DownloadEvent>
	readonly saveTo: (path: string) => void
	readonly state: () => DownloadState
	readonly receivedBytes: () => number
	readonly totalBytes: () => number
	readonly pause: () => void
	readonly resume: () => void
	readonly cancel: () => void
}

/** What the engine asks of a session's owner. */
export interface SessionHandlers {
	readonly storageChanged?: () => void
	/** Answers a page's request; the person may be asked first. */
	readonly requestPermission: (request: PermissionRequest) => Effect.Effect<boolean>
	/** Answers at once whether a permission is granted, without asking. */
	readonly checkPermission: (check: PermissionCheck) => boolean
	/** The source to share, or none. */
	readonly chooseDisplay: (request: DisplayRequest) => Effect.Effect<Option.Option<string>>
	/** The device to connect, or none. */
	readonly chooseDevice: (request: DeviceRequest) => Effect.Effect<Option.Option<string>>
	/** Whether to pair with a Bluetooth device that shows `pin`, if it shows one. */
	readonly confirmPairing: (pin: string | undefined) => Effect.Effect<boolean>
	/** Signs in with what the person typed, or cancels with none. */
	readonly signIn: (request: SignInRequest) => Effect.Effect<Option.Option<Credentials>>
	/** A download started; its `saveTo` must be called before this returns. */
	readonly download: (download: Download) => void
	/** What the session's extensions ask of the browser. */
	readonly extensions: ExtensionHandlers
}

/** Installed by the content layer for one adapter session. */
export interface EngineSessionHandlers extends SessionHandlers {
	/**
	 * What is done before a page of the session goes to `url` in its main frame, a redirect's address too,
	 * on an engine whose pages wait for it (WebKit's, for a short while at most): Bark's cookies for the
	 * site, given to the engine (`cookie-sync.ts`). `Effect.void` where there is nothing to do.
	 */
	readonly beforeNavigation: (url: string) => Effect.Effect<void>
	/** The session's cookies changed in its engine, on an engine that says so (WebKit's); never called elsewhere. */
	readonly cookiesChanged: () => void
}

/** What extensions ask the browser for (`chrome.tabs`, `chrome.windows`). */
interface ExtensionHandlers {
	/** Opens a tab and gives its page, woken. */
	readonly createTab: (url: string, active: boolean, engine?: EngineName) => Page
	readonly selectTab: (page: Page) => void
	readonly removeTab: (page: Page) => void
	/** Opens the URLs; the browser has one window, so as tabs in it. */
	readonly createWindow: (urls: ReadonlyArray<string>, engine?: EngineName) => void
	/** Whether to install an extension, asked before the Web Store's button or Settings installs one. */
	readonly approveInstall: (request: ExtensionInstallRequest) => Effect.Effect<boolean>
	/** The Web Store's "Add to Chrome" button asked for the extension `id` in a page of the session. */
	readonly requestInstall: (id: string) => void
}

/** An extension about to be installed, which the person is shown first. */
export interface ExtensionInstallRequest {
	readonly id: string
	/** Its name, localized. */
	readonly name: string
	/** BOUNDARY: its `manifest.json` as the store or its file gave it, for `installWarnings` to decode. */
	readonly manifest: unknown
	/** For an update of one installed: what it could not do before, of `installWarnings`. */
	readonly added?: ReadonlyArray<string>
}

/** A package approved and installed by Bark. Its directory is read-only to secondary engines. */
export interface ExtensionPackage {
	readonly id: string
	readonly version: string
	readonly path: string
}

export type ExtensionSupport = "Available" | "Unavailable" | "Loading" | "Failed"

interface ExtensionInfo {
	readonly runtimes?: ReadonlyArray<{ readonly engine: EngineName; readonly status: ExtensionSupport }>
	readonly id: string
	readonly name: string
	readonly version: string
	/** The keys its manifest asks for its button, as `⇧⌘X`. */
	readonly shortcut?: string
}

/** The text on an extension's button, and its colour as CSS gives one. */
export interface ExtensionBadge {
	readonly text: string
	/** Its background, `#rrggbbaa`; empty when the extension set none, which the button draws its own. */
	readonly color: string
}

/** What an extension drew its button as over a tab, in place of what its manifest says. */
export interface ExtensionFace {
	/** The picture it set (`action.setIcon`), as a `data:` URL of a PNG. */
	readonly icon?: string
	/** What its button says it is (`action.setTitle`, or its manifest's). */
	readonly title?: string
}

/** A session's extensions, and how its tabs are told to them. */
export interface ExtensionAction {
	readonly id: string
	readonly anchor: Rect
	readonly alignment: "bottom right" | "bottom left"
	readonly menu: boolean
}
/** The part of an extension session that operates on one engine's pages. */
export interface ExtensionRuntime extends Pick<
	Extensions,
	| "popupDocument"
	| "activate"
	| "badge"
	| "changes"
	| "popups"
	| "sidePanels"
	| "sidePanelView"
	| "tabAdded"
	| "tabSelected"
	| "tabRemoved"
	| "menuItems"
> {
	readonly provider?: Extensions["provider"]
	/** On an engine that can say what an extension's button looks like now. */
	readonly buttonFace?: Extensions["buttonFace"]
	/** On an engine whose extensions' own pages open in a tab. */
	readonly optionsPage?: Extensions["optionsPage"]
	/** On an engine that hears what its extensions log. */
	readonly logs?: Extensions["logs"]
	/** The runtime accepts read-only packages borrowed from another profile. */
	readonly borrowed?: boolean
	readonly accepts?: (id: string) => boolean
	/** Existing packages disabled in a native profile must remain off during discovery. */
	readonly disabled?: Effect.Effect<ReadonlyArray<string>>
	readonly reconcile: (packages: ReadonlyArray<ExtensionPackage>, removed?: string) => Effect.Effect<void>
	readonly support: (id: string) => ExtensionSupport
	/** Whether it runs this very package, where it can run another version; else `support` says. */
	readonly runs?: (each: ExtensionPackage) => boolean
	/** Whether an update of the extension would take something from the person now: its popup or side panel is open. */
	readonly busy?: (id: string) => boolean
	readonly retire: () => void
}

export interface Extensions {
	/** The extension's own popup document, offscreen, with no tab grant, on an engine that can make one. */
	readonly popupDocument: Option.Option<(id: string) => Effect.Effect<Page, ScriptFailed, Scope.Scope>>
	/** The extension implementing a Bark provider on this engine, or none if unsupported. */
	readonly provider: (provider: ModProvider) =>
		| {
				readonly id: string
				readonly setupPage: string
				readonly helpUrl: string
		  }
		| undefined
	readonly activate: (ui: Page, action: ExtensionAction) => Effect.Effect<void, ScriptFailed>

	readonly list: () => ReadonlyArray<ExtensionInfo>
	/**
	 * What its button shows over the selected tab (`action.setBadgeText`); none when it shows nothing, or the
	 * engine cannot say. A change comes with `changes`.
	 */
	readonly badge: (id: string) => ExtensionBadge | undefined
	/**
	 * What it drew its button as over the selected tab; none when it looks as its manifest says, or the
	 * engine cannot say. A change comes with `changes`.
	 */
	readonly buttonFace: (id: string) => ExtensionFace | undefined
	/** The address of its options page, which a tab can open; none when it has none. */
	readonly optionsPage: (id: string) => string | undefined
	readonly has: (id: string) => boolean
	/** Its icon as a PNG of at least `size` pixels square, for a menu; none when it has none. */
	readonly icon: (id: string, size: number) => Uint8Array | undefined
	/**
	 * Installs it from the profile’s package source. With `ask`, it is
	 * downloaded and the person asked first (`ExtensionHandlers.approveInstall`); `false` when they cancel.
	 */
	readonly install: (
		id: string,
		options?: { readonly ask: boolean },
	) => Effect.Effect<boolean, ExtensionInstallFailed>
	readonly uninstall: (id: string) => void
	/** An extension was loaded or unloaded. */
	readonly changes: Stream.Stream<void>
	readonly tabAdded: (page: Page, window: HostWindow) => void
	readonly tabSelected: (page: Page) => void
	readonly tabRemoved: (page: Page) => void
	/** The extensions' items for the page's menu. */
	readonly menuItems: (page: Page, request: ContextMenuRequest) => ReadonlyArray<MenuItem>
	/** The popups the extensions' toolbar buttons open, the person's and agents' alike. */
	readonly popups: Stream.Stream<ExtensionPopup>
	/** What the extensions ask of their side panels, by their toolbar buttons and `chrome.sidePanel`. */
	readonly sidePanels: Stream.Stream<SidePanelRequest>
	/**
	 * Makes the page of a side panel, in no window and on its way to `url`, on an engine that has side
	 * panels. It is no tab, so the panel reads the tab beside it as the active one, as Chrome's does.
	 */
	readonly sidePanelView: Option.Option<(url: string) => View>
	/** What the extension logged since the session started, the newest kept, after entry `since`. */
	readonly logs: (id: string, since: number) => ReadonlyArray<ExtensionLog>
}

/**
 * A line an extension logged: from its service worker, from one of its own pages (a popup, its options),
 * or from a content script it put in a page.
 */
export interface ExtensionLog {
	/** Counts up across the session's extensions, so a reader can ask for what came after. */
	readonly seq: number
	/** Milliseconds since the epoch. */
	readonly time: number
	readonly level: "debug" | "info" | "warning" | "error"
	readonly context: "worker" | "page" | "content-script"
	/** The script that logged it. */
	readonly source: string
	readonly line: number
	readonly message: string
}

/**
 * What an extension asks of its side panel (`chrome.sidePanel`), a page of its own docked beside the tabs.
 * Its `url` is the panel page's, whole (`chrome-extension://…`).
 */
export type SidePanelRequest = Data.TaggedEnum<{
	/** Its toolbar button was clicked and it opens its panel on a click: opens the panel, or closes it. */
	Toggle: { readonly extension: string; readonly url: string }
	/** `sidePanel.open`: opens the panel, or shows `url` in it if it is open. */
	Open: { readonly extension: string; readonly url: string }
	/** `sidePanel.setOptions` gave the panel another page: shown if the panel is open. */
	Navigate: { readonly extension: string; readonly url: string }
	/** `sidePanel.close`, or `setOptions({ enabled: false })`. */
	Close: { readonly extension: string }
}>
export const SidePanelRequest = Data.taggedEnum<SidePanelRequest>()

/**
 * An extension's toolbar popup: a small window of its own over the browser's, or, with `shown`, a view the
 * browser puts over its window itself, hanging from the button that opened it.
 */
export interface ExtensionPopup {
	readonly extension: string
	readonly page: Page
	readonly shown?: {
		readonly view: View
		/** The button it hangs from, and which way it opens from it (`ExtensionAction`). */
		readonly anchor: Rect
		readonly alignment: ExtensionAction["alignment"]
		/** The size its page asks for, as Chrome sizes a popup to its content. */
		readonly size: Size
		/**
		 * The size its page asks for now: a popup that draws its content after it loads (most built with a
		 * framework do) asks for more later, and Chrome follows it. Nothing when the page cannot say.
		 */
		readonly measure?: () => Effect.Effect<Size | undefined>
		/** Closes it as it closes when it loses the focus: unless it is held (`hold`). */
		readonly dismiss: () => void
	}
	/** Keeps it open when it loses the focus, as it otherwise closes. */
	readonly hold: () => void
	readonly close: () => void
	readonly isOpen: () => boolean
}

/** A message a page logged to its console. */
interface ConsoleMessage {
	readonly level: "debug" | "info" | "warning" | "error"
	readonly message: string
}

/**
 * A page apart from every profile for an agent's script: it loads nothing from the network, is granted
 * nothing, and can call back the browser through its preload (`code-preload.ts`).
 */
export interface ScriptHost {
	readonly page: Page
}

export interface SessionOptions {
	readonly profile: ProfileId
	readonly storage: "Persistent" | "Memory"
	/** The profile's folder, where the session keeps files of Bark's own, such as its cookie store. */
	readonly profilePath: string
	/** Where Bark keeps this profile’s extensions. Defaults to Extensions in its profile folder. */
	readonly extensionsPath: string | undefined
	/** Extensions installed when it starts, from the store, if it has not got them. */
	readonly preinstall: ReadonlyArray<string>
	/**
	 * Another session's extensions folder it loads too, only reading it: its extensions are not updated, as
	 * that rewrites their folder under the session that owns them.
	 */
	readonly borrowedExtensionsPath: string | undefined
}

/** Services shared by a native session and Bark's profile. */
interface SessionServices {
	readonly profile: ProfileId
	/** Gets it ready: its extensions store, the extensions it starts with, and those it has loaded. */
	readonly ready: Effect.Effect<void>
	/** Clears the origin's cookies and storage, or everything without one. */
	readonly clearData: (origin?: string) => Effect.Effect<void, SessionFailed>
	/**
	 * Clears every site's cookies and storage, as Clear Browsing Data does, preserving the extensions', whose settings and sign-ins are not browsing data.
	 */
	readonly clearSiteData: Effect.Effect<void, SessionFailed>
	/** Empties the HTTP cache. */
	readonly clearCache: Effect.Effect<void, SessionFailed>
	/** Downloads `url` as a link to it would, with the session's cookies; `download` hears of it. */
	readonly download: (url: string) => void
	/**
	 * On an engine that shows its pages' menus itself, with nobody asked (no `PageEvent.ContextMenu`): what
	 * it adds to each of the session's pages' menus, in place of what was there. Each item shows where its
	 * `context` is under the pointer.
	 */
	readonly setPageMenu: Option.Option<(menu: PageMenu) => void>
	/**
	 * On an engine that shows its sites' notifications: the sites that may show them and those that may not,
	 * in place of what was said before. The engine needs them beside its questions, since a site shows a
	 * notification without asking again.
	 */
	readonly setNotificationSites?: (sites: NotificationSites) => void
}

/** Whose notifications a profile shows, and whose it does not, by origin; any other site has yet to ask. */
export interface NotificationSites {
	readonly allowed: ReadonlyArray<string>
	readonly blocked: ReadonlyArray<string>
}

/** A complete snapshot and a batch upsert. Expired values remove keys.
 * A failed or partial read must fail the effect so it cannot be interpreted as sign-out.
 */
export interface CookieJar {
	/** Changes since a session-local cursor. A null base replaces the replica.
	 * Expired cookies are deletions. A missed cursor requires a complete reset. */
	readonly changes?: (after: string | null) => Effect.Effect<
		{
			readonly base: string | null
			readonly cursor: string
			readonly cookies: ReadonlyArray<CookieDetails>
		},
		SessionFailed
	>
	readonly read: Effect.Effect<ReadonlyArray<CookieDetails>, SessionFailed>
	readonly write: (cookies: ReadonlyArray<CookieDetails>) => Effect.Effect<void, SessionFailed>
}

/** Only successful observations are included. A missing kind is unknown, false is confirmed empty. */
export interface StorageObservation {
	readonly origin: string
	/** null is the first-party default bucket. Other keys are opaque and local to the adapter. */
	readonly partition: string | null
	readonly present: Readonly<Partial<Record<StorageKind, boolean>>>
	readonly usage?: number
	readonly quota?: number
	readonly persisted?: boolean
}

export type StorageTransfer = (page: Page) => Effect.Effect<void>
export interface WebsiteStorage {
	readonly refresh: Effect.Effect<void>
	readonly inventory: (url?: string) => ReadonlyArray<StorageLocation>
	readonly budget: { readonly profileBytes: number; readonly originBytes: number }
	readonly usage: () => number
	/** Release idle mirrors that have reached every known replica. Native content is untouched. */
	readonly evict: (targetBytes: number) => Effect.Effect<number, SessionFailed>
}

/** The adapter side. Engines without a cookie jar do not participate in replication. */
export interface EngineSession extends SessionServices {
	readonly inspectStorage?: (page: Page, origin: string) => Effect.Effect<StorageObservation, SessionFailed>
	/** Additional buckets, including partitioned data, only when the adapter knows their identity. */
	readonly storageInventory?: Effect.Effect<ReadonlyArray<StorageObservation>, SessionFailed>
	/** Optional frame observations, scoped to the top-level page being inspected. */
	readonly inspectFrames?: (
		page: Page,
		top: string,
	) => Effect.Effect<ReadonlyArray<StorageObservation>, SessionFailed>
	readonly sessionStorage?: {
		readonly read: (
			page: Page,
			origin: string,
		) => Effect.Effect<ReadonlyArray<readonly [string, string]>, SessionFailed>
		readonly prepare: (
			page: Page,
			origin: string,
			entries: ReadonlyArray<readonly [string, string]>,
			local?: ReadonlyArray<readonly [key: string, expected: string | null, value: string | null]>,
		) => Effect.Effect<void, SessionFailed>
		/** Cancels a prepared pre-startup storage script before the page's next navigation commits. */
		readonly cancel?: (page: Page) => Effect.Effect<void, SessionFailed>
	}
	readonly cookieJar?: CookieJar
	/** Unpartitioned top-level local storage. Both operations must check the live document origin. */
	readonly localStorage?: {
		readonly read: (
			page: Page,
			origin: string,
		) => Effect.Effect<ReadonlyArray<readonly [string, string]>, SessionFailed>
		readonly apply: (
			page: Page,
			origin: string,
			edits: ReadonlyArray<readonly [key: string, expected: string | null, value: string | null]>,
		) => Effect.Effect<ReadonlySet<string>, SessionFailed>
	}
	/** The part of its extensions that runs on this engine's pages, for a profile whose packages are shared. */
	readonly extensionRuntime?: ExtensionRuntime
}

/** Bark's profile API. Reads, writes and authenticated fetches use the profile store. */
export interface Session extends SessionServices {
	readonly websiteStorage: WebsiteStorage
	readonly extensions: Extensions
	readonly setCookie: (cookie: CookieDetails) => Effect.Effect<void, SessionFailed>
	/**
	 * Sets every one of `cookies` in one request, replacing those of the same key. It fails if the engine
	 * refused any, having set the rest it could.
	 */
	readonly setCookies: (cookies: ReadonlyArray<CookieDetails>) => Effect.Effect<void, SessionFailed>
	/** Every cookie the session has, for every site. */
	readonly cookies: Effect.Effect<ReadonlyArray<CookieDetails>, SessionFailed>
	/**
	 * The cookies the session would send the URL's host on any path: its own, and its parent domains'. A
	 * cookie for the host only has no `domain`; one for a domain and its subdomains has it, with its dot.
	 */
	readonly cookiesFor: (url: string) => Effect.Effect<ReadonlyArray<CookieDetails>, SessionFailed>
	/** Fetches `url` as the session's pages would, with its cookies. */
	readonly fetch: (url: string) => Effect.Effect<Response, SessionFailed>
}

/** Where in a page an item of its menu shows: anywhere, or over a link, a selection or an image. */
export type PageMenuContext = "page" | "link" | "selection" | "image"

/** Items an engine adds to its own menu for a session's pages, under a submenu named `label`. */
export interface PageMenu {
	readonly label: string
	readonly items: ReadonlyArray<{
		readonly label: string
		readonly context: PageMenuContext
		readonly run: () => void
	}>
}

/** A certificate a page's site sent that the engine does not trust. */
interface UntrustedCertificate {
	readonly url: string
	readonly error: string
	readonly fingerprint: string
	readonly mainFrame: boolean
}

interface ClientCertificate {
	readonly subject: string
	readonly issuer: string
}

/** What the engine asks about certificates, for every session. */
export interface CertificateHandlers {
	/** Whether to go on to the site anyway, or none for the engine's own answer (refusing it). */
	readonly untrusted: (certificate: UntrustedCertificate) => Option.Option<Effect.Effect<boolean>>
	/** Which of the certificates to identify with, by index, or none. */
	readonly chooseClient: (
		url: string,
		certificates: ReadonlyArray<ClientCertificate>,
	) => Effect.Effect<Option.Option<number>>
}

/** One of the engine's processes that went without being asked to: its kind, and why it went. */
export interface ProcessGone {
	/** `Renderer`, `GPU`, `Utility`…, as the engine names them. */
	readonly process: string
	/** `crashed`, `oom`, `killed`, `launch-failed`…, as the engine names them. */
	readonly reason: string
}

/**
 * An exception that lets a request through by its address, on the pages of the sites it names: `pattern`
 * as filter lists write it (`||` a host and its subdomains, `|` an end, `*`, `^`), "" for every address.
 */
export interface ContentException {
	readonly pattern: string
	/** The sites, with their subdomains, whose pages it holds on; none for every site. */
	readonly domains: ReadonlyArray<string>
	readonly notDomains: ReadonlyArray<string>
}

/**
 * What Bark's ad and tracker blocking asks of an engine's pages, every session's (`docs/content-blocking.md`):
 * the domains whose requests are blocked, those let through whatever blocks them and the addresses
 * exceptions let through; each profile's paused sites (with their subdomains), whose pages the engine
 * neither blocks nor gives the scripts; and the two scripts every frame runs before the page's own, or ""
 * for none: the scriptlets, in the page's world, and hiding, in a world of the engine's own. Off, all are
 * empty.
 */
export interface ContentRules {
	/** For native network matchers. Keep the bundled hosts separate from subscriptions with ABP options. */
	readonly network?: {
		readonly bundled: ReadonlyArray<string>
		readonly filters: string
		readonly documents: ReadonlyArray<string>
	}
	readonly blocked: ReadonlyArray<string>
	readonly allowed: ReadonlyArray<string>
	readonly exceptions: ReadonlyArray<ContentException>
	/** Paused sites, by profile id. */
	readonly paused: Readonly<Record<string, ReadonlyArray<string>>>
	readonly pageScript: string
	readonly isolatedScript: string
	/**
	 * Rules given while others are being read (the downloaded lists' copies at launch), which follow soon:
	 * the engine keeps what it made for other rules, so the ones that follow need not be made again.
	 */
	readonly provisional?: boolean
}

interface PageServices<S, H> {
	readonly name: EngineName
	/** The engine's name and version, for the About panel. */
	readonly version: string
	/** Version fields supplied by the host for release diagnostics; empty when it supplies none. */
	readonly runtimeVersions: Readonly<Record<string, string>>
	/** The engine's processes that crashed or were killed, a page's renderer among them. */
	readonly processesGone: Stream.Stream<ProcessGone>
	readonly capabilities: EngineCapabilities
	/** The pages agent control makes for itself, or `undefined` on an engine that cannot make them. */
	readonly automation: Automation<S> | undefined
	/** A view for a web page of the session's. */
	readonly createPageView: (session: S) => View
	/** Starts a profile's session; `handlers` answer what it asks. */
	readonly createSession: (options: SessionOptions, handlers: H) => Effect.Effect<S, never, Scope.Scope>
	/** Answers certificate questions until the scope closes. */
	readonly handleCertificates: (handlers: CertificateHandlers) => Effect.Effect<void, never, Scope.Scope>
	/**
	 * Blocks what `rules` say in every page from now on: requests at once, and the script from each page's
	 * next document. Whether the engine counts what it blocks (`PageEvent.RequestBlocked`) is `countsBlocked`.
	 */
	readonly setContentRules: (rules: ContentRules) => void
}

/** Implement this layer to supply pages independently of the Rune transport. */
export class PageEngine extends Context.Service<
	PageEngine,
	PageServices<EngineSession, EngineSessionHandlers>
>()("bark/PageEngine") {}

export interface EngineDefinition extends PageServices<Session, SessionHandlers> {
	readonly routes?: EngineRoutes
}

export interface EngineCapabilities {
	readonly asksToLeave: boolean
	readonly downloadsWithoutPage: boolean
	readonly extensions: boolean
	readonly isolatedWorlds: boolean
	readonly pictureInPicture: boolean
	readonly widevine: "Unsupported" | "Pending" | "Ready"
	/** Whether its pages say each request it blocks (`PageEvent.RequestBlocked`). */
	readonly countsBlocked: boolean
	/** What else the UI offers of a page that this engine cannot do; the browser then leaves it out. */
	readonly unsupported: ReadonlyArray<HostFeature>
}

export interface Automation<S = Session> {
	/**
	 * A page of the session's, out of sight and drawn off screen at `size`, never slowed down, until the
	 * scope closes.
	 */
	readonly createOffscreenPage: (session: S, size: Size) => Effect.Effect<Page, ViewFailed, Scope.Scope>
	/**
	 * A page for an agent's script; `call` answers what it asks of the browser, and a call that rejects is
	 * rejected in the script. Closed with the scope.
	 */
	readonly createScriptHost: (
		// BOUNDARY: what the script passed, and what goes back to it; the control server decodes and encodes.
		call: (tag: string, payload: unknown) => Promise<unknown>,
		/** Called at once with each message the page logs, so none is lost as the script ends. */
		onConsole: (message: ConsoleMessage) => void,
	) => Effect.Effect<ScriptHost, ViewFailed, Scope.Scope>
}
export interface WindowHostDefinition {
	readonly createWindow: (options: WindowOptions) => HostWindow
	/** Whether any window of the app has the keyboard: a browser's, a popup's, detached DevTools. */
	readonly hasFocus: () => boolean
	/** The browser's window that has the keyboard, if one does. */
	readonly focusedWindow: () => HostWindow | undefined
	/** Called as a window of the browser's takes the keyboard, at once, in the order they take it. */
	readonly onFocused: (listener: (window: HostWindow) => void) => void
}
export class WindowHost extends Context.Service<WindowHost, WindowHostDefinition>()("bark/WindowHost") {}
export type UiRole = "main" | "overlay" | "little" | "littleMenu" | "littlePrompt" | "mod"
export interface UiHostDefinition {
	/**
	 * A view for the browser's own UI: transparent, with the UI's bridge, in the UI's own session. It stays
	 * on the UI's document: it cannot be navigated away, opens no windows, and a link dropped on it does
	 * not load there.
	 */
	readonly createUiView: (role: UiRole) => View
	/** Loads the UI's build in the UI's view, as the page `query` names, or the sidebar without one. */
	readonly loadUi: (view: View, query?: Readonly<Record<string, string>>) => void
	/** Serves `scheme:` URLs to the UI's views. */
	readonly serveUi: (scheme: string, handler: (request: Request) => Effect.Effect<Response>) => void
	/** What pages' preloads send on `channel`. */
	readonly messages: (channel: string) => Stream.Stream<PageMessage>
}
export class UiHost extends Context.Service<UiHost, UiHostDefinition>()("bark/UiHost") {}
export class Engine extends Context.Service<Engine, EngineDefinition>()("bark/Engine") {}

/** In-process routing supplied by the profile layer when more than one adapter is installed. */
export interface EngineRoutes {
	readonly extensionEngine: EngineName
	readonly names: readonly [EngineName, ...Array<EngineName>]
	readonly owner: (view: View) => EngineName
	readonly capabilities: (name: EngineName) => EngineCapabilities
	readonly createView: (session: Session, name: EngineName) => View
	readonly captureStorage: (
		session: Session,
		page: Page,
		url: string,
		target: EngineName,
	) => Effect.Effect<StorageTransfer | undefined> | undefined
	readonly prepareStorage?: (
		session: Session,
		page: Page,
		url: string,
		target: EngineName,
	) => Effect.Effect<void> | undefined
	readonly syncCookies: (session: Session, url: string, last: EngineName) => Effect.Effect<void>
}

/** Standalone trial windows have separate profiles and can only hand a URL to the other app. */
export const EngineHandoff = Context.Reference<
	{ readonly current: "WebKit" | "Chromium"; readonly open: (url: string) => void } | undefined
>("bark/EngineHandoff", { defaultValue: () => undefined })

/**
 * Handles each of the stream's events in order until it ends. A handler that throws costs that one event,
 * logged, as an exception in an engine's listener would: the events after it are still handled.
 */
export const forEachEvent = <A, E, R>(
	events: Stream.Stream<A, E, R>,
	handle: (event: A) => Effect.Effect<void>,
	what: string,
) =>
	Stream.runForEach(events, (event) =>
		handle(event).pipe(Effect.catchDefect((defect) => Effect.logError(`${what} failed`, defect))),
	)
