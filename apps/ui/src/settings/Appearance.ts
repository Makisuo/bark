/** Settings ▸ Appearance: light or dark, the window's opacity, the app icon and the profile's theme. */
import {
	ActionId,
	APP_ICONS,
	AppIcon,
	BrowserState,
	MIN_WINDOW_OPACITY,
	modeOf,
	pickableThemes,
	ShellCommand,
	supports,
	type Theme,
	ThemeId,
	ThemeMode,
} from "@bark/protocol"
import { Component, UiSchema } from "@effect/ui"
import type { IconName } from "../tessera/vocabulary.ts"
import { Match, Schema } from "effect"
import { barkScreen } from "../tessera/screen.ts"
import { isMac } from "../keys.ts"
import { runAction, send, SendShellCommand } from "../SendShellCommand.ts"
import { ThemeSwatch } from "../tessera/extensions.ts"
import { shownTheme } from "../theme.ts"
import { foundSetting, scrolledTo } from "./signals.ts"
import {
	activeProfileOf,
	SettingRow,
	TsActionButton,
	TsGroup,
	TsPage,
	TsRow,
	TsSegmented,
	TsSwitch,
} from "./ts-parts.ts"
import { settingsStyles } from "../design/index.ts"

const AppearanceMessage = UiSchema.TaggedEnum({
	FoundSetting: { title: Schema.String },
	ClickedAction: { id: ActionId },
	ClickedTheme: { id: ThemeId },
	ClickedDeleteTheme: { id: ThemeId },
	ClickedThemeMode: { mode: ThemeMode },
	ClickedAppIcon: { icon: AppIcon },
	ChangedWindowOpacity: { opacity: Schema.Finite },
	ClickedDarkenInDarkAppearance: { enabled: Schema.Boolean },
})

const AppearanceDef = barkScreen({
	name: "AppearanceSettings",
	props: BrowserState,
	model: Schema.Struct({}),
	message: AppearanceMessage,
})
type H = Component.Helper<typeof AppearanceDef>

const clicked = (id: ActionId) => AppearanceMessage.ClickedAction({ id })

const MODES: ReadonlyArray<{ readonly value: ThemeMode; readonly label: string; readonly icon: IconName }> = [
	{ value: "Auto", label: "Auto", icon: "dashboard" },
	{ value: "Light", label: "Light", icon: "sun" },
	{ value: "Dark", label: "Dark", icon: "moon" },
]

const ThemeCard = (h: H, theme: Theme, browser: BrowserState) => {
	const selected = theme.id === browser.themeId
	return h.item
		.group()
		.key(theme.id)
		.title(theme.name)
		.selected(selected)
		.leading(h.extension(ThemeSwatch, { themeId: theme.id }))
		.actions(
			theme.origin !== "Preset" &&
				h.button
					.style(settingsStyles.themeDelete)
					.variant("ghost")
					.icon("close")
					.iconOnly()
					.label(`Delete ${theme.name}`)
					.on("press", () => AppearanceMessage.ClickedDeleteTheme({ id: theme.id })),
		)
		.on("press", () => AppearanceMessage.ClickedTheme({ id: theme.id }))
}

/** What the window opacity's row says: what it does, or why the desktop does not show through yet. */
const windowOpacityDetail = (browser: BrowserState) =>
	Match.value(browser.windowTranslucency).pipe(
		Match.when("Unsupported", () =>
			browser.platform !== "win32"
				? "This build of Bark cannot show the desktop through its window yet."
				: "Seeing through the window needs Windows 11, version 22H2 or later.",
		),
		Match.when("AfterRestart", () =>
			browser.windowOpacity < 1
				? "Quit and open Bark again to see through the window."
				: "How much of the desktop shows behind the sidebar. Takes effect when Bark next opens.",
		),
		Match.when("Live", () => "Adjust how much of your desktop shows through the sidebar."),
		Match.exhaustive,
	)

const WindowOpacity = (h: H, browser: BrowserState) => {
	const percent = Math.round(browser.windowOpacity * 100)
	const unsupported = browser.windowTranslucency === "Unsupported"
	return h.slider
		.label("Window opacity")
		.min(Math.round(MIN_WINDOW_OPACITY * 100))
		.max(100)
		.step(5)
		.value(percent)
		.valueText(`${percent}%`)
		.disabled(unsupported)
		.on("change", ({ value }) => AppearanceMessage.ChangedWindowOpacity({ opacity: value / 100 }))
}

/**
 * The picture of an app icon in Settings: the alternates' renders, and Bark's own in the system's light or
 * dark, as the Dock shows it. Rendered from the Icon Composer documents by `scripts/app-icons.sh`.
 */
export const appIconPicture = (icon: AppIcon, appearance: BrowserState["appearance"]) =>
	`./app-icons/${icon === "Default" && appearance === "Dark" ? "Default-Dark" : icon}.webp`

/** What the chosen icon is called: Bark's own is plain Bark, the others Bark and their name. */
export const appIconTitle = (icon: AppIcon) => {
	const name = APP_ICONS.find((each) => each.id === icon)?.name ?? "Bark"
	return icon === "Default" ? name : `Bark ${name}`
}

/** On macOS, which icon the Dock shows: the chosen one large, and every one to pick from beneath it. */
const AppIconGroup = (h: H, browser: BrowserState) => {
	if (!supports(browser, "AppIcon")) return null
	const chosen = browser.appIcon
	return h.section
		.appearance("sidebar")
		.title("App icon")
		.ref(SettingRow.at("App icon"))
		.children(
			h.frame.surface("card").children(
				h.stack
					.style(settingsStyles.cardRow())
					.axis("horizontal")
					.align("center")
					.children(
						h.image
							.style(settingsStyles.appIconHero)
							.key(chosen)
							.src(appIconPicture(chosen, browser.appearance))
							.width(64)
							.height(64),
						h.stack
							.density("tight")
							.children(
								h.text.strong().children(appIconTitle(chosen)),
								h.text.tone("muted").children("Shown in the Dock and app switcher."),
							),
						h.spacer,
						h.button
							.variant("secondary")
							.disabled(chosen === "Default")
							.label("Use default")
							.on("press", () => AppearanceMessage.ClickedAppIcon({ icon: "Default" })),
					),
				h.choiceGroup
					.appearance("cards")
					.label("App icon")
					.labelHidden()
					.options(
						APP_ICONS.map(({ id, name }) => ({
							value: id,
							label: name,
							image: appIconPicture(id, browser.appearance),
						})),
					)
					.selected([chosen])
					.on("change", ({ selected }) => {
						const icon = APP_ICONS.find((each) => each.id === selected[0])?.id
						return icon === undefined ? undefined : AppearanceMessage.ClickedAppIcon({ icon })
					}),
			),
		)
}

export const AppearanceSettings = AppearanceDef.make({
	init: () => ({}),
	update: {
		FoundSetting: ($, { title }) => $.run(scrolledTo(title)),
		ClickedAction: ($, { id }) => $.run(runAction(id)),
		ClickedTheme: ($, { id }) => $.run(send(ShellCommand.cases.SelectTheme.make({ id }))),
		ClickedDeleteTheme: ($, { id }) => $.run(send(ShellCommand.cases.DeleteTheme.make({ id }))),
		ClickedThemeMode: ($, { mode }) => $.run(send(ShellCommand.cases.SetThemeMode.make({ mode }))),
		ClickedAppIcon: ($, { icon }) =>
			$.props.appIcon === icon ? $.model : $.run(send(ShellCommand.cases.SetAppIcon.make({ icon }))),
		ChangedWindowOpacity: ($, { opacity }) =>
			$.run(send(ShellCommand.cases.SetWindowOpacity.make({ opacity }))),
		ClickedDarkenInDarkAppearance: ($, { enabled }) =>
			$.run(send(ShellCommand.cases.SetDarkenInDarkAppearance.make({ enabled }))),
	},
	subscriptions: () => [foundSetting((title) => AppearanceMessage.FoundSetting({ title }))],
	view: (h) => {
		const browser = h.props
		const { theme } = shownTheme(browser)
		const profile = activeProfileOf(browser)
		return TsPage(h).children(
			TsGroup(h, null, [
				TsRow(
					h,
					"Mode",
					"Auto follows your system settings.",
					TsSegmented(h, "Mode", MODES, modeOf(theme), (mode) =>
						AppearanceMessage.ClickedThemeMode({ mode }),
					),
				),
				TsRow(h, "Window opacity", windowOpacityDetail(browser), WindowOpacity(h, browser)),
				supports(browser, "AutoDarkMode") &&
					TsRow(
						h,
						"Darken sites in Dark appearance",
						`While your ${isMac(browser) ? "Mac" : "system"} is in Dark appearance, draws dark the sites you have not set in their site controls.`,
						TsSwitch(
							h,
							"Darken sites in Dark appearance",
							browser.darkenInDarkAppearance,
							(enabled) => AppearanceMessage.ClickedDarkenInDarkAppearance({ enabled }),
						),
					),
				TsRow(
					h,
					"Edit theme",
					"Adjust colours, intensity and grain.",
					TsActionButton(h, browser, "EditTheme", clicked, "Edit…"),
				),
			]),
			AppIconGroup(h, browser),
			profile?.private === true
				? h.text
						.style(settingsStyles.intro())
						.tone("muted")
						.children("Private browsing always uses its own dark theme.")
				: h.section
						.appearance("sidebar")
						.title(`Theme for ${profile?.name ?? "this profile"}`)
						.children(
							h.grid.children(
								pickableThemes(browser.themes).map((each) => ThemeCard(h, each, browser)),
							),
							h.stack
								.style(settingsStyles.groupFoot())
								.axis("horizontal")
								.align("end")
								.children(
									h.spacer,
									TsActionButton(
										h,
										browser,
										"ImportArcThemes",
										clicked,
										"Import themes from Arc…",
									),
								),
						),
		)
	},
}).pipe(Component.provide(SendShellCommand.layer))
