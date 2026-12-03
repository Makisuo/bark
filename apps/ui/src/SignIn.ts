/**
 * The sign-in prompt, Chrome's "Sign in" dialog drawn as the permission prompt is: a card hanging from the
 * address bar when a server, or the proxy on the way to it, asks the shown tab to sign in (HTTP
 * authentication). The page loads nothing until it is answered, so the shell holds the request and opens
 * this in the overlay's view, with the keyboard, while `BrowserState.overlay` is `SignIn`
 * (`apps/shell/src/browser.ts`); `BrowserState.signIn` says who asks. Enter or Sign In sends what was
 * typed; Escape, Cancel or a press outside cancels, and the page shows what the server sends for that.
 *
 * It leaves as the permission prompt does: it keeps showing what it last showed, with `leaving` on its
 * layer, until `styles.css` has animated it away, then tells the shell.
 */
import { BrowserState, CONTENT_INSET, ShellCommand, type SignInPrompt, SignInId } from "@bark/protocol"
import { Command, Component, Subscription, UiSchema } from "@effect/ui"
import { Html, HtmlCommand, HtmlSubscription } from "@effect/ui/html"
import { Effect, Layer, Schema, Stream } from "effect"
import { send, SendShellCommand } from "./SendShellCommand.ts"
import { ShellBridge } from "./ShellBridge.ts"
import { shownTheme, themeStyle } from "./theme.ts"

const SignInMessage = UiSchema.TaggedEnum({
	ChangedBrowserState: { state: BrowserState },
	PressedOutside: {},
	PressedEscape: {},
	TypedUsername: { value: Schema.String },
	TypedPassword: { value: Schema.String },
	PressedEnter: {},
	ClickedSignIn: {},
	ClickedCancel: {},
	CompletedWaitForExit: {},
})

const SignInModel = Schema.Struct({
	browser: Schema.NullOr(BrowserState),
	/** What the prompt showed when it closed, which it keeps showing while it animates away. */
	leaving: Schema.NullOr(BrowserState),
	/** The request what is typed is for: a new one starts from empty fields. */
	typedFor: Schema.NullOr(SignInId),
	username: Schema.String,
	password: Schema.String,
})
type SignInModel = typeof SignInModel.Type

const SignInDef = Html.component({ name: "SignIn", model: SignInModel, message: SignInMessage })

type H = Component.Helper<typeof SignInDef>

const UsernameInput = Html.ref("SignIn.username", "input")

/** How long the exit takes: the site controls' (`.site-layer.leaving` in `styles.css`). */
class WaitForExit extends Command.Service<WaitForExit>()("signIn/WaitForExit", {
	args: {},
	success: SignInMessage,
	mode: "switch",
}) {
	static readonly layer = this.toLayer(
		Effect.succeed(() =>
			Effect.sleep("150 millis").pipe(Effect.as(SignInMessage.CompletedWaitForExit())),
		),
	)
}

/** The request the prompt asks about while it is open. */
const signInOf = (browser: BrowserState | null): SignInPrompt | null =>
	browser?.overlay?._tag === "SignIn" ? browser.signIn : null

const silent = () => Component.noop
const finishExit = send(ShellCommand.cases.FinishedOverlayExit.make({}))

/** Where the card hangs, as the permission prompt's (`PermissionPrompt.ts`). */
const ADDRESS_ANCHOR = { x: 40, bottom: 82 }
const DETACHED_ANCHOR = { x: CONTENT_INSET + 40, bottom: -5 }

/** Sends what was typed for the request on screen, or cancels it; with none on screen, nothing. */
const reply = (model: SignInModel, signIn: boolean) => {
	const request = signInOf(model.browser)
	if (request === null) return null
	const credentials = signIn ? { username: model.username, password: model.password } : null
	return send(ShellCommand.cases.AnswerSignIn.make({ id: request.id, credentials }))
}

const Card = (h: H, request: SignInPrompt, model: SignInModel) =>
	h.div.class("prompt-card").children(
		h.p
			.class("prompt-text")
			.children(
				request.proxy ? "The proxy " : "",
				h.strong.children(request.host),
				" asks you to sign in",
			),
		request.realm !== "" && h.p.class("prompt-frame").children(`“${request.realm}”`),
		h.div.class("sign-in-fields").children(
			h.input
				.ref(UsernameInput)
				.class("sign-in-field")
				.attrs({
					type: "text",
					"aria-label": "Username",
					placeholder: "Username",
					spellcheck: "false",
					autocomplete: "username",
					autocapitalize: "off",
				})
				.value(model.username)
				.on("input", ({ value }) => SignInMessage.TypedUsername({ value }))
				.on("keydown", ({ key, composing }) =>
					key === "Enter" && !composing ? SignInMessage.PressedEnter() : undefined,
				),
			h.input
				.class("sign-in-field")
				.attrs({
					type: "password",
					"aria-label": "Password",
					placeholder: "Password",
					autocomplete: "current-password",
				})
				.value(model.password)
				.on("input", ({ value }) => SignInMessage.TypedPassword({ value }))
				.on("keydown", ({ key, composing }) =>
					key === "Enter" && !composing ? SignInMessage.PressedEnter() : undefined,
				),
		),
		h.div
			.class("prompt-buttons", "two")
			.children(
				h.button.class("prompt-button").on("click", SignInMessage.ClickedCancel()).children("Cancel"),
				h.button
					.class("prompt-button", "primary")
					.on("click", SignInMessage.ClickedSignIn())
					.children("Sign In"),
			),
	)

const SignInNoDeps = SignInDef.make({
	init: () => ({ browser: null, leaving: null, typedFor: null, username: "", password: "" }),
	update: {
		ChangedBrowserState: ($, { state }) => {
			const request = signInOf(state)
			if (request !== null) {
				const opened = $.evolve({ browser: state, leaving: null })
				// A request newly on screen starts from empty fields, with the keyboard in the first.
				return request.id === $.model.typedFor
					? opened
					: opened
							.evolve({ typedFor: request.id, username: "", password: "" })
							.run(HtmlCommand.focus(UsernameInput, silent))
			}
			return signInOf($.model.browser) === null
				? $.evolve({ browser: state })
				: $.evolve({ browser: state, leaving: $.model.browser, username: "", password: "" }).run(
						WaitForExit.make({}),
					)
		},
		PressedOutside: ($) => {
			const cancel = reply($.model, false)
			if (cancel !== null) return $.run(cancel)
			// A press while it animates away is meant for the page: the exit ends now, so the next one lands.
			return $.model.leaving === null ? $.model : $.evolve({ leaving: null }).run(finishExit)
		},
		PressedEscape: ($) => {
			const cancel = reply($.model, false)
			return cancel === null ? $.model : $.run(cancel)
		},
		ClickedCancel: ($) => {
			const cancel = reply($.model, false)
			return cancel === null ? $.model : $.run(cancel)
		},
		TypedUsername: ($, { value }) => $.evolve({ username: value }),
		TypedPassword: ($, { value }) => $.evolve({ password: value }),
		PressedEnter: ($) => {
			const signIn = reply($.model, true)
			return signIn === null ? $.model : $.run(signIn)
		},
		ClickedSignIn: ($) => {
			const signIn = reply($.model, true)
			return signIn === null ? $.model : $.run(signIn)
		},
		CompletedWaitForExit: ($) =>
			$.model.leaving === null ? $.model : $.evolve({ leaving: null }).run(finishExit),
	},
	subscriptions: ({ model }) => [
		Subscription.make(
			"browserState",
			Stream.unwrap(ShellBridge.useSync((bridge) => bridge.states)).pipe(
				Stream.map((state) => SignInMessage.ChangedBrowserState({ state })),
			),
		),
		signInOf(model.browser) !== null &&
			HtmlSubscription.onDocument("keydown", ({ key }) =>
				key === "Escape" ? SignInMessage.PressedEscape() : undefined,
			),
	],
	view: (h, model) => {
		const leaving = signInOf(model.browser) === null
		const browser = leaving ? model.leaving : model.browser
		const request = signInOf(browser)
		if (browser === null || request === null) return h.div.class("site-layer")
		const anchor = browser.sidebarVisible ? ADDRESS_ANCHOR : DETACHED_ANCHOR
		return h.div
			.class("site-layer", "prompt-layer", leaving && "leaving", !browser.sidebarVisible && "detached")
			.style({
				...themeStyle(shownTheme(browser).backdrop),
				"--anchor-x": `${anchor.x}px`,
				"--anchor-bottom": `${anchor.bottom}px`,
			})
			.children(
				h.div.class("site-backdrop").on("pointerdown", SignInMessage.PressedOutside()),
				h.div
					.class("site-popover", "prompt-popover")
					.attrs({ role: "dialog", "aria-label": "Sign In" })
					.children(
						h.span.class("site-arrow").attr("aria-hidden", "true"),
						Card(h, request, model),
					),
			)
	},
})

export const SignIn = SignInNoDeps.pipe(
	Component.provide(
		Layer.mergeAll(WaitForExit.layer, SendShellCommand.layer).pipe(Layer.provideMerge(ShellBridge.layer)),
	),
)
