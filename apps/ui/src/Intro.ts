/**
 * The intro, after the one Arc opened with: the first time the browser launches, Bark's dog is put
 * together in ink on grainy paper, a step on each note of the sound (`IntroSound.ts`), colour floods in
 * behind it, and then the window opens through the dog's eye onto the browser. The shell lays this
 * over everything while `BrowserState.overlay` is `Intro` (`apps/shell/src/browser.ts`); Replay Intro
 * shows it again.
 *
 * The build is CSS animations that start when the dog is drawn, on the beats this hands
 * `styles.css`, so the only clocks kept here are when the build is over and when the opening is. At launch
 * the bare cover is drawn first and the build waits for the window to be up and drawing smoothly, so its
 * first beats are not lost to the window appearing. A press or a key skips to the opening. Like the other
 * overlays it closes in two steps: the page has the keyboard as the opening starts, and the shell takes
 * the view away when it is told the opening is done.
 *
 * On a first launch (`Overlay.Intro.onboarding`) the window does not open once the dog is built: the dog
 * steps up out of the way and the onboarding (`Onboarding.ts`) takes its few steps on the same paper. When
 * the last is done the dog comes back to the middle, and then the window opens through its eye. A press
 * or a key during the build skips to the first step.
 */
import { BrowserState, Scheme, ShellCommand } from "@bark/protocol"
import { Command, Component, Subscription, UiSchema } from "@effect/ui"
import { Html, HtmlSubscription } from "@effect/ui/html"
import { Effect, Layer, Match, Schema, Stream } from "effect"
import { INTRO_BEATS } from "./introBeats.ts"
import { FadeIntroSound, IntroSound, PlayIntroSound } from "./IntroSound.ts"
import { Onboarding } from "./Onboarding.ts"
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
	/** The onboarding's last step is done. */
	FinishedOnboarding: {},
	CompletedWaitForReturn: {},
	CompletedWaitForOpening: {},
})

/**
 * `Starting` until the shell first says whether the intro plays. `Covering` while only the cover shows:
 * at launch while the window comes up, and before any onboarding while its steps are rehearsed unseen. `Building` while the dog is put together, `Built` once it is and the
 * shell was asked to close the overlay, and `Opening` while the window opens through it, whether the build
 * finished or was cut short. A first launch goes from `Building` to `Onboarding` instead, for as long as
 * its steps take, and then to `Returning` while the dog comes back to the middle to be opened through.
 */
const IntroPhase = Schema.Literals([
	"Starting",
	"Idle",
	"Covering",
	"Building",
	"Built",
	"Onboarding",
	"Returning",
	"Opening",
])

const IntroModel = Schema.Struct({
	phase: IntroPhase,
	/**
	 * Whether it was asked for with the browser already showing, so the cover fades in over it. At launch
	 * the cover is the first thing the window shows.
	 */
	replay: Schema.Boolean,
	/** Whether this one goes on into the onboarding once the dog is built. */
	onboarding: Schema.Boolean,
	/** Whether the window it opens onto is light or dark, which its paper and ink follow. */
	scheme: Scheme,
})

const IntroDef = Html.component({ name: "Intro", model: IntroModel, message: IntroMessage })

/** Frames no further apart than this are a window drawing smoothly, at any refresh rate from 60 Hz up. */
const STEADY_FRAME_MS = 25
/** On a slower screen, frames this many times its quickest apart are still that screen drawing smoothly. */
const STEADY_FRAME_SLACK = 1.5
/** How many of them in a row it takes to say so. */
const STEADY_FRAMES = 6
/** The cover holds as long as its rehearsal runs (`.intro-rehearsal` in `styles.css`) before it looks at its frames. */
const REHEARSAL = "450 millis"

/**
 * Waits for the window to be showing and drawing smoothly. A page draws no frames while its window is
 * hidden, and uneven ones while it appears or while something is drawn for the first time (the build and
 * the onboarding are rehearsed under the cover just then), so a run of even frames is a window that is up
 * and ready to animate. On a Mac that has run Bark before that is a few frames. On one that has not, the
 * GPU spends seconds building what it draws with, and holds every frame while it does: the still cover
 * waits those out, where the dog would be put together in jolts and out of step with its sound. It gives
 * up after four seconds, for a window that never settles, and starts looking once the rehearsal has run.
 */
class WaitForWindow extends Command.Service<WaitForWindow>()("intro/WaitForWindow", {
	args: {},
	success: IntroMessage,
	mode: "switch",
}) {
	static readonly layer = this.toLayer(
		Effect.succeed(() =>
			Effect.callback<void>((resume) => {
				let last: number | null = null
				let steady = 0
				let quickest = Number.POSITIVE_INFINITY
				const frame = (now: number) => {
					if (last !== null) {
						const gap = now - last
						quickest = Math.min(quickest, gap)
						steady =
							gap <= Math.max(STEADY_FRAME_MS, quickest * STEADY_FRAME_SLACK) ? steady + 1 : 0
					}
					last = now
					if (steady >= STEADY_FRAMES) resume(Effect.void)
					else handle = requestAnimationFrame(frame)
				}
				let handle = requestAnimationFrame(frame)
				return Effect.sync(() => cancelAnimationFrame(handle))
			}).pipe(
				Effect.timeoutOption("4 seconds"),
				// Only once the rehearsal has run: the first frames are even before its drawing reaches the GPU.
				(steady) => Effect.andThen(Effect.sleep(REHEARSAL), steady),
				Effect.as(IntroMessage.CompletedWaitForWindow()),
			),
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

/** A moment longer than the dog takes to come back to the middle (`.intro-mark` in `styles.css`). */
class WaitForReturn extends Command.Service<WaitForReturn>()("intro/WaitForReturn", {
	args: {},
	success: IntroMessage,
	mode: "switch",
}) {
	static readonly layer = this.toLayer(
		Effect.succeed(() =>
			Effect.sleep("520 millis").pipe(Effect.as(IntroMessage.CompletedWaitForReturn())),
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
	const onboarding = state.overlay?._tag === "Intro" && state.overlay.onboarding
	const scheme = shownTheme(state).backdrop.scheme
	// Asked for with the browser showing: the window is up, so it builds at once.
	const rebuild = () =>
		$.evolve({ phase: "Building", replay: true, onboarding, scheme })
			.run(WaitForBuild.make({}))
			.run(WaitForFirstBeat.make({}))
			.run(started)
	// With steps to follow, the cover fades in first and holds still while they are rehearsed, as at launch.
	const recover = () =>
		$.evolve({ phase: "Covering", replay: true, onboarding, scheme })
			.run(started)
			.run(WaitForWindow.make({}))
	return Match.value($.model.phase).pipe(
		Match.when("Starting", () =>
			// The shell hears that the cover is drawn, shows the window, and the build waits for it.
			asked
				? $.evolve({ phase: "Covering", replay: false, onboarding, scheme })
						.run(started)
						.run(WaitForWindow.make({}))
				: $.evolve({ phase: "Idle" }),
		),
		Match.when("Idle", () => (!asked ? $.model : onboarding ? recover() : rebuild())),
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
		Match.when("Onboarding", () =>
			// The paper follows the theme picked on it. Another overlay opened over the steps ends them.
			asked ? $.evolve({ scheme }) : $.evolve({ phase: "Opening" }).run(WaitForOpening.make({})),
		),
		Match.when("Returning", () =>
			asked ? $.model : $.evolve({ phase: "Opening" }).run(WaitForOpening.make({})),
		),
		// Asked for again while it opens: it starts over, and what is left of its sound makes way.
		Match.when("Opening", () =>
			!asked
				? $.model
				: onboarding
					? recover().run(FadeIntroSound.make({}))
					: rebuild().run(FadeIntroSound.make({})),
		),
		Match.exhaustive,
	)
})

/** The beats, as the delays and lengths `styles.css` animates by. */
const BEAT_STYLE = {
	"--beat-dot": `${INTRO_BEATS.dot}s`,
	"--beat-eye": `${INTRO_BEATS.eye}s`,
	"--beat-ear": `${INTRO_BEATS.ear}s`,
	"--beat-bloom": `${INTRO_BEATS.bloom}s`,
	"--beat-wordmark": `${INTRO_BEATS.wordmark}s`,
	"--intro-opening": `${INTRO_BEATS.revealLength}s`,
}

/** The fields of colour the wash is made of; `styles.css` places and colours each by its place here. */
const FIELDS = [1, 2, 3, 4] as const

const IntroNoDeps = IntroDef.make({
	init: () => ({ phase: "Starting", replay: false, onboarding: false, scheme: "Light" }),
	update: {
		ChangedBrowserState: changedBrowserState,
		RequestedSkip: ($) =>
			$.model.phase !== "Building"
				? $.model
				: $.model.onboarding
					? $.evolve({ phase: "Onboarding" })
					: $.run(close),
		CompletedWaitForWindow: ($) =>
			$.model.phase === "Covering"
				? $.evolve({ phase: "Building" }).run(WaitForBuild.make({})).run(WaitForFirstBeat.make({}))
				: $.model,
		// Skipped before its first beat, it stays silent.
		CompletedWaitForFirstBeat: ($) =>
			$.model.phase === "Building" ? $.run(PlayIntroSound.make({})) : $.model,
		CompletedWaitForBuild: ($) =>
			$.model.phase !== "Building"
				? $.model
				: $.model.onboarding
					? $.evolve({ phase: "Onboarding" })
					: $.evolve({ phase: "Built" }).run(close),
		FinishedOnboarding: ($) =>
			$.model.phase === "Onboarding"
				? $.evolve({ phase: "Returning" }).run(WaitForReturn.make({}))
				: $.model,
		// The shell closes the overlay, and what it says then starts the opening, as after any build.
		CompletedWaitForReturn: ($) => ($.model.phase === "Returning" ? $.run(close) : $.model),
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
		const stepping = model.phase === "Onboarding" || model.phase === "Returning"
		const wash = () =>
			h.span
				.class("intro-wash")
				.children(FIELDS.map((field) => h.span.class("intro-field", `field-${field}`)))
		const mark = () =>
			h.span
				.class("intro-mark")
				.children(
					h.span
						.class("intro-dog")
						.children(h.span.class("intro-body"), h.span.class("intro-whole")),
				)
		const name = () => h.span.class("intro-name").children("Bark")
		return h.div.class("intro-layer").children(
			model.phase !== "Starting" &&
				model.phase !== "Idle" &&
				h.div
					.class(
						"intro",
						model.scheme === "Dark" && "dark",
						model.replay && "replay",
						// From the first step on the dog is whole, however much of its build was skipped.
						model.onboarding && (stepping || model.phase === "Opening") && "settled",
						model.phase === "Onboarding" && "onboarding",
						model.phase === "Returning" && "returning",
						model.phase === "Opening" && "opening",
					)
					.style(BEAT_STYLE)
					// A picture of the mark while that is all there is; with steps on it, they speak for it.
					.attrs(stepping ? {} : { role: "img", "aria-label": "Bark" })
					.on("pointerdown", IntroMessage.RequestedSkip())
					.children(
						// While only the still cover shows, the steps draw once unseen, so none stutters later.
						model.onboarding &&
							model.phase === "Covering" &&
							Onboarding(h, { key: "rehearsal", props: { rehearsing: true } }),
						// And so do the build and the opening, all at once (`.intro-rehearsal` in `styles.css`).
						model.phase === "Covering" &&
							h.span
								.class("intro-rehearsal")
								.attr("aria-hidden", "true")
								.children(wash(), mark(), name(), h.span.class("intro-rehearsal-opening")),
						built && wash(),
						h.span.class("intro-grain"),
						built && mark(),
						built && name(),
						stepping &&
							Onboarding(h, {
								key: "steps",
								props: { rehearsing: false },
								onEmit: { Finished: () => IntroMessage.FinishedOnboarding() },
							}),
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
			WaitForReturn.layer,
			WaitForOpening.layer,
			PlayIntroSound.layer,
			FadeIntroSound.layer,
			SendShellCommand.layer,
		).pipe(Layer.provideMerge(Layer.mergeAll(ShellBridge.layer, IntroSound.layer))),
	),
)
