/**
 * A profile's name and icon, after Arc's "Edit Space Name & Icon": a popover by the profile's icon (or
 * its name, at the top of its pane), in the profile's theme, with its name to type over and a grid of
 * drawn icons and emoji. An icon applies at once and the editor stays, so another can be tried. The name
 * is saved with Enter or a press outside; Escape leaves it as it was and closes the editor. It is drawn
 * in the overlay's view while `BrowserState.overlay` is `EditProfile`, and leaves as the site controls
 * do: it keeps drawing what it last showed, with `leaving` on its layer, until its exit is over, then
 * tells the shell (`FinishedOverlayExit`).
 */
import {
	backdropOf,
	BrowserState,
	DEFAULT_THEME,
	type Profile,
	PROFILE_EMOJI,
	PROFILE_GLYPHS,
	ProfileIcon,
	ShellCommand,
} from "@bark/protocol"
import { Command, Component, Subscription, UiSchema } from "@effect/ui"
import { Html, HtmlCommand, HtmlSubscription } from "@effect/ui/html"
import { Effect, Layer, Schema, Stream } from "effect"
import { ProfileIconView } from "./Icon.ts"
import { send, SendShellCommand } from "./SendShellCommand.ts"
import { ShellBridge } from "./ShellBridge.ts"
import { themeStyle } from "./theme.ts"

const EditorMessage = UiSchema.TaggedEnum({
	ChangedBrowserState: { state: BrowserState },
	PressedOutside: {},
	PressedEscape: {},
	CompletedWaitForExit: {},
	PickedIcon: { icon: ProfileIcon },
	TypedName: { value: Schema.String },
	PressedEnterInName: {},
})

const EditorModel = Schema.Struct({
	browser: Schema.NullOr(BrowserState),
	/** What the editor showed when it closed, which it keeps showing while it animates away. */
	leaving: Schema.NullOr(BrowserState),
	/** The name as typed, until it is saved; `null` while it is the profile's own. */
	draft: Schema.NullOr(Schema.String),
})
type EditorModel = typeof EditorModel.Type

const EditorDef = Html.component({ name: "ProfileEditor", model: EditorModel, message: EditorMessage })

type H = Component.Helper<typeof EditorDef>

const NameInput = Html.ref("ProfileEditor.name", "input")

/** How long the exit takes: `.icon-picker-layer.leaving` in `styles.css` is done a frame before this. */
class WaitForExit extends Command.Service<WaitForExit>()("profileEditor/WaitForExit", {
	args: {},
	success: EditorMessage,
	mode: "switch",
}) {
	static readonly layer = this.toLayer(
		Effect.succeed(() =>
			Effect.sleep("150 millis").pipe(Effect.as(EditorMessage.CompletedWaitForExit())),
		),
	)
}

/** The profile being edited, where the editor points, and the profile's theme, while it is open. */
const openFor = (browser: BrowserState | null) => {
	const overlay = browser?.overlay
	if (overlay?._tag !== "EditProfile") return null
	const profile = browser?.profiles.find((each) => each.id === overlay.id)
	if (browser === null || browser === undefined || profile === undefined) return null
	const theme = browser.themes.find((each) => each.id === profile.themeId) ?? DEFAULT_THEME
	return { profile, anchor: overlay.anchor, backdrop: backdropOf(theme, browser.appearance) }
}

const silent = () => Component.noop
const close = send(ShellCommand.cases.CloseOverlay.make({}))
const finishExit = send(ShellCommand.cases.FinishedOverlayExit.make({}))

/** The command that saves the typed name, if one was typed; the shell ignores a blank one. */
const saveName = (model: EditorModel) => {
	const open = openFor(model.browser)
	return open === null || model.draft === null
		? null
		: send(ShellCommand.cases.RenameProfile.make({ id: open.profile.id, name: model.draft }))
}

const sameIcon = (a: ProfileIcon, b: ProfileIcon) =>
	a._tag === "Glyph" ? b._tag === "Glyph" && a.name === b.name : b._tag === "Emoji" && a.emoji === b.emoji

const Choice = (h: H, profile: Profile, icon: ProfileIcon, label: string) =>
	h.button
		.class("icon-choice", sameIcon(profile.icon, icon) && "chosen")
		.attrs({ "aria-label": label, title: label, "aria-pressed": String(sameIcon(profile.icon, icon)) })
		.on("click", EditorMessage.PickedIcon({ icon }))
		.children(ProfileIconView(h, icon))

const Editor = (h: H, profile: Profile, draft: string | null) =>
	h.div
		.class("icon-picker")
		.attrs({ role: "dialog", "aria-label": `Edit ${profile.name}` })
		.children(
			h.label.class("icon-picker-title").children(
				ProfileIconView(h, profile.icon),
				h.input
					.ref(NameInput)
					.class("profile-name-input")
					.attrs({
						type: "text",
						"aria-label": "Profile Name",
						placeholder: "Profile Name",
						spellcheck: "false",
						autocomplete: "off",
						maxlength: "40",
					})
					.value(draft ?? profile.name)
					.on("input", ({ value }) => EditorMessage.TypedName({ value }))
					.on("keydown", ({ key, composing }) =>
						key === "Enter" && !composing ? EditorMessage.PressedEnterInName() : undefined,
					),
			),
			h.section
				.class("icon-grid")
				.attr("aria-label", "Icons")
				.children(
					PROFILE_GLYPHS.map((name) =>
						Choice(h, profile, ProfileIcon.cases.Glyph.make({ name }), name),
					),
				),
			h.hr.class("icon-picker-rule"),
			h.section
				.class("icon-grid")
				.attr("aria-label", "Emoji")
				.children(
					PROFILE_EMOJI.map((emoji) =>
						Choice(h, profile, ProfileIcon.cases.Emoji.make({ emoji }), emoji),
					),
				),
		)

const EditorNoDeps = EditorDef.make({
	init: () => ({ browser: null, leaving: null, draft: null }),
	update: {
		ChangedBrowserState: ($, { state }) => {
			const opening =
				openFor(state) !== null && openFor($.model.browser)?.profile.id !== openFor(state)?.profile.id
			// Opened, or opened on another profile: start from its name, selected to type over.
			if (opening)
				return $.evolve({ browser: state, leaving: null, draft: null })
					.run(HtmlCommand.focus(NameInput, silent))
					.run(HtmlCommand.select(NameInput, silent))
			if (openFor(state) !== null) return $.evolve({ browser: state, leaving: null })
			return openFor($.model.browser) === null
				? $.evolve({ browser: state })
				: $.evolve({ browser: state, leaving: $.model.browser }).run(WaitForExit.make({}))
		},
		PressedOutside: ($) => {
			if (openFor($.model.browser) !== null) {
				const save = saveName($.model)
				const closing = $.evolve({ draft: null }).run(close)
				return save === null ? closing : closing.run(save)
			}
			return $.model.leaving === null ? $.model : $.evolve({ leaving: null }).run(finishExit)
		},
		PressedEscape: ($) => $.evolve({ draft: null }).run(close),
		CompletedWaitForExit: ($) =>
			$.model.leaving === null ? $.model : $.evolve({ leaving: null }).run(finishExit),
		PickedIcon: ($, { icon }) => {
			const open = openFor($.model.browser)
			return open === null
				? $.model
				: $.run(send(ShellCommand.cases.SetProfileIcon.make({ id: open.profile.id, icon })))
		},
		TypedName: ($, { value }) => $.evolve({ draft: value }),
		PressedEnterInName: ($) => {
			const save = saveName($.model)
			return save === null ? $.model : $.evolve({ draft: null }).run(save)
		},
	},
	subscriptions: ({ model }) => [
		Subscription.make(
			"browserState",
			Stream.unwrap(ShellBridge.useSync((bridge) => bridge.states)).pipe(
				Stream.map((state) => EditorMessage.ChangedBrowserState({ state })),
			),
		),
		openFor(model.browser) !== null &&
			HtmlSubscription.onDocument("keydown", ({ key }) =>
				key === "Escape" ? EditorMessage.PressedEscape() : undefined,
			),
	],
	view: (h, model) => {
		const leaving = openFor(model.browser) === null
		const open = openFor(leaving ? model.leaving : model.browser)
		if (open === null) return h.div.class("icon-picker-layer")
		return h.div
			.class("icon-picker-layer", leaving && "leaving")
			.style({
				...themeStyle(open.backdrop),
				"--anchor-x": `${open.anchor.x}px`,
				"--anchor-y": `${open.anchor.y}px`,
			})
			.children(
				h.div.class("site-backdrop").on("pointerdown", EditorMessage.PressedOutside()),
				// A point for the editor to sit by: above it, or below it when there is no room above.
				h.span.class("icon-picker-anchor").attr("aria-hidden", "true"),
				Editor(h, open.profile, model.draft),
			)
	},
})

export const ProfileEditor = EditorNoDeps.pipe(
	Component.provide(
		Layer.mergeAll(WaitForExit.layer, SendShellCommand.layer).pipe(Layer.provideMerge(ShellBridge.layer)),
	),
)
