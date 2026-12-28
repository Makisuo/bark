/**
 * The sign-in prompt, Chrome's "Sign in" dialog drawn as the permission prompt is: a card hanging from the
 * address bar when a server, or the proxy on the way to it, asks the shown tab to sign in (HTTP
 * authentication). The page loads nothing until it is answered, so the shell holds the request and opens
 * this in the overlay's view, with the keyboard, while `BrowserState.overlay` is `SignIn`
 * (`apps/shell/src/browser.ts`); `BrowserState.signIn` says who asks. Enter or Sign In sends what was
 * typed; Escape, Cancel or a press outside cancels, and the page shows what the server sends for that.
 *
 * It leaves as the permission prompt does: it keeps showing what it last showed, with `leaving` on its
 * layer, until Rune has animated it away (`SITE_EXIT_MS`), then tells the shell.
 */
import { BrowserState, hasOverlay, ShellCommand, type SignInPrompt, SignInId } from "@bark/protocol"
import { Component, Renderer, Subscription, UiSchema } from "@effect/ui"
import { HtmlSubscription } from "@effect/ui/html"
import { TesseraCommand, TextField } from "@mapletechlabs/tessera"
import { Layer, Schema, Stream } from "effect"
import { barkScreen } from "./tessera/screen.ts"
import { barkThemes, popoverStyles } from "./design/index.ts"
import { finishExit, silent, SITE_EXIT_MS, WaitForExit, waitForExit } from "./overlay-exit.ts"
import { send, SendShellCommand } from "./SendShellCommand.ts"
import { ShellBridge } from "./ShellBridge.ts"

const SignInMessage = UiSchema.TaggedEnum({
	ChangedBrowserState: { state: BrowserState },
	PressedOutside: {},
	PressedEscape: {},
	TypedUsername: TextField.ChangePayload.fields,
	TypedPassword: TextField.ChangePayload.fields,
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
	username: TextField.State,
	password: TextField.State,
})
type SignInModel = typeof SignInModel.Type

const SignInDef = barkScreen({ name: "SignIn", model: SignInModel, message: SignInMessage })

type H = Component.Helper<typeof SignInDef>

const UsernameField = Renderer.ref("SignIn.username")

/** The request the prompt asks about while it is open. */
const signInOf = (browser: BrowserState | null): SignInPrompt | null =>
	hasOverlay(browser, "SignIn") ? browser.signIn : null

/** Sends what was typed for the request on screen, or cancels it; with none on screen, nothing. */
const reply = (model: SignInModel, signIn: boolean) => {
	const request = signInOf(model.browser)
	if (request === null) return null
	const credentials = signIn ? { username: model.username.text, password: model.password.text } : null
	return send(ShellCommand.cases.AnswerSignIn.make({ id: request.id, credentials }))
}

const Card = (h: H, request: SignInPrompt, model: SignInModel) =>
	h.stack.children(
		h.text
			.style(popoverStyles.promptText)
			.children(
				request.proxy ? "The proxy " : "",
				h.text.strong().children(request.host),
				" asks you to sign in",
			),
		request.realm !== "" &&
			h.text.style(popoverStyles.promptFrame).tone("muted").children(`“${request.realm}”`),
		h.stack.style(popoverStyles.promptFields).children(
			h.textField
				.ref(UsernameField)
				.label("Username")
				.placeholder("Username")
				.value(model.username)
				.on("change", SignInMessage.TypedUsername)
				.on("submit", () => SignInMessage.PressedEnter()),
			h.textField
				.label("Password")
				.placeholder("Password")
				.secret()
				.value(model.password)
				.on("change", SignInMessage.TypedPassword)
				.on("submit", () => SignInMessage.PressedEnter()),
		),
		h.grid
			.style(popoverStyles.promptButtons)
			.children(
				h.button.variant("secondary").label("Cancel").on("press", SignInMessage.ClickedCancel()),
				h.button.variant("primary").label("Sign In").on("press", SignInMessage.ClickedSignIn()),
			),
	)

const SignInNoDeps = SignInDef.make({
	init: () => ({
		browser: null,
		leaving: null,
		typedFor: null,
		username: TextField.empty,
		password: TextField.empty,
	}),
	update: {
		ChangedBrowserState: ($, { state }) => {
			const request = signInOf(state)
			if (request !== null) {
				const opened = $.evolve({ browser: state, leaving: null })
				// A request newly on screen starts from empty fields, with the keyboard in the first.
				return request.id === $.model.typedFor
					? opened
					: opened
							.evolve({
								typedFor: request.id,
								username: TextField.set($.model.username, ""),
								password: TextField.set($.model.password, ""),
							})
							.run(TesseraCommand.focus(UsernameField, silent))
			}
			return signInOf($.model.browser) === null
				? $.evolve({ browser: state })
				: $.evolve({
						browser: state,
						leaving: $.model.browser,
						username: TextField.set($.model.username, ""),
						password: TextField.set($.model.password, ""),
					}).run(waitForExit(SITE_EXIT_MS, SignInMessage.CompletedWaitForExit()))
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
		TypedUsername: ($, edit) => $.evolve({ username: TextField.changed($.model.username, edit) }),
		TypedPassword: ($, edit) => $.evolve({ password: TextField.changed($.model.password, edit) }),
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
			Stream.unwrap(
				ShellBridge.useSync((bridge) => bridge.statesWhen((state) => signInOf(state) !== null)),
			).pipe(Stream.map((state) => SignInMessage.ChangedBrowserState({ state }))),
		),
		signInOf(model.browser) !== null &&
			HtmlSubscription.onDocument("keydown", ({ key }) =>
				key === "Escape" ? SignInMessage.PressedEscape() : undefined,
			),
	],
	view: (h, model) => {
		const open = signInOf(model.browser) !== null
		const browser = open ? model.browser : model.leaving
		const request = signInOf(browser)
		if (browser === null || request === null) return h.stack
		return h.popover
			.theme(barkThemes.promptPopover)
			.open(open)
			.width("regular")
			.title("Sign In")
			.on("dismiss", () => SignInMessage.PressedOutside())
			.children(Card(h, request, model))
	},
})

export const SignIn = SignInNoDeps.pipe(
	Component.provide(Layer.mergeAll(WaitForExit.layer, SendShellCommand.layer)),
)
