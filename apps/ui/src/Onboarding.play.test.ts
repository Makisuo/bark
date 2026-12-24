import type { ArcImport, BrowserState } from "@bark/protocol"
import { UiSchema } from "@effect/ui"
import { HtmlLocator, HtmlPlay } from "@effect/ui/html/testing"
import { Locator } from "@effect/ui/testing"
import { Effect, Schema } from "effect"
import { TestClock } from "effect/testing"
import { expect, it } from "vitest"
import { mountOverlay, runPlay } from "./test-play.ts"
import { testBrowser } from "./test-shell.ts"
import { barkScreen } from "./tessera/screen.ts"
import { OnboardingView } from "./tessera/welcome.ts"

const button = (name: string | RegExp) => HtmlLocator.role("button", { name })
const radio = (name: string | RegExp) => HtmlLocator.role("radio", { name })

/** Rune plays a step's entrance whenever this is a new part, so a step has to keep the one it came in with. */
const step = Locator.attr("data-step-key")

const onboarding = {
	...testBrowser,
	overlay: { _tag: "Intro", onboarding: true },
	arcImport: { _tag: "NotFound" },
	chromiumImport: { _tag: "Ready", profiles: [] },
} as const satisfies BrowserState

/** Onboarding on its first step, past the intro. */
const start = (state: BrowserState) =>
	Effect.gen(function* () {
		const { play, shell } = yield* mountOverlay
		yield* shell.state(state)
		yield* play.press("Escape")
		yield* play.expect(button(/Get Started/)).toExist()
		return { play, shell }
	})

it("keeps the usage switch focused as it turns, so Return turns it back instead of starting", () =>
	runPlay(
		Effect.gen(function* () {
			const { play } = yield* start(onboarding)
			const usage = HtmlLocator.role("switch", { name: /^Share anonymous usage/ })
			const welcome = play.root.get(step)
			yield* play.focus(usage)
			yield* play.click(usage)
			yield* play.expect(usage).toHaveAttribute("aria-checked", "false")
			yield* play.expect(usage).toBeFocused()
			yield* play.press("Enter")
			yield* play.expect(usage).toHaveAttribute("aria-checked", "true")
			yield* play.expect(usage).toBeFocused()
			// Long enough for the step to have left, had Return pressed the main button too.
			yield* TestClock.adjust(170)
			yield* play.expect(button(/Get Started/)).toExist()
			expect(play.root.get(step)).toBe(welcome)
		}),
	))

it("keeps an import step and the focused row as its choices change", () =>
	runPlay(
		Effect.gen(function* () {
			const profile = { name: "Work", bookmarksProblem: null, history: true, icon: null }
			const { play } = yield* start({
				...onboarding,
				chromiumImport: {
					_tag: "Ready",
					profiles: [
						{ ...profile, id: "chrome", browser: "Chrome", bookmarks: 3 },
						{ ...profile, id: "edge", browser: "Edge", bookmarks: 5 },
						{ ...profile, id: "brave", browser: "Brave", bookmarks: 0 },
					],
				},
			})
			yield* play.click(button(/Get Started/))
			yield* TestClock.adjust(170)
			const history = button(/^History/)
			yield* play.expect(history).toExist()
			const chromium = play.root.get(step)

			yield* play.focus(history)
			yield* play.click(history)
			yield* play.expect(history).toHaveAttribute("aria-pressed", "false")
			yield* play.expect(history).toBeFocused()
			yield* play.expect(button(/^Import 3 Bookmarks/)).toExist()

			yield* play.focus(radio(/Edge/))
			yield* play.click(radio(/Edge/))
			yield* play.expect(radio(/Edge/)).toHaveAttribute("aria-checked", "true")
			yield* play.expect(radio(/Chrome/)).toHaveAttribute("aria-checked", "false")
			yield* play.expect(radio(/Edge/)).toBeFocused()
			yield* play.expect(button(/^Import 5 Bookmarks/)).toExist()

			// With no bookmarks to bring, the step's rows are others, but the step is still the one that came in.
			yield* play.click(radio(/Brave/))
			yield* play.expect(button(/^Bookmarks/)).toBeAbsent()
			yield* play.expect(radio(/Brave/)).toHaveAttribute("aria-checked", "true")
			// What was drawn again still answers.
			yield* play.click(radio(/Chrome/))
			yield* play.expect(button(/^Bookmarks/)).toExist()
			expect(play.root.get(step)).toBe(chromium)
		}),
	))

it("moves the import along on the bar already there", () =>
	runPlay(
		Effect.gen(function* () {
			const importing = (now: "Tabs" | "Cookies", finished: number): BrowserState => ({
				...onboarding,
				arcImport: { _tag: "Importing", step: now, finished, total: 10 } satisfies ArcImport,
			})
			const { play, shell } = yield* start(importing("Tabs", 1))
			yield* play.click(button(/Get Started/))
			yield* TestClock.adjust(170)
			const bar = HtmlLocator.role("progressbar")
			yield* play.expect(bar).toHaveAttribute("aria-valuenow", "1")
			const [arc, drawn] = [play.root.get(step), play.root.get(bar)]
			yield* shell.state(importing("Cookies", 7))
			yield* play.expect(bar).toHaveAttribute("aria-valuenow", "7")
			expect(play.root.get(bar)).toBe(drawn)
			expect(play.root.get(step)).toBe(arc)
		}),
	))

const ViewMessage = UiSchema.TaggedEnum({ Ignored: {} })

/** The step's view on its own, for what no step of onboarding does to a row or a block today. */
const View = barkScreen({
	name: "OnboardingViewTest",
	props: OnboardingView.props,
	model: Schema.Null,
	message: ViewMessage,
}).make({
	init: () => null,
	update: { Ignored: ($) => $.model },
	view: (h) => h.extension(OnboardingView, h.props),
})

const viewOf = (block: { readonly checked: boolean | null; readonly extraClass: string }) => ({
	ready: true,
	step: "Welcome",
	stepKey: "Welcome",
	leaving: false,
	focusRev: 0,
	title: "Title",
	detail: "Detail",
	blocks: [
		{
			_tag: "Parts" as const,
			extraClass: block.extraClass,
			role: null,
			ariaLabel: null,
			rows: [
				{
					id: "row",
					extraClass: "",
					role: null,
					checked: block.checked,
					pressed: false,
					enterAction: null,
					swatchGlyph: null,
					swatchLetter: null,
					swatchIcon: null,
					title: "Row",
					meta: "",
					tiles: null,
				},
			],
		},
	],
	footer: null,
	dots: { index: 0, count: 1 },
})

it("leaves a row unticked once it has nothing to tick", () =>
	runPlay(
		Effect.gen(function* () {
			const play = yield* HtmlPlay.make(View, viewOf({ checked: true, extraClass: "" }))
			const row = button("Row")
			yield* play.expect(row).toHaveAttribute("aria-checked", "true")
			const drawn = play.root.get(row)
			play.root.setProps(viewOf({ checked: null, extraClass: "" }))
			yield* play.expect(row.pipe(Locator.and(Locator.attr("aria-checked")))).toBeAbsent()
			expect(play.root.get(row)).toBe(drawn)
		}),
	))

it("moves a block in and out of the privacy card as it becomes the usage one", () =>
	runPlay(
		Effect.gen(function* () {
			const play = yield* HtmlPlay.make(View, viewOf({ checked: null, extraClass: "" }))
			const card = Locator.className("ob-privacy")
			const drawn = play.root.get(step)
			yield* play.expect(card).toBeAbsent()
			play.root.setProps(viewOf({ checked: null, extraClass: "ob-usage" }))
			yield* play.expect(button("Row").pipe(Locator.inside(card))).toExist()
			play.root.setProps(viewOf({ checked: null, extraClass: "importing" }))
			yield* play.expect(card).toBeAbsent()
			yield* play.expect(button("Row")).toExist()
			expect(play.root.get(step)).toBe(drawn)
		}),
	))
