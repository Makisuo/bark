import {
	type Backdrop,
	backdropFor,
	DEFAULT_THEME_ID,
	PRESET_THEMES,
	type Theme,
	ThemeId,
	ThemeLook,
} from "@bark/protocol"
import { describe, expect, it } from "vitest"
import {
	activeTheme,
	addThemes,
	deleteTheme,
	editActiveTheme,
	NO_SAVED_THEMES,
	normalize,
	selectTheme,
	setActiveThemeMode,
} from "./themes.ts"

const backdrop: Backdrop = { colors: ["#123456"], intensity: 0.5, grain: 0.1, scheme: "Dark" }

const arcTheme = (id: string, name: string): Theme => ({
	id: ThemeId.make(id),
	name,
	origin: "Arc",
	look: ThemeLook.cases.Fixed.make({ backdrop }),
})

describe("editActiveTheme", () => {
	it("saves an edited preset as a copy and shows the copy", () => {
		const copyId = ThemeId.make("custom-1")
		const edited = editActiveTheme(NO_SAVED_THEMES, backdrop, copyId)
		expect(edited.themeId).toBe(copyId)
		expect(activeTheme(edited)).toMatchObject({ id: copyId, name: "Bark Custom", origin: "Custom" })
		const look = activeTheme(edited).look
		expect(look._tag === "Adaptive" && look.dark).toEqual(backdrop)
		expect(PRESET_THEMES.find((theme) => theme.id === DEFAULT_THEME_ID)).toEqual(
			activeTheme(NO_SAVED_THEMES),
		)
	})

	it("changes one of the user's own themes in place", () => {
		const saved = selectTheme(addThemes(NO_SAVED_THEMES, [arcTheme("arc-a", "A")]), ThemeId.make("arc-a"))
		const changed = { ...backdrop, grain: 0.9 }
		const edited = editActiveTheme(saved, changed, ThemeId.make("unused"))
		expect(edited.themes).toHaveLength(1)
		expect(activeTheme(edited).look).toEqual(ThemeLook.cases.Fixed.make({ backdrop: changed }))
	})

	it("carries an Auto theme's edit over to its other version", () => {
		const edited = editActiveTheme(NO_SAVED_THEMES, backdrop, ThemeId.make("custom-1"))
		const look = activeTheme(edited).look
		expect(look._tag === "Adaptive" && look.light).toEqual(backdropFor(backdrop, "Light"))
	})
})

describe("addThemes", () => {
	it("replaces themes imported before instead of adding copies", () => {
		const first = addThemes(NO_SAVED_THEMES, [arcTheme("arc-a", "A"), arcTheme("arc-b", "B")])
		const again = addThemes(first, [arcTheme("arc-b", "B renamed"), arcTheme("arc-c", "C")])
		expect(again.themes.map(({ name }) => name)).toEqual(["A", "B renamed", "C"])
	})
})

describe("deleteTheme", () => {
	it("goes back to the default theme when the shown one is deleted", () => {
		const saved = selectTheme(addThemes(NO_SAVED_THEMES, [arcTheme("arc-a", "A")]), ThemeId.make("arc-a"))
		expect(deleteTheme(saved, ThemeId.make("arc-a"))).toEqual(NO_SAVED_THEMES)
	})
})

describe("selectTheme and normalize", () => {
	it("ignores an unknown theme and falls back from a missing one", () => {
		expect(selectTheme(NO_SAVED_THEMES, ThemeId.make("nope"))).toEqual(NO_SAVED_THEMES)
		expect(normalize({ themeId: ThemeId.make("gone"), themes: [] }).themeId).toBe(DEFAULT_THEME_ID)
	})
})

describe("setActiveThemeMode", () => {
	it("switches a preset to dark mode in a copy", () => {
		const copyId = ThemeId.make("custom-2")
		const dark = setActiveThemeMode(NO_SAVED_THEMES, "Light", "Dark", copyId)
		expect(dark.themeId).toBe(copyId)
		const look = activeTheme(dark).look
		expect(look._tag === "Fixed" && look.backdrop.scheme).toBe("Dark")
	})
})
