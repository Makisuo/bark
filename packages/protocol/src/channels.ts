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
} as const
