/**
 * The onboarding's steps (`Onboarding.ts`), as Arc's first launch has them: a welcome, which also asks
 * whether to share anonymous usage, what to bring over from Arc, then from Chrome and its kind, a theme,
 * and being the default browser. Which of them a launch has depends on the computer: one without Arc or
 * Chrome is not asked about them, and a Bark that is the default browser already is not asked to be.
 */
import { ArcImport, type ArcLibrary, type BrowserState } from "@bark/protocol"
import { Match, Schema } from "effect"
import {
	type ArcDone,
	type ArcLeft,
	broughtOf,
	installableOf,
	isEmpty,
	listOf,
	plural,
} from "./arc-library.ts"
import { type ChromiumPresence, chromiumPresenceOf } from "./chromium-library.ts"

export const OnboardingStep = Schema.Literals(["Welcome", "Arc", "Chromium", "Theme", "Default"])
export type OnboardingStep = typeof OnboardingStep.Type

const ORDER: ReadonlyArray<OnboardingStep> = OnboardingStep.literals

/**
 * Whether Arc has anything to bring. `Unknown` until the shell has read it, which it starts as the intro
 * does, so it is nearly always known by the time anyone is asked.
 */
export type ArcPresence = "Unknown" | "Present" | "Absent"

export const arcPresenceOf = (stage: ArcImport | null): ArcPresence =>
	stage === null
		? "Unknown"
		: ArcImport.match(stage, {
				Scanning: (): ArcPresence => "Unknown",
				NotFound: (): ArcPresence => "Absent",
				// An Arc that could not be read is not offered: Import from Arc… says why, and can try again.
				Failed: (): ArcPresence => "Absent",
				Ready: ({ library }): ArcPresence => (isEmpty(library) ? "Absent" : "Present"),
				Importing: (): ArcPresence => "Present",
				Done: (): ArcPresence => "Present",
			})

/** What decides which steps there are. */
export interface OnboardingFacts {
	readonly arc: ArcPresence
	readonly chromium: ChromiumPresence
	readonly defaultBrowser: boolean
}

export const factsOf = (browser: BrowserState | null): OnboardingFacts => ({
	arc: arcPresenceOf(browser?.arcImport ?? null),
	chromium: chromiumPresenceOf(browser?.chromiumImport ?? null),
	defaultBrowser: browser?.defaultBrowser ?? false,
})

/**
 * Whether the welcome's switch for sharing anonymous usage is on: as the user left it there, else the choice
 * they made before, else on, which is what the welcome offers. Nothing is sent until they go on from it.
 */
export const shareUsageOf = (
	picked: boolean | null,
	browser: Pick<BrowserState, "usageSharing" | "usageAsked">,
): boolean => picked ?? (browser.usageAsked ? browser.usageSharing : true)

const applies = (step: OnboardingStep, facts: OnboardingFacts) =>
	Match.value(step).pipe(
		Match.whenOr("Welcome", "Theme", () => true),
		// Not known yet, it is still a step: it says it is looking, and goes if there is nothing.
		Match.when("Arc", () => facts.arc !== "Absent"),
		Match.when("Chromium", () => facts.chromium !== "Absent"),
		Match.when("Default", () => !facts.defaultBrowser),
		Match.exhaustive,
	)

/**
 * The steps this launch has, in order. The one on screen is always among them, so making Bark the default
 * browser on its step does not take the step from under whoever just did.
 */
export const stepsOf = (current: OnboardingStep, facts: OnboardingFacts): ReadonlyArray<OnboardingStep> =>
	ORDER.filter((step) => step === current || applies(step, facts))

/** The step after `current`, or `null` when it is the last and the window opens. */
export const nextStepOf = (current: OnboardingStep, facts: OnboardingFacts): OnboardingStep | null =>
	ORDER.slice(ORDER.indexOf(current) + 1).find((step) => applies(step, facts)) ?? null

/** What the onboarding offers of Arc: three things to tick, where the sheet has every space and extension. */
export interface ArcParts {
	/** Arc's Favorites, every space's pinned and Today tabs, and its Archive. */
	readonly tabs: boolean
	readonly signIns: boolean
	readonly extensions: boolean
}

/** The parts as the sheet would have them ticked, for `selectionOf`. */
export const leftOf = (parts: ArcParts, library: ArcLibrary): ArcLeft => ({
	leftFavorites: !parts.tabs,
	leftSpaces: parts.tabs ? [] : library.spaces.map((space) => space.id),
	leftArchive: !parts.tabs,
	leftCookies: !parts.signIns,
	leftExtensions: parts.extensions ? [] : installableOf(library).map((extension) => extension.id),
})

const pinnedOf = (library: ArcLibrary) => library.spaces.flatMap((space) => space.pinned)
const todayOf = (library: ArcLibrary) => library.spaces.flatMap((space) => space.today)

/** Arc's tabs as a few to show: its Favorites first, then what is pinned, then Today's. */
export const arcTabsOf = (library: ArcLibrary) => [
	...library.favorites,
	...pinnedOf(library),
	...todayOf(library),
]

/** What the tabs' row says there is: "12 favorites, 54 pinned tabs and 9 Today tabs". */
export const tabsLineOf = (library: ArcLibrary) =>
	listOf(
		[
			library.favorites.length > 0 ? plural(library.favorites.length, "favorite", "favorites") : "",
			pinnedOf(library).length > 0 ? plural(pinnedOf(library).length, "pinned tab", "pinned tabs") : "",
			todayOf(library).length > 0 ? plural(todayOf(library).length, "Today tab", "Today tabs") : "",
			library.archived > 0 ? plural(library.archived, "archived tab", "archived tabs") : "",
		].filter((part) => part !== ""),
		" and ",
	)

/** What a finished import says came over: "Brought over 12 favorites, 54 pinned tabs and 4 extensions." */
export const doneLineOf = (done: ArcDone) => {
	const parts = broughtOf(done).map(({ count, noun }) => plural(count, noun, noun))
	if (parts.length > 0) return `Brought over ${listOf(parts, " and ")}.`
	return done.problems.length > 0
		? "Nothing was added to Bark."
		: "Everything you picked was already in Bark, so nothing was added."
}
