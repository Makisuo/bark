/**
 * Shared intro timeline. Rune draws the cover, dog and reveal natively. The web renderer supplies
 * its paper and mark below. Each host runs its own frame clock between these phase changes.
 * First launch continues into onboarding even when the user skips the build. Replay Intro opens
 * straight onto the browser. The overlay stays mounted through the eye reveal while the page
 * regains keyboard focus.
 */
import { BrowserState, hasOverlay, Scheme, ShellCommand } from "@bark/protocol"
import { Command, Component, Subscription, UiSchema } from "@effect/ui"
import { HtmlSubscription } from "@effect/ui/html"
import { Effect, Layer, Match, Schema, Stream } from "effect"
import { barkScreen } from "./tessera/screen.ts"
import { INTRO_BEATS } from "./introBeats.ts"
import { IntroSound, FadeIntroSound, PlayIntroSound } from "./IntroSound.ts"
import { Onboarding } from "./Onboarding.ts"
import { closeOverlay, finishExit } from "./overlay-exit.ts"
import { send, SendShellCommand } from "./SendShellCommand.ts"
import { ShellBridge } from "./ShellBridge.ts"
import { IntroCover, IntroPhase, isStepping } from "./tessera/presentation.ts"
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

const IntroDef = barkScreen({ name: "Intro", model: IntroModel, message: IntroMessage })

/** Rune signals its first cover frame. */
class WaitForWindow extends Command.Service<WaitForWindow>()("intro/WaitForWindow", {
	args: {},
	success: IntroMessage,
	mode: "switch",
}) {
	static readonly layer = this.toLayer(
		IntroSound.useSync(
			(sound) => () =>
				(sound.ready ?? Effect.void).pipe(Effect.as(IntroMessage.CompletedWaitForWindow())),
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
	args: { onboarding: Schema.Boolean },
	success: IntroMessage,
	mode: "switch",
}) {
	static readonly layer = this.toLayer(
		Effect.succeed(({ onboarding }) =>
			Effect.sleep(`${onboarding ? INTRO_BEATS.invitation : INTRO_BEATS.reveal} seconds`).pipe(
				Effect.as(IntroMessage.CompletedWaitForBuild()),
			),
		),
	)
}

/** A moment longer than the dog takes to come back to the middle (Rune's intro, `intro.rs`). */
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

/** A moment longer than the intro's opening takes (`intro.rs`), so its last frame is drawn before the view goes. */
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

const started = send(ShellCommand.cases.StartedIntro.make({}))

const changedBrowserState = IntroDef.update("ChangedBrowserState", ($, { state }) => {
	const asked = hasOverlay(state, "Intro")
	const onboarding = asked && state.overlay.onboarding
	const scheme = shownTheme(state).backdrop.scheme
	// Asked for with the browser showing: the window is up, so it builds at once.
	const rebuild = () =>
		$.evolve({ phase: "Building", replay: true, onboarding, scheme })
			.run(WaitForBuild.make({ onboarding }))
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
		Match.when(Match.is("Building", "Invitation"), () =>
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

const IntroNoDeps = IntroDef.make({
	init: () => ({ phase: "Starting", replay: false, onboarding: false, scheme: "Light" }),
	update: {
		ChangedBrowserState: changedBrowserState,
		RequestedSkip: ($) =>
			$.model.phase !== "Building" && $.model.phase !== "Covering" && $.model.phase !== "Invitation"
				? $.model
				: $.model.onboarding
					? $.evolve({ phase: "Onboarding" }).run(FadeIntroSound.make({}))
					: $.run(closeOverlay),
		CompletedWaitForWindow: ($) =>
			$.model.phase === "Covering"
				? $.evolve({ phase: "Building" })
						.run(WaitForBuild.make({ onboarding: $.model.onboarding }))
						.run(WaitForFirstBeat.make({}))
				: $.model,
		// Skipped before its first beat, it stays silent.
		CompletedWaitForFirstBeat: ($) =>
			$.model.phase === "Building" ? $.run(PlayIntroSound.make({})) : $.model,
		CompletedWaitForBuild: ($) =>
			$.model.phase !== "Building"
				? $.model
				: $.model.onboarding
					? $.evolve({ phase: "Invitation" })
					: $.evolve({ phase: "Built" }).run(closeOverlay),
		FinishedOnboarding: ($) =>
			$.model.phase === "Onboarding"
				? $.evolve({ phase: "Returning" }).run(WaitForReturn.make({}))
				: $.model,
		// The shell closes the overlay, and what it says then starts the opening, as after any build.
		CompletedWaitForReturn: ($) => ($.model.phase === "Returning" ? $.run(closeOverlay) : $.model),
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
		(model.phase === "Building" || model.phase === "Covering") &&
			HtmlSubscription.onDocument("keydown", () => IntroMessage.RequestedSkip()),
		model.phase === "Invitation" &&
			HtmlSubscription.onDocument("keydown", ({ key }) =>
				key === "Enter" || key === " " || key === "Escape" ? IntroMessage.RequestedSkip() : undefined,
			),
	],
	view: (h, model) => {
		const active = model.phase !== "Starting" && model.phase !== "Idle"
		const stepping = isStepping(model.phase)
		return h.dialog
			.annotate(IntroCover, {
				phase: model.phase,
				dark: model.scheme === "Dark",
				replay: model.replay,
				onboarding: model.onboarding,
			})
			.open(active)
			.size("fullscreen")
			.on("dismiss", () => IntroMessage.RequestedSkip())
			.children(
				stepping &&
					Onboarding(h, {
						key: "steps",
						onEmit: { Finished: () => IntroMessage.FinishedOnboarding() },
					}),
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
		),
	),
)
