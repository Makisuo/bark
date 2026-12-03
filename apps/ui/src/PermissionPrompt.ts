/**
 * The permission prompt, after Arc's: a card hanging from the address bar when the shown tab's site, or a
 * frame in it, asks for a permission that is still Ask. The shell holds the request until it is answered
 * and opens this in the overlay's view while `BrowserState.overlay` is `PermissionPrompt`
 * (`apps/shell/src/browser.ts`); `BrowserState.prompt` says what is asked. Allow and Block are remembered
 * for the site, Allow Once is for this page, and Escape or a press outside refuses just this request.
 *
 * It is drawn as the site controls' popover is and leaves as it does: it keeps showing what it last
 * showed, with `leaving` on its layer, until `styles.css` has animated it away, then tells the shell.
 */
import {
	BrowserState,
	CONTENT_INSET,
	type PermissionPrompt as Prompt,
	type PromptAnswer,
	PromptId,
	promptWish,
	ShellCommand,
} from "@bark/protocol"
import { Command, Component, Subscription, UiSchema } from "@effect/ui"
import { Html, HtmlSubscription } from "@effect/ui/html"
import { Effect, Layer, Schema, Stream } from "effect"
import { Icon } from "./Icon.ts"
import { send, SendShellCommand } from "./SendShellCommand.ts"
import { ShellBridge } from "./ShellBridge.ts"
import { PERMISSION_GLYPHS } from "./SiteControls.ts"
import { shownTheme, themeStyle } from "./theme.ts"

const PermissionPromptMessage = UiSchema.TaggedEnum({
	ChangedBrowserState: { state: BrowserState },
	PressedOutside: {},
	PressedEscape: {},
	ClickedAllow: {},
	ClickedAllowOnce: {},
	ClickedBlock: {},
	CompletedWaitForExit: {},
	CompletedWaitBeforeArming: { id: PromptId },
})

const PermissionPromptModel = Schema.Struct({
	browser: Schema.NullOr(BrowserState),
	/** What the prompt showed when it closed, which it keeps showing while it animates away. */
	leaving: Schema.NullOr(BrowserState),
	/**
	 * The request whose answers can be clicked. A new request is not armed for a moment, so a click meant
	 * for the last one, or one a page lured to where the card appears, cannot answer it.
	 */
	armed: Schema.NullOr(PromptId),
})
type PermissionPromptModel = typeof PermissionPromptModel.Type

const PermissionPromptDef = Html.component({
	name: "PermissionPrompt",
	model: PermissionPromptModel,
	message: PermissionPromptMessage,
})

type H = Component.Helper<typeof PermissionPromptDef>

/** How long the exit takes: the site controls' (`.site-layer.leaving` in `styles.css`). */
class WaitForExit extends Command.Service<WaitForExit>()("prompt/WaitForExit", {
	args: {},
	success: PermissionPromptMessage,
	mode: "switch",
}) {
	static readonly layer = this.toLayer(
		Effect.succeed(() =>
			Effect.sleep("150 millis").pipe(Effect.as(PermissionPromptMessage.CompletedWaitForExit())),
		),
	)
}

/** How long a request's answers wait before they take a click, as Chrome's prompts do. */
class WaitBeforeArming extends Command.Service<WaitBeforeArming>()("prompt/WaitBeforeArming", {
	args: { id: PromptId },
	success: PermissionPromptMessage,
	mode: "switch",
}) {
	static readonly layer = this.toLayer(
		Effect.succeed(({ id }) =>
			Effect.sleep("500 millis").pipe(
				Effect.as(PermissionPromptMessage.CompletedWaitBeforeArming({ id })),
			),
		),
	)
}

/** The request the prompt asks about while it is open. */
const promptOf = (browser: BrowserState | null): Prompt | null =>
	browser?.overlay?._tag === "PermissionPrompt" ? browser.prompt : null

/**
 * An origin as the prompt names it: its host, with the port when it has one. Only https goes without its
 * scheme, since `http://x` and `https://x` are remembered apart.
 */
const originHost = (origin: string): string =>
	URL.canParse(origin) && new URL(origin).protocol === "https:" ? new URL(origin).host : origin

const finishExit = send(ShellCommand.cases.FinishedOverlayExit.make({}))

/**
 * Where the card hangs: from the start of the address, where the site's name is (`.address` and
 * `.address-site` under the 44px `.titlebar` in `styles.css`), or at the page's top left while the
 * sidebar is hidden and there is no address bar to hang from.
 */
const ADDRESS_ANCHOR = { x: 40, bottom: 82 }
const DETACHED_ANCHOR = { x: CONTENT_INSET + 40, bottom: -5 }

const Card = (h: H, prompt: Prompt, armed: boolean) =>
	h.div
		.class("prompt-card")
		.children(
			h.div
				.class("prompt-glyphs")
				.children(
					prompt.permissions.map((permission) =>
						h.span.class("site-row-icon").children(Icon(h, PERMISSION_GLYPHS[permission])),
					),
				),
			h.p
				.class("prompt-text")
				.children(
					h.strong.children(originHost(prompt.origin)),
					` wants to ${promptWish(prompt.permissions)}`,
				),
			prompt.embedder !== null &&
				h.p.class("prompt-frame").children(`In a frame on ${originHost(prompt.embedder)}`),
			h.div
				.class("prompt-buttons")
				.children(
					h.button
						.class("prompt-button")
						.disabled(!armed)
						.on("click", PermissionPromptMessage.ClickedBlock())
						.children("Block"),
					h.button
						.class("prompt-button")
						.disabled(!armed)
						.on("click", PermissionPromptMessage.ClickedAllowOnce())
						.children("Allow Once"),
					h.button
						.class("prompt-button", "primary")
						.disabled(!armed)
						.on("click", PermissionPromptMessage.ClickedAllow())
						.children("Allow"),
				),
		)

/**
 * Sends the answer to the request on screen; with none (it closed meanwhile) there is nothing to say. Only
 * Dismiss, which grants nothing, is taken before the request is armed.
 */
const answer = (model: PermissionPromptModel, reply: PromptAnswer) => {
	const prompt = promptOf(model.browser)
	return prompt === null || (reply !== "Dismiss" && model.armed !== prompt.id)
		? null
		: send(ShellCommand.cases.AnswerPermissionPrompt.make({ id: prompt.id, answer: reply }))
}

const PermissionPromptNoDeps = PermissionPromptDef.make({
	init: () => ({ browser: null, leaving: null, armed: null }),
	update: {
		ChangedBrowserState: ($, { state }) => {
			const prompt = promptOf(state)
			if (prompt !== null) {
				const opened = $.evolve({ browser: state, leaving: null })
				// A request newly on screen, opened or swapped in for the last, waits before it takes a click.
				return prompt.id === promptOf($.model.browser)?.id
					? opened
					: opened.evolve({ armed: null }).run(WaitBeforeArming.make({ id: prompt.id }))
			}
			return promptOf($.model.browser) === null
				? $.evolve({ browser: state })
				: $.evolve({ browser: state, leaving: $.model.browser }).run(WaitForExit.make({}))
		},
		PressedOutside: ($) => {
			const dismiss = answer($.model, "Dismiss")
			if (dismiss !== null) return $.run(dismiss)
			// A press while it animates away is meant for the page: the exit ends now, so the next one lands.
			return $.model.leaving === null ? $.model : $.evolve({ leaving: null }).run(finishExit)
		},
		PressedEscape: ($) => {
			const dismiss = answer($.model, "Dismiss")
			return dismiss === null ? $.model : $.run(dismiss)
		},
		ClickedAllow: ($) => {
			const allow = answer($.model, "Allow")
			return allow === null ? $.model : $.run(allow)
		},
		ClickedAllowOnce: ($) => {
			const allow = answer($.model, "AllowOnce")
			return allow === null ? $.model : $.run(allow)
		},
		ClickedBlock: ($) => {
			const block = answer($.model, "Block")
			return block === null ? $.model : $.run(block)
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
				Stream.map((state) => PermissionPromptMessage.ChangedBrowserState({ state })),
			),
		),
		promptOf(model.browser) !== null &&
			HtmlSubscription.onDocument("keydown", ({ key }) =>
				key === "Escape" ? PermissionPromptMessage.PressedEscape() : undefined,
			),
	],
	view: (h, model) => {
		const leaving = promptOf(model.browser) === null
		const browser = leaving ? model.leaving : model.browser
		const prompt = promptOf(browser)
		if (browser === null || prompt === null) return h.div.class("site-layer")
		const anchor = browser.sidebarVisible ? ADDRESS_ANCHOR : DETACHED_ANCHOR
		return h.div
			.class("site-layer", "prompt-layer", leaving && "leaving", !browser.sidebarVisible && "detached")
			.style({
				...themeStyle(shownTheme(browser).backdrop),
				"--anchor-x": `${anchor.x}px`,
				"--anchor-bottom": `${anchor.bottom}px`,
			})
			.children(
				h.div.class("site-backdrop").on("pointerdown", PermissionPromptMessage.PressedOutside()),
				h.div
					.class("site-popover", "prompt-popover")
					.attrs({ role: "alertdialog", "aria-label": "Permission Request" })
					.children(
						h.span.class("site-arrow").attr("aria-hidden", "true"),
						Card(h, prompt, model.armed === prompt.id),
					),
			)
	},
})

export const PermissionPrompt = PermissionPromptNoDeps.pipe(
	Component.provide(
		Layer.mergeAll(WaitForExit.layer, WaitBeforeArming.layer, SendShellCommand.layer).pipe(
			Layer.provideMerge(ShellBridge.layer),
		),
	),
)
