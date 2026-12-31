import { Context, Data, Effect, Queue, Schema, Stream, type Cause } from "effect"
import { Channel } from "@bark/protocol/channels"
import { Rect, type WindowTranslucency } from "@bark/protocol"
import type {
	ExtensionPackage,
	CookieDetails,
	DevTools,
	FloatingCover,
	PageMenuContext,
	UiRole,
	WindowOptions,
} from "@bark/engine"

/*
 * What the shell says down a native line, as schemas: the shell encodes every command and request through
 * them before it is written (`native.ts`), and the native sides decode the same fields, strictly
 * (`command.rs` in `bark-chromium`, `Pages.swift`). `commands.test.ts` writes one line of each, as the line
 * carries it, to `native/chromium/tests/commands.ndjson`, which `bark-chromium`'s tests decode: a field
 * renamed on one side and not the other fails there.
 */

const id = Schema.Int
/** A command that is no page's or window's: a session's, a download's, the engine's. */
const none = Schema.Literal(0)
/** A profile's store, or `null` for one kept in memory. */
const store = Schema.NullOr(Schema.String)

const cookieDetails: Schema.Codec<CookieDetails> = Schema.Struct({
	url: Schema.String,
	name: Schema.String,
	value: Schema.String,
	domain: Schema.optional(Schema.String),
	path: Schema.String,
	secure: Schema.Boolean,
	httpOnly: Schema.Boolean,
	expirationDate: Schema.optional(Schema.Finite),
	sameSite: Schema.Literals(["unspecified", "no_restriction", "lax", "strict"]),
	partitioned: Schema.optional(Schema.Boolean),
})
/** A rectangle on screen, in points. */
const rectangle = Schema.Struct({
	x: Schema.Finite,
	y: Schema.Finite,
	width: Schema.Finite,
	height: Schema.Finite,
})
const floatingCover: Schema.Codec<FloatingCover> = Schema.Struct({
	...rectangle.fields,
	radius: Schema.Finite,
	whole: Schema.Array(rectangle),
})
const extensionPackage: Schema.Codec<ExtensionPackage> = Schema.Struct({
	id: Schema.String,
	version: Schema.String,
	path: Schema.String,
})
const pageMenuContext: Schema.Codec<PageMenuContext> = Schema.Literals(["page", "link", "selection", "image"])
export const uiRole: Schema.Codec<UiRole> = Schema.Literals([
	"main",
	"overlay",
	"little",
	"littleMenu",
	"littlePrompt",
	"mod",
])
const windowRole: Schema.Codec<WindowOptions["role"]> = Schema.Literals(["main", "little", "mod"])

/** A field of an agent request, as JSON. */
export type AgentValue =
	| string
	| number
	| boolean
	| null
	| undefined
	| ReadonlyArray<AgentValue>
	| { readonly [field: string]: AgentValue }
const agentValue: Schema.Codec<AgentValue> = Schema.Union([
	Schema.String,
	Schema.Finite,
	Schema.Boolean,
	Schema.Null,
	Schema.Undefined,
	Schema.Array(Schema.suspend((): Schema.Codec<AgentValue> => agentValue)),
	Schema.Record(
		Schema.String,
		Schema.suspend((): Schema.Codec<AgentValue> => agentValue),
	),
])

/**
 * What the platform says of a view, whoever draws it: a page of the engine's (`PageTransport`), or the
 * browser's own UI (`ChromeTransport`), which takes what any view does. A view handle is allocated
 * synchronously. Its native peer acknowledges creation later (`Ready`).
 */
const viewCommands = [
	Schema.Struct({ op: Schema.Literal("bounds"), id, rect: Rect }),
	Schema.Struct({ op: Schema.Literals(["visible", "mute", "autoDark"]), id, value: Schema.Boolean }),
	/** Whether the engine may freeze the page while it is hidden (`Page.freezing`). It may not until told. */
	Schema.Struct({ op: Schema.Literal("mayFreeze"), id, value: Schema.Boolean }),
	Schema.Struct({ op: Schema.Literals(["radius", "zoom"]), id, value: Schema.Finite }),
	Schema.Struct({ op: Schema.Literal("background"), id, value: Schema.String }),
	Schema.Struct({ op: Schema.Literal("message"), id, channel: Schema.String, payload: Schema.Unknown }),
	/**
	 * `offset` is how far along Back and Forward the address is from where the page is. `state` is what a
	 * page's `history()` gave for the entry on a host that keeps closed pages (`PageTransport.keepsPages`):
	 * the page comes back as that one was left, with its scroll and its form.
	 */
	Schema.Struct({
		op: Schema.Literal("navigate"),
		id,
		url: Schema.String,
		offset: Schema.optional(Schema.Int),
		state: Schema.optional(Schema.String),
	}),
	/** `fromOrigin` loads the page again from its server, past what the cache holds of it. */
	Schema.Struct({ op: Schema.Literal("reload"), id, fromOrigin: Schema.optional(Schema.Boolean) }),
	Schema.Struct({ op: Schema.Literals(["stop", "focus", "print"]), id }),
	/** Inspect a specific element even when the inspector is already open. */
	Schema.Struct({
		op: Schema.Literal("devtools"),
		id,
		inspect: Schema.optional(Schema.Struct({ x: Schema.Finite, y: Schema.Finite })),
	}),
	/**
	 * The shell let the page go. With `unload`, on a host that can, the page first runs its `beforeunload`
	 * (answered Leave, never asked) and its `unload`, for a few seconds at most, before it goes; the shell
	 * is done with it at once either way (`PageClose`).
	 */
	Schema.Struct({ op: Schema.Literal("dispose"), id, unload: Schema.optional(Schema.Boolean) }),
	/**
	 * Closes the page as a person closing it does: its `beforeunload` may ask to stay (`Leave`). A page that
	 * may go says `Close`, as one that called `window.close()` does, and the shell then disposes of it.
	 */
	Schema.Struct({ op: Schema.Literal("tryClose"), id }),
	/**
	 * The answer to `Unresponsive`: wait for the page, which is reported again if it still hangs, or `kill`
	 * its renderer, which then goes as a crash does (`Crash`).
	 */
	Schema.Struct({ op: Schema.Literal("hang"), id, kill: Schema.Boolean }),
	/** The answer to `Leave`, which the page's owner gives: whether the page goes (`true`), or stays. */
	Schema.Struct({ op: Schema.Literal("leave"), id, serial: Schema.Int, value: Schema.Boolean }),
	/** The file leaves the view under the pointer, whose button is down, for the Finder or another app. */
	Schema.Struct({ op: Schema.Literal("dragFile"), id, value: Schema.String }),
	Schema.Struct({
		op: Schema.Literal("find"),
		id,
		text: Schema.String,
		backwards: Schema.Boolean,
		request: Schema.Int,
	}),
	/** Ends a search. The match it was on stays selected, as the page's selection, unless `clear`. */
	Schema.Struct({ op: Schema.Literal("stopFind"), id, clear: Schema.Boolean }),
	/** Agent control lets go of the page: its dialogs show again (`AgentRequest`'s `watch`). */
	Schema.Struct({
		op: Schema.Literal("agent"),
		id,
		action: Schema.Literal("watch"),
		value: Schema.Literal(false),
	}),
	/** Opens `url` in a window of its own, in the page's session: a link the page's owner let be a window. */
	Schema.Struct({ op: Schema.Literal("popup"), id, url: Schema.String }),
	/** One of the sidebar's media player's buttons, for a tab's page (`media-page.ts`). */
	Schema.Struct({
		op: Schema.Literal("mediaAction"),
		id,
		value: Schema.Literals(["play", "pause", "previoustrack", "nexttrack"]),
	}),
	/** The sidebar's media player seeking a tab's page to a time in seconds (`media-page.ts`). */
	Schema.Struct({ op: Schema.Literal("mediaSeek"), id, value: Schema.Finite }),
] as const
const ViewCommand = Schema.Union(viewCommands)
export type ViewCommand = typeof ViewCommand.Type

/**
 * What the shell answers a page that asked: `credentials` answers `SignIn` with the name and password to
 * sign in with, or neither to sign in as nobody; `trust` answers `Certificate` (whether to go on to the site
 * anyway), `clientCertificate` answers `ClientCertificate` with the place in its list of the one to send, or none
 * to send none, `external` answers `External` (whether to open it) and `permission` answers `Permission` (whether
 * the page may have what it asked for); `navigating` answers `Navigating`: the page may go on, with what had
 * to be done first done.
 */
const pageAnswers = [
	Schema.Struct({
		op: Schema.Literal("credentials"),
		id,
		serial: Schema.Int,
		username: Schema.optional(Schema.String),
		password: Schema.optional(Schema.String),
	}),
	Schema.Struct({
		op: Schema.Literals(["trust", "external", "permission"]),
		id,
		serial: Schema.Int,
		value: Schema.Boolean,
	}),
	Schema.Struct({
		op: Schema.Literal("clientCertificate"),
		id,
		serial: Schema.Int,
		index: Schema.optional(Schema.Int),
	}),
	Schema.Struct({ op: Schema.Literal("navigating"), id, serial: Schema.Int }),
] as const

/**
 * What the shell says of a download. A download is no page's or window's, so `id` is 0 and `download`
 * names it, with the number its `Download` event came with: `download` downloads `url` in the profile's
 * store, as a link to it would (`Download` follows); `downloadTo` is where it is written, a file that is not
 * there yet in a folder that is; a pause keeps what arrived for `downloadResume`, and one that cannot be
 * resumed ends, `Interrupted`.
 */
const downloadCommands = [
	Schema.Struct({
		op: Schema.Literal("download"),
		id: none,
		profile: Schema.String,
		store,
		url: Schema.String,
	}),
	Schema.Struct({ op: Schema.Literal("downloadTo"), id: none, download: Schema.Int, path: Schema.String }),
	Schema.Struct({
		op: Schema.Literals(["downloadPause", "downloadResume", "downloadCancel"]),
		id: none,
		download: Schema.Int,
	}),
] as const

/**
 * What the platform says to the engine of its pages, their sessions and their downloads. `create` may carry
 * a script the page runs before each document's own (`script`, an extension popup's, `popup-script.ts`),
 * and whether it is an extension's popup, which is no tab (`popup`); an engine's adapter adds what it runs
 * in every page (`NativeEngine.connect`).
 */
const pageCommands = [
	Schema.Struct({
		op: Schema.Literal("create"),
		id,
		profile: Schema.String,
		store,
		extensionTab: Schema.optional(Schema.Boolean),
		extensionPopup: Schema.optional(Schema.Struct({ extension: Schema.String, page: Schema.Int })),
		script: Schema.optional(Schema.String),
		popup: Schema.optional(Schema.Boolean),
	}),
	...viewCommands,
	Schema.Struct({
		op: Schema.Literal("extensionTab"),
		id: none,
		profile: Schema.String,
		store,
		action: Schema.Literals(["attach", "select", "detach"]),
		page: Schema.Int,
		window: Schema.Int,
	}),
	Schema.Struct({ op: Schema.Literal("retire"), id, profile: Schema.String }),
	/**
	 * The sites of the profile that may show notifications, and those that may not, by origin: all of them,
	 * in place of those said before (`Session.setNotificationSites`). Only to a host with `WebNotifications`.
	 */
	Schema.Struct({
		op: Schema.Literal("notificationSites"),
		id: none,
		profile: Schema.String,
		allowed: Schema.Array(Schema.String),
		blocked: Schema.Array(Schema.String),
	}),
	/**
	 * What the profile's pages' own menus add, under a submenu named `label`, each where its `context` is
	 * under the pointer, as `Session.setPageMenu` says. The one chosen comes back as `MenuItem`.
	 */
	Schema.Struct({
		op: Schema.Literal("pageMenu"),
		id: none,
		profile: Schema.String,
		label: Schema.String,
		items: Schema.Array(
			Schema.Struct({ key: Schema.Int, label: Schema.String, context: pageMenuContext }),
		),
	}),
	...pageAnswers,
	...downloadCommands,
	/**
	 * Bark's ad and tracker blocking for every page of the engine, from now on (`EngineHooks.contentRules`
	 * gives the fields). Sent again with everything whenever anything of it changes.
	 */
	Schema.StructWithRest(Schema.Struct({ op: Schema.Literal("blocking"), id: none }), [
		Schema.Record(Schema.String, Schema.Unknown),
	]),
	/** The paused sites alone, by profile, when nothing else of the blocking changed. */
	Schema.Struct({
		op: Schema.Literal("blockingPaused"),
		id: none,
		paused: Schema.Record(Schema.String, Schema.Array(Schema.String)),
	}),
] as const
/** What the platform says to the engine of its pages, their sessions and their downloads. */
export const PageCommand = Schema.Union(pageCommands)
type PageCommand = typeof PageCommand.Type

/**
 * What the platform says to the host that draws the browser itself: its windows, the UI's own views, what
 * the UI's scheme serves, the clipboard and the Dock.
 */
const chromeCommands = [
	Schema.Struct({ op: Schema.Literal("createUi"), id, role: uiRole }),
	...viewCommands,
	Schema.Struct({
		op: Schema.Literal("window"),
		role: windowRole,
		shortcuts: Schema.Array(Schema.String),
		/** The keys of `shortcuts` that are the page's first (Prefer Websites) and those it gets once (Use Both). */
		pageFirst: Schema.Array(Schema.String),
		useBoth: Schema.Array(Schema.String),
		id,
		width: Schema.Finite,
		height: Schema.Finite,
		minWidth: Schema.Finite,
		minHeight: Schema.Finite,
		fullScreenable: Schema.optional(Schema.Boolean),
		/** The desktop shows, blurred, through the window's clear backdrop (Settings ▸ Window opacity). */
		translucent: Schema.optional(Schema.Boolean),
	}),
	/** The views of window `id`, back to front. */
	Schema.Struct({ op: Schema.Literal("stack"), id, pages: Schema.Array(Schema.Int) }),
	/** Window `id`'s shortcuts from now on, as `window` gives them. */
	Schema.Struct({
		op: Schema.Literal("shortcuts"),
		id,
		shortcuts: Schema.Array(Schema.String),
		pageFirst: Schema.Array(Schema.String),
		useBoth: Schema.Array(Schema.String),
	}),
	/** The next press of `key` within `ms` is Bark's before the page sees it (Use Both). */
	Schema.Struct({ op: Schema.Literal("offerShortcut"), id, key: Schema.String, ms: Schema.Finite }),
	/** While on, keys with ⌘ or ⌃, and Escape, come back as `Keys` and do nothing else. */
	Schema.Struct({ op: Schema.Literal("recordKeys"), id, value: Schema.Boolean }),
	Schema.Struct({ op: Schema.Literal("frame"), id, rect: Rect }),
	Schema.Struct({ op: Schema.Literal("floatingSidebar"), id, cover: Schema.NullOr(floatingCover) }),
	Schema.Struct({
		op: Schema.Literals(["buttons", "fullscreen", "translucent"]),
		id,
		value: Schema.Boolean,
	}),
	Schema.Struct({
		op: Schema.Literals(["show", "showInactive", "hide", "close", "minimize", "maximize", "focusWindow"]),
		id,
	}),
	/** The window is about to close: `app`, which the link it opened came from, gets the focus back (macOS). */
	Schema.Struct({ op: Schema.Literal("giveFocusBack"), id, app: Schema.String }),
	Schema.Struct({ op: Schema.Literal("clipboard"), id, value: Schema.String }),
	Schema.Struct({ op: Schema.Literal("ui"), id, query: Schema.Record(Schema.String, Schema.String) }),
	Schema.Struct({ op: Schema.Literal("resource"), id, mime: Schema.String, data: Schema.String }),
	/** The bar under the app's icon: none, one that only says something is arriving (`null`), or a share. */
	Schema.Struct({
		op: Schema.Literal("dockProgress"),
		id,
		shown: Schema.Boolean,
		value: Schema.NullOr(Schema.Finite),
	}),
	/** Asks the window server what of window `id` is in sight, answered by `Sight`. */
	Schema.Struct({ op: Schema.Literal("sight"), id }),
] as const
export const ChromeCommand = Schema.Union(chromeCommands)
export type ChromeCommand = typeof ChromeCommand.Type

/** Everything said down a host's line, on a host that carries pages and chrome on one. */
export const Command = Schema.Union([...pageCommands, ...chromeCommands])
export type Command = typeof Command.Type

/**
 * Each runtime reconciles with the profile catalog. Chromium (`extensions.rs` in
 * `bark-chromium`) reports its loaded packages, loading the unpacked extension in a folder (answered with the list),
 * removing one, turning one on or off, and, in Bark's build of CEF, running a toolbar button's click
 * over a page (`run`) and what the button shows there (`state`).
 */
const extensionsActions = {
	reconcile: {
		action: Schema.Literal("reconcile"),
		packages: Schema.Array(extensionPackage),
		removed: Schema.optional(Schema.String),
	},
	list: { action: Schema.Literal("list") },
	load: { action: Schema.Literal("load"), path: Schema.String },
	remove: { action: Schema.Literal("remove"), extension: Schema.String },
	enable: { action: Schema.Literal("enable"), extension: Schema.String, enabled: Schema.Boolean },
	/** A click on `extension`'s toolbar button over page `page` (`run`), or what it shows there (`state`). */
	button: { action: Schema.Literals(["run", "state"]), extension: Schema.String, page: Schema.Int },
} as const
const ExtensionsRequest = Schema.Union([
	Schema.Struct(extensionsActions.reconcile),
	Schema.Struct(extensionsActions.list),
	Schema.Struct(extensionsActions.load),
	Schema.Struct(extensionsActions.remove),
	Schema.Struct(extensionsActions.enable),
	Schema.Struct(extensionsActions.button),
])
export type ExtensionsRequest = typeof ExtensionsRequest.Type

/**
 * What agent control asks of a page's host (`Agent.swift`): an `action` and its fields, one per row of
 * the table in `docs/rune-extensions-and-agents.md`. `DevToolsFailed` names what a host cannot do.
 */
export interface AgentFields {
	readonly action: string
	readonly [field: string]: AgentValue
}

/**
 * What the shell asks of a host and waits for (`PageTransport.request`). `script`'s `gesture` runs `code`,
 * an expression, as if the person had clicked, and waits for the promise it may give, and `awaitPromise`
 * waits for the result without a gesture; `frames` runs `code` in every frame the host reaches, in a world
 * of its own apart from the page's, waiting for its promise, as a click only with `gesture`, and answers a
 * list: each frame's result, or `null` where it could not run. `captureTop` is the page's top `height`
 * points across its width, as BGRA pixels at the screen's scale, in base64.
 */
/** What an extensions request carries beside its action. */
const extensions = { op: Schema.Literal("extensions"), id: none, profile: Schema.String, store } as const
export const Request = Schema.Union([
	Schema.Struct({
		op: Schema.Literal("script"),
		id,
		code: Schema.String,
		world: Schema.optional(Schema.Int),
		gesture: Schema.optional(Schema.Boolean),
		awaitPromise: Schema.optional(Schema.Boolean),
		nextDocument: Schema.optional(Schema.Boolean),
		frames: Schema.optional(Schema.Boolean),
	}),
	Schema.Struct({
		op: Schema.Literal("clear"),
		id,
		profile: Schema.String,
		store,
		origin: Schema.optional(Schema.String),
		cache: Schema.Boolean,
	}),
	Schema.Struct({
		op: Schema.Literal("cookies"),
		id,
		profile: Schema.String,
		store,
		after: Schema.optionalKey(Schema.NullOr(Schema.String)),
	}),
	Schema.Struct({
		op: Schema.Literal("setCookies"),
		id,
		profile: Schema.String,
		store,
		cookies: Schema.Array(cookieDetails),
	}),
	Schema.Struct({ op: Schema.Literal("capture"), id, maxWidth: Schema.optional(Schema.Finite) }),
	Schema.Struct({ op: Schema.Literal("captureTop"), id, height: Schema.Finite }),
	Schema.Struct({ ...extensions, ...extensionsActions.reconcile }),
	Schema.Struct({ ...extensions, ...extensionsActions.list }),
	Schema.Struct({ ...extensions, ...extensionsActions.load }),
	Schema.Struct({ ...extensions, ...extensionsActions.remove }),
	Schema.Struct({ ...extensions, ...extensionsActions.enable }),
	Schema.Struct({ ...extensions, ...extensionsActions.button }),
	Schema.StructWithRest(Schema.Struct({ op: Schema.Literal("agent"), id, action: Schema.String }), [
		Schema.Record(Schema.String, agentValue),
	]),
])
export type Request = typeof Request.Type

/** Every `op` that expects a `Result` reply under its `serial`, exhaustively checked against `Request`. */
const REQUEST_OP_MAP = {
	script: true,
	clear: true,
	cookies: true,
	setCookies: true,
	capture: true,
	captureTop: true,
	extensions: true,
	agent: true,
} as const satisfies Record<Request["op"], true>
export const REQUEST_OPS: ReadonlySet<string> = new Set(Object.keys(REQUEST_OP_MAP))

/**
 * How the page got to an address among its own Back and Forward, from a host whose engine moves along them
 * unasked (a swipe, the page's `history.back()`, a `pushState`): a new entry after the one it was on, one
 * in that entry's place, or `by` so many entries along those there were. A host that cannot say sends
 * neither, and its `Commit` is a new entry and its `InPage` the same entry rewritten.
 */
const step = {
	entry: Schema.optional(Schema.Literals(["Push", "Replace", "Move"])),
	by: Schema.optional(Schema.Int),
}
export const Event = Schema.TaggedUnion({
	Ready: { id },
	/**
	 * `code` is Chromium's net error for the failure, where the host knows one, and `-3` for a load that
	 * was only stopped. `domain` is the host's own name for where its code is from, before it is translated.
	 */
	Failed: {
		id,
		message: Schema.String,
		code: Schema.optional(Schema.Int),
		domain: Schema.optional(Schema.String),
	},
	Start: { id },
	/**
	 * `pid` is the process the page now renders in, where the host can say (`Page.processId`). `post`: the
	 * document answered a POST, which only Chromium's host says.
	 */
	Commit: {
		id,
		url: Schema.String,
		pid: Schema.optional(Schema.Int),
		post: Schema.optional(Schema.Boolean),
		...step,
	},
	/** The page moved within its document: a fragment, `pushState`, `replaceState`, or Back to one of those. */
	InPage: { id, url: Schema.String, ...step },
	Title: { id, title: Schema.String },
	/** The loaded page's icon, as a `data:` address the sidebar can draw, or "" for a page that has none. */
	Favicon: { id, icon: Schema.String },
	Finish: { id },
	/**
	 * The page's renderer went. `reason` is why, as `ProcessGone` names it (`crashed`, `oom`, `killed`),
	 * where the host can say.
	 */
	Crash: { id, reason: Schema.optional(Schema.Literals(["crashed", "oom", "killed"])) },
	/**
	 * The page's renderer has stopped answering input (Chromium's hang monitor), and waits for `hang`. It is
	 * said again after a `hang` that waited, while the page still hangs.
	 */
	Unresponsive: { id },
	/** A page that stopped answering answers again. */
	Responsive: { id },
	/**
	 * The page's `beforeunload` asks to stay as it closes (`tryClose`): "Leave site?". The close waits for
	 * `leave` with this `serial`.
	 */
	Leave: { id, serial: Schema.Int },
	Focus: { id },
	/**
	 * A mouse button went down on page `id`, as the host's own input says (an AppKit event, a Win32 or X11
	 * press), with the modifier keys held as the page's `MouseEvent` names them (⌥ is `alt`; `meta` is ⌘,
	 * the Windows key or Super; `ctrl` is Control): a person's, which no script of the page can make. It
	 * answers the page's link clicks (`link-page.ts`).
	 */
	Pressed: {
		id,
		shift: Schema.Boolean,
		alt: Schema.Boolean,
		meta: Schema.Boolean,
		ctrl: Schema.Boolean,
	},
	/**
	 * The page asks for `url` in a tab or a window, and stays where it is. `disposition` is where, by how
	 * the link was pressed (⌘, ⇧, the middle button); without one it is a tab in front.
	 */
	Open: {
		id,
		url: Schema.String,
		disposition: Schema.optional(Schema.Literals(["ForegroundTab", "BackgroundTab", "NewWindow"])),
	},
	Close: { id },
	Size: {
		id,
		x: Schema.optional(Schema.Finite),
		y: Schema.optional(Schema.Finite),
		width: Schema.Finite,
		height: Schema.Finite,
	},
	Key: { id, active: Schema.Boolean },
	FullScreen: { id, value: Schema.Boolean },
	Inspector: { id, value: Schema.Boolean },
	Maximized: { id },
	Message: { id, channel: Schema.String, payload: Schema.Unknown },
	Result: { id, value: Schema.Unknown, error: Schema.optionalKey(Schema.String) },
	Resource: { id, url: Schema.String },
	/**
	 * A search's answer. `matches` is how often the text is on the page and `active` which of them the
	 * search stopped on, counting from 1; a host that could not count gives neither.
	 */
	Found: {
		id,
		request: Schema.Int,
		found: Schema.Boolean,
		matches: Schema.optional(Schema.Int),
		active: Schema.optional(Schema.Int),
		/** Where the active match is in the page's viewport, in pixels, where the host leaves the page for the shell to scroll. */
		rect: Schema.optional(Schema.NullOr(Schema.Struct({ top: Schema.Int, bottom: Schema.Int }))),
	},
	Shortcut: { id, key: Schema.String },
	/** The page was offered a Use Both shortcut or macOS Undo. */
	ShortcutToPage: { id, key: Schema.String },
	/** ⌃ was let go after a shortcut that held it. */
	ControlReleased: { id },
	/** The keys pressed while the window listens for them (`recordKeys`). */
	Keys: { id, key: Schema.String },
	/** An item of a page's menu that the shell added (`pageMenu`) was chosen in page `id`. */
	MenuItem: { id, key: Schema.Int },
	KeyDown: { id, key: Schema.String },
	/** The page started to be heard, or stopped. */
	Audio: { id, audible: Schema.Boolean },
	/**
	 * A server or a proxy asks the page to sign in (HTTP authentication). The request waits for
	 * `credentials` with this `serial`. `host` has its port when that is not the scheme's own.
	 */
	SignIn: { id, serial: Schema.Int, host: Schema.String, realm: Schema.String, proxy: Schema.Boolean },
	/**
	 * A site's certificate is not trusted. The connection waits for `trust` with this `serial`. `error` is
	 * Chromium's name for what is wrong with it, which a WebKit page's `code` is translated to (`certificateError`);
	 * `mainFrame` is whether it is the page's own site rather than something the page loads.
	 */
	Certificate: {
		id,
		serial: Schema.Int,
		url: Schema.String,
		error: Schema.String,
		code: Schema.optional(Schema.Int),
		fingerprint: Schema.String,
		mainFrame: Schema.Boolean,
	},
	/**
	 * A server asks for a certificate that says who the person is, and the system has some it would take. The
	 * connection waits for `clientCertificate` with this `serial`. `url` is the server's, with its port when
	 * that is not 443.
	 */
	ClientCertificate: {
		id,
		serial: Schema.Int,
		url: Schema.String,
		certificates: Schema.Array(Schema.Struct({ subject: Schema.String, issuer: Schema.String })),
	},
	/**
	 * The page went to a link another app opens (`mailto:`, `tel:`, an app's own scheme), and stays where
	 * it is. Nothing opens until `external` allows it, with this `serial`. `app` is the app the system
	 * would open it in, and `source` the address of the frame that asked.
	 */
	External: {
		id,
		serial: Schema.Int,
		url: Schema.String,
		app: Schema.optional(Schema.String),
		source: Schema.String,
		mainFrame: Schema.Boolean,
	},
	/**
	 * The page asks for the camera, the microphone, the location or the local network, which nothing gives it until
	 * `permission` answers with this `serial`. `source` is the origin of the frame that asked.
	 */
	Permission: {
		id,
		serial: Schema.Int,
		permissions: Schema.Array(
			Schema.Literals(["Camera", "Microphone", "Location", "Notifications", "LocalNetwork"]),
		),
		source: Schema.String,
		mainFrame: Schema.Boolean,
	},
	/**
	 * The page's main frame is about to go to `url`, a redirect's address too, and waits for `navigating`
	 * with this `serial`, a short while at most, so the site's cookies from Bark's store are there first.
	 */
	Navigating: { id, serial: Schema.Int, url: Schema.String },
	/** The cookies of `profile`'s store changed in the engine (WebKit's cookie store observer). `id` is 0. */
	CookiesChanged: { id, profile: Schema.String },
	/** The window went to the Dock, or came back from it. */
	Minimized: { id, value: Schema.Boolean },
	/** The app stopped being the active one: another app was, or it was hidden. `id` is 0. */
	Resigned: { id },
	/**
	 * What the window server says of window `id`, answering `sight` (`WindowSight`): whether it is on screen
	 * and the app hidden, its frame, the windows in front of it, front last, and the displays' frames, all
	 * in points from the main display's top left.
	 */
	Sight: {
		id,
		onScreen: Schema.Boolean,
		hidden: Schema.Boolean,
		frame: rectangle,
		inFront: Schema.Array(
			Schema.Struct({
				frame: rectangle,
				alpha: Schema.Finite,
				layer: Schema.Int,
				owner: Schema.String,
				own: Schema.Boolean,
			}),
		),
		displays: Schema.Array(rectangle),
	},
	/**
	 * A download started, and waits to hear where it goes (`downloadTo`) or that it is not wanted
	 * (`downloadCancel`); nothing of it arrives before. Its `id` is its own, apart from the pages' and
	 * windows'. `profile` is whose store it is in, and `page` the page it came from: none for one the shell
	 * started. `total` is its size in bytes, where the server said. `original` is the address it was asked
	 * for, when a redirect brought it from there to `url`. `installer` says Chrome's installer asked for it,
	 * for the Web Store's button in `page`, which no other site's page can pass for.
	 */
	Download: {
		id,
		profile: Schema.String,
		page: Schema.optional(Schema.Int),
		url: Schema.String,
		original: Schema.optional(Schema.String),
		installer: Schema.optional(Schema.Boolean),
		name: Schema.String,
		total: Schema.optional(Schema.Finite),
	},
	DownloadProgress: { id, received: Schema.Finite, total: Schema.Finite },
	/** It ended, and nothing more is heard of it. `message` is the host's words for why it was cut off. */
	DownloadDone: {
		id,
		state: Schema.Literals(["Completed", "Cancelled", "Interrupted"]),
		message: Schema.optional(Schema.String),
	},
	/**
	 * A page an agent drives (`watch`) asks with `alert`, `confirm` or `prompt`, and waits for the agent's
	 * answer instead of showing it. `prompt` is the text a prompt starts with.
	 */
	Dialog: {
		id,
		kind: Schema.Literals(["alert", "confirm", "prompt"]),
		message: Schema.String,
		prompt: Schema.optional(Schema.String),
	},
	DialogClosed: { id },
	/**
	 * A DevTools protocol event of a page an agent drives (`watch`), on a host whose pages speak the
	 * protocol themselves (Chromium's): `sessionId` is the session of the frame or popup it is from, and
	 * none for the page's own. Its parameters are the protocol's, which whoever reads them decodes.
	 */
	Protocol: {
		id,
		method: Schema.String,
		params: Schema.Unknown,
		sessionId: Schema.optional(Schema.String),
	},
	/** An agent's script (`run_code`) makes a request, `payload` as JSON, answered with `serial`. */
	Call: { id, serial: Schema.Int, tag: Schema.String, payload: Schema.String },
	/** The engine blocked a request of page `id`'s to `url` (`blocking`). */
	Blocked: { id, url: Schema.String },
	/** An agent's script logged something. */
	Console: {
		id,
		level: Schema.Literals(["debug", "info", "warning", "error"]),
		message: Schema.String,
	},
})
export type Event = typeof Event.Type

/**
 * Engine-scoped events that are not keyed by a live page id (or arrive on an engine's line regardless):
 * downloads, site questions, cookie changes, and page menu clicks. Kept beside `Event` so `memoryNative`
 * cannot drift from the wire schema.
 */
export const ENGINE_EVENTS: ReadonlySet<Event["_tag"]> = new Set<Event["_tag"]>([
	"CookiesChanged",
	"Download",
	"DownloadProgress",
	"DownloadDone",
	"SignIn",
	"Certificate",
	"ClientCertificate",
	"External",
	"Permission",
	"MenuItem",
])

export class RequestFailed extends Data.TaggedError("RequestFailed")<{ readonly cause: unknown }> {}

/**
 * Page scripts can report media, a frame's too, request a return to their tab, say their Widevine failed
 * and ask for a link dropped at their edge in Split View (`splitLink`); and Bark's isolated world says which
 * link is under the pointer (`link`). Other messages belong to the UI.
 */
export const PAGE_CHANNELS: ReadonlySet<string> = new Set([
	Channel.media,
	Channel.frameMedia,
	Channel.backToTab,
	Channel.widevine,
	Channel.link,
	Channel.splitLink,
])
export const PAGE_FEATURES = [
	"DevTools",
	"ViewSource",
	"SitePermissions",
	"PictureInPicture",
	"WebNotifications",
	"AutoDarkMode",
] as const

/**
 * The engine's side of a host: its pages, their sessions, downloads and what agent control asks of them.
 * Another engine (Chromium, say) is another of these (`docs/engines.md`).
 */
export interface PageTransportDefinition {
	readonly name: string
	readonly isolatedWorlds: boolean
	/**
	 * Whether the host keeps what a page was as it closes (its Back and Forward, its scroll, its form), for
	 * a page restored from the history that page gave to come back the same.
	 */
	readonly keepsPages?: boolean
	/**
	 * Whether the host runs a page's `beforeunload` as the shell closes it (`tryClose`, `Leave`) and its
	 * `unload` as it lets it go (`dispose` with `unload`). Without it a page closes at once.
	 */
	readonly asksToLeave?: boolean
	/** Can start a profile download without a live page. */
	readonly downloadsWithoutPage?: boolean
	/**
	 * What the host's pages do of what a portable host otherwise lacks (`PAGE_FEATURES`):
	 * its developer tools, `view-source:` pages, asking before a page uses the camera or the location and
	 * Picture in Picture. `Freezing` is the shell's alone, which the UI is never told a host lacks: it may
	 * let the engine freeze a page nobody looks at (`mayFreeze`).
	 */
	readonly features?: ReadonlyArray<(typeof PAGE_FEATURES)[number] | "Freezing">
	readonly send: (command: PageCommand) => void
	// BOUNDARY: a script's return value is decoded by the caller.
	readonly request: (request: Request) => Effect.Effect<unknown, RequestFailed>
	readonly listen: (listener: (event: Event) => void) => () => void
	readonly quit: () => void
	/**
	 * How agent control drives the host's pages: a page's `DevTools` over `ask`, which sends the page's
	 * host an agent request. WebKit's emulate the protocol (`engine/webkit/devtools.ts`), and Chromium's
	 * pass it through (`engine/chromium/devtools.ts`). None on a host whose pages cannot be driven.
	 */
	readonly drive?: (
		id: number,
		ask: (fields: AgentFields) => Effect.Effect<unknown, RequestFailed>,
		/** Says, without waiting, that the page's dialogs show again. */
		release: () => void,
	) => PageDriver
	/**
	 * Whether the host also makes agent control's own pages (`Engine.automation`): a page out of sight at
	 * a device's size, and the page an agent's script runs in (`offscreen`, `scriptHost` and `answer` in
	 * `Agent.swift`). A host whose pages can be driven without them drives tabs alone.
	 */
	readonly automates?: boolean
}

/**
 * The host's side that draws the browser itself: its windows and the UI's views, the UI's scheme, the
 * clipboard and the Dock, and the events of each (a window's `Size`, `Key`, `Close`; `Resigned`; a UI
 * view's `Ready`). On Rune it is Rune's (`rune/Rune.ts`), whichever engine draws the pages.
 */
export interface ChromeTransportDefinition {
	/** Can this renderer inspect its own UI documents? Independent of page developer tools. */
	readonly uiDevTools?: boolean
	/** Window translucency capability; defaults to `"Live"` when omitted. */
	readonly translucency?: WindowTranslucency
	/** Whether the host answers `sight` requests (window server occlusion); defaults to `true` when omitted. */
	readonly supportsSight?: boolean
	readonly send: (command: ChromeCommand) => void
	readonly listen: (listener: (event: Event) => void) => () => void
	/** The app goes: the host is told, and its windows close with it. */
	readonly quit: () => void
}

/** A host that carries both on one line, as the memory host and a host under test do. */
export interface Transport
	extends Omit<PageTransportDefinition, "send">, Pick<ChromeTransportDefinition, "uiDevTools"> {
	readonly send: (command: Command) => void
}

export class PageTransport extends Context.Service<PageTransport, PageTransportDefinition>()(
	"bark/engine/portable/PageTransport",
) {}

export class ChromeTransport extends Context.Service<ChromeTransport, ChromeTransportDefinition>()(
	"bark/engine/portable/ChromeTransport",
) {}

/** What drives one page for agent control. */
export interface PageDriver {
	readonly devTools: DevTools
	/** The page's events that are the driver's: its dialogs. */
	readonly receive: (event: Event) => void
	/** The page closed. */
	readonly close: () => void
}

/** Each subscriber gets all future events. Late readers also see the terminal event. */
export const events = <A>() => {
	const queues = new Set<Queue.Queue<A, Cause.Done>>()
	let last: A | undefined
	const stream = Stream.callback<A>((queue) =>
		Effect.acquireRelease(
			Effect.sync(() => {
				if (last !== undefined) {
					Queue.offerUnsafe(queue, last)
					Queue.endUnsafe(queue)
				} else queues.add(queue)
			}),
			() =>
				Effect.sync(() => {
					queues.delete(queue)
				}),
		),
	)
	const emit = (event: A) => {
		if (last === undefined) for (const queue of queues) Queue.offerUnsafe(queue, event)
	}
	return {
		stream,
		emit,
		end: (event: A) => {
			emit(event)
			last = event
			for (const queue of queues) Queue.endUnsafe(queue)
			queues.clear()
		},
	}
}
