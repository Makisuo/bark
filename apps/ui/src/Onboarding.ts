/**
 * The onboarding, after Arc's: the few steps a first launch takes between the intro and the browser. A
 * welcome, what to bring over from Arc, then from Chrome and its kind, a theme, and being the default
 * browser, each one screen with one
 * thing to decide, on the intro's own paper (`Intro.ts` draws the cover and the mark, and this the step
 * under it). Which steps a launch has is `onboarding-steps.ts`'s to say.
 *
 * Nothing here is kept: every step acts through the shell as its own place in the browser does (Import
 * from Arc…, the theme editor, Make Bark the Default Browser), so what was skipped is still there later.
 * The welcome says what Bark shares and lets it be turned off, as Settings › Privacy does: the switch's
 * state is sent as the user goes on from it, and until then the shell sends nothing (`consent.ts` there).
 * The import is the sheet's (`ArcImport.ts`) in three ticks: the shell reads Arc as the intro starts and
 * says how far it is in `BrowserState.arcImport`, and an import left running carries on behind the
 * steps after it, and behind the browser. Chrome's step is its sheet's (`ChromiumImport.ts`) the same way,
 * with `BrowserState.chromiumImport`.
 *
 * Return is the step's main button wherever the keyboard is, as it is in the sheet. A step leaves before
 * the next one shows, and when the last one has, this tells the intro, which opens the window.
 */
import { barkScreen } from "./tessera/screen.ts"
import { isMac } from "./keys.ts"
import {
	type ArcItem,
	type ArcSelection,
	ArcImport as ArcImportStage,
	ChromiumImport as ChromiumImportStage,
	type ChromiumSelection,
	BrowserState,
	PRIVACY_URL,
	pickableThemes,
	ShellCommand,
	ThemeId,
} from "@bark/protocol"
import { Command, Component, Subscription, UiSchema } from "@effect/ui"
import { HtmlSubscription } from "@effect/ui/html"
import { Effect, Layer, Match, Schema, Stream } from "effect"
import {
	doneTitleOf,
	importLabelOf,
	installableOf,
	isNothing,
	plural,
	selectionOf,
	signInsOf,
	skippedLineOf,
	STEP_LINES,
} from "./arc-library.ts"
import {
	CHROMIUM_STEP_LINES,
	CHROMIUM_STEP_PROGRESS,
	chromiumDoneLineOf,
	chromiumDoneTitleOf,
	chromiumImportLabelOf,
	type ChromiumLeft,
	chromiumSelectionOf,
	chromiumSkippedLineOf,
	choicesOf,
	contentsOf,
	isNothingPicked,
	pickedOf,
	profileLabelOf,
} from "./chromium-library.ts"
import { importFromArc, importFromChromium, initialOf } from "./import-sheet.ts"
import {
	type ArcParts,
	arcTabsOf,
	doneLineOf,
	factsOf,
	leftOf,
	nextStepOf,
	OnboardingStep,
	shareUsageOf,
	stepsOf,
	tabsLineOf,
} from "./onboarding-steps.ts"
import { runAction, send, SendShellCommand } from "./SendShellCommand.ts"
import { ShellBridge } from "./ShellBridge.ts"
import { shownTheme } from "./theme.ts"
import { NativeClass } from "./native-contract.ts"
import { OnboardingView } from "./tessera/welcome.ts"

/** One of the three things the Arc step offers. */
const ArcPart = Schema.Literals(["Tabs", "SignIns", "Extensions"])
const isArcPart = Schema.is(ArcPart)

/** One of the two things the step for Chrome and its kind offers. */
const ChromiumPart = Schema.Literals(["Bookmarks", "History"])
const isChromiumPart = Schema.is(ChromiumPart)

const OnboardingMessage = UiSchema.TaggedEnum({
	ChangedBrowserState: { state: BrowserState },
	/** A click on the step's main button, or Return anywhere on the step. */
	RequestedPrimaryAction: {},
	ClickedNotNow: {},
	PressedEnterOnNotNow: {},
	ClickedArcPart: { part: ArcPart },
	ClickedChromiumPart: { part: ChromiumPart },
	ClickedChromiumProfile: { id: Schema.String },
	ClickedTheme: { id: ThemeId },
	ClickedShareUsage: {},
	PressedEnterOnShareUsage: {},
	ClickedPrivacyPolicy: {},
	PressedEnterOnPrivacyPolicy: {},
	CompletedWaitForStepExit: {},
})

/** The last step is done, or was passed: the window can open. */
const OnboardingEvents = UiSchema.TaggedEnum({ Finished: {} })

const OnboardingModel = Schema.Struct({
	browser: Schema.NullOr(BrowserState),
	step: OnboardingStep,
	/** The step on screen is on its way out, and the next one shows once it has gone. */
	leaving: Schema.Boolean,
	/** What of Arc is ticked. Everything is, until it is unticked. */
	arcTabs: Schema.Boolean,
	arcSignIns: Schema.Boolean,
	arcExtensions: Schema.Boolean,
	/** The welcome's switch for sharing usage, once pressed; `null` until then (`shareUsageOf`). */
	shareUsage: Schema.NullOr(Schema.Boolean),
	/** Import was pressed and the shell has not said it started yet. */
	importing: Schema.Boolean,
	/** The profile of Chrome or its kind picked, or `null` for the first found. */
	chromiumPicked: Schema.NullOr(Schema.String),
	/** What of it is ticked. Everything is, until it is unticked. */
	chromiumBookmarks: Schema.Boolean,
	chromiumHistory: Schema.Boolean,
	/** Its Import was pressed and the shell has not said it started yet. */
	chromiumImporting: Schema.Boolean,
	/** The last step has left: nothing here acts any more while the intro opens the window. */
	finished: Schema.Boolean,
	focusRev: Schema.Int,
})
type OnboardingModel = typeof OnboardingModel.Type

const OnboardingDef = barkScreen({
	name: "Onboarding",
	model: OnboardingModel,
	message: OnboardingMessage,
	events: OnboardingEvents,
})

/** How long a step takes to leave: Rune's `.ob.leaving` (`intro.rs`) is done a frame before this is. */
export class WaitForStepExit extends Command.Service<WaitForStepExit>()("onboarding/WaitForStepExit", {
	args: {},
	success: OnboardingMessage,
	mode: "switch",
}) {
	static readonly layer = this.toLayer(
		Effect.succeed(() =>
			Effect.sleep("170 millis").pipe(Effect.as(OnboardingMessage.CompletedWaitForStepExit())),
		),
	)
}

const makeDefault = runAction("MakeDefaultBrowser")
const selectTheme = (id: ThemeId) => send(ShellCommand.cases.SelectTheme.make({ id }))
const setUsageSharing = (enabled: boolean) => send(ShellCommand.cases.SetUsageSharing.make({ enabled }))
const showPrivacyPolicy = send(ShellCommand.cases.ShowPrivacyPolicy.make({}))

/** How far the import is. Until the shell says, it is still reading Arc. */
const stageOf = (model: OnboardingModel): ArcImportStage =>
	model.browser?.arcImport ?? ArcImportStage.cases.Scanning.make({})

const sharesUsage = (model: OnboardingModel) =>
	model.browser === null ? false : shareUsageOf(model.shareUsage, model.browser)

const partsOf = (model: OnboardingModel): ArcParts => ({
	tabs: model.arcTabs,
	signIns: model.arcSignIns,
	extensions: model.arcExtensions,
})

/** How far the import from Chrome and its kind is. Until the shell says, it is still looking. */
const chromiumStageOf = (model: OnboardingModel): ChromiumImportStage =>
	model.browser?.chromiumImport ?? ChromiumImportStage.cases.Scanning.make({})

const chromiumLeftOf = (model: OnboardingModel): ChromiumLeft => ({
	picked: model.chromiumPicked,
	leftBookmarks: !model.chromiumBookmarks,
	leftHistory: !model.chromiumHistory,
})

/** What the step's main button does and says, which Return does too. */
interface Primary {
	readonly action: "Advance" | "Import" | "ImportChromium" | "MakeDefault" | "Wait"
	readonly label: string
}

/** The last step's button opens the browser rather than going on. */
const onwardOf = (model: OnboardingModel) =>
	nextStepOf(model.step, factsOf(model.browser)) === null ? "Start Browsing" : "Continue"

const arcPrimaryOf = (model: OnboardingModel): Primary => {
	const onward: Primary = { action: "Advance", label: onwardOf(model) }
	return ArcImportStage.match(stageOf(model), {
		Scanning: (): Primary => ({ action: "Wait", label: "Looking…" }),
		Ready: ({ library }): Primary => {
			const selection = selectionOf(leftOf(partsOf(model), library), library)
			if (model.importing) return { action: "Wait", label: "Importing…" }
			return {
				action: isNothing(selection, library) ? "Wait" : "Import",
				label: importLabelOf(selection, library),
			}
		},
		// The import goes on behind the steps after this one, so there is no waiting for it here.
		Importing: () => onward,
		Done: () => onward,
		NotFound: () => onward,
		Failed: () => onward,
	})
}

const chromiumPrimaryOf = (model: OnboardingModel): Primary => {
	const onward: Primary = { action: "Advance", label: onwardOf(model) }
	return ChromiumImportStage.match(chromiumStageOf(model), {
		Scanning: (): Primary => ({ action: "Wait", label: "Looking…" }),
		Ready: ({ profiles }): Primary => {
			const profile = pickedOf(chromiumLeftOf(model), profiles)
			if (profile === null) return onward
			if (model.chromiumImporting) return { action: "Wait", label: "Importing…" }
			const selection = chromiumSelectionOf(chromiumLeftOf(model), profile)
			return {
				action: isNothingPicked(selection) ? "Wait" : "ImportChromium",
				label: chromiumImportLabelOf(selection, profile),
			}
		},
		Importing: () => onward,
		Done: () => onward,
	})
}

const primaryOf = (model: OnboardingModel): Primary =>
	Match.value(model.step).pipe(
		Match.when("Welcome", (): Primary => ({ action: "Advance", label: "Get Started" })),
		Match.when("Arc", () => arcPrimaryOf(model)),
		Match.when("Chromium", () => chromiumPrimaryOf(model)),
		Match.when("Theme", (): Primary => ({ action: "Advance", label: onwardOf(model) })),
		Match.when("Default", (): Primary =>
			model.browser?.defaultBrowser === true
				? { action: "Advance", label: onwardOf(model) }
				: {
						action: "MakeDefault",
						label:
							model.browser?.defaultBrowserRoute === "Settings"
								? "Choose Bark in Settings"
								: "Make Bark the Default",
					},
		),
		Match.exhaustive,
	)

/** What Import sends now, or `null` when Arc is not ready to be chosen from. */
const selectionNowOf = (model: OnboardingModel): ArcSelection | null => {
	const stage = stageOf(model)
	return stage._tag === "Ready" ? selectionOf(leftOf(partsOf(model), stage.library), stage.library) : null
}

/** What the step for Chrome and its kind sends now, or `null` before the shell has found any. */
const chromiumSelectionNowOf = (model: OnboardingModel): ChromiumSelection | null => {
	const stage = chromiumStageOf(model)
	if (stage._tag !== "Ready") return null
	const profile = pickedOf(chromiumLeftOf(model), stage.profiles)
	return profile === null ? null : chromiumSelectionOf(chromiumLeftOf(model), profile)
}

/** Leaves the step for the next one, or for the browser after the last. */
const leave = OnboardingDef.update(($) => {
	if ($.model.leaving || $.model.finished) return $.model
	return nextStepOf($.model.step, factsOf($.model.browser)) === null
		? $.evolve({ leaving: true, finished: true }).emit(OnboardingEvents.Finished())
		: $.evolve({ leaving: true }).run(WaitForStepExit.make({}))
})

const changedBrowserState = OnboardingDef.update("ChangedBrowserState", ($, { state }) => {
	const arrived = OnboardingDef.update(($) =>
		$.evolve({
			browser: state,
			// The shell has taken the import up once Arc is no longer waiting to be chosen from.
			importing: (importing) => importing && state.arcImport?._tag === "Ready",
			chromiumImporting: (importing) => importing && state.chromiumImport?._tag === "Ready",
			focusRev: $.model.browser === null ? $.model.focusRev + 1 : $.model.focusRev,
		}),
	)
	// Asked about an Arc that turns out not to be there, or to have nothing: the step goes by itself.
	if ($.model.step === "Arc" && factsOf(state).arc === "Absent") return $.combine(arrived, leave)
	if ($.model.step === "Chromium" && factsOf(state).chromium === "Absent") return $.combine(arrived, leave)
	return $.combine(arrived)
})

const requestedPrimaryAction = OnboardingDef.update("RequestedPrimaryAction", ($) => {
	if ($.model.leaving || $.model.finished) return $.model
	const selection = selectionNowOf($.model)
	const chromiumSelection = chromiumSelectionNowOf($.model)
	return Match.value(primaryOf($.model).action).pipe(
		// Going on from the welcome is the user's answer about sharing usage, the switch as it stands.
		Match.when("Advance", () =>
			$.model.step === "Welcome" && $.model.browser !== null
				? $.combine(leave).run(setUsageSharing(sharesUsage($.model)))
				: $.combine(leave),
		),
		Match.when("Import", () =>
			selection === null ? $.model : $.evolve({ importing: true }).run(importFromArc(selection)),
		),
		Match.when("ImportChromium", () =>
			chromiumSelection === null
				? $.model
				: $.evolve({ chromiumImporting: true }).run(importFromChromium(chromiumSelection)),
		),
		Match.when("MakeDefault", () => $.run(makeDefault)),
		Match.when("Wait", () => $.model),
		Match.exhaustive,
	)
})

const clickedArcPart = OnboardingDef.update("ClickedArcPart", ($, { part }) => {
	if ($.model.importing || $.model.leaving) return $.model
	const flip = (on: boolean) => !on
	return Match.value(part).pipe(
		Match.when("Tabs", () => $.evolve({ arcTabs: flip })),
		Match.when("SignIns", () => $.evolve({ arcSignIns: flip })),
		Match.when("Extensions", () => $.evolve({ arcExtensions: flip })),
		Match.exhaustive,
	)
})

const clickedShareUsage = OnboardingDef.update(($) =>
	$.model.leaving || $.model.browser === null ? $.model : $.evolve({ shareUsage: !sharesUsage($.model) }),
)

const clickedPrivacyPolicy = OnboardingDef.update(($) =>
	$.model.leaving ? $.model : $.run(showPrivacyPolicy),
)

const clickedChromiumPart = OnboardingDef.update("ClickedChromiumPart", ($, { part }) => {
	if ($.model.chromiumImporting || $.model.leaving) return $.model
	const flip = (on: boolean) => !on
	return Match.value(part).pipe(
		Match.when("Bookmarks", () => $.evolve({ chromiumBookmarks: flip })),
		Match.when("History", () => $.evolve({ chromiumHistory: flip })),
		Match.exhaustive,
	)
})

const completedWaitForStepExit = OnboardingDef.update("CompletedWaitForStepExit", ($) => {
	if (!$.model.leaving || $.model.finished) return $.model
	const next = nextStepOf($.model.step, factsOf($.model.browser))
	// What made it the last step may have happened while it left: Bark became the default browser.
	return next === null
		? $.evolve({ finished: true }).emit(OnboardingEvents.Finished())
		: $.evolve({ step: next, leaving: false, focusRev: $.model.focusRev + 1 })
})

const PART_TILES = 5
const hostOf = (url: string) => /^[a-z][a-z0-9+.-]*:\/\/(?:www\.)?([^/:?#]+)/i.exec(url)?.[1] ?? ""
const tilesOf = (items: ReadonlyArray<ArcItem>, limit: number) => {
	const shown = items.length > limit ? items.slice(0, limit - 1) : items
	return {
		items: shown.map((item) => ({
			id: item.id,
			initial: initialOf(item.title) ?? initialOf(hostOf(item.url)) ?? "·",
			favicon: item.favicon,
		})),
		more: items.length - shown.length,
	}
}

// Group the gradients in colour order without changing the order used to assign profile defaults.
const themeOrder: ReadonlyArray<string> = [
	"bark",
	"honey",
	"poppy",
	"lilac",
	"mint",
	"ocean",
	"paper",
	"sunset",
	"rose",
	"dusk",
	"sky",
	"moss",
	"graphite",
	"ember",
	"orchid",
	"midnight",
	"lagoon",
	"aurora",
]
const themeRank = (id: string) => {
	const index = themeOrder.indexOf(id)
	return index < 0 ? themeOrder.length : index
}

const viewProps = (model: OnboardingModel) => {
	const browser = model.browser
	if (browser === null) {
		return {
			ready: false,
			step: model.step,
			stepKey: model.step,
			leaving: false,
			focusRev: model.focusRev,
			title: "",
			detail: "",
			blocks: [],
			footer: null,
			dots: { index: 0, count: 1 },
		}
	}
	const steps = stepsOf(model.step, factsOf(browser))
	const dots = { index: steps.indexOf(model.step), count: steps.length }
	const primary = primaryOf(model)
	const footer = (showNotNow: boolean, aside: string | null = null) => ({
		aside,
		showNotNow,
		primaryLabel: primary.label,
		primaryDisabled: primary.action === "Wait",
	})
	const base = {
		ready: true,
		step: model.step,
		leaving: model.leaving,
		focusRev: model.focusRev,
		dots,
	}
	return Match.value(model.step).pipe(
		Match.when("Welcome", () => {
			const on = sharesUsage(model)
			return {
				...base,
				stepKey: "Welcome",
				title: "Welcome to Bark",
				detail: "Set up your sidebar and choose a theme.",
				blocks: [
					{
						_tag: "Parts" as const,
						extraClass: "ob-usage",
						role: null,
						ariaLabel: null,
						rows: [
							{
								id: "usage",
								extraClass: NativeClass.obPartUsage,
								role: "switch" as const,
								checked: on,
								pressed: on,
								enterAction: "usage",
								swatchGlyph: "sparkle",
								swatchLetter: null,
								swatchIcon: null,
								title: "Share anonymous usage",
								meta: "Bark shares feature usage, tab and profile counts, system version, chip type and errors stripped of paths and addresses. A random ID is used without an account.",
								tiles: null,
							},
						],
					},
					{
						_tag: "Note" as const,
						note: {
							_tag: "Privacy" as const,
							text: "Never the pages you visit, their addresses or titles, or anything you type. Your profiles stay on this computer. Even when off, Bark sends a daily count with a new random ID. Change this in Settings › Privacy.\n",
							linkLabel: "What Bark shares",
							linkTitle: PRIVACY_URL,
						},
					},
				],
				footer: footer(false),
			}
		}),
		Match.when("Arc", () => {
			const stage = stageOf(model)
			const stepKey = `Arc-${stage._tag}`
			const scanning = () => ({
				...base,
				stepKey,
				title: "Looking through Arc…",
				detail: "Finding your Favorites, pinned tabs, sign-ins and extensions.",
				blocks: [{ _tag: "Skeleton" as const, count: 3 }],
				footer: footer(true),
			})
			return ArcImportStage.match(stage, {
				Scanning: scanning,
				NotFound: scanning,
				Failed: scanning,
				Ready: ({ library }) => {
					const tabs = arcTabsOf(library)
					const signIns = signInsOf(library)
					const extensions = installableOf(library)
					const rows = [
						...(tabs.length > 0 || library.archived > 0
							? [
									{
										id: "arc:Tabs",
										extraClass: "ob-part-tabs",
										role: null,
										checked: null,
										pressed: model.arcTabs,
										enterAction: null,
										swatchGlyph: "star",
										swatchLetter: null,
										swatchIcon: null,
										title: "Tabs",
										meta: tabsLineOf(library),
										tiles: tabs.length > 0 ? tilesOf(tabs, PART_TILES) : null,
									},
								]
							: []),
						...(signIns !== null
							? [
									{
										id: "arc:SignIns",
										extraClass: "ob-part-signins",
										role: null,
										checked: null,
										pressed: model.arcSignIns,
										enterAction: null,
										swatchGlyph: "key",
										swatchLetter: null,
										swatchIcon: null,
										title: "Sign-ins",
										meta: `Stay signed in to ${plural(signIns.sites, "site", "sites")}`,
										tiles: null,
									},
								]
							: []),
						...(extensions.length > 0
							? [
									{
										id: "arc:Extensions",
										extraClass: "ob-part-extensions",
										role: null,
										checked: null,
										pressed: model.arcExtensions,
										enterAction: null,
										swatchGlyph: "puzzle",
										swatchLetter: null,
										swatchIcon: null,
										title: "Extensions",
										meta: `${plural(extensions.length, "extension", "extensions")} from the Chrome Web Store`,
										tiles: null,
									},
								]
							: []),
					]
					return {
						...base,
						stepKey,
						title: "Bring Arc with you",
						detail: "Pick what comes along. Arc stays exactly as it is.",
						blocks: [
							{
								_tag: "Parts" as const,
								extraClass: model.importing ? "importing" : "",
								role: "group" as const,
								ariaLabel: "What to bring over",
								rows,
							},
							...(signIns !== null
								? [
										{
											_tag: "Note" as const,
											note: {
												_tag: "Plain" as const,
												glyph: "lock",
												text: "Sign-ins are decrypted on this Mac and never leave it.",
											},
										},
									]
								: []),
						],
						footer: footer(true),
					}
				},
				Importing: ({ step, finished, total }) => {
					const fraction = total > 0 ? Math.min(1, Math.max(0, finished / total)) : 0
					return {
						...base,
						stepKey,
						title: "Moving you in…",
						detail: STEP_LINES[step],
						blocks: [
							{
								_tag: "Progress" as const,
								fraction: Math.max(fraction, 0.04),
								valueMin: "0",
								valueMax: String(total),
								valueNow: String(finished),
								showKeychain: step === "Cookies",
							},
						],
						footer: footer(false, "No need to wait: the import keeps going."),
					}
				},
				Done: (done) => {
					const skipped = skippedLineOf(done)
					return {
						...base,
						stepKey,
						title: doneTitleOf(done),
						detail: doneLineOf(done),
						blocks: [
							...(skipped !== null ? [{ _tag: "Skipped" as const, text: skipped }] : []),
							...(done.problems.length > 0
								? [{ _tag: "Problems" as const, items: done.problems }]
								: []),
						],
						footer: footer(false),
					}
				},
			})
		}),
		Match.when("Chromium", () => {
			const stage = chromiumStageOf(model)
			const stepKey = `Chromium-${stage._tag}`
			const scanning = () => ({
				...base,
				stepKey,
				title: "Looking for Chrome…",
				detail: "Finding your bookmarks and history in Chrome, Firefox, Edge and the like.",
				blocks: [{ _tag: "Skeleton" as const, count: 2 }],
				footer: footer(true),
			})
			return ChromiumImportStage.match(stage, {
				Scanning: scanning,
				Ready: ({ profiles }) => {
					const left = chromiumLeftOf(model)
					const picked = pickedOf(left, profiles)
					if (picked === null) return scanning()
					const selection = chromiumSelectionOf(left, picked)
					const choices = choicesOf(profiles)
					const partRows = [
						...(picked.bookmarks > 0
							? [
									{
										id: "chr:Bookmarks",
										extraClass: "ob-part-bookmarks",
										role: null,
										checked: null,
										pressed: selection.bookmarks,
										enterAction: null,
										swatchGlyph: "pin",
										swatchLetter: null,
										swatchIcon: null,
										title: "Bookmarks",
										meta: `${plural(picked.bookmarks, "bookmark", "bookmarks")}, pinned in one folder`,
										tiles: null,
									},
								]
							: []),
						...(picked.history
							? [
									{
										id: "chr:History",
										extraClass: "ob-part-history",
										role: null,
										checked: null,
										pressed: selection.history,
										enterAction: null,
										swatchGlyph: "reopen",
										swatchLetter: null,
										swatchIcon: null,
										title: "History",
										meta: "So the address bar knows your sites",
										tiles: null,
									},
								]
							: []),
					]
					return {
						...base,
						stepKey,
						title: "Bring your bookmarks",
						detail: `From ${profileLabelOf(picked, profiles)}, which stays exactly as it is.`,
						blocks: [
							...(choices.length > 1
								? [
										{
											_tag: "Parts" as const,
											extraClass: "",
											role: "radiogroup" as const,
											ariaLabel: "Browser",
											rows: choices.map((profile) => ({
												id: `chrprof:${profile.id}`,
												extraClass: "ob-part-profile",
												role: "radio" as const,
												checked: profile.id === picked.id,
												pressed: profile.id === picked.id,
												enterAction: null,
												swatchGlyph: null,
												swatchLetter: profile.browser.slice(0, 1),
												swatchIcon: profile.icon,
												title: profileLabelOf(profile, profiles),
												meta: contentsOf(profile),
												tiles: null,
											})),
										},
									]
								: []),
							{
								_tag: "Parts" as const,
								extraClass: model.chromiumImporting ? "importing" : "",
								role: "group" as const,
								ariaLabel: "What to bring over",
								rows: partRows,
							},
							...(picked.bookmarks === 0 && picked.bookmarksProblem !== null
								? [
										{
											_tag: "Note" as const,
											note: {
												_tag: "Plain" as const,
												glyph: null,
												text: picked.bookmarksProblem,
											},
										},
									]
								: []),
							{
								_tag: "Note" as const,
								note: {
									_tag: "Plain" as const,
									glyph: "lock",
									text: "Passwords and sign-ins stay where they are.",
								},
							},
						],
						footer: footer(true),
					}
				},
				Importing: ({ step }) => ({
					...base,
					stepKey,
					title: "Moving you in…",
					detail: CHROMIUM_STEP_LINES[step],
					blocks: [
						{
							_tag: "Progress" as const,
							fraction: CHROMIUM_STEP_PROGRESS[step],
							valueMin: null,
							valueMax: null,
							valueNow: null,
							showKeychain: false,
						},
					],
					footer: footer(false, "No need to wait: the import keeps going."),
				}),
				Done: (done) => {
					const skipped = chromiumSkippedLineOf(done)
					return {
						...base,
						stepKey,
						title: chromiumDoneTitleOf(done),
						detail: chromiumDoneLineOf(done),
						blocks: [
							...(skipped !== null ? [{ _tag: "Skipped" as const, text: skipped }] : []),
							...(done.problems.length > 0
								? [{ _tag: "Problems" as const, items: done.problems }]
								: []),
						],
						footer: footer(false),
					}
				},
			})
		}),
		Match.when("Theme", () => {
			const { theme } = shownTheme(browser)
			return {
				...base,
				stepKey: "Theme",
				title: "Make it yours",
				detail: "Choose a colour for your browser. You can change it anytime.",
				blocks: [
					{
						_tag: "ThemePreview" as const,
						themeName: theme.name,
						swatches: pickableThemes(browser.themes)
							.toSorted((a, b) => themeRank(a.id) - themeRank(b.id))
							.map((each) => ({
								id: each.id,
								name: each.name,
								selected: each.id === browser.themeId,
							})),
					},
				],
				footer: footer(false),
			}
		}),
		Match.when("Default", () =>
			browser.defaultBrowser
				? {
						...base,
						stepKey: "Default-true",
						title: "Bark is your default browser",
						detail: "Links from other apps open here from now on.",
						blocks: [],
						footer: footer(false),
					}
				: {
						...base,
						stepKey: "Default-false",
						title: "Open links in Bark",
						detail: "Make Bark your default browser, and links from other apps open here, in a little window that stays out of your way.",
						blocks:
							browser.defaultBrowserRoute === "Settings"
								? [
										{
											_tag: "Note" as const,
											note: {
												_tag: "Plain" as const,
												glyph: "gear",
												text: isMac(browser)
													? "Choose an installed copy of Bark under Desktop & Dock. This development build cannot register as a default browser."
													: browser.platform === "win32"
														? "Choose Bark for web links in Windows Settings."
														: "Choose Bark for web links in system settings.",
											},
										},
									]
								: [],
						footer: footer(true),
					},
		),
		Match.exhaustive,
	)
}

export const OnboardingNoDeps = OnboardingDef.make({
	init: () => ({
		browser: null,
		step: "Welcome",
		leaving: false,
		arcTabs: true,
		arcSignIns: true,
		arcExtensions: true,
		shareUsage: null,
		importing: false,
		chromiumPicked: null,
		chromiumBookmarks: true,
		chromiumHistory: true,
		chromiumImporting: false,
		finished: false,
		focusRev: 0,
	}),
	update: {
		ChangedBrowserState: changedBrowserState,
		RequestedPrimaryAction: requestedPrimaryAction,
		ClickedNotNow: leave,
		PressedEnterOnNotNow: leave,
		ClickedArcPart: clickedArcPart,
		ClickedShareUsage: clickedShareUsage,
		PressedEnterOnShareUsage: clickedShareUsage,
		ClickedPrivacyPolicy: clickedPrivacyPolicy,
		PressedEnterOnPrivacyPolicy: clickedPrivacyPolicy,
		ClickedChromiumPart: clickedChromiumPart,
		ClickedChromiumProfile: ($, { id }) =>
			$.model.chromiumImporting || $.model.leaving ? $.model : $.evolve({ chromiumPicked: id }),
		ClickedTheme: ($, { id }) => ($.model.leaving ? $.model : $.run(selectTheme(id))),
		CompletedWaitForStepExit: completedWaitForStepExit,
	},
	subscriptions: ({ model }) => [
		Subscription.make(
			"browserState",
			Stream.unwrap(ShellBridge.useSync((bridge) => bridge.states)).pipe(
				Stream.map((state) => OnboardingMessage.ChangedBrowserState({ state })),
			),
		),
		!model.finished &&
			HtmlSubscription.onDocument(
				"keydown",
				// Cancelled, so the focused button took it and keeps it from pressing that button too.
				({ key, defaultPrevented, repeat }) =>
					key === "Enter" && !defaultPrevented && !repeat
						? OnboardingMessage.RequestedPrimaryAction()
						: undefined,
				{ preventDefault: true },
			),
	],
	view: (h, model) =>
		h
			.extension(OnboardingView, viewProps(model))
			.on("primary", () => OnboardingMessage.RequestedPrimaryAction())
			.on("notNow", () => OnboardingMessage.ClickedNotNow())
			.on("enterNotNow", () => OnboardingMessage.PressedEnterOnNotNow())
			.on("clickPart", ({ id }) => {
				if (id === "usage") return OnboardingMessage.ClickedShareUsage()
				if (id.startsWith("arc:")) {
					const part = id.slice("arc:".length)
					if (isArcPart(part)) return OnboardingMessage.ClickedArcPart({ part })
				}
				if (id.startsWith("chr:")) {
					const part = id.slice("chr:".length)
					if (isChromiumPart(part)) return OnboardingMessage.ClickedChromiumPart({ part })
				}
				if (id.startsWith("chrprof:")) {
					return OnboardingMessage.ClickedChromiumProfile({ id: id.slice("chrprof:".length) })
				}
				return OnboardingMessage.ClickedShareUsage()
			})
			.on("enterPart", () => OnboardingMessage.PressedEnterOnShareUsage())
			.on("clickPrivacy", () => OnboardingMessage.ClickedPrivacyPolicy())
			.on("enterPrivacy", () => OnboardingMessage.PressedEnterOnPrivacyPolicy())
			.on("pickTheme", ({ id }) => OnboardingMessage.ClickedTheme({ id: ThemeId.make(id) })),
})

export const Onboarding = OnboardingNoDeps.pipe(
	Component.provide(Layer.mergeAll(WaitForStepExit.layer, SendShellCommand.layer)),
)
