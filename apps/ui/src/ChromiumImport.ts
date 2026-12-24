/**
 * The sheet that brings Firefox, or Chrome and its kind, over (Edge, Brave, Vivaldi, Dia, Chromium, and Arc's history): the
 * user picks one profile of the browsers found here, and its bookmarks, its history or both. It is drawn
 * in the overlay's view while `BrowserState.overlay` is `ChromiumImport`, and `BrowserState.chromiumImport`
 * says how far the import is. The shell looks for the browsers and does the importing, so the sheet only
 * keeps which profile is picked and what was unticked. It is the Arc sheet's sibling (`ArcImport.ts`), in
 * its clothes: the same cards, buttons and exit.
 */
import {
	type BrowserState,
	hasOverlay,
	BrowserState as BrowserStateSchema,
	type ChromiumBrowser,
	ChromiumImport as ChromiumImportStage,
	type ChromiumProfile,
	type ChromiumSelection,
} from "@bark/protocol"
import { Component, Subscription, UiSchema } from "@effect/ui"
import { Layer, Match, Schema, Stream } from "effect"
import {
	CHROMIUM_STEP_LINES,
	CHROMIUM_STEP_PROGRESS,
	chromiumDoneLineOf,
	chromiumDoneTitleOf,
	chromiumImportLabelOf,
	chromiumSelectionOf,
	chromiumSkippedLineOf,
	choicesOf,
	contentsOf,
	isNothingPicked,
	pickedOf,
	profileLabelOf,
} from "./chromium-library.ts"
import { barkScreen } from "./tessera/screen.ts"
import { plural } from "./arc-library.ts"
import { importFromChromium, sheetKeys } from "./import-sheet.ts"
import { closeOverlay, finishExit, SHEET_EXIT_MS, WaitForExit, waitForExit } from "./overlay-exit.ts"
import { SendShellCommand } from "./SendShellCommand.ts"
import { ShellBridge } from "./ShellBridge.ts"
import { ImportSheetOverlay } from "./tessera/imports.ts"

const ChromiumImportMessage = UiSchema.TaggedEnum({
	ChangedBrowserState: { state: BrowserStateSchema },
	ClickedProfile: { id: Schema.String },
	ClickedBookmarks: {},
	ClickedHistory: {},
	ClickedImport: {},
	ClickedHide: {},
	ClickedNotNow: {},
	ClickedDone: {},
	PressedEnterOnQuietButton: {},
	PressedEnter: {},
	PressedEscape: {},
	PressedOutside: {},
	CompletedWaitForExit: {},
})

const ChromiumImportModel = Schema.Struct({
	browser: Schema.NullOr(BrowserStateSchema),
	/** What the sheet showed when it closed, which it keeps showing while it animates away. */
	leaving: Schema.NullOr(BrowserStateSchema),
	/** The profile picked, or `null` for the first one found. */
	picked: Schema.NullOr(Schema.String),
	/** Everything the profile has comes along unless it is unticked. */
	leftBookmarks: Schema.Boolean,
	leftHistory: Schema.Boolean,
	/** Import was pressed and the shell has not said it started yet. */
	importing: Schema.Boolean,
	focusRev: Schema.Int,
})
type ChromiumImportModel = typeof ChromiumImportModel.Type

const ChromiumImportDef = barkScreen({
	name: "ChromiumImport",
	model: ChromiumImportModel,
	message: ChromiumImportMessage,
})

const isOpen = (browser: BrowserState | null): browser is BrowserState =>
	hasOverlay(browser, "ChromiumImport")

/** How far the import is. The shell opens the sheet as it starts looking, so no word yet is that. */
const stageOf = (browser: BrowserState): ChromiumImportStage =>
	browser.chromiumImport ?? ChromiumImportStage.cases.Scanning.make({})

const profilesOf = (browser: BrowserState | null): ReadonlyArray<ChromiumProfile> =>
	browser?.chromiumImport?._tag === "Ready" ? browser.chromiumImport.profiles : []

/** What Import would send now, or `null` while there is nothing to send or it was sent already. */
const pendingSelectionOf = (model: ChromiumImportModel): ChromiumSelection | null => {
	const profile = pickedOf(model, profilesOf(model.browser))
	if (profile === null || model.importing) return null
	const selection = chromiumSelectionOf(model, profile)
	return isNothingPicked(selection) ? null : selection
}

/** The sheet's glow: Chrome's blue and green, then Bark's cedar and amber. */
const CHROME_GLOW = ["#4285f4", "#34a853", "#c2542d", "#f2a541"]

/** Each browser's colours, as its icon has them, for its card's swatch. */
const colorsOf = (browser: ChromiumBrowser) =>
	Match.value(browser).pipe(
		Match.when("Chrome", () => ({ from: "#4285f4", to: "#34a853" })),
		Match.when("Edge", () => ({ from: "#0c59a4", to: "#2bc4e2" })),
		Match.when("Brave", () => ({ from: "#fb542b", to: "#ff8a3d" })),
		Match.when("Vivaldi", () => ({ from: "#ef3939", to: "#ff7a6b" })),
		Match.when("Dia", () => ({ from: "#f5b80f", to: "#ffd75e" })),
		Match.when("Chromium", () => ({ from: "#5b8def", to: "#a3c2ff" })),
		Match.when("Arc", () => ({ from: "#ff5060", to: "#5b5bd6" })),
		Match.when("Firefox", () => ({ from: "#ff7139", to: "#ffbd4f" })),
		Match.exhaustive,
	)

const changedBrowserState = ChromiumImportDef.update("ChangedBrowserState", ($, { state }) => {
	const before = $.model.browser
	if (!isOpen(state)) {
		return isOpen(before)
			? $.evolve({ browser: state, leaving: before }).run(
					waitForExit(SHEET_EXIT_MS, ChromiumImportMessage.CompletedWaitForExit()),
				)
			: $.evolve({ browser: state })
	}
	// Opened, or opened again mid-exit: everything is ticked again, the first profile picked.
	if (!isOpen(before)) {
		return $.evolve({
			browser: state,
			leaving: null,
			picked: null,
			leftBookmarks: false,
			leftHistory: false,
			importing: false,
			focusRev: $.model.focusRev + 1,
		})
	}
	if (stageOf(state)._tag === stageOf(before)._tag) return $.evolve({ browser: state })
	// The sheet grows or shrinks to what it shows next rather than jumping (the `arc` view transition).
	return $.evolve({ browser: state, importing: false, focusRev: $.model.focusRev + 1 }).viewTransition([
		"arc",
	])
})

const requestedImport = ChromiumImportDef.update(($) => {
	const selection = pendingSelectionOf($.model)
	return selection === null ? $.model : $.evolve({ importing: true }).run(importFromChromium(selection))
})

const viewProps = (model: ChromiumImportModel) => {
	const leaving = !isOpen(model.browser)
	const browser = leaving ? model.leaving : model.browser
	if (!isOpen(browser)) {
		return {
			open: false,
			leaving: false,
			stage: "Scanning",
			importing: false,
			titleId: "chromium-title",
			glow: CHROME_GLOW,
			focusRev: model.focusRev,
			header: null,
			body: { _tag: "None" as const },
			footer: null,
		}
	}
	const stage = stageOf(browser)
	const base = {
		open: true,
		leaving,
		stage: stage._tag,
		importing: model.importing,
		titleId: "chromium-title",
		glow: CHROME_GLOW,
		focusRev: model.focusRev,
	}
	return ChromiumImportStage.match(stage, {
		Scanning: () => ({
			...base,
			header: {
				doneEmblem: false,
				title: "Looking for your browsers…",
				detail: "Chrome, Firefox, Edge, Brave, Vivaldi, Dia and Chromium.",
				summary: null,
				skipped: null,
				reason: null,
				problems: [],
			},
			body: { _tag: "Skeleton" as const, tallFirst: false },
			footer: {
				note: "",
				quiet: { label: "Not Now", action: "notNow" },
				primary: null,
			},
		}),
		Ready: ({ profiles }) => {
			const choices = choicesOf(profiles)
			const picked = pickedOf(model, profiles)
			if (picked === null) {
				return {
					...base,
					header: {
						doneEmblem: false,
						title: "No other browser here",
						detail: "Bark looked for Chrome, Firefox, Edge, Brave, Vivaldi, Dia and Chromium on this computer and found no bookmarks or history to bring over.",
						summary: null,
						skipped: null,
						reason: null,
						problems: [],
					},
					body: { _tag: "None" as const },
					footer: {
						note: "",
						quiet: null,
						primary: { label: "Close", disabled: false, action: "done" },
					},
				}
			}
			const selection = chromiumSelectionOf(model, picked)
			const { from, to } = colorsOf(picked.browser)
			const items: Array<
				| { readonly _tag: "Label"; readonly text: string }
				| {
						readonly _tag: "RadioGroup"
						readonly ariaLabel: string
						readonly cards: ReadonlyArray<{
							readonly id: string
							readonly monogram: string
							readonly icon: string | null
							readonly title: string
							readonly meta: string
							readonly picked: boolean
							readonly tint: ReadonlyArray<string>
						}>
				  }
				| {
						readonly _tag: "Card"
						readonly card: {
							readonly id: string
							readonly extraClass: string
							readonly titleAttr: string | null
							readonly pressed: boolean
							readonly disabled: boolean
							readonly tint: ReadonlyArray<string>
							readonly swatchGlyph: string | null
							readonly swatchText: string | null
							readonly swatchMonogram: boolean
							readonly title: string
							readonly meta: string
							readonly tiles: null
							readonly tilesBeforeTick: boolean
							readonly privacy: null
						}
				  }
			> = []
			if (choices.length > 1) {
				items.push({ _tag: "Label", text: "From" })
				items.push({
					_tag: "RadioGroup",
					ariaLabel: "Browser",
					cards: choices.map((profile) => {
						const colors = colorsOf(profile.browser)
						return {
							id: profile.id,
							monogram: profile.browser.slice(0, 1),
							icon: profile.icon,
							title: profileLabelOf(profile, profiles),
							meta: contentsOf(profile),
							picked: profile.id === picked.id,
							tint: [colors.from, colors.to],
						}
					}),
				})
			}
			items.push({ _tag: "Label", text: `From ${profileLabelOf(picked, profiles)}` })
			if (picked.bookmarks > 0) {
				items.push({
					_tag: "Card",
					card: {
						id: "bookmarks",
						extraClass: "",
						titleAttr: null,
						pressed: selection.bookmarks,
						disabled: false,
						tint: [from, to],
						swatchGlyph: "pin",
						swatchText: null,
						swatchMonogram: false,
						title: "Bookmarks",
						meta: `${plural(picked.bookmarks, "bookmark", "bookmarks")} as Pinned tabs, in one folder`,
						tiles: null,
						tilesBeforeTick: false,
						privacy: null,
					},
				})
			} else if (picked.bookmarksProblem !== null) {
				items.push({
					_tag: "Card",
					card: {
						id: "bookmarks",
						extraClass: "",
						titleAttr: null,
						pressed: false,
						disabled: true,
						tint: [from, to],
						swatchGlyph: "pin",
						swatchText: null,
						swatchMonogram: false,
						title: "Bookmarks",
						meta: picked.bookmarksProblem,
						tiles: null,
						tilesBeforeTick: false,
						privacy: null,
					},
				})
			}
			if (picked.history) {
				items.push({
					_tag: "Card",
					card: {
						id: "history",
						extraClass: "",
						titleAttr: null,
						pressed: selection.history,
						disabled: false,
						tint: ["#2f8f7b", "#8fd0a2"],
						swatchGlyph: "reopen",
						swatchText: null,
						swatchMonogram: false,
						title: "History",
						meta: "All recorded visits, including repeat visits",
						tiles: null,
						tilesBeforeTick: false,
						privacy: null,
					},
				})
			}
			return {
				...base,
				header: {
					doneEmblem: false,
					title: "Bring your bookmarks along",
					detail: "Pick a browser. It stays exactly as it is, and importing again only adds what’s new.",
					summary: null,
					skipped: null,
					reason: null,
					problems: [],
				},
				body: { _tag: "List" as const, ariaLabel: null, items },
				footer: {
					note: "Passwords and sign-ins stay where they are.",
					quiet: { label: "Not Now", action: "notNow" },
					primary: {
						label: model.importing ? "Importing…" : chromiumImportLabelOf(selection, picked),
						disabled: isNothingPicked(selection) || model.importing,
						action: "import",
					},
				},
			}
		},
		Importing: ({ step }) => ({
			...base,
			header: {
				doneEmblem: false,
				title: "Moving you in…",
				detail: "This only takes a moment.",
				summary: null,
				skipped: null,
				reason: null,
				problems: [],
			},
			body: {
				_tag: "Progress" as const,
				fraction: CHROMIUM_STEP_PROGRESS[step],
				valueMin: null,
				valueMax: null,
				valueNow: null,
				stepLine: CHROMIUM_STEP_LINES[step],
				stepCount: null,
				showKeychain: false,
			},
			footer: {
				note: "Hide this if you like. The import keeps going.",
				quiet: { label: "Hide", action: "hide" },
				primary: null,
			},
		}),
		Done: (done) => ({
			...base,
			header: {
				doneEmblem: done.pinned > 0 || done.history > 0,
				title: chromiumDoneTitleOf(done),
				detail: null,
				summary: [{ bold: false, text: chromiumDoneLineOf(done) }],
				skipped: chromiumSkippedLineOf(done),
				reason: null,
				problems: done.problems,
			},
			body: { _tag: "None" as const },
			footer: {
				note: "",
				quiet: null,
				primary: { label: "Done", disabled: false, action: "done" },
			},
		}),
	})
}

const ChromiumImportNoDeps = ChromiumImportDef.make({
	init: () => ({
		browser: null,
		leaving: null,
		picked: null,
		leftBookmarks: false,
		leftHistory: false,
		importing: false,
		focusRev: 0,
	}),
	update: {
		ChangedBrowserState: changedBrowserState,
		ClickedProfile: ($, { id }) => ($.model.importing ? $.model : $.evolve({ picked: id })),
		ClickedBookmarks: ($) => ($.model.importing ? $.model : $.evolve({ leftBookmarks: (left) => !left })),
		ClickedHistory: ($) => ($.model.importing ? $.model : $.evolve({ leftHistory: (left) => !left })),
		ClickedImport: requestedImport,
		// The shell goes on importing with the sheet closed, and shows where it got to when it is opened again.
		ClickedHide: ($) => $.run(closeOverlay),
		ClickedNotNow: ($) => $.run(closeOverlay),
		ClickedDone: ($) => $.run(closeOverlay),
		PressedEnterOnQuietButton: ($) => $.run(closeOverlay),
		PressedEnter: ($) => {
			if (!isOpen($.model.browser)) return $.model
			return ChromiumImportStage.match(stageOf($.model.browser), {
				Scanning: () => $.model,
				Ready: ({ profiles }) =>
					choicesOf(profiles).length === 0 ? $.run(closeOverlay) : $.combine(requestedImport),
				Importing: () => $.model,
				Done: () => $.run(closeOverlay),
			})
		},
		PressedEscape: ($) => $.run(closeOverlay),
		PressedOutside: ($) => {
			if (isOpen($.model.browser)) return $.run(closeOverlay)
			// A press while it animates away is meant for the page: the exit ends now, so the next one lands.
			return $.model.leaving === null ? $.model : $.evolve({ leaving: null }).run(finishExit)
		},
		CompletedWaitForExit: ($) =>
			$.model.leaving === null ? $.model : $.evolve({ leaving: null }).run(finishExit),
	},
	subscriptions: ({ model }) => [
		Subscription.make(
			"browserState",
			Stream.unwrap(ShellBridge.useSync((bridge) => bridge.statesWhen(isOpen))).pipe(
				Stream.map((state) => ChromiumImportMessage.ChangedBrowserState({ state })),
			),
		),
		isOpen(model.browser) &&
			sheetKeys(ChromiumImportMessage.PressedEscape(), ChromiumImportMessage.PressedEnter()),
	],
	view: (h, model) =>
		h
			.extension(ImportSheetOverlay, viewProps(model))
			.on("dismiss", () => ChromiumImportMessage.PressedOutside())
			.on("enterQuiet", () => ChromiumImportMessage.PressedEnterOnQuietButton())
			.on("pickRadio", ({ id }) => ChromiumImportMessage.ClickedProfile({ id }))
			.on("toggleCard", ({ id }) =>
				id === "bookmarks"
					? ChromiumImportMessage.ClickedBookmarks()
					: ChromiumImportMessage.ClickedHistory(),
			)
			.on("action", ({ id }) =>
				id === "import"
					? ChromiumImportMessage.ClickedImport()
					: id === "hide"
						? ChromiumImportMessage.ClickedHide()
						: id === "notNow"
							? ChromiumImportMessage.ClickedNotNow()
							: ChromiumImportMessage.ClickedDone(),
			),
})

export const ChromiumImport = ChromiumImportNoDeps.pipe(
	Component.provide(Layer.mergeAll(WaitForExit.layer, SendShellCommand.layer)),
)
