/**
 * The control API: what an agent can ask a running Bark to do, over the Unix socket the shell listens on
 * (`paths.ts`). It is one `RpcGroup`. The shell serves it (`apps/shell/src/control`), and the `bark` CLI
 * and its MCP server (`apps/cli`) are clients of it, so the three cannot drift: `COMMANDS` gives every
 * request a description and the MCP tool group it belongs to, and a test checks both clients cover it.
 * `COMMANDS` and the helpers both clients share are in `commands.ts`.
 */
import {
	ActionId,
	Boost,
	InstalledMod,
	ModManifest,
	BoostFont,
	BrowserState,
	Download,
	GroupColor,
	GroupId,
	PermissionSetting,
	SitePermission,
	TabGroup,
	TabId,
	TabZone,
	Theme,
	ThemeId,
	ThemeShader,
	ZoomDirection,
} from "@bark/protocol"
import { Schema } from "effect"
import { Rpc, RpcGroup } from "effect/rpc"
import { DeviceShot, ImageFormat } from "./devices.ts"
import { ShotLook, StyledShot } from "./shot.ts"
import { MAX_THEME_NAME, ThemeDesign, ThemeList, ThemePicture } from "./theme.ts"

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
 * A line an extension logged since Bark started: in one of its own pages (a popup, its options), a content
 * script it put in a page, or its service worker, which no engine tells of yet. The newest 2000 of each
 * extension are kept.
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
			profile: optional(
				Schema.String,
				"Open it in this profile, with its sign-ins: a name or id from state, default the one on screen",
			),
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

	make("mod_list", {}, Schema.Array(InstalledMod)),
	make(
		"mod_save",
		{
			manifest: ModManifest,
			enabled: optional(Schema.Boolean, "Default to the existing state, or on for a new mod"),
		},
		InstalledMod,
	),
	make("mod_delete", { id: Schema.String }, Schema.Void),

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
		},
		Boost,
	),
	make("boost_delete", { site: boostSite }, Schema.Void),

	make("theme_list", { id: optional(ThemeId, "Only this theme, with all of it") }, ThemeList),
	make(
		"theme_preview",
		{
			id: optional(ThemeId, "The theme to start from; default a new one"),
			...ThemeDesign.fields,
		},
		Schema.Array(ThemePicture),
	),
	make(
		"theme_save",
		{
			id: optional(ThemeId, "The theme to change; leave it out for a new one"),
			name: optional(
				Schema.NonEmptyString.check(Schema.isMaxLength(MAX_THEME_NAME)),
				"What the picker calls it; needed for a new one",
			),
			wear: optional(Schema.Boolean, "Whether the window shows it now, default true"),
			...ThemeDesign.fields,
			// The guide to writing one is long, and `theme_preview` has it.
			shader: optional(ThemeShader, "WGSL, as theme_preview takes it"),
		},
		Theme,
	),
	make("theme_select", { id: described(ThemeId, "From theme_list") }, Schema.Void),
	make("theme_delete", { id: described(ThemeId, "From theme_list") }, Schema.Void),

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
export {
	type Command,
	COMMANDS,
	type ControlTag,
	normalizeRef,
	nothingFound,
	type ToolEffect,
	ToolGroup,
	untrusted,
} from "./commands.ts"
export { designedLook, MAX_THEME_NAME, ThemeDesign, themeLine, ThemeList, ThemePicture } from "./theme.ts"
export { diffSnapshots, type SnapshotDiff, type SnapshotDiffOptions } from "./diff.ts"
