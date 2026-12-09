/** The IPC channel names. Its own module, so the sandboxed preload can import it without Effect. */
export const Channel = {
	state: "bark:state",
	command: "bark:command",
	ready: "bark:ready",
	/** A tab's page reporting its media (`MediaReport`), from the tabs' preload. */
	media: "bark:media",
	/** The shell asking a tab's page to play, pause or skip (`MediaAction`). */
	mediaAction: "bark:media-action",
	/**
	 * A frame of a tab saying its video left Picture in Picture through the player's back-to-tab button, for
	 * the shell to bring the tab and the window forward. Electron does nothing with the button itself.
	 */
	backToTab: "bark:back-to-tab",
	/** The active profile's browsing history, to the command palette's view while it is open. */
	history: "bark:history",
	/**
	 * An extension's worker or page asking, synchronously, whether a tab is the active one of its window and
	 * which window that is (`TabActivity`), from the extensions' preload.
	 */
	tabActivity: "bark:tab-activity",
	/**
	 * A call from an agent's script to one control request (`control/code.ts`), from the hidden page's
	 * preload; it is answered with the request's result or why it failed.
	 */
	codeCall: "bark:code-call",
} as const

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
