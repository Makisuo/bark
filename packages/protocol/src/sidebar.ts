/** The sidebar's measures, which the shell lays the active tab out by and the UI draws the sidebar by. */
import { Schema } from "effect"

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
/**
 * The top bar's height: navigation and the address, as Dia's, on top of the page and in its colour, so
 * the two read as one card. It starts at the page's inset from the window's top, and the page under it.
 * At 34px its middle is on the traffic lights' (25px down).
 */
export const TOP_BAR_HEIGHT = 34

/**
 * Where navigation and the address are: at the top of the sidebar, as Arc has them, or in a bar on top of
 * the page and in its colour, as Dia has them. Chosen with Switch Address Bar Layout, and kept.
 */
export const AddressBarPlace = Schema.Literals(["Sidebar", "TopBar"])
export type AddressBarPlace = typeof AddressBarPlace.Type

/** Where the page's top edge is in the window: under the top bar, or at the inset with none. */
export const pageTopOf = (place: AddressBarPlace) =>
	place === "TopBar" ? CONTENT_INSET + TOP_BAR_HEIGHT : CONTENT_INSET
