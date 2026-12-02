/**
 * A profile's icon picker, after Arc's space icons: a popover that grows up out of the profile's icon in
 * the bottom bar, in the profile's theme, with the drawn icons and a grid of emoji. A pick applies at
 * once and the picker stays, so another can be tried; a press outside it or Escape closes it. It is drawn
 * in the overlay's view while `BrowserState.overlay` is `ProfileIcon`, and leaves as the site controls do:
 * it keeps drawing what it last showed, with `leaving` on its layer, until its exit is over, then tells
 * the shell (`FinishedOverlayExit`).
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
import { Html, HtmlSubscription } from "@effect/ui/html"
import { Effect, Layer, Schema, Stream } from "effect"
import { ProfileIconView } from "./Icon.ts"
import { send, SendShellCommand } from "./SendShellCommand.ts"
import { ShellBridge } from "./ShellBridge.ts"
import { themeStyle } from "./theme.ts"

const PickerMessage = UiSchema.TaggedEnum({
	ChangedBrowserState: { state: BrowserState },
	PressedOutside: {},
	PressedEscape: {},
	CompletedWaitForExit: {},
	PickedIcon: { icon: ProfileIcon },
})

const PickerModel = Schema.Struct({
	browser: Schema.NullOr(BrowserState),
	/** What the picker showed when it closed, which it keeps showing while it animates away. */
	leaving: Schema.NullOr(BrowserState),
})

const PickerDef = Html.component({ name: "ProfileIconPicker", model: PickerModel, message: PickerMessage })

type H = Component.Helper<typeof PickerDef>

/** How long the exit takes: `.icon-picker-layer.leaving` in `styles.css` is done a frame before this. */
class WaitForExit extends Command.Service<WaitForExit>()("picker/WaitForExit", {
	args: {},
	success: PickerMessage,
	mode: "switch",
}) {
	static readonly layer = this.toLayer(
		Effect.succeed(() =>
			Effect.sleep("150 millis").pipe(Effect.as(PickerMessage.CompletedWaitForExit())),
		),
	)
}

/** The profile being given an icon and where its icon is, while the picker is open. */
const openFor = (browser: BrowserState | null) => {
	const overlay = browser?.overlay
	if (overlay?._tag !== "ProfileIcon") return null
	const profile = browser?.profiles.find((each) => each.id === overlay.id)
	if (browser === null || browser === undefined || profile === undefined) return null
	const theme = browser.themes.find((each) => each.id === profile.themeId) ?? DEFAULT_THEME
	return { profile, anchor: overlay.anchor, backdrop: backdropOf(theme, browser.appearance) }
}

const close = send(ShellCommand.cases.CloseOverlay.make({}))
const finishExit = send(ShellCommand.cases.FinishedOverlayExit.make({}))

const sameIcon = (a: ProfileIcon, b: ProfileIcon) =>
	a._tag === "Glyph" ? b._tag === "Glyph" && a.name === b.name : b._tag === "Emoji" && a.emoji === b.emoji

const Choice = (h: H, profile: Profile, icon: ProfileIcon, label: string) =>
	h.button
		.class("icon-choice", sameIcon(profile.icon, icon) && "chosen")
		.attrs({ "aria-label": label, title: label, "aria-pressed": String(sameIcon(profile.icon, icon)) })
		.on("click", PickerMessage.PickedIcon({ icon }))
		.children(ProfileIconView(h, icon))

const Picker = (h: H, profile: Profile) =>
	h.div
		.class("icon-picker")
		.attrs({
			role: "dialog",
			"aria-label": `Icon for ${profile.name}`,
		})
		.children(
			h.header.class("icon-picker-title").children(ProfileIconView(h, profile.icon), profile.name),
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

const PickerNoDeps = PickerDef.make({
	init: () => ({ browser: null, leaving: null }),
	update: {
		ChangedBrowserState: ($, { state }) => {
			if (openFor(state) !== null) return $.evolve({ browser: state, leaving: null })
			return openFor($.model.browser) === null
				? $.evolve({ browser: state })
				: $.evolve({ browser: state, leaving: $.model.browser }).run(WaitForExit.make({}))
		},
		PressedOutside: ($) => {
			if (openFor($.model.browser) !== null) return $.run(close)
			return $.model.leaving === null ? $.model : $.evolve({ leaving: null }).run(finishExit)
		},
		PressedEscape: ($) => $.run(close),
		CompletedWaitForExit: ($) =>
			$.model.leaving === null ? $.model : $.evolve({ leaving: null }).run(finishExit),
		PickedIcon: ($, { icon }) => {
			const open = openFor($.model.browser)
			return open === null
				? $.model
				: $.run(send(ShellCommand.cases.SetProfileIcon.make({ id: open.profile.id, icon })))
		},
	},
	subscriptions: ({ model }) => [
		Subscription.make(
			"browserState",
			Stream.unwrap(ShellBridge.useSync((bridge) => bridge.states)).pipe(
				Stream.map((state) => PickerMessage.ChangedBrowserState({ state })),
			),
		),
		openFor(model.browser) !== null &&
			HtmlSubscription.onDocument("keydown", ({ key }) =>
				key === "Escape" ? PickerMessage.PressedEscape() : undefined,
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
				h.div.class("site-backdrop").on("pointerdown", PickerMessage.PressedOutside()),
				Picker(h, open.profile),
			)
	},
})

export const ProfileIconPicker = PickerNoDeps.pipe(
	Component.provide(
		Layer.mergeAll(WaitForExit.layer, SendShellCommand.layer).pipe(Layer.provideMerge(ShellBridge.layer)),
	),
)
