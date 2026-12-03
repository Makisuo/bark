/** The IPC channel names. Its own module, so the sandboxed preload can import it without Effect. */
export const Channel = {
	state: "bark:state",
	command: "bark:command",
	ready: "bark:ready",
	/** A tab's page reporting its media (`MediaReport`), from the tabs' preload. */
	media: "bark:media",
	/** The shell asking a tab's page to play, pause or skip (`MediaAction`). */
	mediaAction: "bark:media-action",
} as const
