/**
 * The feedback sheet (⌥⌘F, Help ▸ Send Feedback…, or the speech bubble at the sidebar's foot): a bug
 * report or an idea, sent by the shell to Bark's events proxy, which files it as an issue
 * (`@bark/protocol`'s `feedback.ts`). A bug report attaches a picture of the tab under the sheet and what
 * Bark runs on, each ticked until the user unticks it; an idea is a title and what it would let you do.
 * What is typed for one kind stays when switching to the other and back.
 *
 * It is drawn in the overlay's view while `BrowserState.overlay` is `Feedback`, as a panel like the
 * command palette's (it borrows `.palette-layer`), and fades away as the palette does. While it sends it
 * keeps its fields and says so; a send that did not go leaves everything as it was, to try again. ⌘↩
 * sends, Escape or a press outside closes it, and what was written goes with it.
 */
import {
	BrowserState,
	FeedbackKind as FeedbackKindSchema,
	type FeedbackKind,
	MAX_FEEDBACK_TITLE,
	ShellCommand,
} from "@bark/protocol"
import { Command, Component, Subscription, UiSchema } from "@effect/ui"
import { Html, HtmlCommand, HtmlSubscription } from "@effect/ui/html"
import { Effect, Layer, Match, Schema, Stream } from "effect"
import { Icon } from "./Icon.ts"
import { isMac } from "./keys.ts"
import { send, SendShellCommand } from "./SendShellCommand.ts"
import { ShellBridge } from "./ShellBridge.ts"
import { activeTab } from "./tabs.ts"
import { shownTheme, themeStyle } from "./theme.ts"

const FeedbackMessage = UiSchema.TaggedEnum({
	ChangedBrowserState: { state: BrowserState },
	PickedKind: { kind: FeedbackKindSchema },
	TypedTitle: { value: Schema.String },
	TypedDetails: { value: Schema.String },
	ToggledScreenshot: {},
	ToggledDiagnostics: {},
	PressedSend: {},
	PressedEscape: {},
	PressedOutside: {},
	CompletedWaitForExit: {},
})

const FeedbackModel = Schema.Struct({
	browser: Schema.NullOr(BrowserState),
	/** What the sheet showed when it closed, which it keeps showing while it fades. */
	leaving: Schema.NullOr(BrowserState),
	kind: FeedbackKindSchema,
	title: Schema.String,
	details: Schema.String,
	screenshot: Schema.Boolean,
	diagnostics: Schema.Boolean,
})
type FeedbackModel = typeof FeedbackModel.Type

const FeedbackDef = Html.component({ name: "Feedback", model: FeedbackModel, message: FeedbackMessage })

type H = Component.Helper<typeof FeedbackDef>

const TitleInput = Html.ref("Feedback.title", "input")
const silent = () => Component.noop

/** How long the exit takes: the palette's, whose `.palette-layer.leaving` it borrows. */
class WaitForExit extends Command.Service<WaitForExit>()("feedback/WaitForExit", {
	args: {},
	success: FeedbackMessage,
	mode: "switch",
}) {
	static readonly layer = this.toLayer(
		Effect.succeed(() =>
			Effect.sleep("120 millis").pipe(Effect.as(FeedbackMessage.CompletedWaitForExit())),
		),
	)
}

const isOpen = (browser: BrowserState | null) => browser?.overlay?._tag === "Feedback"
const isSending = (browser: BrowserState | null) =>
	browser?.overlay?._tag === "Feedback" && browser.overlay.sending
const hasFailed = (browser: BrowserState | null) =>
	browser?.overlay?._tag === "Feedback" && browser.overlay.failed

const close = send(ShellCommand.cases.CloseOverlay.make({}))
const finishExit = send(ShellCommand.cases.FinishedOverlayExit.make({}))

/** The state it draws: the browser's while it is open, and the one it closed on while it fades. */
const shownOf = (model: FeedbackModel) => (isOpen(model.browser) ? model.browser : model.leaving)

/** A fresh sheet: a bug report, empty, with its picture and diagnostics ticked. */
const empty = { kind: "Bug", title: "", details: "", screenshot: true, diagnostics: true } as const

const canSend = (model: FeedbackModel) =>
	isOpen(model.browser) && !isSending(model.browser) && model.title.trim() !== ""

/** What the sheet's words are for each kind. */
const wordsOf = (kind: FeedbackKind) =>
	Match.value(kind).pipe(
		Match.when("Bug", () => ({
			title: "What went wrong?",
			details: "What did you do, and what did you expect to happen?",
			send: "Send Report",
		})),
		Match.when("Idea", () => ({
			title: "What would you like Bark to do?",
			details: "What would it let you do? How do you do it today?",
			send: "Send Idea",
		})),
		Match.exhaustive,
	)

/** What Bark runs on, as the bug report's diagnostics line says it. */
const diagnosticsLine = (browser: BrowserState) => {
	const extensions = browser.extensions.length
	return [
		`Bark ${browser.update.version}`,
		isMac(browser) ? "macOS" : "your system",
		`${extensions} ${extensions === 1 ? "extension" : "extensions"}`,
		"OS and Chromium versions",
	].join(" · ")
}

const Kinds = (h: H, selected: FeedbackKind, disabled: boolean) =>
	h.div
		.class("settings-segmented", "feedback-kinds")
		.attrs({ role: "radiogroup", "aria-label": "Kind of feedback" })
		.children(
			(["Bug", "Idea"] as const).map((kind) =>
				h.button
					.class("settings-segment", kind === selected && "selected")
					.attrs({
						type: "button",
						role: "radio",
						"aria-checked": String(kind === selected),
						disabled: disabled ? "" : undefined,
					})
					.on("click", FeedbackMessage.PickedKind({ kind }))
					.children(Icon(h, kind === "Bug" ? "zap" : "sparkle"), kind === "Bug" ? "Bug" : "Idea"),
			),
		)

/** A tick box and what it attaches: `text`, then `name` in bold when there is one. */
const Check = (
	h: H,
	checked: boolean,
	text: string,
	name: string | null,
	message: typeof FeedbackMessage.Type,
) =>
	h.button
		.class("feedback-check", checked && "on")
		.attrs({ type: "button", role: "checkbox", "aria-checked": String(checked) })
		.on("click", message)
		.children(
			h.span.class("feedback-box").children(checked && Icon(h, "check")),
			h.span.class("feedback-label").children(text, name !== null && h.strong.children(name)),
		)

const FeedbackNoDeps = FeedbackDef.make({
	init: () => ({ browser: null, leaving: null, ...empty }),
	update: {
		ChangedBrowserState: ($, { state }) => {
			const wasOpen = isOpen($.model.browser)
			if (isOpen(state))
				// Opened, or again mid-fade: a fresh sheet, with the title ready to type in.
				return wasOpen
					? $.evolve({ browser: state })
					: $.evolve({ browser: state, leaving: null, ...empty }).run(
							HtmlCommand.focus(TitleInput, silent),
						)
			return wasOpen
				? $.evolve({ browser: state, leaving: $.model.browser }).run(WaitForExit.make({}))
				: $.evolve({ browser: state })
		},
		PickedKind: ($, { kind }) => $.evolve({ kind }).run(HtmlCommand.focus(TitleInput, silent)),
		TypedTitle: ($, { value }) => $.evolve({ title: value }),
		TypedDetails: ($, { value }) => $.evolve({ details: value }),
		ToggledScreenshot: ($) => $.evolve({ screenshot: !$.model.screenshot }),
		ToggledDiagnostics: ($) => $.evolve({ diagnostics: !$.model.diagnostics }),
		PressedSend: ($) =>
			canSend($.model)
				? $.run(
						send(
							ShellCommand.cases.SubmitFeedback.make({
								kind: $.model.kind,
								title: $.model.title,
								details: $.model.details,
								screenshot: $.model.screenshot,
								diagnostics: $.model.diagnostics,
							}),
						),
					)
				: $.model,
		PressedEscape: ($) => $.run(close),
		PressedOutside: ($) => {
			if (isOpen($.model.browser)) return $.run(close)
			// A press while it fades is meant for the page: the exit ends now, so the next one lands.
			return $.model.leaving === null ? $.model : $.evolve({ leaving: null }).run(finishExit)
		},
		CompletedWaitForExit: ($) =>
			$.model.leaving === null ? $.model : $.evolve({ leaving: null }).run(finishExit),
	},
	subscriptions: ({ model }) => [
		isOpen(model.browser) &&
			HtmlSubscription.onDocument("keydown", ({ key, meta, ctrl }) =>
				Match.value(key).pipe(
					Match.when("Escape", () => FeedbackMessage.PressedEscape()),
					Match.when("Enter", () => (meta || ctrl ? FeedbackMessage.PressedSend() : undefined)),
					Match.orElse(() => undefined),
				),
			),
		Subscription.make(
			"browserState",
			Stream.unwrap(ShellBridge.useSync((bridge) => bridge.states)).pipe(
				Stream.map((state) => FeedbackMessage.ChangedBrowserState({ state })),
			),
		),
	],
	view: (h, model) => {
		const browser = shownOf(model)
		const open = isOpen(model.browser)
		if (browser === null) return h.div.class("palette-layer", "feedback-layer")
		const sending = isSending(model.browser)
		const failed = hasFailed(model.browser)
		const words = wordsOf(model.kind)
		const bug = model.kind === "Bug"
		const tab = activeTab(browser)
		const mac = isMac(browser)
		return h.div
			.class("palette-layer", "feedback-layer", open ? "open" : "leaving")
			.style(themeStyle(shownTheme(browser).backdrop))
			.children(
				h.div.class("palette-backdrop").on("pointerdown", FeedbackMessage.PressedOutside()),
				h.div
					.class("palette", "feedback")
					.attrs({ role: "dialog", "aria-label": "Send Feedback", "aria-busy": String(sending) })
					.attr("inert", open ? undefined : "")
					.children(
						h.header
							.class("feedback-head")
							.children(
								h.h2.class("feedback-heading").children("Send Feedback"),
								Kinds(h, model.kind, sending),
							),
						h.input
							.ref(TitleInput)
							.class("feedback-field")
							.attrs({
								type: "text",
								"aria-label": "Title",
								placeholder: words.title,
								maxlength: String(MAX_FEEDBACK_TITLE),
								spellcheck: "true",
								autocomplete: "off",
								readonly: sending ? "" : undefined,
							})
							.value(model.title)
							.on("input", ({ value }) => FeedbackMessage.TypedTitle({ value })),
						h.textarea
							.class("feedback-field", "feedback-details")
							.attrs({
								"aria-label": "Details",
								placeholder: words.details,
								rows: "5",
								spellcheck: "true",
								readonly: sending ? "" : undefined,
							})
							.value(model.details)
							.on("input", ({ value }) => FeedbackMessage.TypedDetails({ value })),
						bug &&
							h.div
								.class("feedback-attachments")
								.children(
									tab !== undefined &&
										Check(
											h,
											model.screenshot,
											"Attach a screenshot of ",
											tab.title === "" ? "this tab" : tab.title,
											FeedbackMessage.ToggledScreenshot(),
										),
									Check(
										h,
										model.diagnostics,
										diagnosticsLine(browser),
										null,
										FeedbackMessage.ToggledDiagnostics(),
									),
								),
						h.footer.class("feedback-foot").children(
							failed
								? h.span
										.class("feedback-status", "failed")
										.attr("role", "alert")
										.children("Couldn’t send. Check your connection and try again.")
								: h.span
										.class("feedback-status")
										.children(
											sending
												? "Sending…"
												: `${mac ? "⌘" : "Ctrl+"}↩ to send · Filed privately for the Bark team`,
										),
							h.button
								.class("settings-button", "quiet")
								.attr("type", "button")
								.on("click", FeedbackMessage.PressedEscape())
								.children("Cancel"),
							h.button
								.class("settings-button", "primary")
								.attrs({ type: "button", disabled: canSend(model) ? undefined : "" })
								.on("click", FeedbackMessage.PressedSend())
								.children(sending ? "Sending…" : failed ? "Try Again" : words.send),
						),
					),
			)
	},
})

export const Feedback = FeedbackNoDeps.pipe(
	Component.provide(
		Layer.mergeAll(WaitForExit.layer, SendShellCommand.layer).pipe(Layer.provideMerge(ShellBridge.layer)),
	),
)
