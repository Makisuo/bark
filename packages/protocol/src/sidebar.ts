/** The sidebar's measures, which the shell lays the active tab out by and the UI draws the sidebar by. */
import { Match, Schema } from "effect"

/** The sidebar's width in CSS pixels until the user resizes it: the active tab sits to its right. */
export const SIDEBAR_WIDTH = 260
/** Arc's range for a drag of the sidebar's edge (Arc 1.17x, read by Cra from its binary). */
export const SIDEBAR_MIN_WIDTH = 164
export const SIDEBAR_MAX_WIDTH = 500
/**
 * The width a slow drag of the edge snaps to and a double click on it gives: where four 47 wide Favorites
 * fit (8 + 4 × 47 + 3 × 8 + 8), Arc's own.
 */
export const SIDEBAR_SNAP_WIDTH = 228
/** Under this width the header's buttons are ← → ••• in 28 boxes, with no sidebar toggle, as Arc's. */
export const SIDEBAR_NARROW_BELOW = 212

export const clampSidebarWidth = (width: number) =>
	Math.round(Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, width)))

/** How long showing or hiding the sidebar takes; the UI's CSS and the shell's tab animation share it. */
export const SIDEBAR_ANIMATION_MS = 260
/** The gap around the active tab, so the window's background frames it. */
export const CONTENT_INSET = 8
/**
 * The top bar's height: navigation and the address, as Dia's, on top of the page and in its colour, so
 * the two read as one card. It starts at the page's inset from the window's top, and the page under it.
 * At 34px its middle is on the traffic lights' (25px down).
 */
export const TOP_BAR_HEIGHT = 34
/**
 * The unified top chrome bar's height (Windows and Linux): a full-width translucent strip in the theme's
 * colour carrying navigation, a centred address pill and the window's caption buttons, with the sidebar
 * and the page starting flush underneath it.
 */
export const UNIFIED_BAR_HEIGHT = CONTENT_INSET + TOP_BAR_HEIGHT

/**
 * Where navigation and the address are: at the top of the sidebar, as Arc has them, in a bar on top of
 * the page and in its colour, as Dia has them, or in a full-width translucent top bar across the window
 * (Windows and Linux only). Chosen with Switch Address Bar Layout or Settings, and kept.
 */
export const AddressBarPlace = Schema.Literals(["Sidebar", "TopBar", "Unified"])
export type AddressBarPlace = typeof AddressBarPlace.Type

/** Clamps a stored or requested address bar layout to what this platform allows (`Unified` is off macOS). */
export const normalizeAddressBar = (place: AddressBarPlace, allowUnified: boolean): AddressBarPlace =>
	!allowUnified && place === "Unified" ? "Sidebar" : place

/** The next address bar layout when cycling with Switch Address Bar Layout. */
export const nextAddressBar = (current: AddressBarPlace, allowUnified: boolean): AddressBarPlace =>
	Match.value(normalizeAddressBar(current, allowUnified)).pipe(
		Match.when("Sidebar", () => "TopBar" as const),
		Match.when("TopBar", () => (allowUnified ? ("Unified" as const) : ("Sidebar" as const))),
		Match.when("Unified", () => "Sidebar" as const),
		Match.exhaustive,
	)

/** Where the page's top edge is in the window: under a top bar, or at the inset with none. */
export const pageTopOf = (place: AddressBarPlace) =>
	Match.value(place).pipe(
		Match.when("Sidebar", () => CONTENT_INSET),
		Match.when("TopBar", () => CONTENT_INSET + TOP_BAR_HEIGHT),
		Match.when("Unified", () => UNIFIED_BAR_HEIGHT),
		Match.exhaustive,
	)
