/**
 * Themes, after Arc's space themes: the window's colour behind the sidebar and around the active tab. A
 * theme is one to three colours (one fills the window, more blend as a gradient), how strongly they cover
 * the desktop showing through the window, film grain, and whether the sidebar draws light or dark on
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
	/** How much the colours cover the desktop behind the window, from 0 (mostly glass) to 1 (solid). */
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

/** The theme with the backdrop it shows in `appearance` replaced: what editing it in the theme panel does. */
export const withBackdrop = (theme: Theme, appearance: Scheme, backdrop: Backdrop): Theme => ({
	...theme,
	look: ThemeLook.match(theme.look, {
		Fixed: () => ThemeLook.cases.Fixed.make({ backdrop }),
		Adaptive: ({ light, dark }) =>
			appearance === "Light"
				? ThemeLook.cases.Adaptive.make({ light: backdrop, dark })
				: ThemeLook.cases.Adaptive.make({ light, dark: backdrop }),
	}),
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

/** Bark's own: the cedar and amber of the mark (`assets/brand/README.md`). */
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
]
