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
	hasOverlay,
	DEFAULT_THEME,
	type Profile,
	PROFILE_EMOJI,
	PROFILE_GLYPHS,
	ProfileIcon,
	ShellCommand,
} from "@bark/protocol"
import { Component, Renderer, Subscription, UiSchema } from "@effect/ui"
import { HtmlSubscription } from "@effect/ui/html"
import { TesseraCommand, TextField } from "@mapletechlabs/tessera"
import { Layer, Schema, Stream } from "effect"
import { barkScreen } from "./tessera/screen.ts"
import { barkThemes } from "./design/index.ts"
import { send, SendShellCommand } from "./SendShellCommand.ts"
import { ShellBridge } from "./ShellBridge.ts"
import {
	closeOverlay,
	finishExit,
	ICON_PICKER_EXIT_MS,
	silent,
	WaitForExit,
	waitForExit,
} from "./overlay-exit.ts"
import { ProfileMarkExt } from "./tessera/extensions.ts"

const EditorMessage = UiSchema.TaggedEnum({
	ChangedBrowserState: { state: BrowserState },
	PressedOutside: {},
	PressedEscape: {},
	CompletedWaitForExit: {},
	PickedIcon: { icon: ProfileIcon },
	TypedName: TextField.ChangePayload.fields,
	PressedEnterInName: {},
})

const EditorModel = Schema.Struct({
	browser: Schema.NullOr(BrowserState),
	/** What the editor showed when it closed, which it keeps showing while it animates away. */
	leaving: Schema.NullOr(BrowserState),
	/** The name as typed, until it is saved; `null` while it is the profile's own. */
	draft: Schema.NullOr(TextField.State),
	resetEdit: Schema.Int,
})
type EditorModel = typeof EditorModel.Type

const EditorDef = barkScreen({ name: "ProfileEditor", model: EditorModel, message: EditorMessage })

type H = Component.Helper<typeof EditorDef>

const NameField = Renderer.ref("ProfileEditor.name")

/** The profile being edited, where the editor points, and the profile's theme, while it is open. */
const openFor = (browser: BrowserState | null) => {
	if (!hasOverlay(browser, "EditProfile")) return null
	const { overlay } = browser
	const profile = browser.profiles.find((each) => each.id === overlay.id)
	if (!profile) return null
	const theme = browser.themes.find((each) => each.id === profile.themeId) ?? DEFAULT_THEME
	return { profile, anchor: overlay.anchor, backdrop: backdropOf(theme, browser.appearance) }
}

/** The command that saves the typed name, if one was typed; the shell ignores a blank one. */
const saveName = (model: EditorModel) => {
	const open = openFor(model.browser)
	return open === null || model.draft === null
		? null
		: send(ShellCommand.cases.RenameProfile.make({ id: open.profile.id, name: model.draft.text }))
}

const sameIcon = (a: ProfileIcon, b: ProfileIcon) =>
	a._tag === "Glyph" ? b._tag === "Glyph" && a.name === b.name : b._tag === "Emoji" && a.emoji === b.emoji

const Choice = (h: H, profile: Profile, icon: ProfileIcon, label: string) =>
	h.item
		.group()
		.title(label)
		.selected(sameIcon(profile.icon, icon))
		.leading(h.extension(ProfileMarkExt, { icon, private: false }))
		.on("press", EditorMessage.PickedIcon({ icon }))

const Editor = (h: H, profile: Profile, model: EditorModel) => {
	const nameState =
		model.draft ?? TextField.State.make({ text: profile.name, rev: 0, edit: model.resetEdit })
	return [
		h.stack
			.axis("horizontal")
			.align("center")
			.children(
				h.extension(ProfileMarkExt, { icon: profile.icon, private: false }),
				h.textField
					.ref(NameField)
					.label("Profile Name")
					.placeholder("Profile Name")
					.autofocus()
					.value(nameState)
					.on("change", EditorMessage.TypedName)
					.on("submit", () => EditorMessage.PressedEnterInName()),
			),
		h.grid.children(
			...PROFILE_GLYPHS.map((name) => Choice(h, profile, ProfileIcon.cases.Glyph.make({ name }), name)),
		),
		h.divider,
		h.grid.children(
			...PROFILE_EMOJI.map((emoji) =>
				Choice(h, profile, ProfileIcon.cases.Emoji.make({ emoji }), emoji),
			),
		),
	]
}

const EditorNoDeps = EditorDef.make({
	init: () => ({ browser: null, leaving: null, draft: null, resetEdit: 0 }),
	update: {
		ChangedBrowserState: ($, { state }) => {
			const nextOpen = openFor(state)
			const opening = nextOpen !== null && openFor($.model.browser)?.profile.id !== nextOpen.profile.id
			// Opened, or opened on another profile: start from its name, selected to type over.
			if (opening)
				return $.evolve({
					browser: state,
					leaving: null,
					draft: null,
					resetEdit: $.model.resetEdit + 1,
				}).run(
					TesseraCommand.select(NameField, { start: 0, end: nextOpen.profile.name.length }, silent),
				)
			if (nextOpen !== null) return $.evolve({ browser: state, leaving: null })
			return openFor($.model.browser) === null
				? $.evolve({ browser: state })
				: $.evolve({ browser: state, leaving: $.model.browser }).run(
						waitForExit(ICON_PICKER_EXIT_MS, EditorMessage.CompletedWaitForExit()),
					)
		},
		PressedOutside: ($) => {
			if (openFor($.model.browser) !== null) {
				const save = saveName($.model)
				const closing = $.evolve({ draft: null }).run(closeOverlay)
				return save === null ? closing : closing.run(save)
			}
			return $.model.leaving === null ? $.model : $.evolve({ leaving: null }).run(finishExit)
		},
		PressedEscape: ($) => $.evolve({ draft: null }).run(closeOverlay),
		CompletedWaitForExit: ($) =>
			$.model.leaving === null ? $.model : $.evolve({ leaving: null }).run(finishExit),
		PickedIcon: ($, { icon }) => {
			const open = openFor($.model.browser)
			return open === null
				? $.model
				: $.run(send(ShellCommand.cases.SetProfileIcon.make({ id: open.profile.id, icon })))
		},
		TypedName: ($, edit) => {
			const base =
				$.model.draft ??
				TextField.State.make({
					text: openFor($.model.browser)?.profile.name ?? "",
					rev: 0,
					edit: $.model.resetEdit,
				})
			return $.evolve({ draft: TextField.changed(base, edit) })
		},
		PressedEnterInName: ($) => {
			const save = saveName($.model)
			return save === null ? $.model : $.evolve({ draft: null }).run(save)
		},
	},
	subscriptions: ({ model }) => [
		Subscription.make(
			"browserState",
			Stream.unwrap(
				ShellBridge.useSync((bridge) => bridge.statesWhen((state) => openFor(state) !== null)),
			).pipe(Stream.map((state) => EditorMessage.ChangedBrowserState({ state }))),
		),
		openFor(model.browser) !== null &&
			HtmlSubscription.onDocument("keydown", ({ key }) =>
				key === "Escape" ? EditorMessage.PressedEscape() : undefined,
			),
	],
	view: (h, model) => {
		const open = openFor(model.browser) !== null
		const shown = openFor(open ? model.browser : model.leaving)
		if (shown === null) return h.stack
		return h.popover
			.theme(barkThemes.profileEditor)
			.open(open)
			.compactSheet()
			.title(`Edit ${shown.profile.name}`)
			.on("dismiss", () => EditorMessage.PressedOutside())
			.children(...Editor(h, shown.profile, model))
	},
})

export const ProfileEditor = EditorNoDeps.pipe(
	Component.provide(Layer.mergeAll(WaitForExit.layer, SendShellCommand.layer)),
)
