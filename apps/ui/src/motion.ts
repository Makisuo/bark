/** Motion and timing that the sidebar and the overlays share. */

/**
 * Whether the user asked the system for less motion. It follows the setting live: read `matches` each time
 * it matters, and listen for `change` to hear it turn.
 */
export const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)")

/**
 * How long a button that copied or did its thing shows its check, as Arc's copy button does: the address
 * bar's copy button and the site controls' top row.
 */
export const CHECK_MS = 1500
