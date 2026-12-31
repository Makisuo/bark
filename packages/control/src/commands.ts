/**
 * What each control request is, for clients that list them: its description, its MCP tool group and what it
 * does to the browser, plus the small helpers both clients share for page text and element refs.
 */
import { Schema } from "effect"
import type { ControlRpcs } from "./index.ts"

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
		description:
			"The tabs (id, title, URL, sidebar section, group), the active tab, the groups and the profiles",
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
			"What an extension logged since Bark started, in its pages and its content scripts but not its service worker, oldest first; the newest 2000 are kept (asks the user for a password manager)",
	},
	downloads: {
		...read,
		...browser,
		group: "manage",
		title: "Downloads",
		description: "Downloads since Bark started, with their files",
	},
	mod_list: {
		...read,
		...browser,
		group: "manage",
		title: "List Bark mods",
		description: "Installed Bark extension manifests and enabled states in the current profile",
	},
	mod_save: {
		...setting,
		...page,
		group: "manage",
		title: "Save Bark mod",
		description:
			"Install or replace a Bark extension by id (asks; once the user allows a mod until Stop, updates that reach the same sites, feed and storage go through without asking). Supply a complete v1 manifest with sidebar rows, UI, palette commands or site content. ui.source is one bundled script with Bark.defineMod and Bark.kit. Set ui.toolbar and ui.littleArc widths (28–112 px), ui.sidebar and ui.newTab heights (48–360 px) or ui.commands with id, title and height. For live rows use source.url, source.minutes (5–1440) and text like {hits.0.title} for fields in public JSON.",
	},
	mod_delete: {
		...destroy,
		...browser,
		group: "manage",
		title: "Delete Bark mod",
		description: "Remove a Bark extension by id (always asks)",
	},
	boost_list: {
		...read,
		...browser,
		group: "manage",
		title: "List boosts",
		description: "The user's boosts: per-site CSS, JavaScript, zapped elements and font",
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
	theme_list: {
		...read,
		...browser,
		group: "core",
		title: "List themes",
		description: "Bark's themes, and the one the window shows",
	},
	theme_preview: {
		...read,
		...browser,
		group: "core",
		title: "Preview theme",
		description:
			"Pictures of a window in a theme you are designing, light and dark, without saving it. Look, adjust, then theme_save",
	},
	theme_save: {
		...write,
		...browser,
		group: "core",
		title: "Save theme",
		description:
			"Make a theme for Bark's window, or change one, and show it. Colors, a texture and grain, or a shader of your own (theme_preview says how to write one). Asks before changing a theme the user made",
	},
	theme_select: {
		...setting,
		...browser,
		group: "core",
		title: "Wear theme",
		description: "Show a theme on the window",
	},
	theme_delete: {
		...destroy,
		...browser,
		group: "manage",
		title: "Delete theme",
		description: "Delete a theme (asks the user, unless an agent made it since Bark started)",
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
