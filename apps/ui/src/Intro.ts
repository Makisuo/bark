/**
 * The intro, after the one Arc opened with: the first time the browser launches, Bark's mark is put
 * together in ink on grainy paper, a piece on each note of the sound (`chime.ts`), colour floods in
 * behind it, and then the window opens through the mark's counter onto the browser. The shell lays this
 * over everything while `BrowserState.overlay` is `Intro` (`apps/shell/src/browser.ts`); Replay Intro
 * shows it again.
 *
 * The build is CSS animations that start when the cover is drawn, on the beats this hands `styles.css`,
 * so the only clocks kept here are when the build is over and when the opening is. A press or a key
 * skips to the opening. Like the other overlays it closes in two steps: the page has the keyboard as
 * the opening starts, and the shell takes the view away when it is told the opening is done.
 */
import { BrowserState, Scheme, ShellCommand } from "@bark/protocol"
import { Command, Component, Subscription, UiSchema } from "@effect/ui"
import { Html, HtmlSubscription } from "@effect/ui/html"
import { Effect, Layer, Match, Schema, Stream } from "effect"
import { INTRO_BEATS } from "./chime.ts"
import { FadeChime, IntroSound, PlayChime } from "./IntroSound.ts"
import { send, SendShellCommand } from "./SendShellCommand.ts"
import { ShellBridge } from "./ShellBridge.ts"
import { shownTheme } from "./theme.ts"

const IntroMessage = UiSchema.TaggedEnum({
	ChangedBrowserState: { state: BrowserState },
	/** A press on the cover or any key, while it builds. */
	RequestedSkip: {},
	CompletedWaitForBuild: {},
	CompletedWaitForOpening: {},
})

/**
 * `Starting` until the shell first says whether the intro plays. `Building` while the mark grows, `Built`
 * once it has and the shell was asked to close the overlay, and `Opening` while the window opens through
 * it, whether the build finished or was cut short.
 */
const IntroPhase = Schema.Literals(["Starting", "Idle", "Building", "Built", "Opening"])

const IntroModel = Schema.Struct({
	phase: IntroPhase,
	/**
	 * Whether it was asked for with the browser already showing, so the cover fades in over it. At launch
	 * the cover is the first thing the window shows.
	 */
	replay: Schema.Boolean,
	/** Whether the window it opens onto is light or dark, which its paper and ink follow. */
	scheme: Scheme,
})

const IntroDef = Html.component({ name: "Intro", model: IntroModel, message: IntroMessage })

class WaitForBuild extends Command.Service<WaitForBuild>()("intro/WaitForBuild", {
	args: {},
	success: IntroMessage,
	mode: "switch",
}) {
	static readonly layer = this.toLayer(
		Effect.succeed(() =>
			Effect.sleep(`${INTRO_BEATS.reveal} seconds`).pipe(
				Effect.as(IntroMessage.CompletedWaitForBuild()),
			),
		),
	)
}

/** A moment longer than `intro-open` in `styles.css` takes, so its last frame is drawn before the view goes. */
class WaitForOpening extends Command.Service<WaitForOpening>()("intro/WaitForOpening", {
	args: {},
	success: IntroMessage,
	mode: "switch",
}) {
	static readonly layer = this.toLayer(
		Effect.succeed(() =>
			Effect.sleep(`${INTRO_BEATS.revealLength + 0.05} seconds`).pipe(
				Effect.as(IntroMessage.CompletedWaitForOpening()),
			),
		),
	)
}

const close = send(ShellCommand.cases.CloseOverlay.make({}))
const finishExit = send(ShellCommand.cases.FinishedOverlayExit.make({}))
const started = send(ShellCommand.cases.StartedIntro.make({}))

const changedBrowserState = IntroDef.update("ChangedBrowserState", ($, { state }) => {
	const asked = state.overlay?._tag === "Intro"
	// The wait starts first, so it is not held up by the sound being worked out, and the shell hears last,
	// so the window it shows already has the cover drawn.
	const begin = (replay: boolean) =>
		$.evolve({ phase: "Building", replay, scheme: shownTheme(state).backdrop.scheme })
			.run(WaitForBuild.make({}))
			.run(PlayChime.make({}))
			.run(started)
	return Match.value($.model.phase).pipe(
		Match.when("Starting", () => (asked ? begin(false) : $.evolve({ phase: "Idle" }))),
		Match.when("Idle", () => (asked ? begin(true) : $.model)),
		Match.when("Building", () =>
			// Closed before it was built: skipped, or another overlay opened over it. Its sound goes with it.
			asked
				? $.model
				: $.evolve({ phase: "Opening" }).run(FadeChime.make({})).run(WaitForOpening.make({})),
		),
		Match.when("Built", () =>
			asked ? $.model : $.evolve({ phase: "Opening" }).run(WaitForOpening.make({})),
		),
		// Asked for again while it opens: it starts over.
		Match.when("Opening", () => (asked ? begin(true) : $.model)),
		Match.exhaustive,
	)
})

/** The beats, as the delays and lengths `styles.css` animates by. */
const BEAT_STYLE = {
	"--beat-dot": `${INTRO_BEATS.dot}s`,
	"--beat-counter": `${INTRO_BEATS.counter}s`,
	"--beat-stem": `${INTRO_BEATS.stem}s`,
	"--beat-bloom": `${INTRO_BEATS.bloom}s`,
	"--beat-wordmark": `${INTRO_BEATS.wordmark}s`,
	"--intro-opening": `${INTRO_BEATS.revealLength}s`,
}

/** The fields of colour the wash is made of; `styles.css` places and colours each by its place here. */
const FIELDS = [1, 2, 3, 4] as const

const IntroNoDeps = IntroDef.make({
	init: () => ({ phase: "Starting", replay: false, scheme: "Light" }),
	update: {
		ChangedBrowserState: changedBrowserState,
		RequestedSkip: ($) => ($.model.phase === "Building" ? $.run(close) : $.model),
		CompletedWaitForBuild: ($) =>
			$.model.phase === "Building" ? $.evolve({ phase: "Built" }).run(close) : $.model,
		CompletedWaitForOpening: ($) =>
			$.model.phase === "Opening" ? $.evolve({ phase: "Idle" }).run(finishExit) : $.model,
	},
	subscriptions: ({ model }) => [
		Subscription.make(
			"browserState",
			Stream.unwrap(ShellBridge.useSync((bridge) => bridge.states)).pipe(
				Stream.map((state) => IntroMessage.ChangedBrowserState({ state })),
			),
		),
		model.phase === "Building" &&
			HtmlSubscription.onDocument("keydown", () => IntroMessage.RequestedSkip()),
	],
	view: (h, model) =>
		h.div.class("intro-layer").children(
			model.phase !== "Starting" &&
				model.phase !== "Idle" &&
				h.div
					.class(
						"intro",
						model.scheme === "Dark" && "dark",
						model.replay && "replay",
						model.phase === "Opening" && "opening",
					)
					.style(BEAT_STYLE)
					.attrs({ role: "img", "aria-label": "Bark" })
					.on("pointerdown", IntroMessage.RequestedSkip())
					.children(
						h.span
							.class("intro-wash")
							.children(FIELDS.map((field) => h.span.class("intro-field", `field-${field}`))),
						h.span.class("intro-grain"),
						h.span
							.class("intro-mark")
							.children(
								h.span
									.class("intro-build")
									.children(h.span.class("intro-bowl"), h.span.class("intro-stem")),
								h.span.class("intro-whole"),
							),
						h.span.class("intro-name").children("Bark"),
					),
		),
})

export const Intro = IntroNoDeps.pipe(
	Component.provide(
		Layer.mergeAll(
			WaitForBuild.layer,
			WaitForOpening.layer,
			PlayChime.layer,
			FadeChime.layer,
			SendShellCommand.layer,
		).pipe(Layer.provideMerge(Layer.mergeAll(ShellBridge.layer, IntroSound.layer))),
	),
)
