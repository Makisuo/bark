/**
 * Profiles, as Arc's spaces with their own profile: each has its own session (cookies, history, extensions,
 * site permissions), its own Favorites, Pinned and Today tabs, its own icon, and its own theme, which
 * fills the window while it is the active one. The sidebar swipes between them.
 */
import { Schema } from "effect"
import { DEFAULT_THEME_ID, PRESET_THEMES, type ThemeId } from "./theme.ts"

export const ProfileId = Schema.String.pipe(Schema.brand("ProfileId"))
export type ProfileId = typeof ProfileId.Type

/** The profile every browser starts with; its files and session are the ones from before profiles. */
export const DEFAULT_PROFILE_ID = ProfileId.make("default")

/** The drawn icons a profile can have, after Arc's space icons; `styles.css` paints each one. */
export const PROFILE_GLYPHS = [
	"home",
	"briefcase",
	"code",
	"book",
	"heart",
	"star",
	"bolt",
	"leaf",
	"music",
	"gamepad",
	"camera",
	"plane",
	"coffee",
	"flag",
	"moon",
	"sun",
] as const
export const ProfileGlyph = Schema.Literals(PROFILE_GLYPHS)
export type ProfileGlyph = typeof ProfileGlyph.Type

/** The emoji the icon picker offers; any emoji is a valid icon, these are the ones it lists. */
export const PROFILE_EMOJI = [
	"🏠",
	"💼",
	"💻",
	"📚",
	"❤️",
	"⭐️",
	"⚡️",
	"🌿",
	"🎵",
	"🎮",
	"📷",
	"✈️",
	"☕️",
	"🚩",
	"🌙",
	"☀️",
	"🎨",
	"🧪",
	"🛒",
	"💰",
	"🍕",
	"🐶",
	"🌊",
	"🔥",
	"🎓",
	"🧘",
	"🚀",
	"🌸",
	"🍀",
	"👾",
] as const

/** A profile's icon in the bottom bar: one of the drawn glyphs, in its colour, or an emoji. */
export const ProfileIcon = Schema.TaggedUnion({
	Glyph: { name: ProfileGlyph },
	Emoji: { emoji: Schema.String },
})
export type ProfileIcon = typeof ProfileIcon.Type

/** The first glyph no profile has yet, so each new profile starts out looking different. */
export const nextProfileIcon = (taken: ReadonlyArray<ProfileIcon>): ProfileIcon => {
	const used = taken.flatMap((icon) => (icon._tag === "Glyph" ? [icon.name] : []))
	const name = PROFILE_GLYPHS.find((glyph) => !used.includes(glyph)) ?? "star"
	return ProfileIcon.cases.Glyph.make({ name })
}

/** The first preset theme no profile has yet, so a new profile looks different from the others. */
export const nextProfileTheme = (taken: ReadonlyArray<ThemeId>): ThemeId =>
	PRESET_THEMES.find((theme) => !taken.includes(theme.id))?.id ?? DEFAULT_THEME_ID

/** `Profile 2`, `Profile 3`, …: the first such name no profile has. */
export const nextProfileName = (taken: ReadonlyArray<string>): string => {
	let n = taken.length + 1
	while (taken.includes(`Profile ${n}`)) n += 1
	return `Profile ${n}`
}

/**
 * The profile `step` places from `index` among `count`, or `null` past either end: swiping stops at the
 * first and the last profile rather than wrapping around, as Arc's does.
 */
export const profileStep = (index: number, count: number, step: number): number | null => {
	const next = index + step
	return next < 0 || next >= count ? null : next
}
