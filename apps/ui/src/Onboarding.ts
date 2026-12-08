/**
 * The onboarding, after Arc's: the few steps a first launch takes between the intro and the browser. A
 * welcome, what to bring over from Arc, then from Chrome and its kind, a theme, and being the default
 * browser, each one screen with one
 * thing to decide, on the intro's own paper (`Intro.ts` draws the cover and the mark, and this the step
 * under it). Which steps a launch has is `onboarding-steps.ts`'s to say.
 *
 * Nothing here is kept: every step acts through the shell as its own place in the browser does (Import
 * from Arc…, the theme editor, Make Bark the Default Browser), so what was skipped is still there later.
 * The welcome says what Bark shares and lets it be turned off, as Settings ▸ Privacy does: the switch's
 * state is sent as the user goes on from it, and until then the shell sends nothing (`consent.ts` there).
 * The import is the sheet's (`ArcImport.ts`) in three ticks: the shell reads Arc as the intro starts and
 * says how far it is in `BrowserState.arcImport`, and an import left running carries on behind the
 * steps after it, and behind the browser. Chrome's step is its sheet's (`ChromiumImport.ts`) the same way,
 * with `BrowserState.chromiumImport`.
 *
 * Return is the step's main button wherever the keyboard is, as it is in the sheet. A step leaves before
 * the next one shows, and when the last one has, this tells the intro, which opens the window.
 *
 * Before any of it shows, the intro has this rehearse (`rehearsing`): every kind of thing the steps draw,
 * drawn once where it cannot be seen, while the cover is still and nothing can be seen to stutter. The
 * first time a browser draws a kind of thing, a shadow or a gradient or a face of type, it builds what it
 * draws it with, and on a Mac that has never run Bark that holds every frame for a tenth of a second or
 * more. A first launch is that Mac, so unrehearsed each step stuttered as it came in.
 */
import {
	type ArcImportStep,
	type ArcItem,
	type ArcLibrary,
	type ArcSelection,
	ArcImport as ArcImportStage,
	ChromiumImport as ChromiumImportStage,
	type ChromiumImportStep,
	type ChromiumProfile,
	type ChromiumSelection,
	type Backdrop,
	backdropOf,
	BrowserState,
	PRIVACY_URL,
	ShellCommand,
	type Theme,
	ThemeId,
} from "@bark/protocol"
import { Command, Component, Subscription, UiSchema } from "@effect/ui"
import { Html, HtmlCommand, HtmlSubscription } from "@effect/ui/html"
import { Effect, Layer, Match, Schema, Stream } from "effect"
import {
	type ArcDone,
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
	type ChromiumDone,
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
import { type Glyph, Icon } from "./Icon.ts"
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
import { send, SendShellCommand } from "./SendShellCommand.ts"
import { ShellBridge } from "./ShellBridge.ts"
import { backdropFill, grainOpacity, shownTheme, themeStyle } from "./theme.ts"

/** One of the three things the Arc step offers. */
const ArcPart = Schema.Literals(["Tabs", "SignIns", "Extensions"])
type ArcPart = typeof ArcPart.Type

/** One of the two things the step for Chrome and its kind offers. */
const ChromiumPart = Schema.Literals(["Bookmarks", "History"])
type ChromiumPart = typeof ChromiumPart.Type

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

const OnboardingProps = Schema.Struct({
	/**
	 * Draws the steps where they cannot be seen, rather than taking them: see the note on rehearsing above.
	 * The one that rehearses and the one that steps are two instances, so this never changes under either.
	 */
	rehearsing: Schema.Boolean,
})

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
})
type OnboardingModel = typeof OnboardingModel.Type

const OnboardingDef = Html.component({
	name: "Onboarding",
	props: OnboardingProps,
	model: OnboardingModel,
	message: OnboardingMessage,
	events: OnboardingEvents,
})

type H = Component.Helper<typeof OnboardingDef>

/**
 * The step has the keyboard whenever a new one shows, as a dialog does, rather than one of its buttons:
 * Return is heard on the document, and Tab goes on to the first thing in it.
 */
const StepBox = Html.ref("Onboarding.step", "div")
const silent = () => Component.noop
const focusStep = HtmlCommand.focus(StepBox, silent)

/** How long a step takes to leave: `.ob.leaving` in `styles.css` is done a frame before this is. */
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

const importFromArc = (selection: ArcSelection) => send(ShellCommand.cases.ImportFromArc.make({ selection }))
const importFromChromium = (selection: ChromiumSelection) =>
	send(ShellCommand.cases.ImportFromChromium.make({ selection }))
const makeDefault = send(ShellCommand.cases.RunAction.make({ id: "MakeDefaultBrowser" }))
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
		}),
	)
	// Asked about an Arc that turns out not to be there, or to have nothing: the step goes by itself.
	if ($.model.step === "Arc" && factsOf(state).arc === "Absent") return $.combine(arrived, leave)
	if ($.model.step === "Chromium" && factsOf(state).chromium === "Absent") return $.combine(arrived, leave)
	return $.model.browser === null && !$.props.rehearsing
		? $.combine(arrived).run(focusStep)
		: $.combine(arrived)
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
		: $.evolve({ step: next, leaving: false }).run(focusStep)
})

/** A step's title, which names the step, and the line under it. A rehearsal draws several, and names none. */
const Heading = (h: H, title: string, detail: string) => [
	h.h1
		.class("ob-title")
		.attrs(h.props.rehearsing ? {} : { id: "ob-title" })
		.children(title),
	h.p.class("ob-detail").children(detail),
]

/** The step's main button, with the key that presses it. */
const PrimaryButton = (h: H, { action, label }: Primary) =>
	h.button
		.class("ob-button primary")
		.attrs({ type: "button", "aria-disabled": String(action === "Wait") })
		.on("click", OnboardingMessage.RequestedPrimaryAction())
		.children(h.span.children(label), h.kbd.attr("aria-hidden", "true").children("↵"))

/**
 * The button that passes the step by. Return is the main button wherever the keyboard is, except on this
 * one: there it presses the button it is on.
 */
const NotNow = (h: H) =>
	h.button
		.class("ob-button")
		.attr("type", "button")
		.on("click", OnboardingMessage.ClickedNotNow())
		.on(
			"keydown",
			({ key }) => (key === "Enter" ? OnboardingMessage.PressedEnterOnNotNow() : undefined),
			{
				preventDefault: true,
			},
		)
		.children("Not Now")

/** A button the Return key presses itself, rather than going on: see `NotNow`. */
const enterPresses =
	(message: typeof OnboardingMessage.Type) =>
	({ key }: { readonly key: string }) =>
		key === "Enter" ? message : undefined

/**
 * Whether to share anonymous usage: what goes and what never does, said plainly, with the switch and the
 * policy. Nothing is sent until the user goes on from here.
 */
const UsageChoice = (h: H, model: OnboardingModel) => {
	const on = sharesUsage(model)
	return [
		h.div.class("ob-parts ob-usage").children(
			h.button
				.class("ob-part", "ob-part-usage")
				.attrs({
					type: "button",
					role: "switch",
					"aria-checked": String(on),
					"aria-pressed": String(on),
				})
				.on("click", OnboardingMessage.ClickedShareUsage())
				.on("keydown", enterPresses(OnboardingMessage.PressedEnterOnShareUsage()), {
					preventDefault: true,
				})
				.children(
					h.span.class("ob-part-swatch").children(Icon(h, "sparkle")),
					h.span
						.class("ob-part-text")
						.children(
							h.span.class("ob-part-title").children("Share anonymous usage"),
							h.span
								.class("ob-part-meta")
								.children(
									"Which features you use, how many tabs and profiles you have, your system's version and chip, and errors with paths and addresses taken out. Under a random id, with no account.",
								),
						),
					h.span.class("ob-tick").children(Icon(h, "check")),
				),
		),
		h.p.class("ob-note").children(
			Icon(h, "lock"),
			h.span.children(
				"Never the pages you visit, their addresses or titles, or anything you type. Your profiles stay on this computer. Off, Bark only counts itself as open once a day, under a new random id. Change it any time in Settings ▸ Privacy. ",
				h.button
					.class("ob-link")
					.attrs({ type: "button", title: PRIVACY_URL })
					.on("click", OnboardingMessage.ClickedPrivacyPolicy())
					.on("keydown", enterPresses(OnboardingMessage.PressedEnterOnPrivacyPolicy()), {
						preventDefault: true,
					})
					.children("What Bark shares"),
			),
		),
	]
}

const Welcome = (h: H, model: OnboardingModel) => [
	...Heading(
		h,
		"Welcome to Bark",
		"Your tabs down the side, your pages front and centre. A few things to set up first, and it only takes a minute.",
	),
	...UsageChoice(h, model),
	h.footer.class("ob-footer").children(PrimaryButton(h, primaryOf(model))),
]

/** What stands in for a missing favicon: the first letter or digit of the tab's name. */
const initialOf = (text: string) => /[\p{L}\p{N}]/u.exec(text)?.[0]?.toUpperCase()

const PART_TILES = 5

/** The first few of Arc's tabs as little tiles, and how many more there are. */
const Tiles = (h: H, items: ReadonlyArray<ArcItem>) => {
	// The count takes a tile's place, so a row that would end in "+1" shows that tab instead.
	const shown = items.length > PART_TILES ? items.slice(0, PART_TILES - 1) : items
	return h.span
		.class("ob-tiles")
		.attr("aria-hidden", "true")
		.children(
			shown.map((item) =>
				h.span
					.key(item.id)
					.class("ob-tile")
					.children(
						item.favicon === null
							? h.span.class("ob-tile-letter").children(initialOf(item.title) ?? "·")
							: h.img.attrs({ src: item.favicon, alt: "", draggable: "false" }),
					),
			),
			items.length > shown.length &&
				h.span.class("ob-more").children(`+${items.length - shown.length}`),
		)
}

/** One of the things to bring: what it is, how much of it there is, and its tick. */
interface PartRow {
	readonly part: ArcPart
	readonly glyph: Glyph
	readonly title: string
	readonly meta: string
	readonly on: boolean
	readonly items: ReadonlyArray<ArcItem>
}

const Part = (h: H, { part, glyph, title, meta, on, items }: PartRow) =>
	h.button
		.key(part)
		.class("ob-part", `ob-part-${part.toLowerCase()}`)
		.attrs({ type: "button", "aria-pressed": String(on) })
		.on("click", OnboardingMessage.ClickedArcPart({ part }))
		.children(
			h.span.class("ob-part-swatch").children(Icon(h, glyph)),
			h.span
				.class("ob-part-text")
				.children(
					h.span.class("ob-part-title").children(title),
					h.span.class("ob-part-meta").children(meta),
				),
			items.length > 0 && Tiles(h, items),
			h.span.class("ob-tick").children(Icon(h, "check")),
		)

const partRowsOf = (model: OnboardingModel, library: ArcLibrary): ReadonlyArray<PartRow> => {
	const tabs = arcTabsOf(library)
	const signIns = signInsOf(library)
	const extensions = installableOf(library)
	const rows: ReadonlyArray<PartRow | false> = [
		tabs.length > 0 && {
			part: "Tabs",
			glyph: "star",
			title: "Tabs",
			meta: tabsLineOf(library),
			on: model.arcTabs,
			items: tabs,
		},
		signIns !== null && {
			part: "SignIns",
			glyph: "key",
			title: "Sign-ins",
			meta: `Stay signed in to ${plural(signIns.sites, "site", "sites")}`,
			on: model.arcSignIns,
			items: [],
		},
		extensions.length > 0 && {
			part: "Extensions",
			glyph: "puzzle",
			title: "Extensions",
			meta: `${plural(extensions.length, "extension", "extensions")} from the Chrome Web Store`,
			on: model.arcExtensions,
			items: [],
		},
	]
	return rows.filter((row) => row !== false)
}

const ArcScanning = (h: H, model: OnboardingModel) => [
	...Heading(h, "Looking through Arc…", "Finding your Favorites, pinned tabs, sign-ins and extensions."),
	h.div
		.class("ob-parts ob-skeleton")
		.attr("aria-hidden", "true")
		.children(h.span.class("ob-bone"), h.span.class("ob-bone"), h.span.class("ob-bone")),
	h.footer.class("ob-footer").children(NotNow(h), PrimaryButton(h, primaryOf(model))),
]

const ArcReady = (h: H, model: OnboardingModel, library: ArcLibrary) => [
	...Heading(h, "Bring Arc with you", "Pick what comes along. Arc stays exactly as it is."),
	h.div
		.class("ob-parts", model.importing && "importing")
		.attrs({ role: "group", "aria-label": "What to bring over" })
		.children(partRowsOf(model, library).map((row) => Part(h, row))),
	signInsOf(library) !== null &&
		h.p
			.class("ob-note")
			.children(Icon(h, "lock"), "Sign-ins are decrypted on this Mac and never leave it."),
	h.footer.class("ob-footer").children(NotNow(h), PrimaryButton(h, primaryOf(model))),
]

/** The import under way. The shell does it, and keeps at it behind the steps after this one. */
const ArcImporting = (h: H, model: OnboardingModel, step: ArcImportStep, finished: number, total: number) => {
	const fraction = total > 0 ? Math.min(1, Math.max(0, finished / total)) : 0
	return [
		...Heading(h, "Moving you in…", STEP_LINES[step]),
		h.div.class("ob-progress").children(
			h.div
				.class("ob-bar")
				.attrs({
					role: "progressbar",
					"aria-label": "Import progress",
					"aria-valuemin": "0",
					"aria-valuemax": String(total),
					"aria-valuenow": String(finished),
				})
				.children(
					// A sliver from the start, so the bar reads as one before the first step is done.
					h.span.class("ob-bar-fill").style({
						transform: `translateX(${(Math.max(fraction, 0.04) - 1) * 100}%)`,
					}),
				),
			step === "Cookies" &&
				h.p
					.class("ob-note")
					.children(
						Icon(h, "lock"),
						h.span.children(
							"macOS may ask to let Bark use ",
							h.strong.children("“Arc Safe Storage”"),
							" from your Keychain. It’s fine to allow it: that is the key to Arc’s sign-ins, and they stay on this Mac.",
						),
					),
		),
		h.footer
			.class("ob-footer")
			.children(
				h.span.class("ob-aside").children("No need to wait: the import keeps going."),
				PrimaryButton(h, primaryOf(model)),
			),
	]
}

const ArcFinished = (h: H, model: OnboardingModel, done: ArcDone) => {
	const skipped = skippedLineOf(done)
	return [
		...Heading(h, doneTitleOf(done), doneLineOf(done)),
		skipped !== null && h.p.class("ob-detail ob-skipped").children(skipped),
		done.problems.length > 0 &&
			h.ul
				.class("ob-problems")
				.children(done.problems.map((problem, index) => h.li.key(String(index)).children(problem))),
		h.footer.class("ob-footer").children(PrimaryButton(h, primaryOf(model))),
	]
}

const Arc = (h: H, model: OnboardingModel) =>
	ArcImportStage.match(stageOf(model), {
		Scanning: () => ArcScanning(h, model),
		Ready: ({ library }) => ArcReady(h, model, library),
		Importing: ({ step, finished, total }) => ArcImporting(h, model, step, finished, total),
		Done: (done) => ArcFinished(h, model, done),
		// Not there after all: the step is leaving, and shows what it was looking for meanwhile.
		NotFound: () => ArcScanning(h, model),
		Failed: () => ArcScanning(h, model),
	})

/** A profile of Chrome or its kind to pick, when there are a few: the browser, and what it has. */
const ProfileRow = (
	h: H,
	profile: ChromiumProfile,
	profiles: ReadonlyArray<ChromiumProfile>,
	picked: boolean,
) =>
	h.button
		.key(profile.id)
		.class("ob-part", "ob-part-profile")
		.attrs({
			type: "button",
			role: "radio",
			"aria-checked": String(picked),
			"aria-pressed": String(picked),
		})
		.on("click", OnboardingMessage.ClickedChromiumProfile({ id: profile.id }))
		.children(
			h.span
				.class("ob-part-swatch")
				.attr("aria-hidden", "true")
				.children(h.span.class("ob-tile-letter").children(profile.browser.slice(0, 1))),
			h.span
				.class("ob-part-text")
				.children(
					h.span.class("ob-part-title").children(profileLabelOf(profile, profiles)),
					h.span.class("ob-part-meta").children(contentsOf(profile)),
				),
			h.span.class("ob-tick").children(Icon(h, "check")),
		)

/** One of what a profile brings, and its tick. */
const ChromiumPartRow = (
	h: H,
	options: {
		readonly part: ChromiumPart
		readonly glyph: Glyph
		readonly title: string
		readonly meta: string
		readonly on: boolean
	},
) =>
	h.button
		.key(options.part)
		.class("ob-part", `ob-part-${options.part.toLowerCase()}`)
		.attrs({ type: "button", "aria-pressed": String(options.on) })
		.on("click", OnboardingMessage.ClickedChromiumPart({ part: options.part }))
		.children(
			h.span.class("ob-part-swatch").children(Icon(h, options.glyph)),
			h.span
				.class("ob-part-text")
				.children(
					h.span.class("ob-part-title").children(options.title),
					h.span.class("ob-part-meta").children(options.meta),
				),
			h.span.class("ob-tick").children(Icon(h, "check")),
		)

const ChromiumScanning = (h: H, model: OnboardingModel) => [
	...Heading(
		h,
		"Looking for Chrome…",
		"Finding your bookmarks and history in Chrome, Edge, Brave and the like.",
	),
	h.div
		.class("ob-parts ob-skeleton")
		.attr("aria-hidden", "true")
		.children(h.span.class("ob-bone"), h.span.class("ob-bone")),
	h.footer.class("ob-footer").children(NotNow(h), PrimaryButton(h, primaryOf(model))),
]

const ChromiumReady = (h: H, model: OnboardingModel, profiles: ReadonlyArray<ChromiumProfile>) => {
	const left = chromiumLeftOf(model)
	const picked = pickedOf(left, profiles)
	// Nothing to bring after all: the step is leaving, and shows what it was looking for meanwhile.
	if (picked === null) return ChromiumScanning(h, model)
	const selection = chromiumSelectionOf(left, picked)
	const choices = choicesOf(profiles)
	return [
		...Heading(
			h,
			"Bring your bookmarks",
			`From ${profileLabelOf(picked, profiles)}, which stays exactly as it is.`,
		),
		choices.length > 1 &&
			h.div
				.class("ob-parts")
				.attrs({ role: "radiogroup", "aria-label": "Browser" })
				.children(
					choices.map((profile) => ProfileRow(h, profile, profiles, profile.id === picked.id)),
				),
		h.div
			.class("ob-parts", model.chromiumImporting && "importing")
			.attrs({ role: "group", "aria-label": "What to bring over" })
			.children(
				picked.bookmarks > 0 &&
					ChromiumPartRow(h, {
						part: "Bookmarks",
						glyph: "pin",
						title: "Bookmarks",
						meta: `${plural(picked.bookmarks, "bookmark", "bookmarks")}, pinned in one folder`,
						on: selection.bookmarks,
					}),
				picked.history &&
					ChromiumPartRow(h, {
						part: "History",
						glyph: "reopen",
						title: "History",
						meta: "So the address bar knows your sites",
						on: selection.history,
					}),
			),
		picked.bookmarks === 0 &&
			picked.bookmarksProblem !== null &&
			h.p.class("ob-note").children(picked.bookmarksProblem),
		h.p.class("ob-note").children(Icon(h, "lock"), "Passwords and sign-ins stay where they are."),
		h.footer.class("ob-footer").children(NotNow(h), PrimaryButton(h, primaryOf(model))),
	]
}

const ChromiumImporting = (h: H, model: OnboardingModel, step: ChromiumImportStep) => [
	...Heading(h, "Moving you in…", CHROMIUM_STEP_LINES[step]),
	h.div.class("ob-progress").children(
		h.div
			.class("ob-bar")
			.attrs({ role: "progressbar", "aria-label": "Import progress" })
			.children(
				h.span
					.class("ob-bar-fill")
					.style({ transform: `translateX(${((step === "Bookmarks" ? 0.35 : 0.8) - 1) * 100}%)` }),
			),
	),
	h.footer
		.class("ob-footer")
		.children(
			h.span.class("ob-aside").children("No need to wait: the import keeps going."),
			PrimaryButton(h, primaryOf(model)),
		),
]

const ChromiumFinished = (h: H, model: OnboardingModel, done: ChromiumDone) => {
	const skipped = chromiumSkippedLineOf(done)
	return [
		...Heading(h, chromiumDoneTitleOf(done), chromiumDoneLineOf(done)),
		skipped !== null && h.p.class("ob-detail ob-skipped").children(skipped),
		done.problems.length > 0 &&
			h.ul
				.class("ob-problems")
				.children(done.problems.map((problem, index) => h.li.key(String(index)).children(problem))),
		h.footer.class("ob-footer").children(PrimaryButton(h, primaryOf(model))),
	]
}

const Chromium = (h: H, model: OnboardingModel) =>
	ChromiumImportStage.match(chromiumStageOf(model), {
		Scanning: () => ChromiumScanning(h, model),
		Ready: ({ profiles }) => ChromiumReady(h, model, profiles),
		Importing: ({ step }) => ChromiumImporting(h, model, step),
		Done: (done) => ChromiumFinished(h, model, done),
	})

/** The browser in small, in the theme: its sidebar on the theme's colour, and the page it frames. */
const Preview = (h: H, backdrop: Backdrop) =>
	h.div
		.class("ob-window")
		.attr("aria-hidden", "true")
		.style(themeStyle(backdrop))
		.children(
			h.span
				.class("ob-window-side")
				.children(
					h.span.class("ob-window-lights"),
					h.span.class("ob-window-field"),
					h.span.class("ob-window-favorites").children(h.span, h.span, h.span),
					h.span.class("ob-window-row"),
					h.span.class("ob-window-row selected"),
					h.span.class("ob-window-row short"),
				),
			h.span.class("ob-window-page").children(h.span.class("wide"), h.span, h.span.class("short")),
		)

const Swatch = (h: H, theme: Theme, browser: BrowserState) => {
	const backdrop = backdropOf(theme, browser.appearance)
	return h.button
		.key(theme.id)
		.class("ob-swatch")
		.attrs({
			type: "button",
			title: theme.name,
			"aria-label": theme.name,
			"aria-pressed": String(theme.id === browser.themeId),
		})
		.style({
			backgroundImage: backdropFill(backdrop),
			"--swatch-grain": grainOpacity(backdrop.grain).toFixed(3),
		})
		.on("click", OnboardingMessage.ClickedTheme({ id: theme.id }))
}

const ThemeStep = (h: H, model: OnboardingModel, browser: BrowserState) => {
	const { theme, backdrop } = shownTheme(browser)
	return [
		...Heading(h, "Make it yours", "The colour around your pages. Change it whenever you like."),
		Preview(h, backdrop),
		h.p.class("ob-theme-name").attr("aria-live", "polite").children(theme.name),
		h.div
			.class("ob-swatches")
			.attrs({ role: "group", "aria-label": "Themes" })
			.children(browser.themes.map((each) => Swatch(h, each, browser))),
		h.footer.class("ob-footer").children(PrimaryButton(h, primaryOf(model))),
	]
}

const Default = (h: H, model: OnboardingModel, browser: BrowserState) =>
	browser.defaultBrowser
		? [
				...Heading(h, "Bark is your default browser", "Links from other apps open here from now on."),
				h.footer.class("ob-footer").children(PrimaryButton(h, primaryOf(model))),
			]
		: [
				...Heading(
					h,
					"Open links in Bark",
					"Make Bark your default browser, and links from other apps open here, in a little window that stays out of your way.",
				),
				browser.defaultBrowserRoute === "Settings" &&
					h.p
						.class("ob-note")
						.children(
							Icon(h, "gear"),
							"Windows asks you to choose it there: Bark opens Settings at its own page, where you pick it for web links.",
						),
				h.footer.class("ob-footer").children(NotNow(h), PrimaryButton(h, primaryOf(model))),
			]

/** What the step shows, and what it is keyed by: a step that shows something new comes in afresh. */
const StepView = (h: H, model: OnboardingModel, browser: BrowserState) =>
	Match.value(model.step).pipe(
		Match.when("Welcome", (step) => h.div.key(step).class("ob-step").children(Welcome(h, model))),
		Match.when("Arc", (step) =>
			h.div
				.key(`${step}-${stageOf(model)._tag}`)
				.class("ob-step")
				.children(Arc(h, model)),
		),
		Match.when("Chromium", (step) =>
			h.div
				.key(`${step}-${chromiumStageOf(model)._tag}`)
				.class("ob-step")
				.children(Chromium(h, model)),
		),
		Match.when("Theme", (step) =>
			h.div
				.key(step)
				.class("ob-step")
				.children(ThemeStep(h, model, browser)),
		),
		Match.when("Default", (step) =>
			h.div
				.key(`${step}-${String(browser.defaultBrowser)}`)
				.class("ob-step")
				.children(Default(h, model, browser)),
		),
		Match.exhaustive,
	)

/**
 * Where this step is among the launch's steps: a dot each, and a longer one over this step's. The dots
 * after it stand further along to make it room, so going on a step only slides things, which the
 * compositor does alone; a dot that grew would be laid out again on every frame it grew in.
 */
const Dots = (h: H, model: OnboardingModel) => {
	const steps = stepsOf(model.step, factsOf(model.browser))
	const at = steps.indexOf(model.step)
	return h.div
		.class("ob-dots")
		.attrs({ role: "img", "aria-label": `Step ${at + 1} of ${steps.length}` })
		.style({ "--ob-at": String(at) })
		.children(
			steps.map((step, index) => h.span.key(step).class("ob-dot", index > at && "after")),
			h.span.key("here").class("ob-dot-here"),
		)
}

/** A favicon to rehearse with: sixteen pixels of one colour. */
const REHEARSED_FAVICON =
	"data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAGUlEQVR42mM4UWHznxLMMGrAqAGjBgwXAwDzF3sfL727xAAAAABJRU5ErkJggg=="

const rehearsedItem = (id: string, favicon: string | null): ArcItem => ({
	id,
	url: "https://example.com",
	title: "Example",
	favicon,
	folders: [],
})

/** An Arc with one of everything its step can draw: a tab with a favicon, one without, the rest as counts. */
const REHEARSED_LIBRARY: ArcLibrary = {
	favorites: [rehearsedItem("pictured", REHEARSED_FAVICON), rehearsedItem("lettered", null)],
	spaces: [],
	cookies: { count: 1, sites: 1 },
	extensions: [{ id: "extension", name: "Example", icon: null, installed: false }],
}

/** Two profiles, so the step draws its choice of them too, and both of what one brings. */
const REHEARSED_PROFILES: ReadonlyArray<ChromiumProfile> = [
	{
		id: "chrome",
		browser: "Chrome",
		name: "Person 1",
		bookmarks: 1,
		bookmarksProblem: null,
		history: true,
	},
	{ id: "edge", browser: "Edge", name: "Profile 1", bookmarks: 0, bookmarksProblem: null, history: true },
]

const REHEARSED_CHROMIUM_DONE: ChromiumDone = {
	_tag: "Done",
	browser: "Chrome",
	pinned: 1,
	skipped: 1,
	history: 1,
	problems: ["Example"],
}

const REHEARSED_DONE: ArcDone = {
	_tag: "Done",
	favorites: 1,
	pinned: 1,
	profiles: 1,
	skipped: 1,
	cookies: 1,
	extensions: 1,
	problems: ["Example"],
}

/**
 * One backdrop of each kind the themes have. A kind is how it is drawn: by how many colours it has, which
 * is how many gradients it is, and by whether it has grain.
 */
const backdropKindsOf = (browser: BrowserState): ReadonlyArray<readonly [kind: string, Backdrop]> => [
	...new Map(
		browser.themes
			.map((theme) => backdropOf(theme, browser.appearance))
			.map(
				(backdrop) => [`${backdrop.colors.length}-${String(backdrop.grain > 0)}`, backdrop] as const,
			),
	),
]

/**
 * Everything the steps draw, each in a step of its own laid over the others, at an opacity no screen shows
 * (`.ob-rehearsal` in `styles.css`). The Arc step is there with everything ticked and with nothing, which
 * are drawn differently, and the picture of the browser in each kind of theme. With them, what the window
 * under the cover draws when a theme is picked: its colour fading to each kind's.
 */
const Rehearsal = (h: H, model: OnboardingModel, browser: BrowserState) => {
	const unticked = { ...model, arcTabs: false, arcSignIns: false, arcExtensions: false }
	const kinds = backdropKindsOf(browser)
	const steps = [
		{ name: "welcome", view: Welcome(h, model) },
		{ name: "welcome-declined", view: Welcome(h, { ...model, shareUsage: false }) },
		{ name: "scanning", view: ArcScanning(h, model) },
		{ name: "ticked", view: ArcReady(h, model, REHEARSED_LIBRARY) },
		{ name: "unticked", view: ArcReady(h, unticked, REHEARSED_LIBRARY) },
		{ name: "importing", view: ArcImporting(h, model, "Cookies", 1, 2) },
		{ name: "finished", view: ArcFinished(h, model, REHEARSED_DONE) },
		{ name: "chromium-ready", view: ChromiumReady(h, model, REHEARSED_PROFILES) },
		{ name: "chromium-importing", view: ChromiumImporting(h, model, "Bookmarks") },
		{ name: "chromium-finished", view: ChromiumFinished(h, model, REHEARSED_CHROMIUM_DONE) },
		{ name: "theme", view: ThemeStep(h, model, browser) },
		...kinds.map(([kind, backdrop]) => ({ name: `preview-${kind}`, view: [Preview(h, backdrop)] })),
	]
	const shown = backdropFill(shownTheme(browser).backdrop)
	return h.div
		.class("ob-layer ob-rehearsal")
		.attrs({ "aria-hidden": "true", inert: "" })
		.children(
			steps.map(({ name, view }) =>
				h.div.key(name).class("ob").children(h.div.class("ob-step").children(view)),
			),
			kinds.map(([kind, backdrop]) =>
				h.span
					.key(kind)
					.class("ob-rehearsed-backdrop")
					.style({
						"--ob-from": shown,
						"--ob-to": backdropFill(backdrop),
						"--grain": grainOpacity(backdrop.grain).toFixed(3),
					}),
			),
			h.span.class("ob-rehearsed-settled"),
			Dots(h, model),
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
	subscriptions: ({ model, props }) => [
		Subscription.make(
			"browserState",
			Stream.unwrap(ShellBridge.useSync((bridge) => bridge.states)).pipe(
				Stream.map((state) => OnboardingMessage.ChangedBrowserState({ state })),
			),
		),
		!props.rehearsing &&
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
	view: (h, model) => {
		const { browser } = model
		// Nothing to show until the shell has said how the browser is, a frame or two after the mark is built.
		if (browser === null) return h.div.class("ob-layer")
		if (h.props.rehearsing) return Rehearsal(h, model, browser)
		return h.div.class("ob-layer").children(
			h.div
				.ref(StepBox)
				.class("ob", `ob-${model.step.toLowerCase()}`, model.leaving && "leaving")
				.attrs({ role: "group", "aria-labelledby": "ob-title", tabindex: "-1" })
				.children(StepView(h, model, browser)),
			Dots(h, model),
		)
	},
})

export const Onboarding = OnboardingNoDeps.pipe(
	Component.provide(
		Layer.mergeAll(WaitForStepExit.layer, SendShellCommand.layer).pipe(
			Layer.provideMerge(ShellBridge.layer),
		),
	),
)
