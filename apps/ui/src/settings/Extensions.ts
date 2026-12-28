/**
 * Settings ▸ Extensions: the Bark Store's mods, those installed, and Chrome's extensions, to add from the Web
 * Store or by a pasted link. What is typed and where the page is (a listing, a manifest being edited, a search,
 * a Remove asked to confirm) are this page's own: kept while another section shows, and put back as the
 * sheet opens, as another profile becomes active, or by Escape (`signals.ts`).
 */
import {
	BrowserState,
	boostHostOf,
	type Extension,
	ExtensionInstall,
	extensionIdOf,
	hasModSurface,
	ModSurface,
	type ModManifest,
	modProblem,
	ONE_PASSWORD_MOD,
	ProfileId,
	parseMod,
	providerControl,
	ShellCommand,
	supports,
} from "@bark/protocol"
import { Component, UiSchema } from "@effect/ui"
import { type NoTextInput, TextField } from "@mapletechlabs/tessera"
import { Match, Result, Schema } from "effect"
import { barkScreen } from "../tessera/screen.ts"
import { listingFor, searchStore, storeManifest } from "../mods/store.ts"
import { closeOverlay } from "../overlay-exit.ts"
import { send, SendShellCommand } from "../SendShellCommand.ts"
import { firstGlyph } from "../tabs.ts"
import { BarkTile, Glyph } from "../tessera/extensions.ts"
import { DraftEvents, type PutBack, SheetSignal, sheetSignals } from "./signals.ts"
import { activeProfileOf, TsPage, TsSegmented, TsSwitch } from "./ts-parts.ts"
import { settingsStyles } from "../design/index.ts"

/** Where the Chrome Web Store's extensions begin, which Settings opens in a new tab. */
const WEB_STORE_URL = "https://chromewebstore.google.com/category/extensions"

/** A few extensions many people want, to install in one click. Their ids are the Web Store's. */
const UBLOCK_LITE = "ddkjiahejlhfcafbddmgiahcphecmpfh"
const POPULAR_EXTENSIONS: ReadonlyArray<{
	readonly id: string
	readonly name: string
	readonly blurb: string
	readonly tint: string
}> = [
	{
		id: UBLOCK_LITE,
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

const ExtensionPage = Schema.Literals(["Store", "Library", "Chrome"])
const storeDefaults = {
	extensionPage: "Store" as const,
	storeQuery: "",
	listing: null,
	modHost: "",
	modDraft: null,
}

const ExtensionsMessage = UiSchema.TaggedEnum({
	Signaled: { signal: SheetSignal },
	ChangedExtensionPage: { page: ExtensionPage },
	SearchedMods: { value: Schema.String, rev: Schema.optional(Schema.Int) },
	ViewedListing: { id: Schema.NullOr(Schema.String) },
	ChangedModHost: { value: Schema.String, rev: Schema.Int },
	InstalledListing: { profile: ProfileId, id: Schema.String },
	EditedMod: { value: Schema.NullOr(Schema.String), rev: Schema.optional(Schema.Int) },
	ClickedSaveMod: {},
	ClickedProvider: { profile: ProfileId, id: Schema.String, action: Schema.Literals(["Install", "Open"]) },
	ToggledSurface: { profile: ProfileId, id: Schema.String, surface: ModSurface, visible: Schema.Boolean },
	ToggledMod: { profile: ProfileId, id: Schema.String, enabled: Schema.Boolean },
	RemovedMod: { profile: ProfileId, id: Schema.String },
	ClickedExtensionPin: { id: Schema.String },
	UpdatedExtensionInput: { value: Schema.String, rev: Schema.Int },
	PressedExtensionInputEnter: {},
	ClickedInstallTyped: {},
	ClickedInstallPopular: { id: Schema.String },
	ClickedWebStore: {},
	ClickedRemoveExtension: { id: Schema.String },
	ClickedConfirmRemove: { id: Schema.String },
	ClickedCancelRemove: {},
})

const ExtensionsModel = Schema.Struct({
	/** What is typed or pasted in the field that installs an extension by its link or id. */
	extensionInput: Schema.String,
	extensionInputRev: Schema.Int,
	extensionInputEdit: Schema.Int,
	extensionPage: ExtensionPage,
	storeQuery: Schema.String,
	storeQueryRev: Schema.Int,
	storeQueryEdit: Schema.Int,
	listing: Schema.NullOr(Schema.String),
	modHost: Schema.String,
	modHostRev: Schema.Int,
	modHostEdit: Schema.Int,
	modDraft: Schema.NullOr(Schema.String),
	modDraftRev: Schema.Int,
	modDraftEdit: Schema.Int,
	/** The extension whose Remove was clicked once, which asks to be clicked again. */
	removing: Schema.NullOr(Schema.String),
})
type ExtensionsModel = typeof ExtensionsModel.Type

const ExtensionsDef = barkScreen({
	name: "ExtensionsSettings",
	props: BrowserState,
	model: ExtensionsModel,
	message: ExtensionsMessage,
	events: DraftEvents,
})
type H = Component.Helper<typeof ExtensionsDef>
type Child = NoTextInput<typeof ExtensionsMessage.Type>
type Up = Component.Update<
	ExtensionsModel,
	typeof ExtensionsMessage.Type,
	typeof DraftEvents.Type,
	BrowserState
>

const fieldState = (text: string, rev: number, edit: number) => TextField.State.make({ text, rev, edit })

/**
 * Escape puts a Remove asked to confirm back wherever the sheet is, and a manifest being edited, a listing open
 * or a search only while this is the section shown.
 */
const putBackOf = (model: ExtensionsModel): PutBack =>
	model.removing !== null
		? "Always"
		: model.modDraft !== null || model.listing !== null || model.storeQuery !== ""
			? "WhenShown"
			: "Nothing"

/** `$.evolve(patch)`, telling the sheet when it changes what Escape would put back. */
const evolve = ($: Up, patch: Partial<ExtensionsModel>) => {
	const putBack = putBackOf({ ...$.model, ...patch })
	return putBack === putBackOf($.model)
		? $.evolve(patch)
		: $.evolve(patch).emit(DraftEvents.ChangedPutBack({ putBack }))
}

/** What Escape puts back: a Remove asked to confirm, then a manifest being edited, a listing, a search. */
const escaped = (model: ExtensionsModel): Partial<ExtensionsModel> | null =>
	model.removing !== null
		? { removing: null }
		: model.modDraft !== null
			? { modDraft: null }
			: model.listing !== null
				? { listing: null }
				: model.storeQuery
					? { storeQuery: "", storeQueryEdit: model.storeQueryEdit + 1 }
					: null

/** The command that installs what the field holds, when it holds a Web Store id not installed yet. */
const installTyped = (browser: BrowserState, model: ExtensionsModel) => {
	const id = extensionIdOf(model.extensionInput)
	if (id === null || browser.extensions.some((each) => each.id === id)) return null
	return send(ShellCommand.cases.InstallExtension.make({ id }))
}

/** A tile with the extension's first letter, while Settings has no icon for it. */
const LetterTile = (h: H, name: string, tint: string) =>
	h.extension(BarkTile, { tint, letter: firstGlyph(name.trim()).toUpperCase() })

/** The same tint for an extension every time: a popular one's own, else one picked from its id. */
const tintOf = (id: string) => {
	const popular = POPULAR_EXTENSIONS.find((each) => each.id === id)
	if (popular !== undefined) return popular.tint
	const tints = ["green", "blue", "pink", "orange", "indigo", "cyan", "red", "cedar"]
	const sum = [...id].reduce((total, char) => total + char.charCodeAt(0), 0)
	return tints[sum % tints.length] ?? "green"
}

const extensionEngines = ({ runtimes = [] }: Extension) => {
	if (!runtimes.length) return ""
	const available = runtimes.filter((each) => each.status === "Available").map((each) => each.engine)
	const loading = runtimes.filter((each) => each.status === "Loading").map((each) => each.engine)
	const failed = runtimes.filter((each) => each.status === "Failed").map((each) => each.engine)
	const labels: string[] = []
	if (available.length)
		labels.push(available.join(" and ") + (available.length === 1 && runtimes.length > 1 ? " only" : ""))
	if (loading.length) labels.push("Starting in " + loading.join(" and ") + "…")
	if (failed.length) labels.push(failed.join(" and ") + " failed to load")
	return " · " + (labels.join(" · ") || "Unavailable in this build")
}
const running = (extension: Extension) =>
	extension.runtimes?.filter((each) => each.status === "Available" || each.status === "Loading") ?? []

const ExtensionRow = (h: H, extension: Extension, removing: string | null) =>
	h.stack
		.style(settingsStyles.cardRow())
		.axis("horizontal")
		.align("center")
		.children(
			LetterTile(h, extension.name, tintOf(extension.id)),
			h.stack
				.density("tight")
				.children(
					h.text.strong().children(extension.name),
					h.text
						.tone("muted")
						.children(`Version ${extension.version}${extensionEngines(extension)}`),
				),
			h.stack
				.axis("horizontal")
				.align("center")
				.children(
					h.text.tone("muted").children("In address bar"),
					TsSwitch(h, `Show ${extension.name} in the address bar`, extension.pinned, () =>
						ExtensionsMessage.ClickedExtensionPin({ id: extension.id }),
					),
					removing === extension.id
						? h.stack
								.axis("horizontal")
								.density("tight")
								.children(
									h.button
										.variant("danger")
										.label("Remove")
										.on(
											"press",
											ExtensionsMessage.ClickedConfirmRemove({ id: extension.id }),
										),
									h.button
										.variant("ghost")
										.label("Keep")
										.on("press", ExtensionsMessage.ClickedCancelRemove()),
								)
						: h.button
								.iconOnly()
								.icon("close")
								.label(`Remove ${extension.name}`)
								.on("press", ExtensionsMessage.ClickedRemoveExtension({ id: extension.id })),
				),
		)

/** How an install note reads: under way, refused, ready, or already done. */
type InstallTone = "busy" | "error" | "ready" | "done"

/** What the field under the store's card says about what was typed, or how the install goes. */
const installNote = (browser: BrowserState, input: string): { text: string; tone: InstallTone } | null => {
	const install = browser.extensionInstall
	if (install !== null)
		return ExtensionInstall.match(install, {
			Installing: () => ({ text: "Installing from the Chrome Web Store…", tone: "busy" as const }),
			Failed: ({ message }) => ({ text: `Could not install it: ${message}`, tone: "error" as const }),
		})
	if (input.trim() === "") return null
	const id = extensionIdOf(input)
	if (id === null)
		return { text: "Paste a link to an extension's page in the Chrome Web Store.", tone: "error" }
	return browser.extensions.some((each) => each.id === id)
		? { text: "This extension is already installed.", tone: "done" }
		: { text: "Ready to install. Press Enter.", tone: "ready" }
}

const PopularCard = (h: H, browser: BrowserState, pick: (typeof POPULAR_EXTENSIONS)[number]) => {
	const installed = browser.extensions.some((each) => each.id === pick.id)
	const busy = ExtensionInstall.guards.Installing(browser.extensionInstall)
	const installing = busy && browser.extensionInstall.id === pick.id
	return h.frame
		.style(settingsStyles.popularCard)
		.surface("card")
		.children(
			LetterTile(h, pick.name, pick.tint),
			h.stack
				.density("tight")
				.children(h.text.strong().children(pick.name), h.text.tone("muted").children(pick.blurb)),
			installed
				? h.badge.icon("check").label("Added")
				: h.button
						.variant("secondary")
						.disabled(busy)
						.label(`Install ${pick.name}`)
						.detail(installing ? "Adding…" : "Get")
						.on("press", ExtensionsMessage.ClickedInstallPopular({ id: pick.id })),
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

const ModEditor = (h: H, browser: BrowserState, model: ExtensionsModel, draft: string) => {
	const result = parseMod(draft)
	const manifest = Result.isSuccess(result) ? result.success : null
	const problem = Result.isFailure(result)
		? result.failure.message.slice(0, 180)
		: modProblem(result.success)
	const replacing = browser.mods.find((mod) => mod.manifest.id === manifest?.id)
	const statusText = problem ?? (manifest ? modDetails(manifest) : "")
	return h.frame.surface("card").children(
		h.stack
			.style(settingsStyles.cardBody())
			.density("regular")
			.children(
				h.text.strong().children("Manifest JSON"),
				h.textArea
					.label("Bark mod manifest")
					.placeholder("Paste a Bark mod manifest from your agent or write your own")
					.value(fieldState(draft, model.modDraftRev, model.modDraftEdit))
					.on("change", ({ value, rev }) => ExtensionsMessage.EditedMod({ value, rev })),
				draft !== "" &&
					statusText !== "" &&
					h.banner.tone(problem !== null ? "danger" : "neutral").description(statusText),
				problem === null &&
					replacing?.manifest.ui?.state === "profile" &&
					h.text
						.tone("muted")
						.children(
							manifest?.ui?.state === "profile"
								? "The replacement can read this mod’s saved data."
								: "Replacing this mod will clear its saved data.",
						),
				h.stack
					.axis("horizontal")
					.align("center")
					.children(
						h.button
							.variant("ghost")
							.label("Cancel")
							.on("press", ExtensionsMessage.EditedMod({ value: null })),
						h.button
							.variant("primary")
							.disabled(problem !== null)
							.label(replacing ? `Replace ${manifest?.id}` : "Add mod")
							.on("press", ExtensionsMessage.ClickedSaveMod()),
					),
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

const Mods = (h: H, browser: BrowserState, model: ExtensionsModel) => {
	const profile = browser.activeProfileId
	return h.section
		.appearance("sidebar")
		.title("Installed Bark mods")
		.children(
			browser.mods.length === 0
				? h.emptyState
						.icon("integration")
						.description("Add a mod to customize this profile.")
						.action(
							h.button
								.variant("secondary")
								.label("Browse Bark Store")
								.on("press", ExtensionsMessage.ChangedExtensionPage({ page: "Store" })),
						)
				: h.frame.surface("card").children(
						...browser.mods.map((mod) => {
							const { manifest, enabled } = mod
							const control = providerControl(mod)
							const id = manifest.id
							const removing = model.removing === `mod:${id}`
							const listing = listingFor(id)
							return h.stack
								.style(settingsStyles.cardRow())
								.axis("horizontal")
								.align("center")
								.children(
									listing
										? h.extension(BarkTile, { tint: listing.tint, glyph: listing.glyph })
										: LetterTile(h, manifest.name, tintOf(id)),
									h.stack.density("tight").children(
										h.text.strong().children(manifest.name),
										h.text
											.tone("muted")
											.children(
												manifest.provider
													? mod.providerVersion
														? `Extension ${mod.providerVersion} · Sidebar and palette`
														: "Requires the official browser extension"
													: modDetails(manifest, true),
											),
										(manifest.ui || manifest.commands) &&
											h.stack
												.axis("horizontal")
												.wrap()
												.density("tight")
												.children(
													...ModSurface.literals.map((surface) => {
														if (!hasModSurface(manifest, surface)) return null
														const visible = !mod.hidden?.includes(surface)
														return h.button
															.variant("chip")
															.toggle()
															.selected(visible)
															.icon("check")
															.label(
																surfaceNames[surface] +
																	" for " +
																	manifest.name,
															)
															.detail(surfaceNames[surface])
															.on(
																"press",
																ExtensionsMessage.ToggledSurface({
																	profile,
																	id,
																	surface,
																	visible: !visible,
																}),
															)
													}),
												),
									),
									h.stack
										.axis("horizontal")
										.align("center")
										.children(
											removing
												? h.stack
														.axis("horizontal")
														.density("tight")
														.children(
															h.button.variant("danger").label("Remove").on(
																"press",
																ExtensionsMessage.RemovedMod({
																	profile,
																	id,
																}),
															),
															h.button
																.variant("ghost")
																.label("Keep")
																.on(
																	"press",
																	ExtensionsMessage.ClickedCancelRemove(),
																),
														)
												: h.stack
														.axis("horizontal")
														.align("center")
														.children(
															TsSwitch(
																h,
																`Enable ${manifest.name}`,
																enabled,
																(next) =>
																	ExtensionsMessage.ToggledMod({
																		profile,
																		id,
																		enabled: next,
																	}),
															),
															control?.action
																? h.button
																		.variant("secondary")
																		.label(
																			control.action === "Open"
																				? "Open"
																				: "Install…",
																		)
																		.on(
																			"press",
																			ExtensionsMessage.ClickedProvider(
																				{
																					profile,
																					id,
																					action: control.action,
																				},
																			),
																		)
																: manifest.provider
																	? null
																	: h.button
																			.variant("ghost")
																			.label("Edit")
																			.on(
																				"press",
																				ExtensionsMessage.EditedMod({
																					value: JSON.stringify(
																						manifest,
																						null,
																						2,
																					),
																				}),
																			),
															h.button
																.iconOnly()
																.icon("close")
																.label(`Remove ${manifest.name}`)
																.on(
																	"press",
																	ExtensionsMessage.ClickedRemoveExtension({
																		id: `mod:${id}`,
																	}),
																),
														),
										),
								)
						}),
					),
		)
}

const ExtensionTabs = (h: H, browser: BrowserState, model: ExtensionsModel) =>
	h.stack
		.style(settingsStyles.tabRow)
		.axis("horizontal")
		.wrap()
		.align("center")
		.children(
			TsSegmented<typeof ExtensionsMessage.Type, typeof ExtensionPage.Type>(
				h,
				"Extension source",
				[
					{ value: "Store", label: "Bark Store", icon: "integration" },
					{ value: "Library", label: `Installed · ${browser.mods.length}` },
					// A host without Chrome extensions has only Bark's mods to show.
					...(supports(browser, "Extensions")
						? [{ value: "Chrome" as const, label: "Chrome" }]
						: []),
				],
				model.extensionPage,
				(page) => ExtensionsMessage.ChangedExtensionPage({ page }),
			),
			model.extensionPage !== "Chrome" &&
				h.button
					.variant("secondary")
					.icon("code")
					.label("Custom mod")
					.on("press", ExtensionsMessage.EditedMod({ value: "" })),
		)

const Store = (h: H, browser: BrowserState, model: ExtensionsModel) => {
	const listings = searchStore(model.storeQuery)
	return h.stack.children(
		h.stack
			.style(settingsStyles.storeSearch)
			.axis("horizontal")
			.align("center")
			.children(
				h.icon.name("search"),
				h.textField
					.label("Search Bark Store")
					.placeholder("Search mods")
					.value(fieldState(model.storeQuery, model.storeQueryRev, model.storeQueryEdit))
					.on("change", ({ value, rev }) => ExtensionsMessage.SearchedMods({ value, rev })),
				model.storeQuery !== "" &&
					h.button
						.iconOnly()
						.icon("close")
						.label("Clear search")
						.on("press", ExtensionsMessage.SearchedMods({ value: "" })),
			),
		h.stack
			.style(settingsStyles.sectionLine)
			.axis("horizontal")
			.wrap()
			.align("center")
			.children(
				h.heading
					.style(settingsStyles.sectionHeading)
					.level("3")
					.children(model.storeQuery.trim() ? "Search results" : "Made for Bark"),
				h.text.children("No Chrome extensions required"),
			),
		listings.length === 0
			? h.emptyState.description("No matching mods. Try a site, sidebar or palette search.")
			: h.grid.density("tight").children(
					...listings.map(({ manifest, glyph, tint, summary }) => {
						const added = browser.mods.some((mod) => mod.manifest.id === manifest.id)
						return h.item
							.group()
							.key(manifest.id)
							.leadingSize("large")
							.title(manifest.name)
							.subtitle(summary)
							.selected(added)
							.leading(h.extension(BarkTile, { tint, glyph }))
							.trailing(h.icon.name(added ? "check" : "plus"))
							.on(
								"press",
								added
									? ExtensionsMessage.ChangedExtensionPage({ page: "Library" })
									: ExtensionsMessage.ViewedListing({ id: manifest.id }),
							)
					}),
				),
	)
}

const StoreDetail = (h: H, browser: BrowserState, model: ExtensionsModel) => {
	const listing = listingFor(model.listing)
	const manifest = storeManifest(model.listing, model.modHost)
	if (!listing || !manifest) return null
	const problem = modProblem(manifest)
	const profile = activeProfileOf(browser)
	const installed = browser.mods.some((mod) => mod.manifest.id === manifest.id)
	return h.stack.align("start").children(
		h.button
			.variant("ghost")
			.icon("chevron-left")
			.label("Bark Store")
			.on("press", ExtensionsMessage.ViewedListing({ id: null })),
		h.frame.surface("card").children(
			h.stack
				.style(settingsStyles.cardBody())
				.density("relaxed")
				.align("start")
				.children(
					h.stack
						.style(settingsStyles.detailHeader)
						.axis("horizontal")
						.density("relaxed")
						.align("center")
						.children(
							h.extension(BarkTile, { tint: listing.tint, glyph: listing.glyph, large: true }),
							h.stack
								.density("tight")
								.children(
									h.heading.level("3").children(manifest.name),
									h.text
										.tone("muted")
										.children(`For ${profile?.name ?? "this profile"} · By Bark`),
								),
							h.button
								.variant("primary")
								.disabled(problem !== null || installed)
								.label(installed ? "Installed" : "Add mod")
								.on(
									"press",
									ExtensionsMessage.InstalledListing({
										profile: browser.activeProfileId,
										id: manifest.id,
									}),
								),
						),
					h.text.strong().children(listing.detail),
					manifest.content &&
						h.stack.density("tight").children(
							h.text.tone("muted").children("Apply to site"),
							h.stack
								.style(settingsStyles.fieldBar())
								.axis("horizontal")
								.align("center")
								.children(
									h.extension(Glyph, { name: "globe" }),
									h.textField
										.label("Site domain")
										.placeholder("example.com")
										.value(fieldState(model.modHost, model.modHostRev, model.modHostEdit))
										.on("change", ({ value, rev }) =>
											ExtensionsMessage.ChangedModHost({ value, rev }),
										),
								),
						),
					h.stack
						.axis("horizontal")
						.align("center")
						.children(
							h.extension(Glyph, { name: manifest.content?.js ? "code" : "sliders" }),
							h.banner.tone("neutral").description(problem ?? modDetails(manifest)),
						),
					...(manifest.commands ?? []).map((command) =>
						h.stack
							.axis("horizontal")
							.align("center")
							.children(h.icon.name("link"), h.text.tone("muted").children(command.title)),
					),
					Boolean(manifest.content?.js) &&
						h.text
							.tone("muted")
							.children(
								"Page scripts run when a document opens. Reload open pages after disabling to clear their changes.",
							),
					h.button
						.variant("secondary")
						.icon("code")
						.disabled(problem !== null || installed)
						.label("Review or edit manifest")
						.on(
							"press",
							ExtensionsMessage.EditedMod({ value: JSON.stringify(manifest, null, 2) }),
						),
				),
		),
	)
}

const ChromeExtensions = (h: H, browser: BrowserState, model: ExtensionsModel): Array<Child> => {
	if (!supports(browser, "Extensions"))
		return [
			h.text.tone("muted").children("Chrome extensions aren’t available in this version of Bark yet."),
		]
	const profile = activeProfileOf(browser)
	const note = installNote(browser, model.extensionInput)
	const typedId = extensionIdOf(model.extensionInput)
	const busy = ExtensionInstall.guards.Installing(browser.extensionInstall)
	const noteTone =
		note?.tone === "error"
			? "danger"
			: note?.tone === "ready" || note?.tone === "done"
				? "success"
				: "neutral"
	return [
		h.frame.surface("card").children(
			h.stack.style(settingsStyles.cardBody()).children(
				h.stack
					.style(settingsStyles.detailHeader)
					.axis("horizontal")
					.density("relaxed")
					.align("center")
					.children(
						h.extension(BarkTile, { tint: "green", glyph: "puzzle", large: true }),
						h.stack
							.density("tight")
							.children(
								h.heading.level("3").children("Add extensions"),
								h.text
									.tone("muted")
									.children(
										profile?.private === true
											? "Extensions added here are removed when you close the Private profile."
											: `Chrome extensions will be added to ${profile?.name ?? "this profile"}.`,
									),
							),
						h.button
							.variant("primary")
							.label("Open Chrome Web Store")
							.on("press", ExtensionsMessage.ClickedWebStore()),
					),
				h.stack
					.style(settingsStyles.fieldBar())
					.axis("horizontal")
					.align("center")
					.children(
						h.icon.name("link"),
						h.textField
							.label("Chrome Web Store link or id")
							.placeholder("Paste a Chrome Web Store link or extension ID")
							.value(
								fieldState(
									model.extensionInput,
									model.extensionInputRev,
									model.extensionInputEdit,
								),
							)
							.on("change", ({ value, rev }) =>
								ExtensionsMessage.UpdatedExtensionInput({ value, rev }),
							)
							.on("submit", () => ExtensionsMessage.PressedExtensionInputEnter()),
						h.button
							.variant("primary")
							.disabled(
								typedId === null ||
									busy ||
									browser.extensions.some((each) => each.id === typedId),
							)
							.label(busy ? "Installing…" : "Install")
							.on("press", ExtensionsMessage.ClickedInstallTyped()),
					),
				note !== null && h.banner.tone(noteTone).description(note.text),
			),
		),
		profile?.private !== true &&
			!browser.mods.some((mod) => mod.manifest.provider) &&
			h.stack
				.style(settingsStyles.companionBanner)
				.axis("horizontal")
				.wrap()
				.align("center")
				.children(
					h.icon.name("keyboard"),
					h.stack
						.density("tight")
						.children(
							h.text.strong().children("1Password shortcut"),
							h.text.tone("muted").children("Requires the Chrome extension."),
						),
					h.button
						.variant("secondary")
						.label("Add shortcut…")
						.on(
							"press",
							ExtensionsMessage.EditedMod({ value: JSON.stringify(ONE_PASSWORD_MOD, null, 2) }),
						),
				),
		h.section
			.appearance("sidebar")
			.title(browser.extensions.length === 0 ? "Installed" : `Installed · ${browser.extensions.length}`)
			.children(
				browser.extensions.length === 0
					? h.emptyState.description("Extensions you install will appear here.")
					: h.frame
							.surface("card")
							.children(
								...browser.extensions.map((extension) =>
									ExtensionRow(h, extension, model.removing),
								),
							),
				browser.extensions.some((each) => running(each).length > 1) &&
					h.text.tone("muted").children("Extension settings can differ between engines."),
				browser.extensions.some(
					(each) =>
						each.id === UBLOCK_LITE &&
						running(each).some((runtime) => runtime.engine === "WebKit"),
				) &&
					h.text
						.tone("muted")
						.children(
							"On startup, WebKit may load pages before uBlock Origin Lite starts blocking.",
						),
			),
		h.section
			.appearance("sidebar")
			.title("Popular")
			.children(
				h.grid
					.density("relaxed")
					.children(...POPULAR_EXTENSIONS.map((pick) => PopularCard(h, browser, pick))),
			),
	]
}

const Extensions = (h: H, browser: BrowserState, model: ExtensionsModel) => {
	if (activeProfileOf(browser)?.private) return ChromeExtensions(h, browser, model)
	if (model.modDraft !== null) return [ModEditor(h, browser, model, model.modDraft)]
	if (model.listing !== null) return [StoreDetail(h, browser, model)]
	return [
		ExtensionTabs(h, browser, model),
		...Match.value(model.extensionPage).pipe(
			Match.when("Store", () => [Store(h, browser, model)]),
			Match.when("Library", () => [Mods(h, browser, model)]),
			Match.when("Chrome", () => ChromeExtensions(h, browser, model)),
			Match.exhaustive,
		),
	]
}

export const ExtensionsSettings = ExtensionsDef.make({
	init: () => ({
		extensionInput: "",
		extensionInputRev: 0,
		extensionInputEdit: 0,
		...storeDefaults,
		storeQueryRev: 0,
		storeQueryEdit: 0,
		modHostRev: 0,
		modHostEdit: 0,
		modDraftRev: 0,
		modDraftEdit: 0,
		removing: null,
	}),
	update: {
		Signaled: ($, { signal }) =>
			SheetSignal.match(signal, {
				OpenedSheet: () =>
					evolve($, {
						...storeDefaults,
						storeQueryEdit: $.model.storeQueryEdit + 1,
						removing: null,
					}),
				ClosedSheet: () => $.model,
				SwitchedProfile: () =>
					evolve($, {
						...storeDefaults,
						storeQueryEdit: $.model.storeQueryEdit + 1,
						removing: null,
						extensionInput: "",
						extensionInputEdit: $.model.extensionInputEdit + 1,
					}),
				// What was pasted is cleared once its extension is in.
				ReceivedExtensions: ({ ids }) => {
					const typed = extensionIdOf($.model.extensionInput)
					return typed !== null && ids.includes(typed)
						? $.evolve({ extensionInput: "", extensionInputEdit: $.model.extensionInputEdit + 1 })
						: $.model
				},
				PressedEscape: ({ page }) => {
					const patch = page === "Extensions" ? escaped($.model) : null
					return patch === null ? $.model : evolve($, patch)
				},
			}),
		ChangedExtensionPage: ($, { page }) =>
			evolve($, {
				...storeDefaults,
				storeQueryEdit: $.model.storeQueryEdit + 1,
				extensionPage: page,
				removing: null,
			}),
		SearchedMods: ($, { value, rev }) =>
			evolve(
				$,
				rev !== undefined
					? { storeQuery: value, storeQueryRev: Math.max($.model.storeQueryRev, rev) }
					: { storeQuery: value, storeQueryEdit: $.model.storeQueryEdit + 1 },
			),
		ViewedListing: ($, { id }) => {
			const browser = $.props
			const url = browser.tabs.find((tab) => tab.id === browser.activeTabId)?.url
			return evolve($, {
				listing: id,
				modHost: url ? (boostHostOf(url) ?? "") : "",
				modHostEdit: $.model.modHostEdit + 1,
				removing: null,
			})
		},
		ChangedModHost: ($, { value, rev }) =>
			$.evolve({ modHost: value, modHostRev: Math.max($.model.modHostRev, rev) }),
		InstalledListing: ($, { id, profile }) => {
			const browser = $.props
			const manifest = storeManifest(id, $.model.modHost)
			if (
				browser.activeProfileId !== profile ||
				activeProfileOf(browser)?.private ||
				id !== $.model.listing ||
				!manifest ||
				modProblem(manifest) ||
				browser.mods.some((mod) => mod.manifest.id === id)
			)
				return $.model
			return evolve($, { ...storeDefaults, extensionPage: "Library" }).run(
				send(ShellCommand.cases.SaveMod.make({ profile, manifest })),
			)
		},
		EditedMod: ($, { value, rev }) =>
			evolve(
				$,
				rev !== undefined
					? { modDraft: value, modDraftRev: Math.max($.model.modDraftRev, rev), removing: null }
					: { modDraft: value, modDraftEdit: $.model.modDraftEdit + 1, removing: null },
			),
		ClickedProvider: ($, { profile, id, action }) =>
			$.run(send(ShellCommand.cases.UseModProvider.make({ profile, id, action }))),
		ClickedSaveMod: ($) => {
			const profile = $.props.activeProfileId
			const result = parseMod($.model.modDraft)
			if (Result.isFailure(result) || modProblem(result.success)) return $.model
			return evolve($, { ...storeDefaults, extensionPage: "Library" }).run(
				send(ShellCommand.cases.SaveMod.make({ profile, manifest: result.success })),
			)
		},
		ToggledSurface: ($, { profile, id, surface, visible }) =>
			$.run(send(ShellCommand.cases.SetModSurface.make({ profile, id, surface, visible }))),
		ToggledMod: ($, { profile, id, enabled }) =>
			$.run(send(ShellCommand.cases.SetModEnabled.make({ profile, id, enabled }))),
		RemovedMod: ($, { profile, id }) =>
			evolve($, { removing: null, modDraft: null }).run(
				send(ShellCommand.cases.RemoveMod.make({ profile, id })),
			),
		UpdatedExtensionInput: ($, { value, rev }) =>
			$.evolve({
				extensionInput: value,
				extensionInputRev: Math.max($.model.extensionInputRev, rev),
			}),
		PressedExtensionInputEnter: ($) => {
			const install = installTyped($.props, $.model)
			return install === null ? $.model : $.run(install)
		},
		ClickedInstallTyped: ($) => {
			const install = installTyped($.props, $.model)
			return install === null ? $.model : $.run(install)
		},
		ClickedInstallPopular: ($, { id }) => $.run(send(ShellCommand.cases.InstallExtension.make({ id }))),
		ClickedWebStore: ($) =>
			$.run(send(ShellCommand.cases.OpenTab.make({ input: WEB_STORE_URL }))).run(closeOverlay),
		ClickedRemoveExtension: ($, { id }) => evolve($, { removing: id }),
		ClickedConfirmRemove: ($, { id }) =>
			evolve($, { removing: null }).run(send(ShellCommand.cases.UninstallExtension.make({ id }))),
		ClickedCancelRemove: ($) => evolve($, { removing: null }),
		ClickedExtensionPin: ($, { id }) =>
			$.run(send(ShellCommand.cases.ToggleExtensionPinned.make({ id }))),
	},
	subscriptions: () => [sheetSignals((signal) => ExtensionsMessage.Signaled({ signal }))],
	view: (h, model) => TsPage(h).children(...Extensions(h, h.props, model)),
}).pipe(Component.provide(SendShellCommand.layer))
