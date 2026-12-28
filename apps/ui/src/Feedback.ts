/**
 * The feedback sheet (⌥⌘F, Help ▸ Send Feedback…, or the speech bubble at the sidebar's foot): a bug
 * report or an idea, sent by the shell to Bark's events proxy, which files it as an issue
 * (`@bark/protocol`'s `feedback.ts`). A bug report attaches a picture of the tab under the sheet and what
 * Bark runs on, each ticked until the user unticks it; an idea is a title and what it would let you do.
 * What is typed for one kind stays when switching to the other and back.
 *
 * It is a Tessera screen (`barkScreen`), drawn in the overlay's view while `BrowserState.overlay` is `Feedback`:
 * a narrow top-placed sheet holding the kind picker, controlled title and details fields, attachment
 * checkboxes and the send footer. It fades away as the palette does. While it sends it keeps its fields and
 * says so; a send that did not go leaves everything as it was, to try again. ⌘↩ sends, Escape or a press
 * outside closes it, and what was written goes with it.
 */
import {
	BrowserState,
	hasOverlay,
	FeedbackKind as FeedbackKindSchema,
	type FeedbackKind,
	MAX_FEEDBACK_TITLE,
	ShellCommand,
} from "@bark/protocol"
import { Component, Renderer, Subscription, UiSchema } from "@effect/ui"
import { HtmlSubscription } from "@effect/ui/html"
import { TesseraCommand, TextField } from "@mapletechlabs/tessera"
import { Layer, Match, Schema, Stream } from "effect"
import { barkScreen } from "./tessera/screen.ts"
import { barkThemes, paletteStyles } from "./design/index.ts"
import { isMac } from "./keys.ts"
import { send, SendShellCommand } from "./SendShellCommand.ts"
import { ShellBridge } from "./ShellBridge.ts"
import { activeTab } from "./tabs.ts"
import {
	closeOverlay,
	finishExit,
	PALETTE_EXIT_MS,
	silent,
	WaitForExit,
	waitForExit,
} from "./overlay-exit.ts"

const FeedbackMessage = UiSchema.TaggedEnum({
	ChangedBrowserState: { state: BrowserState },
	PickedKind: { kind: FeedbackKindSchema },
	ChangedTitle: TextField.ChangePayload.fields,
	ChangedDetails: TextField.ChangePayload.fields,
	ToggledScreenshot: { checked: Schema.Boolean },
	ToggledDiagnostics: { checked: Schema.Boolean },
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
	title: TextField.State,
	details: TextField.State,
	screenshot: Schema.Boolean,
	diagnostics: Schema.Boolean,
})
type FeedbackModel = typeof FeedbackModel.Type

const FeedbackDef = barkScreen({ name: "Feedback", model: FeedbackModel, message: FeedbackMessage })

const TitleInput = Renderer.ref("Feedback.title")

const isOpen = (browser: BrowserState | null) => hasOverlay(browser, "Feedback")
const isSending = (browser: BrowserState | null) => isOpen(browser) && browser.overlay.sending
const hasFailed = (browser: BrowserState | null) => isOpen(browser) && browser.overlay.failed

/** The state it draws: the browser's while it is open, and the one it closed on while it fades. */
const shownOf = (model: FeedbackModel) => (isOpen(model.browser) ? model.browser : model.leaving)

const canSend = (model: FeedbackModel) =>
	isOpen(model.browser) && !isSending(model.browser) && model.title.text.trim() !== ""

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

const KINDS: ReadonlyArray<{
	readonly value: FeedbackKind
	readonly label: string
	readonly icon: "warning" | "sparkles"
}> = [
	{ value: "Bug", label: "Bug", icon: "warning" },
	{ value: "Idea", label: "Idea", icon: "sparkles" },
]

const FeedbackNoDeps = FeedbackDef.make({
	init: () => ({
		browser: null,
		leaving: null,
		kind: "Bug",
		title: TextField.empty,
		details: TextField.empty,
		screenshot: true,
		diagnostics: true,
	}),
	update: {
		ChangedBrowserState: ($, { state }) => {
			const wasOpen = isOpen($.model.browser)
			if (isOpen(state))
				// Opened, or again mid-fade: a fresh sheet, with the title ready to type in.
				return wasOpen
					? $.evolve({ browser: state })
					: $.evolve({
							browser: state,
							leaving: null,
							kind: "Bug",
							title: TextField.set($.model.title, ""),
							details: TextField.set($.model.details, ""),
							screenshot: true,
							diagnostics: true,
						}).run(TesseraCommand.focus(TitleInput, silent))
			return wasOpen
				? $.evolve({ browser: state, leaving: $.model.browser }).run(
						waitForExit(PALETTE_EXIT_MS, FeedbackMessage.CompletedWaitForExit()),
					)
				: $.evolve({ browser: state })
		},
		PickedKind: ($, { kind }) => $.evolve({ kind }).run(TesseraCommand.focus(TitleInput, silent)),
		ChangedTitle: ($, edit) => {
			if (isSending($.model.browser)) return $.model
			let title = TextField.changed($.model.title, edit)
			if (title === $.model.title) return $.model
			if (title.text.length > MAX_FEEDBACK_TITLE)
				title = TextField.set(title, title.text.slice(0, MAX_FEEDBACK_TITLE))
			return $.evolve({ title })
		},
		ChangedDetails: ($, edit) => {
			if (isSending($.model.browser)) return $.model
			const details = TextField.changed($.model.details, edit)
			return details === $.model.details ? $.model : $.evolve({ details })
		},
		ToggledScreenshot: ($, { checked }) => $.evolve({ screenshot: checked }),
		ToggledDiagnostics: ($, { checked }) => $.evolve({ diagnostics: checked }),
		PressedSend: ($) =>
			canSend($.model)
				? $.run(
						send(
							ShellCommand.cases.SubmitFeedback.make({
								kind: $.model.kind,
								title: $.model.title.text,
								details: $.model.details.text,
								screenshot: $.model.screenshot,
								diagnostics: $.model.diagnostics,
							}),
						),
					)
				: $.model,
		PressedEscape: ($) => $.run(closeOverlay),
		PressedOutside: ($) => {
			if (isOpen($.model.browser)) return $.run(closeOverlay)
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
			Stream.unwrap(ShellBridge.useSync((bridge) => bridge.statesWhen(isOpen))).pipe(
				Stream.map((state) => FeedbackMessage.ChangedBrowserState({ state })),
			),
		),
	],
	view: (h, model) => {
		const browser = shownOf(model)
		const open = isOpen(model.browser)
		const sending = isSending(model.browser)
		const failed = hasFailed(model.browser)
		const words = wordsOf(model.kind)
		const bug = model.kind === "Bug"
		const tab = browser === null ? undefined : activeTab(browser)
		const mac = isMac(browser)
		return h.sheet
			.theme(barkThemes.formSheet)
			.open(open)
			.chrome("none")
			.placement("top")
			.width("narrow")
			.title("Send Feedback")
			.on("dismiss", () => FeedbackMessage.PressedOutside())
			.children(
				browser !== null && [
					h.stack
						.style(paletteStyles.formHeader)
						.axis("horizontal")
						.align("center")
						.children(
							h.heading.level("2").children("Send Feedback"),
							h.spacer,
							h.choiceGroup
								.appearance("segmented")
								.label("Kind of feedback")
								.labelHidden()
								.disabled(sending)
								.options(KINDS)
								.selected([model.kind])
								.on("change", ({ selected }) => {
									const kind = KINDS.find((each) => each.value === selected[0])?.value
									return kind === undefined
										? undefined
										: FeedbackMessage.PickedKind({ kind })
								}),
						),
					h.textField
						.ref(TitleInput)
						.label("Title")
						.placeholder(words.title)
						.value(model.title)
						.readOnly(sending)
						.autofocus()
						.on("change", (edit) => FeedbackMessage.ChangedTitle(edit)),
					h.textArea
						.label("Details")
						.placeholder(words.details)
						.value(model.details)
						.disabled(sending)
						.on("change", (edit) => FeedbackMessage.ChangedDetails(edit)),
					bug &&
						h.stack.density("tight").children(
							tab !== undefined &&
								h.toggle
									.appearance("checkbox")
									.checked(model.screenshot)
									.label("Attach a screenshot of ")
									.description(tab.title === "" ? "this tab" : tab.title)
									.on("change", ({ checked }) =>
										FeedbackMessage.ToggledScreenshot({ checked }),
									),
							h.toggle
								.appearance("checkbox")
								.checked(model.diagnostics)
								.label(diagnosticsLine(browser))
								.on("change", ({ checked }) =>
									FeedbackMessage.ToggledDiagnostics({ checked }),
								),
						),
					h.stack
						.style(paletteStyles.formFooter)
						.axis("horizontal")
						.align("center")
						.children(
							failed
								? h.banner
										.appearance("bar")
										.tone("danger")
										.description("Couldn’t send. Check your connection and try again.")
								: h.text
										.style(paletteStyles.formStatus)
										.tone("muted")
										.children(
											sending
												? "Sending…"
												: `${mac ? "⌘" : "Ctrl+"}↩ to send · Filed privately for the Bark team`,
										),
							h.button
								.variant("quiet")
								.label("Cancel")
								.on("press", () => FeedbackMessage.PressedEscape()),
							h.button
								.variant("primary")
								.disabled(!canSend(model))
								.label(sending ? "Sending…" : failed ? "Try Again" : words.send)
								.on("press", () => FeedbackMessage.PressedSend()),
						),
				],
			)
	},
})

export const Feedback = FeedbackNoDeps.pipe(
	Component.provide(Layer.mergeAll(WaitForExit.layer, SendShellCommand.layer)),
)
