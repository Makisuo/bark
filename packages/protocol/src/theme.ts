/**
 * Themes, after Arc's space themes: the window's colour behind the sidebar and around the active tab. A
 * theme is one to three colours (one fills the window, more blend as a gradient), how strongly they show
 * against a plain neutral, film grain, and whether the sidebar draws light or dark on
 * them. Like Arc's, a theme is `Fixed` (the same in light and dark mode) or `Adaptive` (one look for each).
 * Arc's own themes import into this shape (`apps/shell/src/arc-themes.ts`).
 */
import { Match, Schema } from "effect"

export const ThemeId = Schema.String.pipe(Schema.brand("ThemeId"))
export type ThemeId = typeof ThemeId.Type

/** A colour as lowercase `#rrggbb`. */
export const ThemeColor = Schema.String.check(Schema.isPattern(/^#[0-9a-f]{6}$/))
export type ThemeColor = typeof ThemeColor.Type

const Fraction = Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 1 }))

/** The appearance the sidebar draws in on a backdrop: dark text on a `Light` one, light text on `Dark`. */
export const Scheme = Schema.Literals(["Light", "Dark"])
export type Scheme = typeof Scheme.Type

export const MAX_THEME_COLORS = 3

export const Backdrop = Schema.Struct({
	colors: Schema.Array(ThemeColor).check(Schema.isBetweenLength(1, MAX_THEME_COLORS)),
	/**
	 * How much of its colours the theme shows, as Arc's `intensityFactor`: from 0, the scheme's plain
	 * near-white or near-black, to 1, the colours as picked. The window is solid either way.
	 */
	intensity: Fraction,
	/** Film grain over the colours, from 0 (none) to 1. */
	grain: Fraction,
	scheme: Scheme,
})
export type Backdrop = typeof Backdrop.Type

export const ThemeLook = Schema.TaggedUnion({
	/** One backdrop whatever the system's appearance. */
	Fixed: { backdrop: Backdrop },
	/** A backdrop for the system's light mode and one for its dark mode. */
	Adaptive: { light: Backdrop, dark: Backdrop },
})
export type ThemeLook = typeof ThemeLook.Type

/** Where a theme came from: Bark's own presets, one the user made, or a space's theme imported from Arc. */
export const ThemeOrigin = Schema.Literals(["Preset", "Custom", "Arc"])
export type ThemeOrigin = typeof ThemeOrigin.Type

export const Theme = Schema.Struct({
	id: ThemeId,
	name: Schema.String,
	origin: ThemeOrigin,
	look: ThemeLook,
})
export type Theme = typeof Theme.Type

/** The backdrop a theme shows while the system is in `appearance`. */
export const backdropOf = (theme: Theme, appearance: Scheme): Backdrop =>
	ThemeLook.match(theme.look, {
		Fixed: ({ backdrop }) => backdrop,
		Adaptive: ({ light, dark }) =>
			Match.value(appearance).pipe(
				Match.when("Light", () => light),
				Match.when("Dark", () => dark),
				Match.exhaustive,
			),
	})

const preset = (id: string, name: string, look: ThemeLook): Theme => ({
	id: ThemeId.make(id),
	name,
	origin: "Preset",
	look,
})

const backdrop = (colors: ReadonlyArray<ThemeColor>, scheme: Scheme, intensity = 1, grain = 0): Backdrop => ({
	colors,
	intensity,
	grain,
	scheme,
})

/** Bark's own warm cedar backdrop. */
export const DEFAULT_THEME = preset(
	"bark",
	"Bark",
	ThemeLook.cases.Adaptive.make({
		light: backdrop(["#f8e2cf", "#eec2a2"], "Light"),
		dark: backdrop(["#3b2318", "#26150f"], "Dark"),
	}),
)

export const DEFAULT_THEME_ID = DEFAULT_THEME.id

/** Bark's own themes, always there and never edited in place: editing one saves a copy. */
export const PRESET_THEMES: ReadonlyArray<Theme> = [
	DEFAULT_THEME,
	preset(
		"sky",
		"Sky",
		ThemeLook.cases.Adaptive.make({
			light: backdrop(["#dcebfb", "#b7d0f4"], "Light"),
			dark: backdrop(["#1b2a40", "#111a2a"], "Dark"),
		}),
	),
	preset(
		"moss",
		"Moss",
		ThemeLook.cases.Adaptive.make({
			light: backdrop(["#e3ecd6", "#c3d6ad"], "Light", 1, 0.3),
			dark: backdrop(["#24301c", "#161e11"], "Dark", 1, 0.3),
		}),
	),
	preset(
		"lilac",
		"Lilac",
		ThemeLook.cases.Fixed.make({ backdrop: backdrop(["#e9dcf7", "#f6d9e6", "#d9e3fa"], "Light") }),
	),
	preset(
		"dusk",
		"Dusk",
		ThemeLook.cases.Fixed.make({ backdrop: backdrop(["#3a2a5c", "#7a3b5e"], "Dark", 1, 0.4) }),
	),
	preset(
		"graphite",
		"Graphite",
		ThemeLook.cases.Fixed.make({ backdrop: backdrop(["#2b2b2e"], "Dark", 0.8) }),
	),
	preset(
		"rose",
		"Rose",
		ThemeLook.cases.Adaptive.make({
			light: backdrop(["#fbdfe6", "#f2bfcd"], "Light"),
			dark: backdrop(["#3d1a25", "#251017"], "Dark"),
		}),
	),
	preset(
		"mint",
		"Mint",
		ThemeLook.cases.Adaptive.make({
			light: backdrop(["#dbf4ea", "#b4e4d2"], "Light"),
			dark: backdrop(["#12352b", "#0b211b"], "Dark"),
		}),
	),
	preset(
		"ocean",
		"Ocean",
		ThemeLook.cases.Adaptive.make({
			light: backdrop(["#d4eef7", "#aad5ee", "#cadcfa"], "Light"),
			dark: backdrop(["#0f2e3c", "#0c1f33", "#152342"], "Dark"),
		}),
	),
	preset(
		"sunset",
		"Sunset",
		ThemeLook.cases.Adaptive.make({
			light: backdrop(["#fde3c9", "#f8c6cb", "#e9cff2"], "Light", 1, 0.2),
			dark: backdrop(["#47261c", "#3c1d33", "#251838"], "Dark", 1, 0.2),
		}),
	),
	preset(
		"lemon",
		"Lemon",
		ThemeLook.cases.Adaptive.make({
			light: backdrop(["#fbf4cc", "#f2e3a2"], "Light"),
			dark: backdrop(["#37321a", "#221f10"], "Dark"),
		}),
	),
	preset(
		"berry",
		"Berry",
		ThemeLook.cases.Adaptive.make({
			light: backdrop(["#f2d8ef", "#dcc6f3"], "Light"),
			dark: backdrop(["#3b1939", "#241533"], "Dark"),
		}),
	),
	preset(
		"sand",
		"Sand",
		ThemeLook.cases.Adaptive.make({
			light: backdrop(["#f2e8d8", "#e2d2b6"], "Light", 1, 0.35),
			dark: backdrop(["#302a22", "#1d1a15"], "Dark", 1, 0.35),
		}),
	),
	preset(
		"candy",
		"Candy",
		ThemeLook.cases.Fixed.make({ backdrop: backdrop(["#d8e7fc", "#f7d7eb", "#fbe9d4"], "Light") }),
	),
	preset(
		"paper",
		"Paper",
		ThemeLook.cases.Fixed.make({ backdrop: backdrop(["#f4f1eb", "#ebe6dc"], "Light", 1, 0.45) }),
	),
	preset(
		"midnight",
		"Midnight",
		ThemeLook.cases.Fixed.make({ backdrop: backdrop(["#161c32", "#0b0f1d"], "Dark") }),
	),
	preset(
		"aurora",
		"Aurora",
		ThemeLook.cases.Fixed.make({
			backdrop: backdrop(["#113b3a", "#1d2a57", "#3a1f4f"], "Dark", 1, 0.25),
		}),
	),
	preset(
		"ember",
		"Ember",
		ThemeLook.cases.Fixed.make({ backdrop: backdrop(["#4b1e12", "#2b0f15"], "Dark", 1, 0.3) }),
	),
]

/**
 * The Private profile's theme: near-black in light and dark mode alike, so a private window is never
 * mistaken for another. It is not a preset: the theme pickers leave it out, and no other profile takes it.
 */
export const PRIVATE_THEME: Theme = {
	id: ThemeId.make("private"),
	name: "Private",
	origin: "Preset",
	look: ThemeLook.cases.Fixed.make({ backdrop: backdrop(["#26222e", "#131118"], "Dark", 1, 0.35) }),
}

export const PRIVATE_THEME_ID = PRIVATE_THEME.id

/** The themes a profile can be given, in the pickers: all but the Private profile's. */
export const pickableThemes = (themes: ReadonlyArray<Theme>): ReadonlyArray<Theme> =>
	themes.filter((theme) => theme.id !== PRIVATE_THEME_ID)

/**
 * How solid the window's backdrop is drawn, behind the sidebar and around the page: 1 is solid, and less
 * lets the desktop show through it. Pages themselves stay solid. Never so clear that the sidebar's text
 * loses what it sits on.
 */
export const MIN_WINDOW_OPACITY = 0.3

export const clampWindowOpacity = (opacity: number) =>
	Math.round(Math.min(1, Math.max(MIN_WINDOW_OPACITY, opacity)) * 100) / 100

/**
 * Whether the window can show what is behind it: `Live` now (macOS's blur, Windows 11's acrylic, a Linux
 * window made transparent at launch), `AfterRestart` on Linux, whose window is only made transparent as it
 * opens, or `Unsupported` (Windows before 11 22H2, which has no backdrop to draw behind it).
 */
export const WindowTranslucency = Schema.Literals(["Live", "AfterRestart", "Unsupported"])
export type WindowTranslucency = typeof WindowTranslucency.Type
