/**
 * Settings (⌘, or Bark ▸ Settings…): the browser's preferences in one sheet, by section down its side.
 * Nothing here is a setting of its own: each control sends the command its menu item, the palette or the
 * sidebar already sends (the address bar's place, the Archive's wait, themes, profiles, extensions' pins,
 * agent control, updates), so the sheet and those stay one source of truth, `BrowserState`.
 *
 * It is drawn in the overlay's view while `BrowserState.overlay` is `Settings`, as a panel like the command
 * palette's (it borrows its look and motion from `.palette-layer`), and fades away as the palette does.
 */
import {
	ActionId,
	ModSurface,
	actionAvailable,
	APP_ICONS,
	AppIcon,
	AddressBarPlace,
	ARCHIVE_AFTER,
	ArchiveAfter,
	archiveAfterLabel,
	backdropOf,
	BrowserState,
	BrowsingData,
	CLEAR_RANGES,
	ClearRange,
	clearRangeLabel,
	DEFAULT_BROWSING_DATA,
	DEFAULT_PROFILE_ID,
	drawsOwnButtons,
	type Extension,
	ExtensionInstall,
	extensionIdOf,
	MIN_WINDOW_OPACITY,
	type ModManifest,
	boostHostOf,
	ONE_PASSWORD_MOD,
	providerControl,
	parseMod,
	modProblem,
	modeOf,
	type Profile,
	ProfileId,
	isSearchTemplate,
	SEARCH_ENGINES,
	SearchEngine,
	SettingsSection,
	ShellCommand,
	type Theme,
	ThemeId,
	ThemeMode,
	type UpdateState,
	UpdateStatus,
	pickableThemes,
} from "@bark/protocol"
import { Component, Mount, Subscription, UiSchema, type View } from "@effect/ui"
import { Html, HtmlCommand, HtmlSubscription } from "@effect/ui/html"
import { listingFor, searchStore, storeManifest } from "./mods/store.ts"
import { Effect, Layer, Match, Result, Schema, Stream } from "effect"
import { type Glyph, Icon, ProfileMark } from "./Icon.ts"
import { isMac, shortcutText } from "./keys.ts"
import { runAction, send, SendShellCommand } from "./SendShellCommand.ts"
import { ShellBridge } from "./ShellBridge.ts"
import { backdropFill, grainOpacity, shownTheme, themeStyle } from "./theme.ts"
import {
	closeOverlay,
	finishExit,
	PALETTE_EXIT_MS,
	silent,
	WaitForExit,
	waitForExit,
} from "./overlay-exit.ts"

/** Each section's glyph, on a tile of its own colour (`.settings-tile.tile-<tint>`), as in System Settings. */
const SECTIONS: ReadonlyArray<{
	readonly section: SettingsSection
	readonly glyph: Glyph
	readonly tint: string
	readonly blurb: string
}> = [
	{ section: "General", glyph: "gear", tint: "graphite", blurb: "Browser, layout, tabs" },
	{ section: "Appearance", glyph: "brush", tint: "pink", blurb: "Themes, mode, app icon" },
	{ section: "Profiles", glyph: "space", tint: "orange", blurb: "Spaces of your own" },
	{ section: "Extensions", glyph: "puzzle", tint: "green", blurb: "Bark mods and Chrome" },
	{ section: "Privacy", glyph: "lock", tint: "blue", blurb: "Usage and browsing data" },
	{ section: "Agents", glyph: "agent", tint: "indigo", blurb: "Control and CLI" },
	{ section: "About", glyph: "sparkle", tint: "cedar", blurb: "Version and help" },
]

/** Where the Chrome Web Store's extensions begin, which Settings opens in a new tab. */
const WEB_STORE_URL = "https://chromewebstore.google.com/category/extensions"

/** A few extensions many people want, to install in one click. Their ids are the Web Store's. */
const POPULAR_EXTENSIONS: ReadonlyArray<{
	readonly id: string
	readonly name: string
	readonly blurb: string
	readonly tint: string
}> = [
	{
		id: "ddkjiahejlhfcafbddmgiahcphecmpfh",
		name: "uBlock Origin Lite",
		blurb: "Blocks ads and trackers",
		tint: "red",
	},
	{
		id: "aeblfdkhhhdcdjpifhhbdiojplfjncoa",
		name: "1Password",
		blurb: "Passwords and passkeys",
		tint: "blue",
	},
	{
		id: "nngceckbapebfimnlniiiahkandclblb",
		name: "Bitwarden",
		blurb: "Open-source passwords",
		tint: "indigo",
	},
	{
		id: "eimadpbcbfnmbkopoojfekhnkhdbieeh",
		name: "Dark Reader",
		blurb: "Dark mode for every site",
		tint: "graphite",
	},
	{
		id: "kbfnbcaeplbcioakkpcpgfkobkghlhen",
		name: "Grammarly",
		blurb: "Writing help everywhere",
		tint: "green",
	},
	{
		id: "fmkadmapgofadopljbjfkapdkoienihi",
		name: "React Developer Tools",
		blurb: "Inspect React apps",
		tint: "cyan",
	},
]

/** The section a step of the arrow keys lands on from `section`, round at either end. */
export const steppedSection = (section: SettingsSection, by: number): SettingsSection => {
	const at = SECTIONS.findIndex((each) => each.section === section)
	const next = SECTIONS[(at + by + SECTIONS.length) % SECTIONS.length]
	return next === undefined ? section : next.section
}

const NameDraft = Schema.Struct({ id: ProfileId, name: Schema.String })

/** What of browsing a switch in Settings ▸ Privacy forgets. */
const ClearKind = Schema.Literals(["history", "cookies", "cache", "downloads"])
type ClearKind = typeof ClearKind.Type

/** Where clearing is: choosing what to clear, asked to confirm it, or done until the choice changes. */
const ClearStep = Schema.Literals(["Choosing", "Confirming", "Cleared"])

/** The search engine's choices, the presets and then the user's own. */
const ENGINE_CHOICES: ReadonlyArray<{ readonly name: SearchEngine["_tag"]; readonly label: string }> = [
	...SEARCH_ENGINES.map(({ name, label }) => ({ name, label })),
	{ name: "Custom", label: "Custom…" },
]
const isEngineName = Schema.is(Schema.Literals(ENGINE_CHOICES.map(({ name }) => name)))

const ExtensionPage = Schema.Literals(["Store", "Library", "Chrome"])
const storeDefaults = {
	extensionPage: "Store" as const,
	storeQuery: "",
	listing: null,
	modHost: "",
	modDraft: null,
}

const SettingsMessage = UiSchema.TaggedEnum({
	ChangedBrowserState: { state: BrowserState },
	ClickedSection: { section: SettingsSection },
	PressedSectionKey: { key: Schema.String },
	ClickedAction: { id: ActionId },
	ClickedAddressBar: { place: AddressBarPlace },
	ClickedArchiveAfter: { after: ArchiveAfter },
	ClickedTheme: { id: ThemeId },
	ClickedDeleteTheme: { id: ThemeId },
	ClickedThemeMode: { mode: ThemeMode },
	ClickedAppIcon: { icon: AppIcon },
	ClickedProfile: { id: ProfileId },
	ClickedProfileMore: { id: ProfileId, x: Schema.Finite, y: Schema.Finite },
	UpdatedProfileName: { id: ProfileId, value: Schema.String },
	PressedProfileNameKey: { key: Schema.String },
	BlurredProfileName: {},
	ChangedExtensionPage: { page: ExtensionPage },
	SearchedMods: { value: Schema.String },
	ViewedListing: { id: Schema.NullOr(Schema.String) },
	ChangedModHost: { value: Schema.String },
	InstalledListing: { profile: ProfileId, id: Schema.String },
	EditedMod: { value: Schema.NullOr(Schema.String) },
	ClickedSaveMod: {},
	ClickedProvider: { profile: ProfileId, id: Schema.String, action: Schema.Literals(["Install", "Open"]) },
	ToggledSurface: { profile: ProfileId, id: Schema.String, surface: ModSurface, visible: Schema.Boolean },
	ToggledMod: { profile: ProfileId, id: Schema.String, enabled: Schema.Boolean },
	RemovedMod: { profile: ProfileId, id: Schema.String },
	ClickedExtensionPin: { id: Schema.String },
	UpdatedExtensionInput: { value: Schema.String },
	PressedExtensionInputEnter: {},
	ClickedInstallTyped: {},
	ClickedInstallPopular: { id: Schema.String },
	ClickedWebStore: {},
	ClickedRemoveExtension: { id: Schema.String },
	ClickedConfirmRemove: { id: Schema.String },
	ClickedCancelRemove: {},
	ClickedStopAgents: {},
	ClickedUsageSharing: { enabled: Schema.Boolean },
	ClickedPrivacyPolicy: {},
	ClickedConfirmQuit: { confirm: Schema.Boolean },
	ClickedWindowButtonsShown: { shown: Schema.Boolean },
	ChangedSearchEngine: { name: Schema.String },
	UpdatedSearchTemplate: { value: Schema.String },
	ClickedSaveSearchTemplate: {},
	ClickedClearRange: { range: ClearRange },
	ClickedClearKind: { kind: ClearKind },
	ClickedClear: {},
	ClickedConfirmClear: {},
	ClickedCancelClear: {},
	ChangedWindowOpacity: { opacity: Schema.Finite },
	PressedEscape: {},
	PressedOutside: {},
	CompletedWaitForExit: {},
})

const SettingsModel = Schema.Struct({
	browser: Schema.NullOr(BrowserState),
	/** What the sheet showed when it closed, which it keeps showing while it fades. */
	leaving: Schema.NullOr(BrowserState),
	/** The section shown, kept from one opening to the next. */
	section: SettingsSection,
	/** A profile's name as it is being typed, saved on Enter or when the field is left. */
	nameDraft: Schema.NullOr(NameDraft),
	/** What is typed or pasted in the field that installs an extension by its link or id. */
	extensionInput: Schema.String,
	extensionPage: ExtensionPage,
	storeQuery: Schema.String,
	listing: Schema.NullOr(Schema.String),
	modHost: Schema.String,
	modDraft: Schema.NullOr(Schema.String),
	/** The extension whose Remove was clicked once, which asks to be clicked again. */
	removing: Schema.NullOr(Schema.String),
	/** A custom search's template as it is being typed, saved with Return or Save; `null` while not. */
	searchDraft: Schema.NullOr(Schema.String),
	/** What Clear Browsing Data will forget, chosen before it is confirmed. */
	clearing: BrowsingData,
	clearStep: ClearStep,
})
type SettingsModel = typeof SettingsModel.Type

const SettingsDef = Html.component({ name: "Settings", model: SettingsModel, message: SettingsMessage })

type H = Component.Helper<typeof SettingsDef>
type Child = View.Input<typeof SettingsMessage.Type>

const SectionTab = Html.ref("Settings.section", "button")

const isOpen = (browser: BrowserState | null) => browser?.overlay?._tag === "Settings"

/** The section the shell opened the sheet on, or `null` for the one it last showed. */
const askedSection = (browser: BrowserState | null): SettingsSection | null =>
	browser?.overlay?._tag === "Settings" ? browser.overlay.section : null

/** The state it draws: the browser's while it is open, and the one it closed on while it fades. */
const shownOf = (model: SettingsModel) => (isOpen(model.browser) ? model.browser : model.leaving)

/** The command that saves the typed name, if one was typed; the shell ignores a blank one. */
const saveName = (model: SettingsModel) =>
	model.nameDraft === null
		? null
		: send(ShellCommand.cases.RenameProfile.make({ id: model.nameDraft.id, name: model.nameDraft.name }))

const activeProfileOf = (browser: BrowserState): Profile | undefined =>
	browser.profiles.find((each) => each.id === browser.activeProfileId)

// The parts every section is made of: a titled group of rows, each a label and what it says on the left
// and its control on the right.

const Group = (h: H, title: string | null, rows: ReadonlyArray<Child>) =>
	h.section
		.class("settings-group")
		.children(
			title === null ? null : h.h3.class("settings-group-title").children(title),
			h.div.class("settings-card").children(...rows),
		)

const Row = (h: H, label: string, detail: string | null, control: Child) =>
	h.div
		.class("settings-row")
		.children(
			h.div
				.class("settings-row-text")
				.children(
					h.span.class("settings-row-label").children(label),
					detail === null ? null : h.span.class("settings-row-detail").children(detail),
				),
			h.div.class("settings-row-control").children(control),
		)

const Switch = (h: H, label: string, on: boolean, message: typeof SettingsMessage.Type) =>
	h.button
		.class("settings-switch", on && "on")
		.attrs({ role: "switch", "aria-checked": String(on), "aria-label": label })
		.on("click", message)
		.children(h.span.class("settings-switch-knob"))

/**
 * Takes the keyboard when its segment becomes the selected one while the keyboard is on another segment
 * of its group. An arrow key selects the next segment, and the selection comes back with the shell's next
 * state, so the keyboard follows it here.
 */
const FollowSelection = Mount.make(
	"FollowSelection",
	{ args: { selected: Schema.Boolean } },
	(node: HTMLButtonElement, _args, changes) =>
		Stream.runForEach(changes, ({ selected }) =>
			Effect.sync(() => {
				const focused = document.activeElement
				if (selected && focused !== node && node.parentElement?.contains(focused) === true)
					node.focus()
			}),
		).pipe(Effect.as(Component.noop)),
)

/** The choice an arrow key moves to from `selected`, round from the last to the first and back. */
const steppedChoice = <A extends string>(
	choices: ReadonlyArray<{ readonly value: A }>,
	selected: A,
	key: string,
) => {
	const step =
		key === "ArrowRight" || key === "ArrowDown" ? 1 : key === "ArrowLeft" || key === "ArrowUp" ? -1 : 0
	if (step === 0) return undefined
	const at = choices.findIndex((choice) => choice.value === selected)
	return choices[(at + step + choices.length) % choices.length]?.value
}

/**
 * Radio buttons drawn as one segmented control. Only the selected one is in the Tab order; the arrow keys
 * select its neighbours, as a radio group's do.
 */
const Segmented = <A extends string>(
	h: H,
	label: string,
	choices: ReadonlyArray<{ readonly value: A; readonly label: string; readonly glyph?: Glyph }>,
	selected: A,
	message: (value: A) => typeof SettingsMessage.Type,
) =>
	h.div
		.class("settings-segmented")
		.attrs({ role: "radiogroup", "aria-label": label })
		.children(
			choices.map((choice) =>
				h.button
					.class("settings-segment", choice.value === selected && "selected")
					.attrs({
						role: "radio",
						"aria-checked": String(choice.value === selected),
						tabindex: choice.value === selected ? "0" : "-1",
					})
					.on("click", message(choice.value))
					.on(
						"keydown",
						({ key }) => {
							const next = steppedChoice(choices, selected, key)
							return next === undefined ? undefined : message(next)
						},
						{ preventDefault: true },
					)
					.onMount(FollowSelection({ selected: choice.value === selected }))
					.children(choice.glyph === undefined ? null : Icon(h, choice.glyph), choice.label),
			),
		)

/** A button that runs one of the browser's actions, dimmed while the action can do nothing. */
const ActionButton = (h: H, browser: BrowserState, id: ActionId, label: string, primary = false) => {
	const available = actionAvailable(id, browser)
	return h.button
		.class("settings-button", primary && "primary")
		.disabled(!available)
		.on("click", SettingsMessage.ClickedAction({ id }))
		.children(label)
}

// The sections.

/** The custom template shown: the one being typed, else the one saved, else none yet. */
const customTemplateOf = (browser: BrowserState, model: SettingsModel) =>
	model.searchDraft ?? (browser.searchEngine._tag === "Custom" ? browser.searchEngine.template : "")

/** The command that saves the typed template as the search engine, when it can search. */
const saveTemplate = (model: SettingsModel) =>
	model.searchDraft === null || !isSearchTemplate(model.searchDraft)
		? null
		: send(
				ShellCommand.cases.SetSearchEngine.make({
					engine: SearchEngine.cases.Custom.make({ template: model.searchDraft.trim() }),
				}),
			)

/** Where the address field and the palette search what is not an address, and a template of one's own. */
const Search = (h: H, browser: BrowserState, model: SettingsModel) => {
	const chosen = model.searchDraft === null ? browser.searchEngine._tag : "Custom"
	const template = customTemplateOf(browser, model)
	const valid = isSearchTemplate(template)
	const saved = browser.searchEngine._tag === "Custom" && browser.searchEngine.template === template.trim()
	return Group(h, "Search", [
		Row(
			h,
			"Search engine",
			"Where the address bar and the palette search what is not an address.",
			h.select
				.class("settings-select")
				.attr("aria-label", "Search engine")
				.value(chosen)
				.on("change", ({ value }) => SettingsMessage.ChangedSearchEngine({ name: value }))
				.children(
					ENGINE_CHOICES.map(({ name, label }) =>
						h.option
							.attr("value", name)
							.selected(name === chosen)
							.children(label),
					),
				),
		),
		chosen === "Custom" &&
			h.div.class("settings-row", "settings-search-template").children(
				h.label.class("settings-store-field").children(
					Icon(h, "search"),
					h.input
						.attrs({
							type: "text",
							"aria-label": "Custom search address",
							placeholder: "https://example.com/search?q=%s",
							spellcheck: "false",
							autocomplete: "off",
						})
						.value(template)
						.on("input", ({ value }) => SettingsMessage.UpdatedSearchTemplate({ value }))
						.on("keydown", ({ key, composing }) =>
							key === "Enter" && !composing
								? SettingsMessage.ClickedSaveSearchTemplate()
								: undefined,
						),
					h.button
						.class("settings-button", "primary")
						.disabled(!valid || saved)
						.on("click", SettingsMessage.ClickedSaveSearchTemplate())
						.children(saved ? "Saved" : "Save"),
				),
				template.trim() !== "" &&
					!valid &&
					h.p
						.class("settings-store-note", "tone-error")
						.attr("role", "status")
						.children("Use an http or https address with %s where the search goes."),
			),
	])
}

/**
 * What the window buttons' row says, off macOS, where Bark draws them: where they are, or what to use in
 * their place. It applies at once; the window itself does not change.
 */
export const windowButtonsDetail = (browser: Pick<BrowserState, "windowButtons" | "addressBar">) =>
	browser.windowButtons === "Hidden"
		? Match.value(browser.addressBar).pipe(
				Match.when(
					"Unified",
					() =>
						"Hidden from the top bar: your window manager's keys move, resize and close the window.",
				),
				Match.when(
					"TopBar",
					() =>
						"Hidden, with the sidebar's top row: your window manager's keys move, resize and close the window.",
				),
				Match.when(
					"Sidebar",
					() => "Hidden: your window manager's keys move, resize and close the window.",
				),
				Match.exhaustive,
			)
		: `Minimize, maximize and close, ${
				browser.addressBar === "Unified" ? "at the right of the top bar" : "at the top of the sidebar"
			}. Turn off for a tiling window manager.`

/** Off macOS, the row that shows or hides the window's buttons; macOS keeps its traffic lights. */
const WindowButtonsRow = (h: H, browser: BrowserState) => {
	if (!drawsOwnButtons(browser.windowButtons)) return null
	const shown = browser.windowButtons === "Windows"
	return Row(
		h,
		"Show window buttons",
		windowButtonsDetail(browser),
		Switch(h, "Show window buttons", shown, SettingsMessage.ClickedWindowButtonsShown({ shown: !shown })),
	)
}

const General = (h: H, browser: BrowserState, model: SettingsModel) => {
	const profile = activeProfileOf(browser)
	return [
		Group(h, null, [
			Row(
				h,
				"Default browser",
				browser.defaultBrowser
					? "Bark opens the links you click in other apps."
					: browser.defaultBrowserRoute === "Settings"
						? "Windows has you choose it: this opens Settings at Bark, where you pick it for web links."
						: "Links you click in other apps open in another browser.",
				browser.defaultBrowser
					? h.span.class("settings-status").children(Icon(h, "check"), "Bark is your default")
					: ActionButton(h, browser, "MakeDefaultBrowser", "Make Default", true),
			),
		]),
		Group(h, "Layout", [
			Row(
				h,
				"Address bar",
				Match.value(browser.addressBar).pipe(
					Match.when("Unified", () => "Across the top of the window, with a centred address."),
					Match.when("TopBar", () => "On top of the page, in the page's own colour."),
					Match.when("Sidebar", () =>
						browser.windowButtons === "Hidden"
							? "At the top of the sidebar."
							: "At the top of the sidebar, under the window's buttons.",
					),
					Match.exhaustive,
				),
				Segmented(
					h,
					"Address bar",
					isMac(browser)
						? [
								{ value: "TopBar" as const, label: "Top" },
								{ value: "Sidebar" as const, label: "Sidebar" },
							]
						: [
								{ value: "Unified" as const, label: "Unified" },
								{ value: "TopBar" as const, label: "Top" },
								{ value: "Sidebar" as const, label: "Sidebar" },
							],
					browser.addressBar,
					(place) => SettingsMessage.ClickedAddressBar({ place }),
				),
			),
			Row(
				h,
				"Show sidebar",
				`${shortcutText("⌘S", isMac(browser))} slides it away, and back.`,
				Switch(
					h,
					"Show sidebar",
					browser.sidebarVisible,
					SettingsMessage.ClickedAction({ id: "ToggleSidebar" }),
				),
			),
			Row(
				h,
				"Sidebar width",
				`${browser.sidebarWidth} pixels. Drag the sidebar's edge to change it.`,
				ActionButton(h, browser, "ResetSidebarWidth", "Reset"),
			),
			WindowButtonsRow(h, browser),
		]),
		Search(h, browser, model),
		Group(h, "Tabs", [
			Row(
				h,
				"Archive Today tabs unseen for",
				`Kept in the Archive of ${profile?.name ?? "this profile"}, to search and open again.`,
				Segmented(
					h,
					"Archive Today tabs unseen for",
					ARCHIVE_AFTER.map((after) => ({ value: after, label: archiveAfterLabel(after) })),
					browser.archive.after,
					(after) => SettingsMessage.ClickedArchiveAfter({ after }),
				),
			),
			Row(
				h,
				"Archive",
				"Tabs archived or cleared from Today.",
				ActionButton(h, browser, "ShowArchive", "Open Archive"),
			),
		]),
		Group(h, "Quitting", [
			Row(
				h,
				"Ask before quitting",
				browser.confirmQuit
					? `${shortcutText("⌘Q", isMac(browser))} asks first, so a slip beside ${shortcutText("⌘W", isMac(browser))} does not close everything.`
					: `${shortcutText("⌘Q", isMac(browser))} quits at once.`,
				Switch(
					h,
					"Ask before quitting",
					browser.confirmQuit,
					SettingsMessage.ClickedConfirmQuit({ confirm: !browser.confirmQuit }),
				),
			),
		]),
		Group(h, "Import", [
			Row(
				h,
				"Import bookmarks and history",
				"From Chrome, Edge, Brave, Vivaldi or Chromium. Bookmarks become Pinned tabs.",
				ActionButton(h, browser, "ImportBookmarks", "Import…"),
			),
			Row(
				h,
				"Import from Arc",
				"Bring over Arc's spaces, tabs, themes, extensions and sign-ins.",
				ActionButton(h, browser, "ImportFromArc", "Import…"),
			),
		]),
	]
}

const MODES: ReadonlyArray<{ readonly value: ThemeMode; readonly label: string; readonly glyph: Glyph }> = [
	{ value: "Auto", label: "Auto", glyph: "auto" },
	{ value: "Light", label: "Light", glyph: "sun" },
	{ value: "Dark", label: "Dark", glyph: "moon" },
]

const ThemeCard = (h: H, theme: Theme, browser: BrowserState) => {
	const backdrop = backdropOf(theme, browser.appearance)
	const selected = theme.id === browser.themeId
	return h.li.class("settings-theme", selected && "selected").children(
		h.button
			.class("settings-theme-pick")
			.attrs({ "aria-pressed": String(selected), title: theme.name })
			.on("click", SettingsMessage.ClickedTheme({ id: theme.id }))
			.children(
				h.span.class("settings-theme-swatch").style({
					backgroundImage: backdropFill(backdrop),
					"--swatch-grain": grainOpacity(backdrop.grain).toFixed(3),
				}),
				h.span.class("settings-theme-name").children(theme.name),
			),
		theme.origin !== "Preset" &&
			h.button
				.class("settings-theme-delete")
				.attrs({ "aria-label": `Delete ${theme.name}`, title: `Delete ${theme.name}` })
				.on("click", SettingsMessage.ClickedDeleteTheme({ id: theme.id }))
				.children(Icon(h, "close")),
	)
}

/** What the window opacity's row says: what it does, or why the desktop does not show through yet. */
const windowOpacityDetail = (browser: BrowserState) =>
	Match.value(browser.windowTranslucency).pipe(
		Match.when("Unsupported", () => "Seeing through the window needs Windows 11, version 22H2 or later."),
		Match.when("AfterRestart", () =>
			browser.windowOpacity < 1
				? "Quit and open Bark again to see through the window."
				: "How much of the desktop shows behind the sidebar. Takes effect when Bark next opens.",
		),
		Match.when("Live", () => "How much of the desktop shows behind the sidebar. Pages stay solid."),
		Match.exhaustive,
	)

const WindowOpacity = (h: H, browser: BrowserState) => {
	const percent = Math.round(browser.windowOpacity * 100)
	const unsupported = browser.windowTranslucency === "Unsupported"
	return h.div.class("settings-range").children(
		h.input
			.attrs({
				type: "range",
				min: String(Math.round(MIN_WINDOW_OPACITY * 100)),
				max: "100",
				step: "5",
				"aria-label": "Window opacity",
				"aria-valuetext": `${percent}%`,
				disabled: unsupported ? "" : undefined,
			})
			.value(String(percent))
			.on("input", ({ value }) =>
				SettingsMessage.ChangedWindowOpacity({ opacity: Number(value) / 100 }),
			),
		h.span.class("settings-range-value").attr("aria-hidden", "true").children(`${percent}%`),
	)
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
	if (!isMac(browser)) return null
	const chosen = browser.appIcon
	return h.section.class("settings-group").children(
		h.h3.class("settings-group-title").children("App icon"),
		h.div.class("settings-card").children(
			h.div.class("settings-row", "settings-app-icon-chosen").children(
				h.img
					.key(chosen)
					.class("settings-app-icon-hero")
					.attrs({ src: appIconPicture(chosen, browser.appearance), alt: "", draggable: "false" }),
				h.div
					.class("settings-row-text")
					.children(
						h.span.class("settings-row-label").children(appIconTitle(chosen)),
						h.span
							.class("settings-row-detail")
							.children("Bark's icon in the Dock and the app switcher."),
					),
				h.div.class("settings-row-control").children(
					h.button
						.class("settings-button")
						.attrs({ disabled: chosen === "Default" ? "" : undefined })
						.on("click", SettingsMessage.ClickedAppIcon({ icon: "Default" }))
						.children("Use Default"),
				),
			),
			h.div
				.class("settings-app-icons")
				.attrs({ role: "radiogroup", "aria-label": "App icon" })
				.children(
					APP_ICONS.map(({ id, name }) =>
						h.button
							.class("settings-app-icon", id === chosen && "selected")
							.attrs({ role: "radio", "aria-checked": String(id === chosen), title: name })
							.on("click", SettingsMessage.ClickedAppIcon({ icon: id }))
							.children(
								h.span.class("settings-app-icon-picture").children(
									h.img.attrs({
										src: appIconPicture(id, browser.appearance),
										alt: "",
										draggable: "false",
									}),
									h.span.class("settings-app-icon-check").children(Icon(h, "check")),
								),
								h.span.class("settings-app-icon-name").children(name),
							),
					),
				),
		),
	)
}

const Appearance = (h: H, browser: BrowserState) => {
	const { theme } = shownTheme(browser)
	const profile = activeProfileOf(browser)
	return [
		Group(h, null, [
			Row(
				h,
				"Mode",
				"Auto follows the system's light and dark appearance.",
				Segmented(h, "Mode", MODES, modeOf(theme), (mode) =>
					SettingsMessage.ClickedThemeMode({ mode }),
				),
			),
			Row(h, "Window opacity", windowOpacityDetail(browser), WindowOpacity(h, browser)),
			Row(
				h,
				"Edit theme",
				"Pick its colours, how strongly they show, and grain.",
				ActionButton(h, browser, "EditTheme", "Edit…"),
			),
		]),
		AppIconGroup(h, browser),
		profile?.private === true
			? h.p
					.class("settings-intro")
					.children(
						"The Private profile always wears its own dark theme, so it is never mistaken for another.",
					)
			: h.section.class("settings-group").children(
					h.h3
						.class("settings-group-title")
						.children(`Theme for ${profile?.name ?? "this profile"}`),
					h.ul
						.class("settings-themes")
						.attrs({ role: "list", "aria-label": "Themes" })
						.children(pickableThemes(browser.themes).map((each) => ThemeCard(h, each, browser))),
					h.div
						.class("settings-group-foot")
						.children(ActionButton(h, browser, "ImportArcThemes", "Import Themes from Arc…")),
				),
	]
}

const ProfileRow = (h: H, profile: Profile, browser: BrowserState, draft: SettingsModel["nameDraft"]) => {
	const active = profile.id === browser.activeProfileId
	const theme = browser.themes.find((each) => each.id === profile.themeId)
	const name = draft !== null && draft.id === profile.id ? draft.name : profile.name
	const backdrop = theme === undefined ? null : backdropOf(theme, browser.appearance)
	return h.div.class("settings-row", "settings-profile", active && "active").children(
		h.span
			.class("settings-profile-icon")
			.style(backdrop === null ? {} : { backgroundImage: backdropFill(backdrop) })
			.children(ProfileMark(h, profile)),
		h.div.class("settings-row-text").children(
			h.input
				.class("settings-profile-name")
				.attrs({
					type: "text",
					"aria-label": `Name of ${profile.name}`,
					spellcheck: "false",
					autocomplete: "off",
				})
				// The Private profile is always called Private.
				.prop("readOnly", profile.private)
				.value(name)
				.on("input", ({ value }) => SettingsMessage.UpdatedProfileName({ id: profile.id, value }))
				.on("keydown", ({ key, composing }) =>
					composing || (key !== "Enter" && key !== "Escape")
						? undefined
						: SettingsMessage.PressedProfileNameKey({ key }),
				)
				.on("blur", SettingsMessage.BlurredProfileName()),
			h.span
				.class("settings-row-detail")
				.children(
					(profile.private
						? ["Nothing is kept", "Gone when closed or when Bark quits"]
						: [theme?.name ?? "", profile.id === DEFAULT_PROFILE_ID ? "Default profile" : ""]
					)
						.filter((part) => part !== "")
						.join(" · "),
				),
		),
		h.div.class("settings-row-control").children(
			active
				? h.span.class("settings-status").children(Icon(h, "check"), "Showing")
				: h.button
						.class("settings-button")
						.on("click", SettingsMessage.ClickedProfile({ id: profile.id }))
						.children("Switch To"),
			h.button
				.class("settings-icon-button")
				.attrs({
					"aria-label": `More for ${profile.name}`,
					title: profile.private ? "Close Private Profile" : "Icon, colour and delete",
				})
				.on("click", ({ x, y }) => SettingsMessage.ClickedProfileMore({ id: profile.id, x, y }))
				.children(Icon(h, "more")),
		),
	)
}

const Profiles = (h: H, browser: BrowserState, model: SettingsModel) => {
	const mac = isMac(browser)
	return [
		h.p
			.class("settings-intro")
			.children(
				`Each profile keeps its own tabs, history, sign-ins and extensions. Swipe the sidebar, or press ${shortcutText("⌃1", mac)} to ${shortcutText("⌃9", mac)}, to move between them.`,
			),
		Group(
			h,
			null,
			browser.profiles.map((profile) => ProfileRow(h, profile, browser, model.nameDraft)),
		),
		h.div.class("settings-group-foot").children(ActionButton(h, browser, "NewProfile", "New Profile")),
	]
}

/** A tile with the extension's first letter, while Settings has no icon for it. */
const LetterTile = (h: H, name: string, tint: string) =>
	h.span
		.class("settings-tile", `tile-${tint}`, "settings-letter")
		.attr("aria-hidden", "true")
		.children(name.trim().slice(0, 1).toUpperCase())

/** The same tint for an extension every time: a popular one's own, else one picked from its id. */
const tintOf = (id: string) => {
	const popular = POPULAR_EXTENSIONS.find((each) => each.id === id)
	if (popular !== undefined) return popular.tint
	const tints = ["green", "blue", "pink", "orange", "indigo", "cyan", "red", "cedar"]
	const sum = [...id].reduce((total, char) => total + char.charCodeAt(0), 0)
	return tints[sum % tints.length] ?? "green"
}

const ExtensionRow = (h: H, extension: Extension, removing: string | null) =>
	h.div.class("settings-row", "settings-extension").children(
		LetterTile(h, extension.name, tintOf(extension.id)),
		h.div
			.class("settings-row-text")
			.children(
				h.span.class("settings-row-label").children(extension.name),
				h.span.class("settings-row-detail").children(`Version ${extension.version}`),
			),
		h.div.class("settings-row-control").children(
			h.span.class("settings-row-detail").children("In address bar"),
			Switch(
				h,
				`Show ${extension.name} in the address bar`,
				extension.pinned,
				SettingsMessage.ClickedExtensionPin({ id: extension.id }),
			),
			removing === extension.id
				? h.span.class("settings-confirm").children(
						h.button
							.class("settings-button", "danger")
							.on("click", SettingsMessage.ClickedConfirmRemove({ id: extension.id }))
							.children("Remove"),
						h.button
							.class("settings-button", "quiet")
							.on("click", SettingsMessage.ClickedCancelRemove())
							.children("Keep"),
					)
				: h.button
						.class("settings-icon-button")
						.attrs({
							"aria-label": `Remove ${extension.name}`,
							title: `Remove ${extension.name}`,
						})
						.on("click", SettingsMessage.ClickedRemoveExtension({ id: extension.id }))
						.children(Icon(h, "close")),
		),
	)

/** What the field under the store's card says about what was typed, or how the install goes. */
const installNote = (browser: BrowserState, input: string): { text: string; tone: string } | null => {
	const install = browser.extensionInstall
	if (install !== null)
		return ExtensionInstall.match(install, {
			Installing: () => ({ text: "Installing from the Chrome Web Store…", tone: "busy" }),
			Failed: ({ message }) => ({ text: `Could not install it: ${message}`, tone: "error" }),
		})
	if (input.trim() === "") return null
	const id = extensionIdOf(input)
	if (id === null)
		return { text: "Paste a link to an extension's page in the Chrome Web Store.", tone: "error" }
	return browser.extensions.some((each) => each.id === id)
		? { text: "That one is already installed.", tone: "done" }
		: { text: "Ready to install. Press Return.", tone: "ready" }
}

const PopularCard = (h: H, browser: BrowserState, pick: (typeof POPULAR_EXTENSIONS)[number]) => {
	const installed = browser.extensions.some((each) => each.id === pick.id)
	const installing =
		browser.extensionInstall?._tag === "Installing" && browser.extensionInstall.id === pick.id
	return h.li.class("settings-popular").children(
		LetterTile(h, pick.name, pick.tint),
		h.div
			.class("settings-row-text")
			.children(
				h.span.class("settings-row-label").children(pick.name),
				h.span.class("settings-row-detail").children(pick.blurb),
			),
		installed
			? h.span.class("settings-status").children(Icon(h, "check"), "Added")
			: h.button
					.class("settings-button", "pill")
					.disabled(browser.extensionInstall?._tag === "Installing")
					.attr("aria-label", `Install ${pick.name}`)
					.on("click", SettingsMessage.ClickedInstallPopular({ id: pick.id }))
					.children(installing ? "Adding…" : "Get"),
	)
}

const modDetails = (manifest: ModManifest, installed = false) => {
	if (manifest.provider)
		return "Adds a sidebar button and a palette command. The official extension handles sign-in and autofill."
	const source = manifest.sidebar?.source
	return [
		manifest.ui && "Runs isolated Effect UI JavaScript",
		manifest.ui?.state === "profile" && "Saves data in this profile across restarts and updates",
		!installed && manifest.ui?.toolbar && "Toolbar",
		!installed && manifest.ui?.newTab && "New Tab",
		manifest.ui?.commands?.some((entry) => entry.contextMenu) && "Page context menu",
		!installed && manifest.ui?.littleArc && "Little Arc",
		!installed && manifest.ui?.commands && "Palette and pop-out windows",
		!installed && manifest.ui?.sidebar && "Sidebar",
		manifest.sidebar?.widget && "Runs custom JavaScript in an isolated sidebar widget",
		source
			? `${source.url.split("/")[2]} every ${source.minutes} min`
			: manifest.sidebar && !manifest.ui?.sidebar && !manifest.sidebar.widget && "Sidebar",
		manifest.commands && "Command palette",
		manifest.content &&
			`${manifest.content.js ? "Runs JavaScript" : "Changes styles"} on ${manifest.content.host} and subdomains`,
	]
		.filter(Boolean)
		.join(" · ")
}

const ModEditor = (h: H, browser: BrowserState, draft: string) => {
	const result = parseMod(draft)
	const manifest = Result.isSuccess(result) ? result.success : null
	const problem = Result.isFailure(result)
		? result.failure.message.slice(0, 180)
		: modProblem(result.success)
	const replacing = browser.mods.find((mod) => mod.manifest.id === manifest?.id)
	return h.div.class("settings-card", "mod-editor").children(
		h.div
			.class("settings-row-control")
			.children(h.span.class("settings-row-text").children("Manifest JSON")),
		h.textarea
			.class("boost-code-field")
			.attrs({
				"aria-label": "Bark mod manifest",
				spellcheck: "false",
				autocomplete: "off",
				placeholder: "Paste a Bark mod manifest from your agent or write your own",
			})
			.value(draft)
			.on("input", ({ value }) => SettingsMessage.EditedMod({ value })),
		draft !== "" &&
			h.span
				.class("settings-row-detail", "settings-store-note", problem !== null && "tone-error")
				.attr("role", "status")
				.children(problem ?? (manifest && modDetails(manifest))),
		!problem &&
			replacing?.manifest.ui?.state === "profile" &&
			h.span
				.class("settings-row-detail")
				.children(
					manifest?.ui?.state === "profile"
						? "The replacement can read this mod’s saved data."
						: "Replacing this mod will clear its saved data.",
				),
		h.div.class("settings-row-control").children(
			h.button
				.class("settings-button", "quiet")
				.on("click", SettingsMessage.EditedMod({ value: null }))
				.children("Cancel"),
			h.button
				.class("settings-button", "primary")
				.disabled(problem !== null)
				.on("click", SettingsMessage.ClickedSaveMod())
				.children(replacing ? `Replace ${manifest?.id}` : "Add mod"),
		),
	)
}

const surfaceNames = {
	sidebar: "Sidebar",
	toolbar: "Toolbar",
	littleArc: "Little Arc",
	newTab: "New Tab",
	commands: "Commands",
} satisfies Record<ModSurface, string>

const Mods = (h: H, browser: BrowserState, model: SettingsModel) => {
	const profile = browser.activeProfileId
	return h.section.class("settings-group", "mod-settings").children(
		h.h3.class("settings-group-title").children("Installed Bark mods"),
		browser.mods.length === 0 &&
			h.div.class("settings-empty", "mod-empty").children(
				Icon(h, "puzzle"),
				h.span.children("Add a mod to customize this profile."),
				h.button
					.class("settings-button")
					.on("click", SettingsMessage.ChangedExtensionPage({ page: "Store" }))
					.children("Browse Bark Store"),
			),
		h.div.class("settings-card").children(
			browser.mods.map((mod) => {
				const { manifest, enabled } = mod
				const control = providerControl(mod)
				const id = manifest.id
				const removing = model.removing === `mod:${id}`
				const listing = listingFor(id)
				return h.div.class("settings-row").children(
					listing
						? h.span
								.class("settings-tile", `tile-${listing.tint}`)
								.children(Icon(h, listing.glyph))
						: LetterTile(h, manifest.name, tintOf(id)),
					h.div.class("settings-row-text").children(
						h.span.class("settings-row-label").children(manifest.name),
						h.span
							.class("settings-row-detail")
							.children(
								manifest.provider
									? mod.providerVersion
										? `Extension ${mod.providerVersion} · Sidebar and palette`
										: "Requires the official browser extension"
									: modDetails(manifest, true),
							),
						manifest.ui &&
							h.div.class("mod-surfaces").children(
								ModSurface.literals.map((surface) => {
									if (!manifest.ui?.[surface]) return null
									const visible = !mod.hidden?.includes(surface)
									return h.button
										.class("mod-surface")
										.attrs({
											"aria-pressed": String(visible),
											"aria-label": surfaceNames[surface] + " for " + manifest.name,
											title: (visible ? "Hide " : "Show ") + surfaceNames[surface],
										})
										.on(
											"click",
											SettingsMessage.ToggledSurface({
												profile,
												id,
												surface,
												visible: !visible,
											}),
										)
										.children(Icon(h, "check"), surfaceNames[surface])
								}),
							),
					),
					h.div.class("settings-row-control").children(
						removing
							? h.span
									.class("settings-confirm")
									.children(
										h.button
											.class("settings-button", "danger")
											.on("click", SettingsMessage.RemovedMod({ profile, id }))
											.children("Remove"),
										h.button
											.class("settings-button", "quiet")
											.on("click", SettingsMessage.ClickedCancelRemove())
											.children("Keep"),
									)
							: [
									Switch(
										h,
										`Enable ${manifest.name}`,
										enabled,
										SettingsMessage.ToggledMod({ profile, id, enabled: !enabled }),
									),
									control?.action
										? h.button
												.class("settings-button")
												.on(
													"click",
													SettingsMessage.ClickedProvider({
														profile,
														id,
														action: control.action,
													}),
												)
												.children(control.action === "Open" ? "Open" : "Install…")
										: manifest.provider
											? null
											: h.button
													.class("settings-button", "quiet")
													.on(
														"click",
														SettingsMessage.EditedMod({
															value: JSON.stringify(manifest, null, 2),
														}),
													)
													.children("Edit"),
									h.button
										.class("settings-icon-button")
										.attrs({
											"aria-label": `Remove ${manifest.name}`,
											title: "Remove mod",
										})
										.on(
											"click",
											SettingsMessage.ClickedRemoveExtension({ id: `mod:${id}` }),
										)
										.children(Icon(h, "close")),
								],
					),
				)
			}),
		),
	)
}

const ExtensionTabs = (h: H, browser: BrowserState, model: SettingsModel) =>
	h.div.class("mod-tabs").children(
		Segmented<typeof ExtensionPage.Type>(
			h,
			"Extension source",
			[
				{ value: "Store", label: "Bark Store", glyph: "puzzle" },
				{ value: "Library", label: `Installed · ${browser.mods.length}` },
				{ value: "Chrome", label: "Chrome" },
			],
			model.extensionPage,
			(page) => SettingsMessage.ChangedExtensionPage({ page }),
		),
		model.extensionPage !== "Chrome" &&
			h.button
				.class("settings-button", "mod-custom")
				.on("click", SettingsMessage.EditedMod({ value: "" }))
				.children(Icon(h, "code"), "Custom mod"),
	)

const Store = (h: H, browser: BrowserState, model: SettingsModel) => {
	const listings = searchStore(model.storeQuery)
	return h.section.class("mod-settings").children(
		h.label.class("settings-store-field", "mod-search").children(
			Icon(h, "search"),
			h.input
				.attrs({
					type: "text",
					"aria-label": "Search Bark Store",
					placeholder: "Search mods",
					spellcheck: "false",
					autocomplete: "off",
				})
				.value(model.storeQuery)
				.on("input", ({ value }) => SettingsMessage.SearchedMods({ value })),
			model.storeQuery !== "" &&
				h.button
					.class("settings-icon-button")
					.attr("aria-label", "Clear search")
					.on("click", SettingsMessage.SearchedMods({ value: "" }))
					.children(Icon(h, "close")),
		),
		h.div
			.class("mod-section-line")
			.children(
				h.h3
					.class("settings-group-title")
					.children(model.storeQuery.trim() ? "Search results" : "Made for Bark"),
				h.span.children("No Chrome extensions required"),
			),
		listings.length === 0
			? h.div
					.class("settings-empty")
					.attr("role", "status")
					.children("No matching mods. Try a site, sidebar or palette search.")
			: h.div.class("mod-catalog").children(
					listings.map(({ manifest, glyph, tint, summary }) => {
						const added = browser.mods.some((mod) => mod.manifest.id === manifest.id)
						return h.button
							.class("mod-listing")
							.key(manifest.id)
							.attrs({ "aria-label": `${added ? "Manage" : "View"} ${manifest.name}` })
							.on(
								"click",
								added
									? SettingsMessage.ChangedExtensionPage({ page: "Library" })
									: SettingsMessage.ViewedListing({ id: manifest.id }),
							)
							.children(
								h.span.class("settings-tile", `tile-${tint}`).children(Icon(h, glyph)),
								h.span
									.class("mod-copy")
									.children(
										h.span.class("mod-name").children(manifest.name),
										h.span.class("settings-row-detail").children(summary),
									),
								h.span
									.class("mod-listing-action", added && "installed")
									.attr("title", added ? "Installed" : "Review mod")
									.children(Icon(h, added ? "check" : "plus")),
							)
					}),
				),
	)
}

const StoreDetail = (h: H, browser: BrowserState, model: SettingsModel) => {
	const listing = listingFor(model.listing)
	const manifest = storeManifest(model.listing, model.modHost)
	if (!listing || !manifest) return null
	const problem = modProblem(manifest)
	const profile = activeProfileOf(browser)
	const installed = browser.mods.some((mod) => mod.manifest.id === manifest.id)
	return h.section.class("mod-settings").children(
		h.button
			.class("settings-button", "quiet", "mod-back")
			.on("click", SettingsMessage.ViewedListing({ id: null }))
			.children(Icon(h, "chevron-left"), "Bark Store"),
		h.div.class("settings-card", "mod-detail").children(
			h.div.class("settings-store-head").children(
				h.span
					.class("settings-tile", "large", `tile-${listing.tint}`)
					.children(Icon(h, listing.glyph)),
				h.div
					.class("settings-store-text")
					.children(
						h.h3.class("settings-store-title").children(manifest.name),
						h.span
							.class("settings-row-detail")
							.children(`For ${profile?.name ?? "this profile"} · By Bark`),
					),
				h.button
					.class("settings-button", "primary")
					.disabled(problem !== null || installed)
					.on(
						"click",
						SettingsMessage.InstalledListing({
							profile: browser.activeProfileId,
							id: manifest.id,
						}),
					)
					.children(installed ? "Installed" : "Add mod"),
			),
			h.p.class("mod-description").children(listing.detail),
			manifest.content &&
				h.label.class("mod-site").children(
					"Apply to site",
					h.span.class("settings-store-field").children(
						Icon(h, "globe"),
						h.input
							.attrs({
								"aria-label": "Site domain",
								type: "text",
								placeholder: "example.com",
								autocomplete: "off",
								spellcheck: "false",
							})
							.value(model.modHost)
							.on("input", ({ value }) => SettingsMessage.ChangedModHost({ value })),
					),
				),
			h.div
				.class("mod-access")
				.children(
					Icon(h, manifest.content?.js ? "code" : "sliders"),
					h.span.attr("role", "status").children(problem ?? modDetails(manifest)),
				),
			manifest.commands?.map((command) =>
				h.div.class("mod-command").children(Icon(h, "link"), command.title),
			),
			manifest.content?.js &&
				h.span
					.class("settings-row-detail")
					.children(
						"Page scripts run when a document opens. Reload open pages after disabling to clear their changes.",
					),
			h.button
				.class("settings-button", "mod-source")
				.disabled(problem !== null || installed)
				.on("click", SettingsMessage.EditedMod({ value: JSON.stringify(manifest, null, 2) }))
				.children(Icon(h, "code"), "Review or edit manifest"),
		),
	)
}

const Extensions = (h: H, browser: BrowserState, model: SettingsModel) => {
	if (activeProfileOf(browser)?.private) return ChromeExtensions(h, browser, model)
	if (model.modDraft !== null) return ModEditor(h, browser, model.modDraft)
	if (model.listing !== null) return StoreDetail(h, browser, model)
	return [
		ExtensionTabs(h, browser, model),
		Match.value(model.extensionPage).pipe(
			Match.when("Store", () => Store(h, browser, model)),
			Match.when("Library", () => Mods(h, browser, model)),
			Match.when("Chrome", () => h.div.children(ChromeExtensions(h, browser, model))),
			Match.exhaustive,
		),
	]
}

const ChromeExtensions = (h: H, browser: BrowserState, model: SettingsModel) => {
	const profile = activeProfileOf(browser)
	const note = installNote(browser, model.extensionInput)
	const typedId = extensionIdOf(model.extensionInput)
	const busy = browser.extensionInstall?._tag === "Installing"
	return [
		h.div.class("settings-store").children(
			h.div
				.class("settings-store-head")
				.children(
					h.span.class("settings-tile", "tile-green", "large").children(Icon(h, "puzzle")),
					h.div
						.class("settings-store-text")
						.children(
							h.span.class("settings-store-title").children("Add extensions"),
							h.span
								.class("settings-store-detail")
								.children(
									profile?.private === true
										? "Bark runs Chrome extensions. The Private profile has your other profile's, and those added here go when it closes."
										: `Bark runs Chrome extensions. They're added to ${profile?.name ?? "this profile"}.`,
								),
						),
					h.button
						.class("settings-button", "primary")
						.on("click", SettingsMessage.ClickedWebStore())
						.children("Open Chrome Web Store"),
				),
			h.label.class("settings-store-field").children(
				Icon(h, "link"),
				h.input
					.attrs({
						type: "text",
						"aria-label": "Chrome Web Store link or id",
						placeholder: "Paste a Chrome Web Store link or extension ID",
						spellcheck: "false",
						autocomplete: "off",
					})
					.value(model.extensionInput)
					.on("input", ({ value }) => SettingsMessage.UpdatedExtensionInput({ value }))
					.on("keydown", ({ key, composing }) =>
						key === "Enter" && !composing
							? SettingsMessage.PressedExtensionInputEnter()
							: undefined,
					),
				h.button
					.class("settings-button", "primary")
					.disabled(
						typedId === null || busy || browser.extensions.some((each) => each.id === typedId),
					)
					.on("click", SettingsMessage.ClickedInstallTyped())
					.children(busy ? "Installing…" : "Install"),
			),
			note === null
				? null
				: h.p
						.class("settings-store-note", `tone-${note.tone}`)
						.attr("role", "status")
						.children(note.text),
		),
		h.section.class("settings-group").children(
			profile?.private !== true &&
				!browser.mods.some((mod) => mod.manifest.provider) &&
				h.div.class("mod-companion").children(
					Icon(h, "key"),
					h.span
						.class("settings-row-text")
						.children(
							h.span.class("settings-row-label").children("1Password shortcut"),
							h.span.class("settings-row-detail").children("Requires the Chrome extension."),
						),
					h.button
						.class("settings-button")
						.on(
							"click",
							SettingsMessage.EditedMod({ value: JSON.stringify(ONE_PASSWORD_MOD, null, 2) }),
						)
						.children("Add shortcut…"),
				),
			h.h3.class("settings-group-title").children("Popular"),
			h.ul
				.class("settings-popular-grid")
				.attr("aria-label", "Popular extensions")
				.children(POPULAR_EXTENSIONS.map((pick) => PopularCard(h, browser, pick))),
		),
		h.section
			.class("settings-group")
			.children(
				h.h3
					.class("settings-group-title")
					.children(
						browser.extensions.length === 0
							? "Installed"
							: `Installed · ${browser.extensions.length}`,
					),
				browser.extensions.length === 0
					? h.div
							.class("settings-empty")
							.children("Nothing yet. Extensions you add show here, and in the site controls.")
					: h.div
							.class("settings-card")
							.children(
								browser.extensions.map((extension) =>
									ExtensionRow(h, extension, model.removing),
								),
							),
			),
	]
}

/** What each switch under Clear Browsing Data forgets, and what clearing it costs. */
const CLEAR_KINDS: ReadonlyArray<{
	readonly kind: ClearKind
	readonly label: string
	readonly detail: (range: ClearRange) => string
}> = [
	{
		kind: "history",
		label: "Browsing history",
		detail: (range) =>
			range === "AllTime"
				? "Pages visited, closed tabs, and each tab's Back and Forward."
				: "Pages last visited in this time, as the palette finds them.",
	},
	{
		kind: "cookies",
		label: "Cookies and site data",
		detail: () => "Signs you out of most sites. Cleared from all time: Chromium keeps no dates for them.",
	},
	{
		kind: "cache",
		label: "Cached images and files",
		detail: () => "Sites may load more slowly at first. Cleared from all time.",
	},
	{
		kind: "downloads",
		label: "Downloads list",
		detail: () => "What the downloads list shows. The files stay in Downloads.",
	},
]

/** Whether anything is chosen to clear. */
const clearsAnything = (data: BrowsingData) => data.history || data.cookies || data.cache || data.downloads

/** What the confirmation names: the chosen kinds, in words. */
export const clearSummary = (data: BrowsingData): string => {
	const kinds = CLEAR_KINDS.filter(({ kind }) => data[kind]).map(({ label }) => label.toLowerCase())
	const listed =
		kinds.length <= 1 ? (kinds[0] ?? "") : `${kinds.slice(0, -1).join(", ")} and ${kinds.at(-1) ?? ""}`
	const range =
		data.range === "AllTime" ? "from all time" : `from the ${clearRangeLabel(data.range).toLowerCase()}`
	return data.range === "Today" ? `Clear ${listed} from today?` : `Clear ${listed} ${range}?`
}

/**
 * Settings ▸ Privacy's Clear Browsing Data: for the active profile, a time range and what to forget, then
 * Clear, which asks once more before the shell forgets it (`ClearBrowsingData`).
 */
const BrowsingDataGroup = (h: H, browser: BrowserState, model: SettingsModel) => {
	const profile = activeProfileOf(browser)
	const { clearing } = model
	const foot =
		model.clearStep === "Confirming"
			? h.div
					.class("settings-group-foot", "settings-clear-foot")
					.children(
						h.span
							.class("settings-row-detail")
							.attr("role", "status")
							.children(clearSummary(clearing)),
						h.span
							.class("settings-confirm")
							.children(
								h.button
									.class("settings-button", "danger")
									.on("click", SettingsMessage.ClickedConfirmClear())
									.children("Clear"),
								h.button
									.class("settings-button", "quiet")
									.on("click", SettingsMessage.ClickedCancelClear())
									.children("Cancel"),
							),
					)
			: h.div
					.class("settings-group-foot", "settings-clear-foot")
					.children(
						model.clearStep === "Cleared" &&
							h.span
								.class("settings-status")
								.attr("role", "status")
								.children(Icon(h, "check"), "Cleared"),
						h.button
							.class("settings-button", "destructive")
							.disabled(!clearsAnything(clearing))
							.on("click", SettingsMessage.ClickedClear())
							.children("Clear Browsing Data…"),
					)
	return h.section.class("settings-group").children(
		h.h3.class("settings-group-title").children("Clear browsing data"),
		h.p
			.class("settings-intro")
			.children(
				`What ${profile?.name ?? "this profile"} kept of your browsing. Other profiles keep theirs.`,
			),
		h.div.class("settings-card").children(
			Row(
				h,
				"Time range",
				null,
				Segmented(
					h,
					"Time range",
					CLEAR_RANGES.map((range) => ({ value: range, label: clearRangeLabel(range) })),
					clearing.range,
					(range) => SettingsMessage.ClickedClearRange({ range }),
				),
			),
			...CLEAR_KINDS.map(({ kind, label, detail }) =>
				Row(
					h,
					label,
					detail(clearing.range),
					Switch(h, label, clearing[kind], SettingsMessage.ClickedClearKind({ kind })),
				),
			),
		),
		foot,
	)
}

/** Whether usage is shared, and the policy that says what that means. */
const UsageGroup = (h: H, browser: BrowserState) =>
	Group(h, "Usage data", [
		Row(
			h,
			"Share anonymous usage",
			"Which features are used, how many tabs there are and what went wrong, under a random id. Never the pages you visit or anything you type; paths and addresses are taken out of errors. Off, Bark only counts itself as open once a day, under a new random id.",
			Switch(
				h,
				"Share anonymous usage",
				browser.usageSharing,
				SettingsMessage.ClickedUsageSharing({ enabled: !browser.usageSharing }),
			),
		),
		Row(
			h,
			"Privacy policy",
			"Everything Bark sends, where it goes, and what stays on this computer.",
			h.button
				.class("settings-button")
				.attr("type", "button")
				.on("click", SettingsMessage.ClickedPrivacyPolicy())
				.children("Read"),
		),
	])

const Privacy = (h: H, browser: BrowserState, model: SettingsModel) => [
	UsageGroup(h, browser),
	BrowsingDataGroup(h, browser, model),
]

const Agents = (h: H, browser: BrowserState) => {
	const { agent } = browser
	const clients =
		agent.clients === 0
			? "No agent is connected."
			: agent.clients === 1
				? "1 agent is connected."
				: `${agent.clients} agents are connected.`
	return [
		h.p
			.class("settings-intro")
			.children(
				"Agents drive Bark through a socket on this computer, with the bark command line tool or its MCP server. Tabs they act on are marked in the sidebar.",
			),
		Group(h, null, [
			Row(
				h,
				"Allow agent control",
				agent.enabled ? clients : "The socket is closed, and agents cannot connect.",
				Switch(
					h,
					"Allow agent control",
					agent.enabled,
					SettingsMessage.ClickedAction({ id: "ToggleAgentControl" }),
				),
			),
			agent.clients > 0 &&
				Row(
					h,
					"Connected agents",
					"Disconnects them all; agent control stays on for the next one.",
					h.button
						.class("settings-button", "destructive")
						.on("click", SettingsMessage.ClickedStopAgents())
						.children("Disconnect"),
				),
		]),
		isMac(browser) &&
			Group(h, "Command line", [
				Row(
					h,
					"bark",
					"Install the bark command, to drive the browser from a terminal or an agent.",
					ActionButton(h, browser, "InstallCommandLineTool", "Install…"),
				),
			]),
	]
}

/** What the update line says now. */
export const updateText = (update: UpdateState): string =>
	UpdateStatus.match(update.status, {
		Idle: () => "Bark looks for updates at launch and every few hours.",
		Checking: () => "Checking for updates…",
		Downloading: () => "Downloading an update…",
		UpToDate: () => "Bark is up to date.",
		Ready: ({ version }) => `Bark ${version} is ready, and installs when Bark restarts.`,
		Failed: ({ message }) => message,
	})

const About = (h: H, browser: BrowserState) => [
	h.div
		.class("settings-about")
		.children(
			h.span.class("settings-about-mark").children(h.span.class("mark").attr("aria-hidden", "true")),
			h.div
				.class("settings-about-text")
				.children(
					h.span.class("settings-about-name").children("Bark"),
					h.span.class("settings-row-detail").children(`Version ${browser.update.version}`),
				),
		),
	Group(h, "Updates", [
		Row(
			h,
			"Software update",
			updateText(browser.update),
			browser.update.status._tag === "Ready"
				? ActionButton(h, browser, "RestartToUpdate", "Restart to Update", true)
				: ActionButton(h, browser, "CheckForUpdates", "Check Now"),
		),
	]),
	Group(h, "Help", [
		Row(
			h,
			"Keyboard shortcuts",
			`Every shortcut, searchable. ${shortcutText("⌘/", isMac(browser))} anywhere.`,
			ActionButton(h, browser, "ShowShortcuts", "Show"),
		),
		Row(
			h,
			"Welcome to Bark",
			"The first launch's steps again.",
			ActionButton(h, browser, "ShowOnboarding", "Open…"),
		),
		Row(h, "Intro", "Bark's opening, with sound.", ActionButton(h, browser, "PlayIntro", "Replay")),
	]),
]

const Content = (h: H, browser: BrowserState, model: SettingsModel) =>
	Match.value(model.section).pipe(
		Match.when("General", () => General(h, browser, model)),
		Match.when("Appearance", () => Appearance(h, browser)),
		Match.when("Profiles", () => Profiles(h, browser, model)),
		Match.when("Extensions", () => Extensions(h, browser, model)),
		Match.when("Privacy", () => Privacy(h, browser, model)),
		Match.when("Agents", () => Agents(h, browser)),
		Match.when("About", () => About(h, browser)),
		Match.exhaustive,
	)

const sectionIndex = (section: SettingsSection) => SECTIONS.findIndex((each) => each.section === section)

/**
 * The sections down the side, on the theme's own colours: each with its glyph on a coloured tile, and a
 * card that slides to the chosen one. The profile on screen sits at its foot, a click from its section.
 */
const Nav = (h: H, browser: BrowserState, section: SettingsSection) => {
	const profile = activeProfileOf(browser)
	const { backdrop } = shownTheme(browser)
	return h.nav.class("settings-nav").children(
		h.span
			.class("settings-nav-backdrop")
			.attr("aria-hidden", "true")
			.style({ backgroundImage: backdropFill(backdrop) }),
		h.div
			.class("settings-nav-head")
			.children(
				h.span.class("settings-nav-mark").children(h.span.class("mark").attr("aria-hidden", "true")),
				h.div
					.class("settings-nav-heading")
					.children(
						h.h2.class("settings-title").children("Settings"),
						h.span.class("settings-nav-version").children(`Bark ${browser.update.version}`),
					),
			),
		h.div
			.class("settings-sections")
			.attrs({ role: "tablist", "aria-orientation": "vertical", "aria-label": "Settings" })
			.style({ "--at": String(sectionIndex(section)) })
			.children(
				h.span.class("settings-nav-indicator").attr("aria-hidden", "true"),
				SECTIONS.map((each) =>
					h.button
						.ref(SectionTab.at(each.section))
						.class("settings-section", each.section === section && "selected")
						.attrs({
							role: "tab",
							id: `settings-tab-${each.section}`,
							"aria-selected": String(each.section === section),
							"aria-controls": "settings-panel",
							tabindex: each.section === section ? "0" : "-1",
						})
						.on("click", SettingsMessage.ClickedSection({ section: each.section }))
						.on(
							"keydown",
							({ key }) =>
								key === "ArrowDown" || key === "ArrowUp"
									? SettingsMessage.PressedSectionKey({ key })
									: undefined,
							{ preventDefault: true },
						)
						.children(
							h.span.class("settings-tile", `tile-${each.tint}`).children(Icon(h, each.glyph)),
							h.span
								.class("settings-section-text")
								.children(
									h.span.class("settings-section-name").children(each.section),
									h.span.class("settings-section-blurb").children(each.blurb),
								),
						),
				),
			),
		profile === undefined
			? null
			: h.button
					.class("settings-nav-profile")
					.attr("title", "Profiles")
					.on("click", SettingsMessage.ClickedSection({ section: "Profiles" }))
					.children(
						h.span.class("settings-nav-profile-icon").children(ProfileMark(h, profile)),
						h.span
							.class("settings-section-text")
							.children(
								h.span.class("settings-section-name").children(profile.name),
								h.span
									.class("settings-section-blurb")
									.children(
										browser.profiles.length === 1
											? "Your only profile"
											: `1 of ${browser.profiles.length} profiles`,
									),
							),
					),
	)
}

/** The command that installs what the field holds, when it holds a Web Store id not installed yet. */
const installTyped = (model: SettingsModel) => {
	const id = extensionIdOf(model.extensionInput)
	const browser = model.browser
	if (id === null || browser === null || browser.extensions.some((each) => each.id === id)) return null
	return send(ShellCommand.cases.InstallExtension.make({ id }))
}

export const SettingsNoDeps = SettingsDef.make({
	init: () => ({
		browser: null,
		leaving: null,
		section: "General" as const,
		nameDraft: null,
		extensionInput: "",
		...storeDefaults,
		removing: null,
		searchDraft: null,
		clearing: DEFAULT_BROWSING_DATA,
		clearStep: "Choosing" as const,
	}),
	update: {
		ChangedBrowserState: ($, { state }) => {
			const wasOpen = isOpen($.model.browser)
			if (isOpen(state)) {
				const asked = askedSection(state)
				if (wasOpen) {
					// What was pasted is cleared once its extension is in.
					const typed = extensionIdOf($.model.extensionInput)
					const added = typed !== null && state.extensions.some((each) => each.id === typed)
					// Asked again for a section while open (Clear Browsing Data… from the menu): it goes there.
					const section =
						asked !== null && asked !== askedSection($.model.browser) ? asked : $.model.section
					if (state.activeProfileId !== $.model.browser?.activeProfileId)
						return $.evolve({
							browser: state,
							section,
							...storeDefaults,
							removing: null,
							extensionInput: "",
						})
					return $.evolve({
						browser: state,
						section,
						extensionInput: added ? "" : $.model.extensionInput,
					})
				}
				// Opened, or again mid-fade: on the section asked for, or the last one, which gets the keyboard.
				const section = asked ?? $.model.section
				return $.evolve({
					browser: state,
					leaving: null,
					nameDraft: null,
					section,
					...storeDefaults,
					removing: null,
					searchDraft: null,
					clearStep: "Choosing",
				}).run(HtmlCommand.focus(SectionTab.at(section), silent))
			}
			if (!wasOpen) return $.evolve({ browser: state })
			// A name still being typed is kept, as leaving its field would.
			const save = saveName($.model)
			const next = $.evolve({ browser: state, leaving: $.model.browser, nameDraft: null }).run(
				waitForExit(PALETTE_EXIT_MS, SettingsMessage.CompletedWaitForExit()),
			)
			return save === null ? next : next.run(save)
		},
		ClickedSection: ($, { section }) => $.evolve({ section }),
		PressedSectionKey: ($, { key }) => {
			const section = steppedSection($.model.section, key === "ArrowDown" ? 1 : -1)
			return $.evolve({ section }).run(HtmlCommand.focus(SectionTab.at(section), silent))
		},
		ClickedAction: ($, { id }) => $.run(runAction(id)),
		ClickedAddressBar: ($, { place }) =>
			$.model.browser?.addressBar === place
				? $.model
				: $.run(send(ShellCommand.cases.SetAddressBar.make({ place }))),
		ClickedArchiveAfter: ($, { after }) =>
			$.run(send(ShellCommand.cases.SetArchiveAfter.make({ after }))),
		ClickedTheme: ($, { id }) => $.run(send(ShellCommand.cases.SelectTheme.make({ id }))),
		ClickedDeleteTheme: ($, { id }) => $.run(send(ShellCommand.cases.DeleteTheme.make({ id }))),
		ClickedThemeMode: ($, { mode }) => $.run(send(ShellCommand.cases.SetThemeMode.make({ mode }))),
		ClickedAppIcon: ($, { icon }) =>
			$.model.browser?.appIcon === icon
				? $.model
				: $.run(send(ShellCommand.cases.SetAppIcon.make({ icon }))),
		ClickedProfile: ($, { id }) => $.run(send(ShellCommand.cases.SelectProfile.make({ id }))),
		ClickedProfileMore: ($, { id, x, y }) =>
			$.run(send(ShellCommand.cases.ShowProfileMenu.make({ id, x: Math.round(x), y: Math.round(y) }))),
		UpdatedProfileName: ($, { id, value }) => {
			// Typing in another profile's field first keeps what was typed in the last one.
			const save = $.model.nameDraft !== null && $.model.nameDraft.id !== id ? saveName($.model) : null
			const next = $.evolve({ nameDraft: { id, name: value } })
			return save === null ? next : next.run(save)
		},
		PressedProfileNameKey: ($, { key }) => {
			if (key === "Escape") return $.evolve({ nameDraft: null })
			const save = saveName($.model)
			return save === null ? $.model : $.evolve({ nameDraft: null }).run(save)
		},
		BlurredProfileName: ($) => {
			const save = saveName($.model)
			return save === null ? $.model : $.evolve({ nameDraft: null }).run(save)
		},
		ChangedExtensionPage: ($, { page }) =>
			$.evolve({ ...storeDefaults, extensionPage: page, removing: null }),
		SearchedMods: ($, { value }) => $.evolve({ storeQuery: value }),
		ViewedListing: ($, { id }) => {
			const browser = $.model.browser
			const url = browser?.tabs.find((tab) => tab.id === browser.activeTabId)?.url
			return $.evolve({ listing: id, modHost: url ? (boostHostOf(url) ?? "") : "", removing: null })
		},
		ChangedModHost: ($, { value }) => $.evolve({ modHost: value }),
		InstalledListing: ($, { id, profile }) => {
			const browser = $.model.browser
			const manifest = storeManifest(id, $.model.modHost)
			if (
				!browser ||
				browser.activeProfileId !== profile ||
				activeProfileOf(browser)?.private ||
				id !== $.model.listing ||
				!manifest ||
				modProblem(manifest) ||
				browser.mods.some((mod) => mod.manifest.id === id)
			)
				return $.model
			return $.evolve({ ...storeDefaults, extensionPage: "Library" }).run(
				send(ShellCommand.cases.SaveMod.make({ profile, manifest })),
			)
		},
		EditedMod: ($, { value }) => $.evolve({ modDraft: value, removing: null }),
		ClickedProvider: ($, { profile, id, action }) =>
			$.run(send(ShellCommand.cases.UseModProvider.make({ profile, id, action }))),
		ClickedSaveMod: ($) => {
			const profile = $.model.browser?.activeProfileId
			const result = parseMod($.model.modDraft)
			if (!profile || Result.isFailure(result) || modProblem(result.success)) return $.model
			return $.evolve({ ...storeDefaults, extensionPage: "Library" }).run(
				send(ShellCommand.cases.SaveMod.make({ profile, manifest: result.success })),
			)
		},
		ToggledSurface: ($, { profile, id, surface, visible }) =>
			$.run(send(ShellCommand.cases.SetModSurface.make({ profile, id, surface, visible }))),
		ToggledMod: ($, { profile, id, enabled }) =>
			$.run(send(ShellCommand.cases.SetModEnabled.make({ profile, id, enabled }))),
		RemovedMod: ($, { profile, id }) =>
			$.evolve({ removing: null, modDraft: null }).run(
				send(ShellCommand.cases.RemoveMod.make({ profile, id })),
			),
		UpdatedExtensionInput: ($, { value }) => $.evolve({ extensionInput: value }),
		PressedExtensionInputEnter: ($) => {
			const install = installTyped($.model)
			return install === null ? $.model : $.run(install)
		},
		ClickedInstallTyped: ($) => {
			const install = installTyped($.model)
			return install === null ? $.model : $.run(install)
		},
		ClickedInstallPopular: ($, { id }) => $.run(send(ShellCommand.cases.InstallExtension.make({ id }))),
		ClickedWebStore: ($) =>
			$.run(send(ShellCommand.cases.OpenTab.make({ input: WEB_STORE_URL }))).run(closeOverlay),
		ClickedRemoveExtension: ($, { id }) => $.evolve({ removing: id }),
		ClickedConfirmRemove: ($, { id }) =>
			$.evolve({ removing: null }).run(send(ShellCommand.cases.UninstallExtension.make({ id }))),
		ClickedCancelRemove: ($) => $.evolve({ removing: null }),
		ClickedExtensionPin: ($, { id }) =>
			$.run(send(ShellCommand.cases.ToggleExtensionPinned.make({ id }))),
		ClickedStopAgents: ($) => $.run(send(ShellCommand.cases.StopAgents.make({}))),
		ClickedUsageSharing: ($, { enabled }) =>
			$.run(send(ShellCommand.cases.SetUsageSharing.make({ enabled }))),
		ClickedPrivacyPolicy: ($) => $.run(send(ShellCommand.cases.ShowPrivacyPolicy.make({}))),
		ClickedConfirmQuit: ($, { confirm }) =>
			$.run(send(ShellCommand.cases.SetConfirmQuit.make({ confirm }))),
		ClickedWindowButtonsShown: ($, { shown }) =>
			$.run(send(ShellCommand.cases.SetWindowButtonsShown.make({ shown }))),
		ChangedSearchEngine: ($, { name }) => {
			const browser = $.model.browser
			if (browser === null || !isEngineName(name)) return $.model
			// The user's own takes its template first; a preset is chosen at once.
			if (name === "Custom") return $.evolve({ searchDraft: customTemplateOf(browser, $.model) })
			return $.evolve({ searchDraft: null }).run(
				send(ShellCommand.cases.SetSearchEngine.make({ engine: SearchEngine.make({ _tag: name }) })),
			)
		},
		UpdatedSearchTemplate: ($, { value }) => $.evolve({ searchDraft: value }),
		ClickedSaveSearchTemplate: ($) => {
			const save = saveTemplate($.model)
			return save === null ? $.model : $.evolve({ searchDraft: null }).run(save)
		},
		ClickedClearRange: ($, { range }) =>
			$.evolve({ clearing: { ...$.model.clearing, range }, clearStep: "Choosing" }),
		ClickedClearKind: ($, { kind }) =>
			$.evolve({
				clearing: { ...$.model.clearing, [kind]: !$.model.clearing[kind] },
				clearStep: "Choosing",
			}),
		ClickedClear: ($) =>
			clearsAnything($.model.clearing) ? $.evolve({ clearStep: "Confirming" }) : $.model,
		ClickedConfirmClear: ($) =>
			$.model.clearStep !== "Confirming"
				? $.model
				: $.evolve({ clearStep: "Cleared" }).run(
						send(ShellCommand.cases.ClearBrowsingData.make({ data: $.model.clearing })),
					),
		ClickedCancelClear: ($) => $.evolve({ clearStep: "Choosing" }),
		ChangedWindowOpacity: ($, { opacity }) =>
			$.run(send(ShellCommand.cases.SetWindowOpacity.make({ opacity }))),
		PressedEscape: ($) => {
			// Escape in a name being typed puts the name back first; a second one closes the sheet.
			if ($.model.nameDraft !== null) return $.evolve({ nameDraft: null })
			if ($.model.removing !== null) return $.evolve({ removing: null })
			if ($.model.section === "Extensions") {
				if ($.model.modDraft !== null) return $.evolve({ modDraft: null })
				if ($.model.listing !== null) return $.evolve({ listing: null })
				if ($.model.storeQuery) return $.evolve({ storeQuery: "" })
			}
			if ($.model.clearStep === "Confirming") return $.evolve({ clearStep: "Choosing" })
			if ($.model.searchDraft !== null) return $.evolve({ searchDraft: null })
			return isOpen($.model.browser) ? $.run(closeOverlay) : $.model
		},
		PressedOutside: ($) => {
			if (isOpen($.model.browser)) return $.run(closeOverlay)
			// A press while it fades is meant for the page: the exit ends now, so the next one lands.
			return $.model.leaving === null ? $.model : $.evolve({ leaving: null }).run(finishExit)
		},
		CompletedWaitForExit: ($) =>
			$.model.leaving === null ? $.model : $.evolve({ leaving: null }).run(finishExit),
	},
	subscriptions: ({ model }) => [
		// Escape closes it wherever the keyboard is, as the other overlays do.
		isOpen(model.browser) &&
			HtmlSubscription.onDocument("keydown", ({ key }) =>
				key === "Escape" ? SettingsMessage.PressedEscape() : undefined,
			),
		Subscription.make(
			"browserState",
			Stream.unwrap(ShellBridge.useSync((bridge) => bridge.states)).pipe(
				Stream.map((state) => SettingsMessage.ChangedBrowserState({ state })),
			),
		),
	],
	view: (h, model) => {
		const browser = shownOf(model)
		const open = isOpen(model.browser)
		if (browser === null) return h.div.class("palette-layer", "settings-layer")
		return h.div
			.class("palette-layer", "settings-layer", open ? "open" : "leaving")
			.style(themeStyle(shownTheme(browser).backdrop))
			.children(
				h.div.class("palette-backdrop").on("pointerdown", SettingsMessage.PressedOutside()),
				h.div
					.class("palette", "settings")
					.attrs({ role: "dialog", "aria-label": "Settings" })
					.attr("inert", open ? undefined : "")
					.children(
						Nav(h, browser, model.section),
						h.div
							.class("settings-panel")
							.attrs({
								id: "settings-panel",
								role: "tabpanel",
								"aria-labelledby": `settings-tab-${model.section}`,
							})
							.children(
								h.h2.class("settings-panel-title").children(model.section),
								Content(h, browser, model),
							),
					),
			)
	},
})

export const Settings = SettingsNoDeps.pipe(
	Component.provide(
		Layer.mergeAll(WaitForExit.layer, SendShellCommand.layer).pipe(Layer.provideMerge(ShellBridge.layer)),
	),
)
