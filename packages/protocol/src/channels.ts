/** The IPC channel names. Its own module, so the sandboxed preload can import it without Effect. */
export const Channel = {
	state: "bark:state",
	command: "bark:command",
	uiRequest: "bark:ui-request",
	ready: "bark:ready",
} as const
