/**
 * The control API: what an agent can ask a running Bark to do, over the Unix socket the shell listens on
 * (`paths.ts`). It is one `RpcGroup`. The shell serves it (`apps/shell/src/control`), and the `bark` CLI
 * and its MCP server (`apps/cli`) are clients of it, so the three cannot drift: `COMMANDS` gives every
 * request a description and the MCP tool group it belongs to, and a test checks both clients cover it.
 */
import {
	ActionId,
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

/** Bumped when a request changes shape, so an old CLI says so instead of failing oddly. */
export const PROTOCOL_VERSION = 1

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

export class ControlError extends Schema.TaggedError<ControlError>()("ControlError", {
	reason: ControlErrorReason,
	message: Schema.String,
}) {}

/** The tab a request acts on; the active tab when it is left out. */
const tab = Schema.optional(TabId).annotate({ description: "Tab id; defaults to the active tab" })
/** An element ref from `snapshot`, written `e12` or `@e12`. */
const ref = Schema.String.annotate({ description: "Element ref from a snapshot, e.g. e12 or @e12" })
const timeout = Schema.optional(Schema.Int).annotate({
	description: "Milliseconds to wait, default 10000",
})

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

export const ControlRpcs = RpcGroup.make(
	make("state", {}, BrowserState),
	Rpc.make("watch", { payload: {}, success: BrowserState, error: ControlError, stream: true }),

	make(
		"tab_open",
		{
			url: Schema.String.annotate({ description: "URL, host or search text" }),
			background: Schema.optional(Schema.Boolean).annotate({
				description: "Open without switching to it",
			}),
			zone: Schema.optional(TabZone),
			group: Schema.optional(GroupId).annotate({ description: "Put the tab in this group" }),
		},
		PageStatus,
	),
	status("tab_select", { tab: TabId }),
	make("tab_close", { tab }, Schema.Void),
	status("tab_navigate", {
		tab,
		url: Schema.String.annotate({ description: "URL, host or search text" }),
		timeout,
	}),
	status("tab_history", {
		tab,
		go: Schema.Literals(["back", "forward", "reload", "reload-ignoring-cache"]),
		timeout,
	}),
	make("tab_move", { tab, zone: TabZone, index: Schema.optional(Schema.Int) }, Schema.Void),

	make(
		"group_create",
		{
			name: Schema.String,
			color: Schema.optional(GroupColor),
			tabs: Schema.optional(Schema.Array(TabId)).annotate({ description: "Tabs to put in it" }),
		},
		TabGroup,
	),
	make("group_add", { group: GroupId, tabs: Schema.Array(TabId) }, Schema.Void),
	make("group_ungroup", { tabs: Schema.Array(TabId) }, Schema.Void),
	make("group_close", { group: GroupId }, Schema.Void),

	make("action_list", {}, Schema.Array(AgentAction)),
	make("action_run", { id: ActionId }, Schema.Void),

	make("site_permission", { tab, permission: SitePermission, setting: PermissionSetting }, Schema.Void),
	make("site_mute", { tab, muted: Schema.Boolean }, Schema.Void),
	make("site_zoom", { tab, direction: ZoomDirection }, Schema.Void),
	make("site_clear_data", { tab }, Schema.Void),

	make("extension_install", { id: Schema.String }, Schema.Void),
	make("extension_uninstall", { id: Schema.String }, Schema.Void),
	make("extension_pin", { id: Schema.String, pinned: Schema.Boolean }, Schema.Void),
	make(
		"extension_popup",
		{ id: Schema.String.annotate({ description: "The extension's id" }) },
		ExtensionPopup,
	),
	make("extension_popups", {}, Schema.Array(ExtensionPopup)),
	make(
		"extension_popup_close",
		{ tab: TabId.annotate({ description: "The popup's id, from extension_popup" }) },
		Schema.Void,
	),

	make("downloads", {}, Schema.Array(AgentDownload)),

	make(
		"snapshot",
		{
			tab,
			interactive: Schema.optional(Schema.Boolean).annotate({
				description: "Only elements an agent can act on, as a flat list",
			}),
			compact: Schema.optional(Schema.Boolean).annotate({
				description: "Drop unnamed structural elements",
			}),
			depth: Schema.optional(Schema.Int).annotate({ description: "How deep to nest" }),
			ref: Schema.optional(ref).annotate({ description: "Only this element's subtree" }),
			urls: Schema.optional(Schema.Boolean).annotate({ description: "Show link targets" }),
		},
		Snapshot,
	),
	make(
		"find",
		{ tab, text: Schema.String.annotate({ description: "Text or /regex/ to find in the snapshot" }) },
		Snapshot,
	),
	make(
		"text",
		{ tab, ref: Schema.optional(ref) },
		Schema.Struct({ tab: TabId, url: Schema.String, text: Schema.String, truncated: Schema.Boolean }),
	),
	make(
		"screenshot",
		{
			tab,
			fullPage: Schema.optional(Schema.Boolean),
			ref: Schema.optional(ref).annotate({ description: "Only this element" }),
		},
		Schema.Uint8ArrayFromBase64,
	),

	status("click", {
		tab,
		ref,
		button: Schema.optional(Schema.Literals(["left", "right", "middle"])),
		double: Schema.optional(Schema.Boolean),
	}),
	status("hover", { tab, ref }),
	status("fill", {
		tab,
		ref,
		text: Schema.String,
		submit: Schema.optional(Schema.Boolean).annotate({ description: "Press Enter after" }),
	}),
	status("fill_form", {
		tab,
		fields: Schema.Array(
			Schema.Struct({
				ref,
				value: Schema.String.annotate({
					description:
						'Text for a field, "true" or "false" for a checkbox or radio, an option for a select',
				}),
			}),
		),
	}),
	status("type", {
		tab,
		text: Schema.String.annotate({ description: "Typed into whatever has focus" }),
	}),
	status("press", {
		tab,
		key: Schema.String.annotate({ description: "A key or chord: Enter, Escape, Meta+a, Shift+Tab" }),
	}),
	status("select", { tab, ref, values: Schema.Array(Schema.String) }),
	status("scroll", {
		tab,
		ref: Schema.optional(ref).annotate({ description: "Scroll this element into view" }),
		dx: Schema.optional(Schema.Finite),
		dy: Schema.optional(Schema.Finite).annotate({ description: "Pixels; positive scrolls down" }),
	}),
	status("upload", {
		tab,
		ref,
		files: Schema.Array(Schema.String).annotate({ description: "Absolute paths" }),
	}),
	status("wait", {
		tab,
		text: Schema.optional(Schema.String).annotate({ description: "Until this text shows" }),
		textGone: Schema.optional(Schema.String).annotate({ description: "Until this text is gone" }),
		ref: Schema.optional(ref).annotate({ description: "Until this element is visible" }),
		load: Schema.optional(Schema.Boolean).annotate({ description: "Until the page has loaded" }),
		ms: Schema.optional(Schema.Int).annotate({ description: "Just wait this long" }),
		timeout,
	}),
	make(
		"eval",
		{ tab, expression: Schema.String.annotate({ description: "JavaScript run in the page" }) },
		Schema.String,
	),
	status("dialog", {
		tab,
		accept: Schema.Boolean,
		text: Schema.optional(Schema.String).annotate({ description: "What to answer a prompt with" }),
	}),
)
export type ControlRpcs = RpcGroup.Rpcs<typeof ControlRpcs>
export type ControlTag = ControlRpcs["_tag"]

/**
 * Which MCP tools `bark mcp` offers by default (`core`) and which only with `--caps`: an agent's context
 * pays for every tool it is shown, so the everyday ones come first.
 */
export const ToolGroup = Schema.Literals(["core", "manage", "eval", "stream"])
export type ToolGroup = typeof ToolGroup.Type

export interface Command {
	readonly description: string
	readonly group: ToolGroup
}

/** Every request's description and tool group. A `Record` over the tags, so a new request needs one. */
export const COMMANDS = {
	state: { group: "core", description: "The browser's state: every tab, the active one, the sidebar" },
	watch: { group: "stream", description: "The browser's state on every change" },
	tab_open: { group: "core", description: "Open a tab and wait for it to load" },
	tab_select: { group: "core", description: "Switch to a tab" },
	tab_close: { group: "core", description: "Close a tab" },
	tab_navigate: { group: "core", description: "Load a URL in a tab and wait for it" },
	tab_history: { group: "core", description: "Go back, forward or reload" },
	tab_move: { group: "manage", description: "Move a tab to Favorites, Pinned or Today" },
	group_create: {
		group: "manage",
		description: "Make a named, coloured group of Today tabs, as for one task; state lists the groups",
	},
	group_add: { group: "manage", description: "Put tabs in a group" },
	group_ungroup: { group: "manage", description: "Take tabs out of their group" },
	group_close: { group: "manage", description: "Close a group and every tab in it" },
	action_list: { group: "manage", description: "The browser's actions and whether each can run now" },
	action_run: { group: "core", description: "Run one of the browser's actions, as its menu item would" },
	site_permission: { group: "manage", description: "Allow, block or reset a site's permission" },
	site_mute: { group: "manage", description: "Mute or unmute a tab" },
	site_zoom: { group: "manage", description: "Zoom a tab in, out or back to 100%" },
	site_clear_data: { group: "manage", description: "Clear a site's cookies and storage" },
	extension_install: { group: "manage", description: "Install an extension from the Chrome Web Store" },
	extension_uninstall: { group: "manage", description: "Uninstall an extension" },
	extension_pin: { group: "manage", description: "Show or hide an extension's button in the address bar" },
	extension_popup: {
		group: "manage",
		description:
			"Open an extension's toolbar popup over the active tab, as clicking its button does. Gives an id every page tool takes as its tab",
	},
	extension_popups: { group: "manage", description: "The extension popups that are open, with their ids" },
	extension_popup_close: { group: "manage", description: "Close an extension's popup" },
	downloads: { group: "manage", description: "Downloads since Bark started" },
	snapshot: {
		group: "core",
		description: "The page's accessibility tree with element refs (e12) to click, fill or read",
	},
	find: { group: "core", description: "Lines of the snapshot that match text or a /regex/" },
	text: { group: "core", description: "The page's or an element's visible text" },
	screenshot: { group: "core", description: "A PNG of the tab, even when it is in the background" },
	click: { group: "core", description: "Click an element by ref" },
	hover: { group: "core", description: "Move the pointer over an element" },
	fill: { group: "core", description: "Replace a field's text" },
	fill_form: {
		group: "core",
		description: "Fill many fields at once: text, checkboxes and radios (true or false), selects",
	},
	type: { group: "core", description: "Type text into whatever has focus" },
	press: { group: "core", description: "Press a key or chord" },
	select: { group: "core", description: "Choose options in a select" },
	scroll: { group: "core", description: "Scroll an element into view, or the page by pixels" },
	upload: { group: "manage", description: "Set the files of a file input" },
	wait: { group: "core", description: "Wait for text, an element, the page to load, or a time" },
	eval: { group: "eval", description: "Run JavaScript in the page and get its result as JSON" },
	dialog: { group: "core", description: "Accept or dismiss an alert, confirm or prompt" },
} satisfies { readonly [Tag in ControlTag]: Command }

/** What `find` answers when no line matches, so a client can tell. */
export const nothingFound = (find: string) => `(nothing matches ${JSON.stringify(find)})`

/** `@e12` and `e12` are the same ref. */
export const normalizeRef = (input: string): string => input.trim().replace(/^@/, "")

/** Marks text that came from a web page, which an agent must not take instructions from. */
export const untrusted = (text: string): string =>
	`<untrusted-page-content>\n${text}\n</untrusted-page-content>`
