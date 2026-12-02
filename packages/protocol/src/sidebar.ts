/** The sidebar's measures, which the shell lays the active tab out by and the UI draws the sidebar by. */

/** The sidebar's width in CSS pixels until the user resizes it: the active tab sits to its right. */
export const SIDEBAR_WIDTH = 260
export const SIDEBAR_MIN_WIDTH = 200
export const SIDEBAR_MAX_WIDTH = 440

export const clampSidebarWidth = (width: number) =>
	Math.round(Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, width)))

/** How long showing or hiding the sidebar takes; the UI's CSS and the shell's tab animation share it. */
export const SIDEBAR_ANIMATION_MS = 260
/** The gap around the active tab, so the window's background frames it. */
export const CONTENT_INSET = 8
