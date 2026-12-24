/** The IPC channel names. Its own module, so the sandboxed preload can import it without Effect. */
export const Channel = {
	state: "bark:state",
	command: "bark:command",
	sync: "bark:sync",
	ready: "bark:ready",
	/** A tab's page reporting its media (`MediaReport`), from the tabs' preload. */
	media: "bark:media",
	/** A frame inside a tab's page reporting its media (`FrameMedia`), for a player embedded from another site. */
	frameMedia: "bark:frame-media",
	securityKey: "bark:security-key",
	/** Whether a frame has edits, a live capture or Picture in Picture. No form data crosses IPC. */
	frameInUse: "bark:frame-in-use",
	/** The shell asking a tab's page to play, pause or skip (`MediaAction`). */
	mediaAction: "bark:media-action",
	/** The shell asking a tab's page to seek its media to a time in seconds. */
	mediaSeek: "bark:media-seek",
	/**
	 * A frame of a tab saying its video left Picture in Picture through the player's back-to-tab button, for
	 * the shell to bring the tab and the window forward. Electron does nothing with the button itself.
	 */
	backToTab: "bark:back-to-tab",
	/**
	 * A frame of a Chromium tab saying its Widevine failed once a media element had its keys
	 * (`WidevineFailure`), for the shell to move the site to WebKit.
	 */
	widevine: "bark:widevine",
	/** A page saying which link is under the pointer, or which it clicked with ⇧ or ⌥ (`LinkReport`). */
	link: "bark:link",
	/** A link a person dropped at a tab's page's edge, to open in Split View (`SplitLink`), from Bark's isolated world. */
	splitLink: "bark:split-link",
	/** The active profile's browsing history (`HistoryUpdate`), to the command palette's view while it is open. */
	history: "bark:history",
	/** What the palette learned of the active profile (`PaletteMemory`), to its view while it is open. */
	paletteMemory: "bark:palette-memory",
	/** Shell → palette: the engine's suggestions for the text typed (`SuggestedSearches`), to its view alone. */
	searchSuggestions: "bark:search-suggestions",
	visitPage: "bark:visit-page",
	/**
	 * An extension's worker or page asking, synchronously, whether a tab is the active one of its window and
	 * which window that is (`TabActivity`), from the extensions' preload.
	 */
	tabActivity: "bark:tab-activity",
	/**
	 * An extension's worker or page calling a `chrome.sidePanel` method (`SIDE_PANEL_METHODS`) with its argument, from `side-panel-preload.ts`;
	 * answered with the call's result, or rejected with why it failed.
	 */
	sidePanel: "bark:side-panel",
	/**
	 * A call from an agent's script to one control request (`control/code.ts`), from the hidden page's
	 * preload; it is answered with the request's result or why it failed.
	 */
	codeCall: "bark:code-call",
} as const

/** The `chrome.sidePanel` methods Bark answers, which `side-panel-preload.ts` sends on `Channel.sidePanel`. */
export const SIDE_PANEL_METHODS = [
	"setPanelBehavior",
	"getPanelBehavior",
	"setOptions",
	"getOptions",
	"open",
	"close",
	"getLayout",
] as const
export type SidePanelMethod = (typeof SIDE_PANEL_METHODS)[number]

/** What `Channel.tabActivity` answers; a tab Bark does not know is inactive, in window -1. */
export interface TabActivity {
	readonly active: boolean
	readonly windowId: number
}

/** Whether the shell's answer is a `TabActivity`: the preload that asks runs sandboxed, without Schema. */
export const isTabActivity = (value: unknown): value is TabActivity =>
	typeof value === "object" &&
	value !== null &&
	"active" in value &&
	typeof value.active === "boolean" &&
	"windowId" in value &&
	typeof value.windowId === "number"
