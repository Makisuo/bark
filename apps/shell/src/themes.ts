/**
 * The user's themes, which the shell keeps in `themes.json` in the profile: the ones they made by editing
 * a preset, those imported from Arc, and which theme the window shows. The presets themselves are in
 * `@bark/protocol` and never saved.
 */
import {
	type Backdrop,
	backdropOf,
	DEFAULT_THEME,
	DEFAULT_THEME_ID,
	PRESET_THEMES,
	PRIVATE_THEME,
	type Scheme,
	Theme,
	ThemeId,
	type ThemeMode,
	withEditedBackdrop,
	withMode,
} from "@bark/protocol"
import { Schema } from "effect"

export const SavedThemes = Schema.Struct({ themeId: ThemeId, themes: Schema.Array(Theme) })
export type SavedThemes = typeof SavedThemes.Type

export const NO_SAVED_THEMES: SavedThemes = { themeId: DEFAULT_THEME_ID, themes: [] }

/**
 * Every theme: the presets, the Private profile's (which the pickers leave out), then the user's own in the
 * order they were added.
 */
export const allThemes = (saved: SavedThemes): ReadonlyArray<Theme> => [
	...PRESET_THEMES,
	PRIVATE_THEME,
	...saved.themes,
]

/** The theme the window shows: the selected one, or the default when it is gone. */
export const activeTheme = (saved: SavedThemes): Theme =>
	allThemes(saved).find((theme) => theme.id === saved.themeId) ?? DEFAULT_THEME

/** A saved file that names a theme it no longer has falls back to the default. */
export const normalize = (saved: SavedThemes): SavedThemes =>
	allThemes(saved).some((theme) => theme.id === saved.themeId)
		? saved
		: { ...saved, themeId: DEFAULT_THEME_ID }

export const selectTheme = (saved: SavedThemes, id: ThemeId): SavedThemes =>
	allThemes(saved).some((theme) => theme.id === id) ? { ...saved, themeId: id } : saved

/**
 * Changes the active theme with `change`. A preset stays as it is: the change goes to a copy of it,
 * `newId`, which is then the active theme, so the next change goes to the copy.
 */
const changeActiveTheme = (
	saved: SavedThemes,
	change: (theme: Theme) => Theme,
	newId: ThemeId,
): SavedThemes => {
	const theme = activeTheme(saved)
	if (theme.origin === "Preset") {
		const copy: Theme = { ...change(theme), id: newId, name: `${theme.name} Custom`, origin: "Custom" }
		return { themeId: newId, themes: [...saved.themes, copy] }
	}
	return { ...saved, themes: saved.themes.map((each) => (each.id === theme.id ? change(each) : each)) }
}

/**
 * Gives the active theme `backdrop` where it shows now, as `changeActiveTheme` does; an `Auto` theme's
 * other version follows (`withEditedBackdrop`).
 */
export const editActiveTheme = (saved: SavedThemes, backdrop: Backdrop, newId: ThemeId): SavedThemes =>
	changeActiveTheme(saved, (theme) => withEditedBackdrop(theme, backdrop), newId)

/** Makes the active theme light, dark or follow the system, from the backdrop it shows now. */
export const setActiveThemeMode = (
	saved: SavedThemes,
	appearance: Scheme,
	mode: ThemeMode,
	newId: ThemeId,
): SavedThemes =>
	changeActiveTheme(saved, (theme) => withMode(theme, backdropOf(theme, appearance), mode), newId)

/** Deletes one of the user's themes; the window goes back to the default if it was showing it. */
export const deleteTheme = (saved: SavedThemes, id: ThemeId): SavedThemes => ({
	themeId: saved.themeId === id ? DEFAULT_THEME_ID : saved.themeId,
	themes: saved.themes.filter((theme) => theme.id !== id),
})

/** Adds imported themes; one imported before is replaced in its place, so importing again adds no copies. */
export const addThemes = (saved: SavedThemes, imported: ReadonlyArray<Theme>): SavedThemes => {
	const byId = new Map(imported.map((theme) => [theme.id, theme]))
	const kept = saved.themes.map((theme) => byId.get(theme.id) ?? theme)
	const known = new Set(saved.themes.map((theme) => theme.id))
	return { ...saved, themes: [...kept, ...imported.filter((theme) => !known.has(theme.id))] }
}
