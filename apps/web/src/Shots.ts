/**
 * Bark, photographed. Every picture of the browser on the page is the browser itself: `scripts/shots`
 * starts this workspace's Bark on made-up sites, has an agent open three tabs in it, and takes the
 * window's picture with macOS's own `screencapture`, in each theme the page offers and in light and dark.
 * The pictures are in `public/shots`, at two image pixels a point.
 *
 * `shots.json` holds the size of each picture that is a piece of the window, as `scripts/shots` cut it.
 */
import type { Html } from "@effect/ui/html"
import { Schema } from "effect"
import sizes from "./shots.json" with { type: "json" }

/** The presets the window was photographed in, from Bark's own (`packages/protocol/src/theme.ts`). */
export const ThemeName = Schema.Literals(["bark", "sky", "moss", "rose", "ocean", "sunset"])
export type ThemeName = typeof ThemeName.Type

export const THEMES: ReadonlyArray<readonly [ThemeName, string]> = [
	["bark", "Bark"],
	["sky", "Sky"],
	["moss", "Moss"],
	["rose", "Rose"],
	["ocean", "Ocean"],
	["sunset", "Sunset"],
]

/** The window as photographed, in points. */
const WINDOW = { width: 1120, height: 700 }

type Scheme = "light" | "dark"

const shotUrl = (name: string, scheme: Scheme) => `shots/${name}-${scheme}.webp`

/** The picture of the window in `theme`, which the page's head asks for early. */
export const windowUrl = (theme: ThemeName, scheme: Scheme) => shotUrl(`window-${theme}`, scheme)

/** A picture in the scheme the reader's system is in. */
const Picture = <M>(
	h: Html.H<M>,
	name: string,
	size: { readonly width: number; readonly height: number },
	alt: string,
) =>
	h.picture.children(
		h.source.attrs({ media: "(prefers-color-scheme: dark)", srcset: shotUrl(name, "dark") }),
		h.img.attrs({
			src: shotUrl(name, "light"),
			width: String(size.width),
			height: String(size.height),
			alt,
		}),
	)

export const WindowShot = <M>(h: Html.H<M>, theme: ThemeName) =>
	Picture(
		h,
		`window-${theme}`,
		WINDOW,
		"Bark's window. The sidebar holds Favorites, pinned tabs with a folder, and today's tabs: a group of three an agent is working in, each marked, then the notes that are on screen. At the sidebar's foot a bar reads Agent connected, 3 tabs, with a Stop button.",
	).class("win")

/** The agent's group in the sidebar, over the tab that is on screen. */
export const TabsShot = <M>(h: Html.H<M>) =>
	Picture(
		h,
		"tabs",
		sizes.tabs,
		"The sidebar: a group named Lisbon research with three tabs, each marked as an agent's, above your own tab, Lisbon in April.",
	).class("piece")

/** The bar at the sidebar's foot while an agent is connected. */
export const StopShot = <M>(h: Html.H<M>) =>
	Picture(
		h,
		"stop",
		sizes.stop,
		"The bar at the sidebar's foot: Agent connected, 3 tabs, and a Stop button.",
	).class("piece")

/** The question Bark asks before an agent types into a password field. */
export const AskShot = <M>(h: Html.H<M>) =>
	Picture(
		h,
		"ask",
		sizes.ask,
		"Bark's question: Type into a password or card field? On accounts.example. An agent connected over Bark's control socket is asking. Unanswered, this is refused in a minute. The answers are Allow Once, Allow Until Stopped and Deny.",
	).class("piece", "ask")
