/**
 * Settings ▸ General: the default browser, the engine to try a site in, the search engine and its keywords, the
 * layout, Air Traffic Control, tabs and windows, and imports. A custom search's template, a keyword and a route
 * being added are this page's own drafts: kept while another section shows, the template put back as the sheet
 * opens or takes Escape (`signals.ts`).
 */
import {
	ActionId,
	actionAvailable,
	AddressBarPlace,
	addedSiteSearch,
	ARCHIVE_AFTER,
	ArchiveAfter,
	archiveAfterLabel,
	BrowserState,
	drawsOwnButtons,
	offersUnified,
	isSearchTemplate,
	keptLinkRouteText,
	keptSiteSearch,
	LinkDestination,
	type LinkRoute,
	LinkRouteMatch,
	linkRouteMatchLabel,
	LITTLE_ARC_ARCHIVE_AFTER,
	LittleArcArchiveAfter,
	littleArcArchiveAfterLabel,
	MAX_LINK_ROUTES,
	MAX_SITE_SEARCHES,
	MEMORY_SAVER,
	MemorySaver,
	memorySaverDescription,
	memorySaverLabel,
	ProfileId,
	SEARCH_ENGINES,
	SearchEngine,
	searchEngineLabel,
	ShellCommand,
	suggestsSearches,
	supports,
	takesWords,
} from "@bark/protocol"
import { Component, UiSchema } from "@effect/ui"
import { type NoTextInput, TextField } from "@mapletechlabs/tessera"
import { Match, Schema } from "effect"
import { barkScreen } from "../tessera/screen.ts"
import { isMac } from "../keys.ts"
import { runAction, send, SendShellCommand } from "../SendShellCommand.ts"
import { DraftEvents, foundSetting, type PutBack, scrolledTo, SheetSignal, sheetSignals } from "./signals.ts"
import {
	activeProfileOf,
	TsActionButton,
	TsGroup,
	TsPage,
	TsRow,
	TsSegmented,
	TsShortcut,
	TsSwitch,
} from "./ts-parts.ts"
import { settingsStyles } from "../design/index.ts"

const GeneralMessage = UiSchema.TaggedEnum({
	Signaled: { signal: SheetSignal },
	FoundSetting: { title: Schema.String },
	ClickedAction: { id: ActionId },
	ClickedAddressBar: { place: AddressBarPlace },
	ClickedArchiveAfter: { after: ArchiveAfter },
	ClickedLittleArcArchiveAfter: { after: LittleArcArchiveAfter },
	ClickedMemorySaver: { mode: MemorySaver },
	ClickedConfirmQuit: { confirm: Schema.Boolean },
	ClickedShareFavorites: { enabled: Schema.Boolean },
	ClickedWindowButtonsShown: { shown: Schema.Boolean },
	ChangedSearchEngine: { name: Schema.String },
	UpdatedSearchTemplate: { value: Schema.String, rev: Schema.Int },
	UpdatedKeywordDraft: {
		field: Schema.Literals(["name", "keyword", "template"]),
		value: Schema.String,
		rev: Schema.Int,
	},
	ClickedAddKeyword: {},
	UpdatedRouteText: { value: Schema.String, rev: Schema.Int },
	ClickedRouteMatch: { match: LinkRouteMatch },
	ClickedRouteDestination: { to: Schema.String },
	/** `to`: where the route opens, as the row shows it: a profile picked and since gone is the most recent. */
	ClickedAddRoute: { to: Schema.String },
	ClickedRemoveRoute: { id: Schema.String },
	ClickedMoveRoute: { id: Schema.String, up: Schema.Boolean },
	ClickedLinkFallback: { to: Schema.String },
	ClickedSearchSuggestions: { on: Schema.Boolean },
	ClickedRemoveKeyword: { keyword: Schema.String },
	ClickedSaveSearchTemplate: {},
})

const GeneralModel = Schema.Struct({
	/** A custom search's template as it is being typed, saved with Return or Save; `null` while not. */
	searchDraft: Schema.NullOr(Schema.String),
	searchRev: Schema.Int,
	searchEdit: Schema.Int,
	/** A site search or shortcut being added, by its name, keyword and address. */
	keywordDraft: Schema.Struct({ name: Schema.String, keyword: Schema.String, template: Schema.String }),
	keywordRev: Schema.Struct({ name: Schema.Int, keyword: Schema.Int, template: Schema.Int }),
	keywordEdit: Schema.Int,
	/**
	 * An Air Traffic Control route being added: how it matches, its text, and where it sends a link (`to`:
	 * `MostRecent`, `LittleArc` or a profile's id).
	 */
	routeDraft: Schema.Struct({ match: LinkRouteMatch, text: Schema.String, to: Schema.String }),
	routeRev: Schema.Int,
	routeEdit: Schema.Int,
})
type GeneralModel = typeof GeneralModel.Type

const GeneralDef = barkScreen({
	name: "GeneralSettings",
	props: BrowserState,
	model: GeneralModel,
	message: GeneralMessage,
	events: DraftEvents,
})
type H = Component.Helper<typeof GeneralDef>
type Child = NoTextInput<typeof GeneralMessage.Type>
type Up = Component.Update<GeneralModel, typeof GeneralMessage.Type, typeof DraftEvents.Type, BrowserState>

/** A button that runs one of the browser's actions, dimmed while the action can do nothing. */
const ActionButton = (h: H, browser: BrowserState, id: ActionId, label?: string, primary = false) =>
	TsActionButton(h, browser, id, (id) => GeneralMessage.ClickedAction({ id }), label, primary)

/** Escape puts a custom template being typed back, wherever the sheet is. */
const putBackOf = (model: GeneralModel): PutBack => (model.searchDraft === null ? "Nothing" : "Always")

/** `$.evolve(patch)`, telling the sheet when it changes what Escape would put back. */
const evolve = ($: Up, patch: Partial<GeneralModel>) => {
	const putBack = putBackOf({ ...$.model, ...patch })
	return putBack === putBackOf($.model)
		? $.evolve(patch)
		: $.evolve(patch).emit(DraftEvents.ChangedPutBack({ putBack }))
}

/** The search engine's choices, the presets and then the user's own. */
const ENGINE_CHOICES: ReadonlyArray<{ readonly name: SearchEngine["_tag"]; readonly label: string }> = [
	...SEARCH_ENGINES.map(({ name, label }) => ({ name, label })),
	{ name: "Custom", label: "Custom…" },
]
const isEngineName = Schema.is(Schema.Literals(ENGINE_CHOICES.map(({ name }) => name)))

/** The custom template shown: the one being typed, else the one saved, else none yet. */
const customTemplateOf = (browser: BrowserState, model: GeneralModel) =>
	model.searchDraft ??
	(SearchEngine.guards.Custom(browser.searchEngine) ? browser.searchEngine.template : "")

/** The command that saves the typed template as the search engine, when it can search. */
const saveTemplate = (model: GeneralModel) =>
	model.searchDraft === null || !isSearchTemplate(model.searchDraft)
		? null
		: send(
				ShellCommand.cases.SetSearchEngine.make({
					engine: SearchEngine.cases.Custom.make({ template: model.searchDraft.trim() }),
				}),
			)

const fieldState = (text: string, rev: number, edit: number) => TextField.State.make({ text, rev, edit })

/** Where the address field and the palette search what is not an address, and a template of one's own. */
const SearchRows = (h: H, browser: BrowserState, model: GeneralModel): Array<Child> => {
	const chosen = model.searchDraft === null ? browser.searchEngine._tag : "Custom"
	const template = customTemplateOf(browser, model)
	const valid = isSearchTemplate(template)
	const saved =
		SearchEngine.guards.Custom(browser.searchEngine) && browser.searchEngine.template === template.trim()
	return [
		TsRow(
			h,
			"Search engine",
			"Used in the address bar and command palette.",
			h.select
				.label("Search engine")
				.options(ENGINE_CHOICES.map(({ name, label }) => ({ value: name, label })))
				.value(chosen)
				.on("change", ({ value }) => GeneralMessage.ChangedSearchEngine({ name: value })),
		),
		chosen === "Custom" &&
			h.stack
				.style(settingsStyles.cardSubSection())
				.density("tight")
				.children(
					h.stack
						.style(settingsStyles.fieldBar())
						.axis("horizontal")
						.align("center")
						.children(
							h.icon.name("search"),
							h.textField
								.label("Custom search address")
								.placeholder("https://example.com/search?q=%s")
								.value(fieldState(template, model.searchRev, model.searchEdit))
								.on("change", ({ value, rev }) =>
									GeneralMessage.UpdatedSearchTemplate({ value, rev }),
								)
								.on("submit", () => GeneralMessage.ClickedSaveSearchTemplate()),
							h.button
								.variant("primary")
								.disabled(!valid || saved)
								.label(saved ? "Saved" : "Save")
								.on("press", GeneralMessage.ClickedSaveSearchTemplate()),
						),
					template.trim() !== "" &&
						!valid &&
						h.banner
							.tone("danger")
							.description("Use an http or https address with %s where the search goes."),
				),
	]
}

const EMPTY_KEYWORD = { name: "", keyword: "", template: "" }
const ZERO_KEYWORD_REV = { name: 0, keyword: 0, template: 0 }
const EMPTY_ROUTE = { match: "Contains" as const, text: "", to: "MostRecent" }

/** A route's destination as the draft names it: `MostRecent`, `LittleArc`, or a profile's id. */
const destinationOf = (to: string): LinkDestination =>
	to === "MostRecent"
		? LinkDestination.cases.MostRecent.make({})
		: to === "LittleArc"
			? LinkDestination.cases.LittleArc.make({})
			: LinkDestination.cases.Profile.make({ id: ProfileId.make(to) })

/** The profiles a route can send links to: every one but Private, which a route never opens. */
const routeProfiles = (browser: BrowserState) => browser.profiles.filter((each) => !each.private)

/** Where a route sends links, in words: a profile gone is the most recent one, as the shell routes it. */
const destinationName = (browser: BrowserState, destination: LinkDestination) =>
	Match.value(destination).pipe(
		Match.tagsExhaustive({
			MostRecent: () => "Most recent profile",
			LittleArc: () => "Little Arc",
			Profile: ({ id }) =>
				routeProfiles(browser).find((each) => each.id === id)?.name ?? "Most recent profile",
		}),
	)

/**
 * Air Traffic Control, as in Arc: where links from other apps open by default, the routes that send some
 * elsewhere by their address, checked from the top, and a row that adds one at the bottom.
 */
const LinkRows = (h: H, browser: BrowserState, model: GeneralModel): Array<Child> => {
	const { routes, fallback } = browser.linkRouting
	const draft = model.routeDraft
	// A profile picked in the draft and since deleted, or made Private, is no choice.
	const to =
		draft.to === "MostRecent" ||
		draft.to === "LittleArc" ||
		routeProfiles(browser).some((each) => each.id === draft.to)
			? draft.to
			: "MostRecent"
	const full = routes.length >= MAX_LINK_ROUTES
	const destinations: ReadonlyArray<{ readonly value: string; readonly label: string }> = [
		{ value: "MostRecent", label: "Most recent" },
		...routeProfiles(browser).map((each) => ({ value: each.id, label: each.name })),
		{ value: "LittleArc", label: "Little Arc" },
	]
	// Keyed by route, so a row moved up or down keeps the button that moved it focused.
	const routeRow = (route: LinkRoute, index: number) =>
		TsRow(
			h,
			`${linkRouteMatchLabel(route.match)} “${route.text}”`,
			`Opens in ${destinationName(browser, route.destination)}`,
			h.button
				.iconOnly()
				.icon("arrow-up")
				.label(`Move ${route.text} up`)
				.disabled(index === 0)
				.on("press", GeneralMessage.ClickedMoveRoute({ id: route.id, up: true })),
			h.button
				.iconOnly()
				.icon("chevron-down")
				.label(`Move ${route.text} down`)
				.disabled(index === routes.length - 1)
				.on("press", GeneralMessage.ClickedMoveRoute({ id: route.id, up: false })),
			h.button
				.variant("secondary")
				.label(`Remove ${route.text}`)
				.detail("Remove")
				.on("press", GeneralMessage.ClickedRemoveRoute({ id: route.id })),
		).key(`route-${route.id}`)
	return [
		TsRow(
			h,
			"Links from other apps open in",
			"Unless a route below says otherwise.",
			TsSegmented(
				h,
				"Links from other apps open in",
				[
					{ value: "LittleArc", label: "Little Arc" },
					{ value: "MostRecent", label: "A new tab" },
				],
				fallback._tag === "LittleArc" ? "LittleArc" : "MostRecent",
				(to) => GeneralMessage.ClickedLinkFallback({ to }),
			),
		),
		...routes.map(routeRow),
		h.stack
			.style(settingsStyles.cardSubSection())
			.density("tight")
			.children(
				TsSegmented(
					h,
					"New route matches",
					LinkRouteMatch.literals.map((match) => ({
						value: match,
						label: linkRouteMatchLabel(match),
					})),
					draft.match,
					(match) => GeneralMessage.ClickedRouteMatch({ match }),
				),
				h.stack
					.style(settingsStyles.fieldBar())
					.axis("horizontal")
					.align("center")
					.children(
						h.icon.name("link"),
						h.textField
							.label("New route address")
							.placeholder("meet.google.com")
							.value(fieldState(draft.text, model.routeRev, model.routeEdit))
							.on("change", ({ value, rev }) => GeneralMessage.UpdatedRouteText({ value, rev }))
							.on("submit", () => GeneralMessage.ClickedAddRoute({ to })),
						h.button
							.variant("primary")
							.disabled(full || keptLinkRouteText(draft.text) === null)
							.label("Add Route")
							.on("press", GeneralMessage.ClickedAddRoute({ to })),
					),
				TsSegmented(h, "New route opens in", destinations, to, (value) =>
					GeneralMessage.ClickedRouteDestination({ to: value }),
				),
				h.banner
					.tone(full ? "danger" : "neutral")
					.description(
						full
							? `There’s room for ${MAX_LINK_ROUTES} routes; remove one to add another.`
							: "Routes are checked from the top: the first that matches a link from another app, or an address typed in a new tab, says where it opens. A redirect on the way to a tab's first page is routed too; a Little Arc's is not.",
					),
			),
	]
}

/**
 * The keyword being added as it would be kept, or `null` while it cannot be (`keptSiteSearch`) or there is
 * no room for another (`MAX_SITE_SEARCHES`), which the shell would ignore.
 */
const draftedKeyword = (browser: BrowserState, model: GeneralModel) => {
	const search = { ...model.keywordDraft, color: null }
	return addedSiteSearch(browser.siteSearches, search) === null ? null : keptSiteSearch(search)
}

/**
 * The user's keywords, as Arc's and Chromium's site searches: each typed in the palette and Tab searches
 * its site, or, for an address without `%s`, typed out and Return opens it. Then a row adding one.
 */
const KeywordRows = (h: H, browser: BrowserState, model: GeneralModel): Array<Child> => {
	const draft = model.keywordDraft
	const kept = draftedKeyword(browser, model)
	const field = (name: "name" | "keyword" | "template", label: string, placeholder: string) =>
		h.textField
			.label(label)
			.placeholder(placeholder)
			.value(fieldState(draft[name], model.keywordRev[name], model.keywordEdit))
			.on("change", ({ value, rev }) => GeneralMessage.UpdatedKeywordDraft({ field: name, value, rev }))
			.on("submit", () => GeneralMessage.ClickedAddKeyword())
	const replacing = kept !== null && browser.siteSearches.some((each) => each.keyword === kept.keyword)
	const invalid = draft.template.trim() !== "" && kept === null
	return [
		...browser.siteSearches.map((search) =>
			TsRow(
				h,
				`${search.keyword} — ${search.name}`,
				takesWords(search) ? `Searches ${search.template}` : `Opens ${search.template}`,
				h.button
					.variant("secondary")
					.label(`Remove ${search.keyword}`)
					.detail("Remove")
					.on("press", GeneralMessage.ClickedRemoveKeyword({ keyword: search.keyword })),
			),
		),
		h.stack
			.style(settingsStyles.cardSubSection())
			.density("tight")
			.children(
				h.stack
					.style(settingsStyles.fieldBar())
					.axis("horizontal")
					.align("center")
					.children(
						h.icon.name("search"),
						field("keyword", "Keyword", "yt"),
						field("name", "Keyword name", "YouTube"),
						field(
							"template",
							"Keyword address",
							"https://www.youtube.com/results?search_query=%s",
						),
						h.button
							.variant("primary")
							.disabled(kept === null)
							.label(replacing ? "Replace" : "Add")
							.on("press", GeneralMessage.ClickedAddKeyword()),
					),
				h.banner
					.tone(invalid ? "danger" : "neutral")
					.description(
						invalid
							? keptSiteSearch({ ...draft, color: null }) !== null
								? `There’s room for ${MAX_SITE_SEARCHES} keywords; remove one to add another.`
								: "Use one word without / or % and an http or https address, with any %s after the site’s name."
							: "Type the keyword in the command bar and press Tab to search the site; an address without %s opens on Return.",
					),
			),
	]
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

/** The row that shows or hides the window's buttons where Bark draws them: macOS and Windows keep their own. */
const WindowButtonsRow = (h: H, browser: BrowserState) => {
	// In full screen Windows' own are gone (`Hidden`), but they are not Bark's to show.
	if (!drawsOwnButtons(browser.windowButtons) || browser.platform === "win32") return null
	const shown = browser.windowButtons === "Windows"
	return TsRow(
		h,
		"Show window buttons",
		windowButtonsDetail(browser),
		TsSwitch(h, "Show window buttons", shown, (next) =>
			GeneralMessage.ClickedWindowButtonsShown({ shown: next }),
		),
	)
}

const ADDRESS_PLACES: ReadonlyArray<{ readonly value: AddressBarPlace; readonly label: string }> = [
	{ value: "Unified", label: "Unified" },
	{ value: "TopBar", label: "Top" },
	{ value: "Sidebar", label: "Sidebar" },
]

const General = (h: H, browser: BrowserState, model: GeneralModel): Array<Child> => {
	const mac = isMac(browser)
	const places = offersUnified(browser.windowButtons)
		? ADDRESS_PLACES
		: ADDRESS_PLACES.filter(({ value }) => value !== "Unified")
	return [
		TsGroup(h, null, [
			TsRow(
				h,
				"Default browser",
				browser.defaultBrowser
					? "Links from other apps open in Bark."
					: browser.defaultBrowserRoute === "Settings"
						? mac
							? "Choose an installed copy of Bark in Desktop & Dock."
							: browser.platform === "win32"
								? "Choose Bark for web links in Windows Settings."
								: "Choose Bark for web links in system settings."
						: "Open links from other apps in Bark.",
				browser.defaultBrowser
					? h.badge.icon("check").label("Bark")
					: ActionButton(h, browser, "MakeDefaultBrowser", "Make default", true),
			),
			browser.engineTrial &&
				TsRow(
					h,
					`Browser engine · ${browser.engineTrial.current}`,
					browser.engineTrial.origin === null
						? browser.engineTrial.sameWindow
							? "Open a web page outside the private profile to change its engine."
							: "Open a web page in the default profile to try another engine."
						: browser.engineTrial.sameWindow
							? "Reload this tab in the next engine with this site's cookies."
							: "Open this page in a separate window. Sign-ins stay with each engine.",
					ActionButton(h, browser, "OpenInOtherEngine"),
				),
			browser.engineTrial &&
				actionAvailable("ToggleSiteEngine", browser) &&
				(browser.engineTrial.sameWindow
					? TsRow(
							h,
							`Site engine · ${browser.engineTrial.siteEngine}`,
							`Choose which engine opens pages from ${browser.engineTrial.origin}.`,
							ActionButton(h, browser, "ToggleSiteEngine"),
						)
					: TsRow(
							h,
							"Use Chromium for this site",
							`Open addresses for ${browser.engineTrial.origin} from the command bar in Chromium until you close this window.`,
							TsSwitch(
								h,
								"Use Chromium for this site",
								browser.engineTrial.siteEngine === "Chromium",
								() => GeneralMessage.ClickedAction({ id: "ToggleSiteEngine" }),
							),
						)),
			...SearchRows(h, browser, model),
			suggestsSearches(browser.searchEngine) &&
				TsRow(
					h,
					"Show search suggestions",
					`What you type in the command bar is sent to ${searchEngineLabel(browser.searchEngine)} as you type it.`,
					TsSwitch(h, "Show search suggestions", browser.searchSuggestions === "On", (on) =>
						GeneralMessage.ClickedSearchSuggestions({ on }),
					),
				),
		]),
		TsGroup(h, "Site search keywords", KeywordRows(h, browser, model)),
		TsGroup(h, "Layout", [
			TsRow(
				h,
				"Address bar",
				Match.value(browser.addressBar).pipe(
					Match.when("Unified", () => "Centred across the whole window."),
					Match.when("TopBar", () => "Above the page, in the page’s colour."),
					Match.when("Sidebar", () => "Above your tabs in the sidebar."),
					Match.exhaustive,
				),
				h.choiceGroup
					.style(settingsStyles.windowPreviewGroup)
					.appearance("cards")
					.label("Address bar")
					.labelHidden()
					.options(places.map(({ value, label }) => ({ value, label, image: `layout:${value}` })))
					.selected([browser.addressBar])
					.on("change", ({ selected }) => {
						const place = places.find((each) => each.value === selected[0])
						return place === undefined
							? undefined
							: GeneralMessage.ClickedAddressBar({ place: place.value })
					}),
			),
			TsRow(
				h,
				"Show sidebar",
				null,
				TsShortcut(h, "⌘S", mac),
				TsSwitch(h, "Show sidebar", browser.sidebarVisible, () =>
					GeneralMessage.ClickedAction({ id: "ToggleSidebar" }),
				),
			),
			TsRow(
				h,
				"Share Favorites across profiles",
				"Shared Favorites open in the current profile. Private profiles stay separate.",
				TsSwitch(h, "Share Favorites across profiles", browser.shareFavorites, (enabled) =>
					GeneralMessage.ClickedShareFavorites({ enabled }),
				),
			),
			TsRow(
				h,
				"Sidebar width",
				"Drag the edge of the sidebar to resize it.",
				h.text.role("caption").tone("muted").children(`${browser.sidebarWidth} px`),
				ActionButton(h, browser, "ResetSidebarWidth", "Reset"),
			),
			WindowButtonsRow(h, browser),
		]),
		// Air Traffic Control: the Private profile opens no links from other apps, nor routes what it types.
		activeProfileOf(browser)?.private === true
			? null
			: TsGroup(h, "Air Traffic Control", LinkRows(h, browser, model)),
		TsGroup(h, "Tabs and windows", [
			TsRow(
				h,
				"Archive inactive tabs after",
				"Applies to Today tabs in this profile.",
				TsSegmented(
					h,
					"Archive inactive tabs after",
					ARCHIVE_AFTER.map((after) => ({ value: after, label: archiveAfterLabel(after) })),
					browser.archive.after,
					(after) => GeneralMessage.ClickedArchiveAfter({ after }),
				),
			),
			// Not in a Private profile, which keeps nothing of its pages once they close.
			activeProfileOf(browser)?.private === true
				? null
				: TsRow(
						h,
						"Archive Little Arcs after",
						"A Little Arc left alone this long closes, its page kept in the Archive.",
						TsSegmented(
							h,
							"Archive Little Arcs after",
							LITTLE_ARC_ARCHIVE_AFTER.map((after) => ({
								value: after,
								label: littleArcArchiveAfterLabel(after),
							})),
							browser.archive.littleAfter,
							(after) => GeneralMessage.ClickedLittleArcArchiveAfter({ after }),
						),
					),
			TsRow(
				h,
				"Archive",
				"Find and reopen archived tabs.",
				ActionButton(h, browser, "ShowArchive", "Open Archive"),
			),
			TsRow(
				h,
				"Memory Saver",
				memorySaverDescription(browser.memorySaver),
				TsSegmented(
					h,
					"Memory Saver",
					MEMORY_SAVER.map((mode) => ({ value: mode, label: memorySaverLabel(mode) })),
					browser.memorySaver,
					(mode) => GeneralMessage.ClickedMemorySaver({ mode }),
				),
			),
			supports(browser, "QuitConfirmation") &&
				TsRow(
					h,
					"Ask before quitting",
					null,
					TsShortcut(h, "⌘Q", mac),
					TsSwitch(h, "Ask before quitting", browser.confirmQuit, (confirm) =>
						GeneralMessage.ClickedConfirmQuit({ confirm }),
					),
				),
		]),
		TsGroup(h, "Import", [
			TsRow(
				h,
				"Bookmarks and history",
				"Import from Chrome, Firefox, Edge, Brave, Vivaldi, Dia or Chromium. Bookmarks become pinned tabs.",
				ActionButton(h, browser, "ImportBookmarks", "Import…"),
			),
			TsRow(
				h,
				"Import from Arc",
				supports(browser, "Extensions")
					? "Bring over spaces, tabs, themes, extensions and sign-ins."
					: "Bring over spaces, tabs, themes and sign-ins.",
				ActionButton(h, browser, "ImportFromArc", "Import…"),
			),
		]),
	]
}

export const GeneralSettings = GeneralDef.make({
	init: () => ({
		searchDraft: null,
		searchRev: 0,
		searchEdit: 0,
		keywordDraft: EMPTY_KEYWORD,
		keywordRev: ZERO_KEYWORD_REV,
		keywordEdit: 0,
		routeDraft: EMPTY_ROUTE,
		routeRev: 0,
		routeEdit: 0,
	}),
	update: {
		FoundSetting: ($, { title }) => $.run(scrolledTo(title)),
		Signaled: ($, { signal }) =>
			SheetSignal.match(signal, {
				// Opened, the template being typed is put back; the keyword and the route being added stay.
				OpenedSheet: () => evolve($, { searchDraft: null }),
				ClosedSheet: () => $.model,
				SwitchedProfile: () => $.model,
				ReceivedExtensions: () => $.model,
				PressedEscape: ({ page }) =>
					page === "General" ? evolve($, { searchDraft: null }) : $.model,
			}),
		ClickedAction: ($, { id }) => $.run(runAction(id)),
		ClickedAddressBar: ($, { place }) =>
			$.props.addressBar === place
				? $.model
				: $.run(send(ShellCommand.cases.SetAddressBar.make({ place }))),
		ClickedArchiveAfter: ($, { after }) =>
			$.run(send(ShellCommand.cases.SetArchiveAfter.make({ after }))),
		ClickedLittleArcArchiveAfter: ($, { after }) =>
			$.run(send(ShellCommand.cases.SetLittleArcArchiveAfter.make({ after }))),
		ClickedMemorySaver: ($, { mode }) =>
			$.props.memorySaver === mode
				? $.model
				: $.run(send(ShellCommand.cases.SetMemorySaver.make({ mode }))),
		ClickedShareFavorites: ($, { enabled }) =>
			$.run(send(ShellCommand.cases.SetShareFavorites.make({ enabled }))),
		ClickedConfirmQuit: ($, { confirm }) =>
			$.run(send(ShellCommand.cases.SetConfirmQuit.make({ confirm }))),
		ClickedWindowButtonsShown: ($, { shown }) =>
			$.run(send(ShellCommand.cases.SetWindowButtonsShown.make({ shown }))),
		ChangedSearchEngine: ($, { name }) => {
			if (!isEngineName(name)) return $.model
			// The user's own takes its template first; a preset is chosen at once.
			if (name === "Custom")
				return evolve($, {
					searchDraft: customTemplateOf($.props, $.model),
					searchEdit: $.model.searchEdit + 1,
				})
			return evolve($, { searchDraft: null }).run(
				send(ShellCommand.cases.SetSearchEngine.make({ engine: SearchEngine.make({ _tag: name }) })),
			)
		},
		UpdatedSearchTemplate: ($, { value, rev }) =>
			evolve($, { searchDraft: value, searchRev: Math.max($.model.searchRev, rev) }),
		UpdatedKeywordDraft: ($, { field, value, rev }) =>
			$.evolve({
				keywordDraft: { ...$.model.keywordDraft, [field]: value },
				keywordRev: { ...$.model.keywordRev, [field]: Math.max($.model.keywordRev[field], rev) },
			}),
		ClickedAddKeyword: ($) => {
			const search = draftedKeyword($.props, $.model)
			return search === null
				? $.model
				: $.evolve({
						keywordDraft: EMPTY_KEYWORD,
						keywordEdit: $.model.keywordEdit + 1,
					}).run(send(ShellCommand.cases.AddSiteSearch.make({ search })))
		},
		UpdatedRouteText: ($, { value, rev }) =>
			$.evolve({
				routeDraft: { ...$.model.routeDraft, text: value },
				routeRev: Math.max($.model.routeRev, rev),
			}),
		ClickedRouteMatch: ($, { match }) => $.evolve({ routeDraft: { ...$.model.routeDraft, match } }),
		ClickedRouteDestination: ($, { to }) => $.evolve({ routeDraft: { ...$.model.routeDraft, to } }),
		ClickedAddRoute: ($, { to }) => {
			const { match, text } = $.model.routeDraft
			const kept = keptLinkRouteText(text)
			if (kept === null) return $.model
			return $.evolve({
				routeDraft: { ...EMPTY_ROUTE, match, to },
				routeEdit: $.model.routeEdit + 1,
			}).run(
				send(
					ShellCommand.cases.AddLinkRoute.make({
						match,
						text: kept,
						destination: destinationOf(to),
					}),
				),
			)
		},
		ClickedRemoveRoute: ($, { id }) => $.run(send(ShellCommand.cases.RemoveLinkRoute.make({ id }))),
		ClickedMoveRoute: ($, { id, up }) => $.run(send(ShellCommand.cases.MoveLinkRoute.make({ id, up }))),
		ClickedLinkFallback: ($, { to }) =>
			$.run(send(ShellCommand.cases.SetLinkRouteFallback.make({ destination: destinationOf(to) }))),
		ClickedSearchSuggestions: ($, { on }) =>
			$.run(send(ShellCommand.cases.SetSearchSuggestions.make({ mode: on ? "On" : "Off" }))),
		ClickedRemoveKeyword: ($, { keyword }) =>
			$.run(send(ShellCommand.cases.RemoveSiteSearch.make({ keyword }))),
		ClickedSaveSearchTemplate: ($) => {
			const save = saveTemplate($.model)
			return save === null ? $.model : evolve($, { searchDraft: null }).run(save)
		},
	},
	subscriptions: () => [
		sheetSignals((signal) => GeneralMessage.Signaled({ signal })),
		foundSetting((title) => GeneralMessage.FoundSetting({ title })),
	],
	view: (h, model) => TsPage(h).children(...General(h, h.props, model)),
}).pipe(Component.provide(SendShellCommand.layer))
