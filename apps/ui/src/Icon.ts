/**
 * The UI's glyphs, the Bark mark and a tab's favicon. Effect UI's HTML vocabulary has no SVG elements, so
 * each glyph is a span classed `icon-<glyph>` (or `mark`), which `Styles.ts` names as the part's `glyph`
 * and Rune draws from the SVGs this app bundles, in the part's ink.
 */
import type { ArchivedTab, Profile, ProfileIcon, Tab } from "@bark/protocol"
import type { Html } from "@effect/ui/html"
import { firstGlyph, titleOf } from "./tabs.ts"
import { NativeClass, nativeAttributes } from "./native-contract.ts"

export type Glyph =
	| "sidebar"
	| "back"
	| "forward"
	| "reload"
	| "plus"
	| "close"
	| "clear"
	| "search"
	| "info"
	| "globe"
	| "pin"
	| "star"
	| "link"
	| "duplicate"
	| "code"
	| "expand"
	| "pip"
	| "switch"
	| "sliders"
	| "check"
	| "share"
	| "camera"
	| "video"
	| "microphone"
	| "location"
	| "bell"
	| "sound"
	| "muted"
	| "zoom"
	| "minus"
	| "lock"
	| "unlocked"
	| "shield"
	| "more"
	| "brush"
	| "import"
	| "sun"
	| "moon"
	| "auto"
	| "sparkle"
	| "shuffle"
	| "chevron-left"
	| "chevron-right"
	| "chevron-up"
	| "chevron-down"
	| "drop"
	| "grain"
	| "key"
	| "puzzle"
	| "downloads"
	| "folder"
	| "folder-open"
	| "pull-request"
	| "agent"
	| "play"
	| "play-solid"
	| "pause-solid"
	| "previous"
	| "next"
	| "skip-back"
	| "skip-forward"
	| "space"
	| "new-tab"
	| "archive"
	| "reopen"
	| "zap"
	| "split"
	| "gear"
	| "private"
	| "chat"
	| "slash"
	| "heart"
	| "update-heart-rim"
	| "update-arrow-strip"
	| "heart-ring"
	| "twinkle"
	| "arrow-right"

export const Icon = <M>(h: Html.H<M>, glyph: Glyph) =>
	h.span.class("icon", `icon-${glyph}`).attr("aria-hidden", "true")

/** A profile's icon: a drawn glyph in the current colour (`.glyph-<name>`), or an emoji. */
export const ProfileIconView = <M>(h: Html.H<M>, icon: ProfileIcon) =>
	icon._tag === "Glyph"
		? h.span.class("icon", "profile-glyph", `glyph-${icon.name}`).attr("aria-hidden", "true")
		: h.span.class("profile-emoji").attr("aria-hidden", "true").children(icon.emoji)

/** A profile's mark: its icon, or for the Private profile the Private glyph, whatever its icon is. */
export const ProfileMark = <M>(h: Html.H<M>, profile: Pick<Profile, "icon" | "private">) =>
	profile.private
		? h.span.class("icon", "profile-glyph", "glyph-private").attr("aria-hidden", "true")
		: ProfileIconView(h, profile.icon)

export const Mark = <M>(h: Html.H<M>) => h.span.class("mark").attr("aria-hidden", "true")

/** The tab's or visited page's favicon, or its title's first letter on a tile while it has none. */
export const Favicon = <M>(h: Html.H<M>, tab: Pick<Tab | ArchivedTab, "title" | "url" | "favicon">) =>
	tab.favicon === null
		? h.span
				.class("favicon placeholder")
				.attr("aria-hidden", "true")
				.children(firstGlyph(titleOf(tab)).toUpperCase())
		: h.img
				.class(NativeClass.favicon)
				.attrs({ src: tab.favicon, alt: "", loading: "lazy" })
				// Where the picture cannot be had, the title's first letter, as the tile shows.
				.attrs(nativeAttributes({ monogram: firstGlyph(titleOf(tab)).toUpperCase() || "•" }))
