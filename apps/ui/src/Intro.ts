/**
 * The intro, after the one Arc opened with: the first time the browser launches, Bark's mark is put
 * together in ink on grainy paper, a piece on each note of the sound (`IntroSound.ts`), colour floods in
 * behind it, and then the window opens through the mark's counter onto the browser. The shell lays this
 * over everything while `BrowserState.overlay` is `Intro` (`apps/shell/src/browser.ts`); Replay Intro
 * shows it again.
 *
 * The build is CSS animations that start when the mark's pieces are drawn, on the beats this hands
 * `styles.css`, so the only clocks kept here are when the build is over and when the opening is. At launch
 * the bare cover is drawn first and the build waits for the window to be up and drawing smoothly, so its
 * first beats are not lost to the window appearing. A press or a key skips to the opening. Like the other
 * overlays it closes in two steps: the page has the keyboard as the opening starts, and the shell takes
 * the view away when it is told the opening is done.
 */
import { BrowserState, Scheme, ShellCommand } from "@bark/protocol"
import { Command, Component, Subscription, UiSchema } from "@effect/ui"
import { Html, HtmlSubscription } from "@effect/ui/html"
import { Effect, Layer, Match, Schema, Stream } from "effect"
import { INTRO_BEATS } from "./introBeats.ts"
import { FadeIntroSound, IntroSound, PlayIntroSound } from "./IntroSound.ts"
import { send, SendShellCommand } from "./SendShellCommand.ts"
import { ShellBridge } from "./ShellBridge.ts"
import { shownTheme } from "./theme.ts"

const IntroMessage = UiSchema.TaggedEnum({
	ChangedBrowserState: { state: BrowserState },
	/** A press on the cover or any key, while it builds. */
	RequestedSkip: {},
	CompletedWaitForWindow: {},
	CompletedWaitForFirstBeat: {},
	CompletedWaitForBuild: {},
	CompletedWaitForOpening: {},
})

/**
 * `Starting` until the shell first says whether the intro plays. At launch `Covering` while the window
 * comes up with only the cover on it. `Building` while the mark grows, `Built` once it has and the shell
 * was asked to close the overlay, and `Opening` while the window opens through it, whether the build
 * finished or was cut short.
 */
const IntroPhase = Schema.Literals(["Starting", "Idle", "Covering", "Building", "Built", "Opening"])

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

/** Frames no further apart than this are a window drawing smoothly, at any refresh rate from 60 Hz up. */
const STEADY_FRAME_MS = 25
/** How many of them in a row it takes to say so. */
const STEADY_FRAMES = 6

/**
 * Waits for the window to be showing and drawing smoothly. A page draws no frames while its window is
 * hidden, and uneven ones while it appears, so a run of even frames is a window that is up. It gives up
 * after a second, for a window that never settles.
 */
class WaitForWindow extends Command.Service<WaitForWindow>()("intro/WaitForWindow", {
	args: {},
	success: IntroMessage,
	mode: "switch",
}) {
	static readonly layer = this.toLayer(
		Effect.succeed(() =>
			Effect.callback<void>((resume) => {
				let last = 0
				let steady = 0
				const frame = (now: number) => {
					steady = now - last <= STEADY_FRAME_MS ? steady + 1 : 0
					last = now
					if (steady >= STEADY_FRAMES) resume(Effect.void)
					else handle = requestAnimationFrame(frame)
				}
				let handle = requestAnimationFrame(frame)
				return Effect.sync(() => cancelAnimationFrame(handle))
			}).pipe(Effect.timeoutOption("1 second"), Effect.as(IntroMessage.CompletedWaitForWindow())),
		),
	)
}

/** The sound starts on the first beat, which is a moment after the build does. */
class WaitForFirstBeat extends Command.Service<WaitForFirstBeat>()("intro/WaitForFirstBeat", {
	args: {},
	success: IntroMessage,
	mode: "switch",
}) {
	static readonly layer = this.toLayer(
		Effect.succeed(() =>
			Effect.sleep(`${INTRO_BEATS.dot} seconds`).pipe(
				Effect.as(IntroMessage.CompletedWaitForFirstBeat()),
			),
		),
	)
}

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
	const scheme = shownTheme(state).backdrop.scheme
	// Asked for with the browser showing: the window is up, so it builds at once.
	const replay = () =>
		$.evolve({ phase: "Building", replay: true, scheme })
			.run(WaitForBuild.make({}))
			.run(WaitForFirstBeat.make({}))
			.run(started)
	return Match.value($.model.phase).pipe(
		Match.when("Starting", () =>
			// The shell hears that the cover is drawn, shows the window, and the build waits for it.
			asked
				? $.evolve({ phase: "Covering", replay: false, scheme })
						.run(started)
						.run(WaitForWindow.make({}))
				: $.evolve({ phase: "Idle" }),
		),
		Match.when("Idle", () => (asked ? replay() : $.model)),
		Match.when("Covering", () =>
			asked ? $.model : $.evolve({ phase: "Opening" }).run(WaitForOpening.make({})),
		),
		Match.when("Building", () =>
			// Closed before it was built: skipped, or another overlay opened over it. Its sound goes with it.
			asked
				? $.model
				: $.evolve({ phase: "Opening" }).run(FadeIntroSound.make({})).run(WaitForOpening.make({})),
		),
		Match.when("Built", () =>
			asked ? $.model : $.evolve({ phase: "Opening" }).run(WaitForOpening.make({})),
		),
		// Asked for again while it opens: it starts over, and what is left of its sound makes way.
		Match.when("Opening", () => (asked ? replay().run(FadeIntroSound.make({})) : $.model)),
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
		CompletedWaitForWindow: ($) =>
			$.model.phase === "Covering"
				? $.evolve({ phase: "Building" }).run(WaitForBuild.make({})).run(WaitForFirstBeat.make({}))
				: $.model,
		// Skipped before its first beat, it stays silent.
		CompletedWaitForFirstBeat: ($) =>
			$.model.phase === "Building" ? $.run(PlayIntroSound.make({})) : $.model,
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
	view: (h, model) => {
		// The cover alone while the window comes up; the pieces start to move as they are drawn.
		const built = model.phase !== "Covering"
		return h.div.class("intro-layer").children(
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
						built &&
							h.span
								.class("intro-wash")
								.children(
									FIELDS.map((field) => h.span.class("intro-field", `field-${field}`)),
								),
						h.span.class("intro-grain"),
						built &&
							h.span
								.class("intro-mark")
								.children(
									h.span
										.class("intro-build")
										.children(h.span.class("intro-bowl"), h.span.class("intro-stem")),
									h.span.class("intro-whole"),
								),
						built && h.span.class("intro-name").children("Bark"),
					),
		)
	},
})

export const Intro = IntroNoDeps.pipe(
	Component.provide(
		Layer.mergeAll(
			WaitForWindow.layer,
			WaitForFirstBeat.layer,
			WaitForBuild.layer,
			WaitForOpening.layer,
			PlayIntroSound.layer,
			FadeIntroSound.layer,
			SendShellCommand.layer,
		).pipe(Layer.provideMerge(Layer.mergeAll(ShellBridge.layer, IntroSound.layer))),
	),
)
