/**
 * The question whether to open a page in WebKit, hanging from the address bar as the permission prompt
 * does, when the shown tab's protected media failed in Chromium (`widevine-page.ts`). The shell holds the
 * question until it is answered and opens this while `BrowserState.overlay` is `EnginePrompt`
 * (`apps/shell/src/browser.ts`); `BrowserState.enginePrompt` says for which site, whether Always is offered,
 * and which of the profile's extensions do not run on WebKit pages. This Time opens the page in WebKit,
 * Always does so for the site's pages from now on in the profile, and Not Now, Escape or a press outside
 * leaves it in Chromium and asks no more about the site until Bark restarts.
 *
 * Any page can say its media failed, so nothing moves without an answer, and the answers take no click for
 * a moment after the question appears, as the permission prompt's do.
 */
import {
	BrowserState,
	type EnginePrompt as Prompt,
	type EnginePromptAnswer,
	EnginePromptId,
	hasOverlay,
	ShellCommand,
} from "@bark/protocol"
import { Command, Component, Subscription, UiSchema } from "@effect/ui"
import { Html, HtmlSubscription } from "@effect/ui/html"
import { Effect, Layer, Schema, Stream } from "effect"
import { Icon } from "./Icon.ts"
import { finishExit, SITE_EXIT_MS, waitForExit, WaitForExit } from "./overlay-exit.ts"
import { send, SendShellCommand } from "./SendShellCommand.ts"
import { ShellBridge } from "./ShellBridge.ts"
import { addressAnchor } from "./top-bar.ts"

const EnginePromptMessage = UiSchema.TaggedEnum({
	ChangedBrowserState: { state: BrowserState },
	PressedOutside: {},
	PressedEscape: {},
	ClickedNotNow: {},
	ClickedOnce: {},
	ClickedAlways: {},
	CompletedWaitForExit: {},
	CompletedWaitBeforeArming: { id: EnginePromptId },
})

const EnginePromptModel = Schema.Struct({
	browser: Schema.NullOr(BrowserState),
	/** What the prompt showed when it closed, which it keeps showing while it animates away. */
	leaving: Schema.NullOr(BrowserState),
	/** The question whose answers can be clicked: a new one is not armed for a moment. */
	armed: Schema.NullOr(EnginePromptId),
})
type EnginePromptModel = typeof EnginePromptModel.Type

const EnginePromptDef = Html.component({
	name: "EnginePrompt",
	model: EnginePromptModel,
	message: EnginePromptMessage,
})

type H = Component.Helper<typeof EnginePromptDef>

/** How long a question's answers wait before they take a click. */
class WaitBeforeArming extends Command.Service<WaitBeforeArming>()("enginePrompt/WaitBeforeArming", {
	args: { id: EnginePromptId },
	success: EnginePromptMessage,
	mode: "switch",
}) {
	static readonly layer = this.toLayer(
		Effect.succeed(({ id }) =>
			Effect.sleep("500 millis").pipe(Effect.as(EnginePromptMessage.CompletedWaitBeforeArming({ id }))),
		),
	)
}

/** The question the prompt asks while it is open. */
const promptOf = (browser: BrowserState | null): Prompt | null =>
	hasOverlay(browser, "EnginePrompt") ? (browser.enginePrompt ?? null) : null

/** The extensions that stay behind, named: "Bitwarden", "Bitwarden and Grammarly", "A, B and 3 more". */
const stayingWords = (names: ReadonlyArray<string>): string | null => {
	if (names.length === 0) return null
	if (names.length === 1) return `${names[0]} won't run there.`
	if (names.length === 2) return `${names[0]} and ${names[1]} won't run there.`
	return `${names[0]}, ${names[1]} and ${names.length - 2} more won't run there.`
}

const Card = (h: H, prompt: Prompt, armed: boolean) => {
	const staying = stayingWords(prompt.staying)
	return h.div.class("prompt-card").children(
		h.div.class("prompt-glyphs").children(h.span.class("site-row-icon").children(Icon(h, "switch"))),
		h.p
			.class("prompt-text")
			.children(
				h.strong.children(prompt.site),
				" couldn't play in Chromium. Open this page in WebKit?",
			),
		// The page loads again there, so what was typed in it and not saved is gone.
		h.p
			.class("prompt-frame")
			.children(
				staying === null
					? "It reloads, so anything unsaved on the page is lost."
					: `It reloads, so anything unsaved on the page is lost. ${staying}`,
			),
		// The site's name can be long: Always has a row of its own, over the two short answers.
		prompt.always &&
			h.div
				.class("prompt-buttons", "one")
				.children(
					h.button
						.class("prompt-button")
						.disabled(!armed)
						.on("click", EnginePromptMessage.ClickedAlways())
						.children(`Always for ${prompt.site}`),
				),
		h.div
			.class("prompt-buttons", "two")
			.children(
				h.button
					.class("prompt-button")
					.disabled(!armed)
					.on("click", EnginePromptMessage.ClickedNotNow())
					.children("Not Now"),
				h.button
					.class("prompt-button", "primary")
					.disabled(!armed)
					.on("click", EnginePromptMessage.ClickedOnce())
					.children("This Time"),
			),
	)
}

/**
 * Sends the answer to the question on screen; with none (it closed meanwhile) there is nothing to say. Only
 * Not Now and a dismissal, which open nothing, are taken before the question is armed.
 */
const answer = (model: EnginePromptModel, reply: EnginePromptAnswer) => {
	const prompt = promptOf(model.browser)
	const opensNothing = reply === "NotNow" || reply === "Dismiss"
	return prompt === null || (!opensNothing && model.armed !== prompt.id)
		? null
		: send(ShellCommand.cases.AnswerEnginePrompt.make({ id: prompt.id, answer: reply }))
}

const EnginePromptNoDeps = EnginePromptDef.make({
	init: () => ({ browser: null, leaving: null, armed: null }),
	update: {
		ChangedBrowserState: ($, { state }) => {
			const prompt = promptOf(state)
			if (prompt !== null) {
				const opened = $.evolve({ browser: state, leaving: null })
				return prompt.id === promptOf($.model.browser)?.id
					? opened
					: opened.evolve({ armed: null }).run(WaitBeforeArming.make({ id: prompt.id }))
			}
			return promptOf($.model.browser) === null
				? $.evolve({ browser: state })
				: $.evolve({ browser: state, leaving: $.model.browser }).run(
						waitForExit(SITE_EXIT_MS, EnginePromptMessage.CompletedWaitForExit()),
					)
		},
		// A press outside may be a click meant for the page (Play, Retry) as the card came up under it: it
		// closes the card, and silences nothing.
		PressedOutside: ($) => {
			const dismiss = answer($.model, "Dismiss")
			if (dismiss !== null) return $.run(dismiss)
			// A press while it animates away is meant for the page: the exit ends now, so the next one lands.
			return $.model.leaving === null ? $.model : $.evolve({ leaving: null }).run(finishExit)
		},
		PressedEscape: ($) => {
			const notNow = answer($.model, "NotNow")
			return notNow === null ? $.model : $.run(notNow)
		},
		ClickedNotNow: ($) => {
			const notNow = answer($.model, "NotNow")
			return notNow === null ? $.model : $.run(notNow)
		},
		ClickedOnce: ($) => {
			const once = answer($.model, "Once")
			return once === null ? $.model : $.run(once)
		},
		ClickedAlways: ($) => {
			const always = answer($.model, "Always")
			return always === null ? $.model : $.run(always)
		},
		CompletedWaitBeforeArming: ($, { id }) =>
			promptOf($.model.browser)?.id === id ? $.evolve({ armed: id }) : $.model,
		CompletedWaitForExit: ($) =>
			$.model.leaving === null ? $.model : $.evolve({ leaving: null }).run(finishExit),
	},
	subscriptions: ({ model }) => [
		Subscription.make(
			"browserState",
			Stream.unwrap(ShellBridge.useSync((bridge) => bridge.states)).pipe(
				Stream.map((state) => EnginePromptMessage.ChangedBrowserState({ state })),
			),
		),
		promptOf(model.browser) !== null &&
			HtmlSubscription.onDocument("keydown", ({ key }) =>
				key === "Escape" ? EnginePromptMessage.PressedEscape() : undefined,
			),
	],
	view: (h, model) => {
		const leaving = promptOf(model.browser) === null
		const browser = leaving ? model.leaving : model.browser
		const prompt = promptOf(browser)
		if (browser === null || prompt === null) return h.div.class("site-layer")
		const anchor = addressAnchor(browser, globalThis.innerWidth)
		return h.div
			.class("site-layer", "prompt-layer", leaving && "leaving", anchor.detached && "detached")
			.children(
				h.div.class("site-backdrop").on("pointerdown", EnginePromptMessage.PressedOutside()),
				h.div
					.class("site-popover", "prompt-popover")
					.attrs({ role: "alertdialog", "aria-label": "Open in WebKit" })
					.children(
						h.span.class("site-arrow").attr("aria-hidden", "true"),
						Card(h, prompt, model.armed === prompt.id),
					),
			)
	},
})

export const EnginePrompt = EnginePromptNoDeps.pipe(
	Component.provide(Layer.mergeAll(WaitForExit.layer, WaitBeforeArming.layer, SendShellCommand.layer)),
)
