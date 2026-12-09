/**
 * The control API: what an agent can ask a running Bark to do, over the Unix socket the shell listens on
 * (`paths.ts`). It is one `RpcGroup`. The shell serves it (`apps/shell/src/control`), and the `bark` CLI
 * and its MCP server (`apps/cli`) are clients of it, so the three cannot drift: `COMMANDS` gives every
 * request a description and the MCP tool group it belongs to, and a test checks both clients cover it.
 */
import {
	ActionId,
	Boost,
	BoostColors,
	BoostFont,
	BoostTint,
	BrowserState,
	Download,
	GroupColor,
	GroupId,
	PermissionSetting,
	SitePermission,
	TabGroup,
	TabId,
	TabZone,
	ZoomDirection,
} from "@bark/protocol"
import { Schema } from "effect"
import { Rpc, RpcGroup } from "effect/rpc"
import { DeviceShot, ImageFormat } from "./devices.ts"
import { ShotLook, StyledShot } from "./shot.ts"

/** Bumped when a request changes shape, so an old CLI says so instead of failing oddly. */
export const PROTOCOL_VERSION = 1

/**
 * The longest message the socket carries, in characters, which both ends frame it with. Pictures are the
 * long ones (a styled shot at three image pixels to the pixel is tens of megabytes of base64); the socket
 * is local and its user's alone, so the limit only keeps a runaway message from being read for ever.
 */
export const MAX_MESSAGE_CHARS = 64 * 1024 * 1024

/**
 * Why a request failed. `StaleRef` means the element ref is from a page that is gone or was never issued:
 * take a new snapshot. `NotActionable` means the element is there but hidden, disabled or covered.
 * `InvalidRef` means the ref is not written like one (`e12`). `Invalid` means the request cannot work as
 * asked, however long one waits: a select with no such option, a value a field does not take, a bad regex.
 */
export const ControlErrorReason = Schema.Literals([
	"NoSuchTab",
	"StaleRef",
	"NotActionable",
	"Timeout",
	"Denied",
	"NoDialog",
	"DialogOpen",
	"PageError",
	"NotAvailable",
	"InvalidRef",
	"Invalid",
])
export type ControlErrorReason = typeof ControlErrorReason.Type

export class ControlError extends Schema.TaggedError<ControlError, { readonly brand: unique symbol }>()(
	"ControlError",
	{
		reason: ControlErrorReason,
		message: Schema.String,
	},
) {}

/**
 * The tab a request acts on. Left out, the CLI acts on the active tab and `bark mcp` on the tab its agent
 * last opened or acted on.
 */
const tab = Schema.optionalKey(
	TabId.annotate({
		description: "Tab id (default: the tab you last used, else the active one)",
	}),
)
/** An element ref from `snapshot`, written `e12` or `@e12`. */
const ref = Schema.String.annotate({ description: "Element ref from a snapshot, e.g. e12 or @e12" })
const timeout = Schema.optionalKey(
	Schema.Int.annotate({ description: "Milliseconds to wait, default 10000" }),
)
/** An optional field with a description, which MCP shows the agent. */
const optional = <S extends Schema.Top>(schema: S, description: string) =>
	Schema.optionalKey(schema.annotate({ description }))
const described = <S extends Schema.Top>(schema: S, description: string) => schema.annotate({ description })
const extensionId = described(Schema.String, "The extension's id, from the Chrome Web Store")

/**
 * What a `run_code` script gave back: its return value as JSON, with pictures (screenshots, device
 * shots) taken out of it into `images` and left as `"[image N]"`, and what it logged.
 */
export const CodeResult = Schema.Struct({
	value: Schema.String,
	images: Schema.Array(
		Schema.Struct({ label: Schema.String, format: ImageFormat, image: Schema.Uint8ArrayFromBase64 }),
	),
	logs: Schema.Array(Schema.String),
	ms: Schema.Int,
})
export type CodeResult = typeof CodeResult.Type

/** Where a tab is after a request that may have changed it. */
export const PageStatus = Schema.Struct({
	tab: TabId,
	url: Schema.String,
	title: Schema.String,
	loading: Schema.Boolean,
	/** Whether the request navigated the tab to another document. */
	navigated: Schema.Boolean,
	/** A JavaScript dialog waiting on `dialog`, as `alert: message`, or `null`. */
	dialog: Schema.NullOr(Schema.String),
})
export type PageStatus = typeof PageStatus.Type

export const Snapshot = Schema.Struct({
	tab: TabId,
	url: Schema.String,
	title: Schema.String,
	/** One line per element, `- button "Sign in" [ref=e12]`, indented by nesting. */
	snapshot: Schema.String,
	/** Whether lines were left out to stay under the size limit. */
	truncated: Schema.Boolean,
})
export type Snapshot = typeof Snapshot.Type

export const AgentAction = Schema.Struct({
	id: ActionId,
	title: Schema.String,
	shortcut: Schema.NullOr(Schema.String),
	available: Schema.Boolean,
})

/** The site a boost request is about. */
const boostSite = described(Schema.String, "The site's host (example.com) or a URL on it")

/**
 * An extension's toolbar popup that is open. Its `tab` is an id like a tab's, and every page request
 * takes it as `tab`, so an agent reads and acts on the popup as it does on a page.
 */

export const ExtensionPopup = Schema.Struct({
	tab: TabId,
	/** The extension's id. */
	extension: Schema.String,
	name: Schema.String,
	url: Schema.String,
	title: Schema.String,
})
export type ExtensionPopup = typeof ExtensionPopup.Type

export const ExtensionLogLevel = Schema.Literals(["debug", "info", "warning", "error"])
export type ExtensionLogLevel = typeof ExtensionLogLevel.Type

/**
 * A line an extension logged since Bark started: in its service worker, one of its own pages (a popup, its
 * options), or a content script it put in a page. The newest 2000 of each extension are kept.
 */
export const ExtensionLog = Schema.Struct({
	/** Counts up, so `since` asks for what came after. */
	seq: Schema.Int,
	/** Milliseconds since the epoch. */
	time: Schema.Finite,
	level: ExtensionLogLevel,
	context: Schema.Literals(["worker", "page", "content-script"]),
	/** The script that logged it. */
	source: Schema.String,
	line: Schema.Int,
	message: Schema.String,
})
export type ExtensionLog = typeof ExtensionLog.Type

/** Whether `level` is `least` or worse. */
export const atLeastLevel = (level: ExtensionLogLevel, least: ExtensionLogLevel) =>
	ExtensionLogLevel.literals.indexOf(level) >= ExtensionLogLevel.literals.indexOf(least)

/** A download as the downloads bucket has it, with where its file is. */
export const AgentDownload = Schema.Struct({ ...Download.fields, path: Schema.String })
export type AgentDownload = typeof AgentDownload.Type

const make = <const Tag extends string, Payload extends Schema.Struct.Fields, Success extends Schema.Top>(
	tag: Tag,
	payload: Payload,
	success: Success,
) => Rpc.make(tag, { payload, success, error: ControlError })

const status = <const Tag extends string, Payload extends Schema.Struct.Fields>(tag: Tag, payload: Payload) =>
	make(tag, payload, PageStatus)

/**
 * What `screenshot_styled` takes: what to picture (the tab, a URL on a device, an element, or a picture
 * of the agent's own) and how it should look. The MCP server makes its tool from the same fields, with
 * the pictures as files.
 */
export const StyledShotRequest = {
	tab,
	url: optional(
		Schema.String,
		"Picture this URL in an offscreen window of the tab's session, instead of the tab as it is",
	),
	device: optional(
		Schema.String,
		"Render on this device first: a screenshot_devices preset or WIDTHxHEIGHT. Default laptop when a url is given",
	),
	fullPage: optional(Schema.Boolean, "The whole page, not just the viewport"),
	ref: optional(ref, "Only this element of the tab"),
	image: optional(
		Schema.Uint8ArrayFromBase64,
		"Style this picture instead of a page: a PNG, JPEG or WebP, base64",
	),
	wait: optional(Schema.Int, "Milliseconds to let a url settle after it loads, default 300"),
	timeout,
	...ShotLook.fields,
}

export const ControlRpcs = RpcGroup.make(
	make("state", {}, BrowserState),
	Rpc.make("watch", { payload: {}, success: BrowserState, error: ControlError, stream: true }),

	make(
		"tab_open",
		{
			url: described(Schema.String, "URL, host or search text"),
			background: optional(Schema.Boolean, "Open without switching the user to it"),
			zone: optional(TabZone, "Sidebar section, default Today"),
			group: optional(GroupId, "Put the tab in this group, an id from group_create"),
		},
		PageStatus,
	),
	status("tab_select", { tab: TabId.annotate({ description: "Tab id" }) }),
	make("tab_close", { tab }, Schema.Void),
	status("tab_navigate", { tab, url: described(Schema.String, "URL, host or search text"), timeout }),
	status("tab_history", {
		tab,
		go: described(
			Schema.Literals(["back", "forward", "reload", "reload-ignoring-cache"]),
			"Where to go: back, forward, reload, or reload-ignoring-cache",
		),
		timeout,
	}),
	make(
		"tab_move",
		{
			tab,
			zone: described(TabZone, "Sidebar section to move it to"),
			index: optional(Schema.Int, "Position in that section, default the end"),
		},
		Schema.Void,
	),

	make(
		"group_create",
		{
			name: described(Schema.String, "The group's name, shown in the sidebar"),
			color: optional(GroupColor, "Default Gray"),
			tabs: optional(Schema.Array(TabId), "Tabs to put in it"),
		},
		TabGroup,
	),
	make(
		"group_add",
		{
			group: described(GroupId, "Group id, from group_create or state"),
			tabs: described(Schema.Array(TabId), "Tabs to put in it"),
		},
		Schema.Void,
	),
	make("group_ungroup", { tabs: described(Schema.Array(TabId), "Tabs to take out") }, Schema.Void),
	make("group_close", { group: described(GroupId, "Group id") }, Schema.Void),

	make("action_list", {}, Schema.Array(AgentAction)),
	make("action_run", { id: described(ActionId, "Which action") }, Schema.Void),

	make(
		"site_permission",
		{
			tab,
			permission: described(SitePermission, "Which permission"),
			setting: described(PermissionSetting, "Ask resets it"),
		},
		Schema.Void,
	),
	make("site_mute", { tab, muted: described(Schema.Boolean, "false unmutes") }, Schema.Void),
	make("site_zoom", { tab, direction: described(ZoomDirection, "Reset goes back to 100%") }, Schema.Void),
	make("site_clear_data", { tab }, Schema.Void),

	make("extension_install", { id: extensionId }, Schema.Void),
	make("extension_uninstall", { id: extensionId }, Schema.Void),
	make(
		"extension_pin",
		{ id: extensionId, pinned: described(Schema.Boolean, "false hides the button") },
		Schema.Void,
	),
	make("extension_popup", { id: extensionId }, ExtensionPopup),
	make("extension_popups", {}, Schema.Array(ExtensionPopup)),
	make(
		"extension_popup_close",
		{ tab: TabId.annotate({ description: "The popup's id, from extension_popup" }) },
		Schema.Void,
	),

	make(
		"extension_logs",
		{
			id: extensionId,
			since: optional(
				Schema.Int,
				"Only the entries after this seq: the last seq of the entries before, to follow along",
			),
			level: optional(ExtensionLogLevel, "Only this level and worse, default debug (everything)"),
		},
		Schema.Array(ExtensionLog),
	),

	make("downloads", {}, Schema.Array(AgentDownload)),

	make("boost_list", {}, Schema.Array(Boost)),
	make(
		"boost_save",
		{
			site: boostSite,
			enabled: optional(Schema.Boolean, "false keeps the boost but turns it off"),
			css: optional(Schema.String, "CSS for the site's pages, replacing the boost's"),
			js: optional(
				Schema.String,
				"JavaScript run in the page's own world in every frame of the site as it loads, replacing the boost's",
			),
			zaps: optional(
				Schema.Array(Schema.String),
				"CSS selectors of elements to hide, replacing the boost's",
			),
			font: optional(BoostFont, "The page's font, Original for the site's own"),
			colors: optional(BoostColors, "Original, Dark, Grayscale or Sepia"),
			tint: optional(BoostTint, "A colour washed over the page, None for none"),
		},
		Boost,
	),
	make("boost_delete", { site: boostSite }, Schema.Void),

	make(
		"snapshot",
		{
			tab,
			interactive: optional(Schema.Boolean, "Only elements an agent can act on, as a flat list"),
			compact: optional(Schema.Boolean, "Drop unnamed structural elements"),
			depth: optional(Schema.Int, "How deep to nest"),
			ref: optional(ref, "Only this element's subtree"),
			urls: optional(Schema.Boolean, "Show link targets"),
		},
		Snapshot,
	),
	make(
		"find",
		{ tab, text: described(Schema.String, "Text or /regex/ to find in the snapshot") },
		Snapshot,
	),
	make(
		"text",
		{ tab, ref: optional(ref, "Only this element's text") },
		Schema.Struct({ tab: TabId, url: Schema.String, text: Schema.String, truncated: Schema.Boolean }),
	),
	make(
		"screenshot",
		{
			tab,
			fullPage: optional(Schema.Boolean, "The whole page, not just the viewport"),
			ref: optional(ref, "Only this element"),
		},
		Schema.Uint8ArrayFromBase64,
	),

	status("click", {
		tab,
		ref,
		button: optional(Schema.Literals(["left", "right", "middle"]), "Default left"),
		double: optional(Schema.Boolean, "Double-click"),
	}),
	status("hover", { tab, ref }),
	status("fill", {
		tab,
		ref,
		text: described(Schema.String, "Replaces the field's text"),
		submit: optional(Schema.Boolean, "Press Enter after"),
	}),
	status("fill_form", {
		tab,
		fields: described(
			Schema.Array(
				Schema.Struct({
					ref,
					value: described(
						Schema.String,
						'Text for a field, "true" or "false" for a checkbox or radio, an option for a select',
					),
				}),
			),
			"The fields to fill, each by ref",
		),
	}),
	status("type", { tab, text: described(Schema.String, "Typed into whatever has focus") }),
	status("press", {
		tab,
		key: described(Schema.String, "A key or chord: Enter, Escape, Meta+a, Shift+Tab"),
	}),
	status("select", {
		tab,
		ref,
		values: described(Schema.Array(Schema.String), "Options to choose, by value or label"),
	}),
	status("scroll", {
		tab,
		ref: optional(ref, "Scroll this element into view"),
		dx: optional(Schema.Finite, "Pixels; positive scrolls right"),
		dy: optional(Schema.Finite, "Pixels; positive scrolls down"),
	}),
	status("upload", { tab, ref, files: described(Schema.Array(Schema.String), "Absolute paths") }),
	status("wait", {
		tab,
		text: optional(Schema.String, "Until this text shows"),
		textGone: optional(Schema.String, "Until this text is gone"),
		ref: optional(ref, "Until this element is visible"),
		load: optional(Schema.Boolean, "Until the page has loaded"),
		ms: optional(Schema.Int, "Just wait this long"),
		timeout,
	}),
	make("eval", { tab, expression: described(Schema.String, "JavaScript run in the page") }, Schema.String),
	make(
		"screenshot_devices",
		{
			url: optional(Schema.String, "The page to picture; default the tab's page, in the tab's session"),
			tab,
			devices: optional(
				Schema.Array(Schema.String),
				"Presets: mobile, mobile-small, mobile-landscape, tablet, tablet-landscape, laptop, desktop, desktop-wide (also iphone, ipad, macbook). Default mobile, tablet, laptop, desktop",
			),
			sizes: optional(
				Schema.Array(
					Schema.Struct({
						name: optional(Schema.String, "Label for the picture"),
						width: described(Schema.Int, "Viewport width in CSS pixels"),
						height: described(Schema.Int, "Viewport height in CSS pixels"),
						mobile: optional(Schema.Boolean, "Mobile layout, touch and a phone's user agent"),
					}),
				),
				"Your own viewports, besides the devices",
			),
			fullPage: optional(Schema.Boolean, "The whole page, up to maxHeight, not just the viewport"),
			format: optional(ImageFormat, "Default jpeg: the smallest and fastest"),
			quality: optional(Schema.Int, "0-100 for jpeg and webp, default 80"),
			scale: optional(
				Schema.Finite,
				"Image pixels per CSS pixel, default 1 (small, fast); 0 uses each device's own pixel ratio",
			),
			maxHeight: optional(
				Schema.Int,
				"Tallest full-page picture in CSS pixels, default 6000 (and never over 16384 image pixels)",
			),
			wait: optional(Schema.Int, "Milliseconds to let the page settle after it loads, default 300"),
			timeout,
		},
		Schema.Array(DeviceShot),
	),
	make("screenshot_styled", StyledShotRequest, StyledShot),
	make(
		"run_code",
		{
			code: described(
				Schema.String,
				"JavaScript (async function body): call bark.<request>(payload), await results, return a value; console.log is captured",
			),
			timeout: optional(Schema.Int, "Milliseconds the script may run, default 60000"),
		},
		CodeResult,
	),
	status("dialog", {
		tab,
		accept: described(Schema.Boolean, "true accepts (OK), false dismisses (Cancel)"),
		text: optional(Schema.String, "What to answer a prompt with"),
	}),
)
export type ControlRpcs = RpcGroup.Rpcs<typeof ControlRpcs>
export { DEFAULT_DEVICES, Device, DEVICES, DeviceShot, ImageFormat, presetOf } from "./devices.ts"
export {
	CANVAS_MAX,
	CANVAS_MIN,
	CANVASES,
	MAX_PICTURE_BYTES,
	MAX_SHOT_BYTES,
	canvasOf,
	type CanvasSize,
	ShotBackground,
	ShotBorder,
	ShotCanvasPreset,
	ShotFit,
	ShotFrame,
	ShotLens,
	ShotLook,
	ShotOverlay,
	ShotOverlayMode,
	ShotPosition,
	ShotShadow,
	ShotTheme,
	ShotTilt,
	StyledShot,
} from "./shot.ts"
export type ControlTag = ControlRpcs["_tag"]

/**
 * Which MCP tools `bark mcp` offers by default (`core`) and which only with `--caps`: an agent's context
 * pays for every tool it is shown, so the everyday ones come first.
 */
export const ToolGroup = Schema.Literals(["core", "manage", "eval", "stream"])
export type ToolGroup = typeof ToolGroup.Type

/**
 * What a request does to the browser, which MCP clients are told so they can ask the user before the
 * risky ones: `read` changes nothing, `write` changes a tab or a page, and `destroy` loses something the
 * user may want back (a tab, a site's data, an extension).
 */
export type ToolEffect = "read" | "write" | "destroy"

export interface Command {
	/** A short name for clients that show tools to people. */
	readonly title: string
	readonly description: string
	readonly group: ToolGroup
	readonly effect: ToolEffect
	/** Whether calling it again with the same arguments changes nothing more. */
	readonly idempotent: boolean
	/** Whether it reaches web pages, whose content nobody controls, rather than only Bark's own state. */
	readonly web: boolean
}

const read = { effect: "read", idempotent: true } as const
const write = { effect: "write", idempotent: false } as const
const setting = { effect: "write", idempotent: true } as const
const destroy = { effect: "destroy", idempotent: true } as const
const page = { web: true } as const
const browser = { web: false } as const

/** Every request's description, tool group and effect. A `Record` over the tags, so a new request needs one. */
export const COMMANDS = {
	state: {
		...read,
		...browser,
		group: "core",
		title: "Browser state",
		description: "The tabs (id, title, URL, sidebar section, group), the active tab and the groups",
	},
	watch: {
		...read,
		...browser,
		group: "stream",
		title: "Watch state",
		description: "The browser's state on every change",
	},
	tab_open: {
		...write,
		...page,
		group: "core",
		title: "Open tab",
		description: "Open a tab and wait for it to load",
	},
	tab_select: {
		...setting,
		...browser,
		group: "core",
		title: "Switch tab",
		description: "Show a tab to the user",
	},
	tab_close: { ...destroy, ...browser, group: "core", title: "Close tab", description: "Close a tab" },
	tab_navigate: {
		...write,
		...page,
		group: "core",
		title: "Navigate",
		description: "Load a URL in a tab and wait for it",
	},
	tab_history: {
		...write,
		...page,
		group: "core",
		title: "Back, forward, reload",
		description: "Go back, forward or reload",
	},
	tab_move: {
		...setting,
		...browser,
		group: "manage",
		title: "Move tab",
		description: "Move a tab to Favorite, Pinned or Today",
	},
	group_create: {
		...write,
		...browser,
		group: "core",
		title: "Create group",
		description: "Make a named, coloured group of Today tabs, as for one task",
	},
	group_add: {
		...setting,
		...browser,
		group: "core",
		title: "Add to group",
		description: "Put tabs in a group",
	},
	group_ungroup: {
		...setting,
		...browser,
		group: "core",
		title: "Ungroup tabs",
		description: "Take tabs out of their group",
	},
	group_close: {
		...destroy,
		...browser,
		group: "core",
		title: "Close group",
		description: "Close a group and every tab in it",
	},
	action_list: {
		...read,
		...browser,
		group: "manage",
		title: "List actions",
		description: "The browser's menu actions and whether each can run now",
	},
	action_run: {
		...write,
		...browser,
		group: "core",
		title: "Run action",
		description: "Run one of the browser's actions, as its menu item would",
	},
	site_permission: {
		...setting,
		...browser,
		group: "manage",
		title: "Site permission",
		description: "Allow, block or reset a site's permission",
	},
	site_mute: {
		...setting,
		...browser,
		group: "manage",
		title: "Mute tab",
		description: "Mute or unmute a tab",
	},
	site_zoom: {
		...write,
		...browser,
		group: "manage",
		title: "Zoom",
		description: "Zoom a tab in, out or back to 100%",
	},
	site_clear_data: {
		...destroy,
		...browser,
		group: "manage",
		title: "Clear site data",
		description: "Clear the tab's site's cookies and storage (asks the user)",
	},
	extension_install: {
		...setting,
		...page,
		group: "manage",
		title: "Install extension",
		description: "Install an extension from the Chrome Web Store (asks the user)",
	},
	extension_uninstall: {
		...destroy,
		...browser,
		group: "manage",
		title: "Uninstall extension",
		description: "Uninstall an extension (asks the user)",
	},
	extension_pin: {
		...setting,
		...browser,
		group: "manage",
		title: "Pin extension",
		description: "Show or hide an extension's button in the address bar",
	},
	extension_popup: {
		...write,
		...page,
		group: "manage",
		title: "Open extension popup",
		description:
			"Open an extension's toolbar popup over the active tab, as clicking its button does. Gives an id every page tool takes as its tab",
	},
	extension_popups: {
		...read,
		...browser,
		group: "manage",
		title: "Extension popups",
		description: "The extension popups that are open, with their ids",
	},
	extension_popup_close: {
		...setting,
		...browser,
		group: "manage",
		title: "Close extension popup",
		description: "Close an extension's popup",
	},
	extension_logs: {
		...read,
		...browser,
		group: "manage",
		title: "Extension logs",
		description:
			"What an extension logged since Bark started, in its service worker, its pages and its content scripts, oldest first; the newest 2000 are kept (asks the user for a password manager)",
	},
	downloads: {
		...read,
		...browser,
		group: "manage",
		title: "Downloads",
		description: "Downloads since Bark started, with their files",
	},
	boost_list: {
		...read,
		...browser,
		group: "manage",
		title: "List boosts",
		description: "The user's boosts: per-site CSS, JavaScript, zapped elements, font, colours and tint",
	},
	boost_save: {
		...setting,
		...browser,
		group: "manage",
		title: "Save boost",
		description:
			"Make or change the boost for a site; the fields given replace the boost's (asks the user, showing its JavaScript)",
	},
	boost_delete: {
		...destroy,
		...browser,
		group: "manage",
		title: "Delete boost",
		description: "Delete a site's boost (asks the user)",
	},
	snapshot: {
		...read,
		...page,
		group: "core",
		title: "Snapshot",
		description: "The page's accessibility tree with element refs (e12) to click, fill or read",
	},
	find: {
		...read,
		...page,
		group: "core",
		title: "Find",
		description: "Lines of the snapshot that match text or a /regex/",
	},
	text: {
		...read,
		...page,
		group: "core",
		title: "Page text",
		description: "The page's or an element's visible text",
	},
	screenshot: {
		...read,
		...page,
		group: "core",
		title: "Screenshot",
		description: "A PNG of the tab, even when it is in the background",
	},
	click: { ...write, ...page, group: "core", title: "Click", description: "Click an element by ref" },
	hover: {
		...setting,
		...page,
		group: "core",
		title: "Hover",
		description: "Move the pointer over an element",
	},
	fill: {
		...setting,
		...page,
		group: "core",
		title: "Fill",
		description: "Replace a field's text, optionally pressing Enter after",
	},
	fill_form: {
		...setting,
		...page,
		group: "core",
		title: "Fill form",
		description: "Fill many fields at once: text, checkboxes and radios (true or false), selects",
	},
	type: {
		...write,
		...page,
		group: "core",
		title: "Type",
		description: "Type text into whatever has focus",
	},
	press: { ...write, ...page, group: "core", title: "Press key", description: "Press a key or chord" },
	select: {
		...setting,
		...page,
		group: "core",
		title: "Select options",
		description: "Choose options in a select",
	},
	scroll: {
		...write,
		...page,
		group: "core",
		title: "Scroll",
		description: "Scroll an element into view, or the page by pixels",
	},
	upload: {
		...setting,
		...page,
		group: "manage",
		title: "Upload files",
		description: "Set the files of a file input (asks the user)",
	},
	wait: {
		...read,
		...page,
		group: "core",
		title: "Wait",
		description: "Wait for text, an element, the page to load, or a time",
	},
	screenshot_devices: {
		...read,
		...page,
		group: "core",
		title: "Screenshots on devices",
		description:
			"Picture a page on several devices at once (mobile, tablet, laptop, desktop, or your own sizes), rendered side by side; fast JPEGs by default",
	},
	screenshot_styled: {
		...read,
		...page,
		group: "core",
		title: "Styled screenshot",
		description:
			"A screenshot made to be shared: the tab, a URL, an element or a picture of your own, set in a browser or device frame on a background, with shadow, position, tilt and light cast over it. Looks right with no options; sized for twitter by default",
	},
	run_code: {
		...write,
		...page,
		group: "core",
		title: "Run code against Bark",
		description:
			"Run a JavaScript script that drives Bark through `bark.<request>(payload)`, for many steps in one call (open and group tabs, loop over pages, picture them). Runs sandboxed in Bark; sensitive steps still ask the user",
	},
	eval: {
		...write,
		...page,
		group: "eval",
		title: "Run JavaScript",
		description: "Run JavaScript in the page and get its result as JSON (asks the user)",
	},
	dialog: {
		...write,
		...page,
		group: "core",
		title: "Answer dialog",
		description: "Accept or dismiss an alert, confirm or prompt",
	},
} satisfies { readonly [Tag in ControlTag]: Command }

/** What `find` answers when no line matches, so a client can tell. */
export const nothingFound = (find: string) => `(nothing matches ${JSON.stringify(find)})`

/** `@e12` and `e12` are the same ref. */
export const normalizeRef = (input: string): string => input.trim().replace(/^@/, "")

/**
 * Marks text that came from a web page, which an agent must not take instructions from. A page cannot end
 * the block early: its own `</untrusted-page-content>` (or an opening tag) has its `<` escaped.
 */
export const untrusted = (text: string): string =>
	`<untrusted-page-content>\n${text.replace(/<(\s*\/?\s*untrusted-page-content)/gi, "&lt;$1")}\n</untrusted-page-content>`
