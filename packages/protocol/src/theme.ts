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
		light: backdrop(["#f6dac1", "#edb197"], "Light"),
		dark: backdrop(["#593622", "#3d1b14"], "Dark"),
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
			light: backdrop(["#c8dff9", "#a0afee"], "Light"),
			dark: backdrop(["#24416b", "#191d43"], "Dark"),
		}),
	),
	preset(
		"moss",
		"Moss",
		ThemeLook.cases.Adaptive.make({
			light: backdrop(["#d3e7c6", "#9fd1a7"], "Light", 1, 0.3),
			dark: backdrop(["#3a502b", "#193422"], "Dark", 1, 0.3),
		}),
	),
	preset(
		"lilac",
		"Lilac",
		ThemeLook.cases.Fixed.make({ backdrop: backdrop(["#e0c9f7", "#f6cbe0", "#c9d9f7"], "Light") }),
	),
	preset(
		"dusk",
		"Dusk",
		ThemeLook.cases.Fixed.make({ backdrop: backdrop(["#482d76", "#762d52"], "Dark", 1, 0.4) }),
	),
	preset(
		"graphite",
		"Graphite",
		ThemeLook.cases.Fixed.make({ backdrop: backdrop(["#2d2d2f", "#1d1d20"], "Dark", 1, 0.2) }),
	),
	preset(
		"rose",
		"Rose",
		ThemeLook.cases.Adaptive.make({
			light: backdrop(["#f9c8d4", "#eea0a6"], "Light"),
			dark: backdrop(["#602433", "#3f182b"], "Dark"),
		}),
	),
	preset(
		"mint",
		"Mint",
		ThemeLook.cases.Adaptive.make({
			light: backdrop(["#c2f0df", "#94dbd5"], "Light"),
			dark: backdrop(["#1c5441", "#123336"], "Dark"),
		}),
	),
	preset(
		"ocean",
		"Ocean",
		ThemeLook.cases.Adaptive.make({
			light: backdrop(["#bee6f4", "#97c2ed", "#c1cef6"], "Light"),
			dark: backdrop(["#1c4e5f", "#152a47", "#222659"], "Dark"),
		}),
	),
	preset(
		"sunset",
		"Sunset",
		ThemeLook.cases.Adaptive.make({
			light: backdrop(["#fbdbbb", "#f7b6c0", "#e6c6f1"], "Light", 1, 0.2),
			dark: backdrop(["#633721", "#4f2234", "#331f47"], "Dark", 1, 0.2),
		}),
	),
	preset(
		"lemon",
		"Lemon",
		ThemeLook.cases.Adaptive.make({
			light: backdrop(["#f9f1b8", "#f2ce88"], "Light"),
			dark: backdrop(["#4f4722", "#322615"], "Dark"),
		}),
	),
	preset(
		"berry",
		"Berry",
		ThemeLook.cases.Adaptive.make({
			light: backdrop(["#efc8e8", "#d1b6ed"], "Light"),
			dark: backdrop(["#56254e", "#2e1c40"], "Dark"),
		}),
	),
	preset(
		"sand",
		"Sand",
		ThemeLook.cases.Adaptive.make({
			light: backdrop(["#eee4d3", "#dac3a9"], "Light", 1, 0.35),
			dark: backdrop(["#3c352a", "#231f1a"], "Dark", 1, 0.35),
		}),
	),
	preset(
		"candy",
		"Candy",
		ThemeLook.cases.Fixed.make({ backdrop: backdrop(["#c6dcfa", "#f7c9e4", "#fce5c5"], "Light") }),
	),
	preset(
		"paper",
		"Paper",
		ThemeLook.cases.Fixed.make({ backdrop: backdrop(["#f4f1eb", "#ebe6dc"], "Light", 1, 0.45) }),
	),
	preset(
		"midnight",
		"Midnight",
		ThemeLook.cases.Fixed.make({ backdrop: backdrop(["#181e3f", "#0b0d22"], "Dark", 1, 0.15) }),
	),
	preset(
		"aurora",
		"Aurora",
		ThemeLook.cases.Fixed.make({
			backdrop: backdrop(["#195752", "#1f2e5c", "#462259"], "Dark", 1, 0.25),
		}),
	),
	preset(
		"ember",
		"Ember",
		ThemeLook.cases.Fixed.make({ backdrop: backdrop(["#622b18", "#2e0f17"], "Dark", 1, 0.3) }),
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
