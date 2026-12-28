/**
 * Settings ▸ Profiles: each profile's name, to type over, its theme and a switch to it, a profile to add, and
 * sync. A name being typed is this page's own draft: saved on Enter, when its field is left or the sheet
 * closes, and put back by Escape or the sheet opening (`signals.ts`).
 */
import {
	ActionId,
	BrowserState,
	DEFAULT_PROFILE_ID,
	type Profile,
	ProfileId,
	ShellCommand,
} from "@bark/protocol"
import { Component, Renderer, UiSchema } from "@effect/ui"
import { TesseraCommand, TextField } from "@mapletechlabs/tessera"
import { Result, Schema } from "effect"
import { barkScreen } from "../tessera/screen.ts"
import { isMac, shortcutText } from "../keys.ts"
import { runAction, send, SendShellCommand } from "../SendShellCommand.ts"
import { SyncSettings } from "../SyncSettings.ts"
import { ProfileMarkExt } from "../tessera/extensions.ts"
import { TsActionButton, TsGroup, TsPage } from "./ts-parts.ts"
import { settingsStyles } from "../design/index.ts"
import { DraftEvents, type PutBack, SheetSignal, sheetSignals } from "./signals.ts"

const ProfilesMessage = UiSchema.TaggedEnum({
	Signaled: { signal: SheetSignal },
	ClickedAction: { id: ActionId },
	ClickedProfile: { id: ProfileId },
	ClickedProfileMore: { id: ProfileId },
	CompletedMeasureMore: { id: ProfileId, x: Schema.Finite, y: Schema.Finite },
	ChangedProfileName: { ...TextField.ChangePayload.fields, id: ProfileId },
	PressedProfileNameEnter: {},
	BlurredProfileName: {},
})

const ProfilesModel = Schema.Struct({
	/** A profile's name as it is being typed, saved on Enter or when the field is left. */
	nameDraft: Schema.NullOr(Schema.Struct({ id: ProfileId, field: TextField.State })),
	/** Highest seen field revision and edit counter so Escape/save resets the field cleanly. */
	resetRev: Schema.Finite,
	resetEdit: Schema.Finite,
})
type ProfilesModel = typeof ProfilesModel.Type

const ProfilesDef = barkScreen({
	name: "ProfilesSettings",
	props: BrowserState,
	model: ProfilesModel,
	message: ProfilesMessage,
	events: DraftEvents,
})
type H = Component.Helper<typeof ProfilesDef>
type Up = Component.Update<ProfilesModel, typeof ProfilesMessage.Type, typeof DraftEvents.Type, BrowserState>

const MoreButton = Renderer.ref("Profiles.more")

/** A button that runs one of the browser's actions, dimmed while the action can do nothing. */
const ActionButton = (h: H, browser: BrowserState, id: ActionId, label?: string, primary = false) =>
	TsActionButton(h, browser, id, (id) => ProfilesMessage.ClickedAction({ id }), label, primary)

/** Escape puts a name being typed back. */
const putBackOf = (model: ProfilesModel): PutBack => (model.nameDraft === null ? "Nothing" : "Always")

/** `$.evolve(patch)`, telling the sheet when it changes what Escape would put back. */
const evolve = ($: Up, patch: Partial<ProfilesModel>) => {
	const putBack = putBackOf({ ...$.model, ...patch })
	return putBack === putBackOf($.model)
		? $.evolve(patch)
		: $.evolve(patch).emit(DraftEvents.ChangedPutBack({ putBack }))
}

/** The command that saves the typed name, if one was typed; the shell ignores a blank one. */
const saveName = (model: ProfilesModel) =>
	model.nameDraft === null
		? null
		: send(
				ShellCommand.cases.RenameProfile.make({
					id: model.nameDraft.id,
					name: model.nameDraft.field.text,
				}),
			)

/** The typed name saved, if one was typed, and the draft let go. */
const saved = ($: Up) => {
	const save = saveName($.model)
	return save === null
		? $.model
		: evolve($, {
				nameDraft: null,
				resetRev: Math.max($.model.resetRev, $.model.nameDraft?.field.rev ?? 0),
				resetEdit: $.model.resetEdit + 1,
			}).run(save)
}

const ProfileRow = (h: H, profile: Profile, browser: BrowserState, model: ProfilesModel) => {
	const active = profile.id === browser.activeProfileId
	const theme = browser.themes.find((each) => each.id === profile.themeId)
	const fieldState: TextField.State =
		model.nameDraft !== null && model.nameDraft.id === profile.id
			? model.nameDraft.field
			: { text: profile.name, rev: model.resetRev, edit: model.resetEdit }
	const detail = (
		profile.private
			? ["Cleared when you close this profile or quit Bark"]
			: [theme?.name ?? "", profile.id === DEFAULT_PROFILE_ID ? "Default profile" : ""]
	)
		.filter((part) => part !== "")
		.join(" · ")
	return h.stack
		.style(settingsStyles.cardRow())
		.key(profile.id)
		.axis("horizontal")
		.align("center")
		.children(
			h.extension(ProfileMarkExt, {
				icon: profile.icon,
				private: profile.private,
				themeId: profile.themeId,
			}),
			h.stack.density("tight").children(
				h.textField
					.label(`Name of ${profile.name}`)
					.readOnly(profile.private)
					.value(fieldState)
					.on("change", (edit) => ProfilesMessage.ChangedProfileName({ ...edit, id: profile.id }))
					.on("submit", () => ProfilesMessage.PressedProfileNameEnter())
					.on("blur", () => ProfilesMessage.BlurredProfileName()),
				h.text.tone("muted").children(detail),
			),
			h.stack
				.axis("horizontal")
				.align("center")
				.children(
					active
						? h.badge.icon("check").label("Active")
						: h.button
								.variant("secondary")
								.label("Switch")
								.on("press", () => ProfilesMessage.ClickedProfile({ id: profile.id })),
					h.button
						.ref(MoreButton.at(profile.id))
						.variant("ghost")
						.icon("dots")
						.iconOnly()
						.label(`More for ${profile.name}`)
						.on("press", () => ProfilesMessage.ClickedProfileMore({ id: profile.id })),
				),
		)
}

const Profiles = (h: H, browser: BrowserState, model: ProfilesModel) => {
	const mac = isMac(browser)
	return [
		h.text
			.style(settingsStyles.intro())
			.tone("muted")
			.children(
				`Each profile keeps its own tabs, history, sign-ins and extensions. Swipe the sidebar or press ${shortcutText("⌃1", mac)}–${shortcutText("⌃9", mac)} to switch.`,
			),
		TsGroup(
			h,
			null,
			browser.profiles.map((profile) => ProfileRow(h, profile, browser, model)),
		),
		h.stack
			.style(settingsStyles.groupFoot())
			.axis("horizontal")
			.align("end")
			.children(h.spacer, ActionButton(h, browser, "NewProfile", "New profile", true)),
		browser.sync != null && SyncSettings(h, { key: browser.activeProfileId, props: browser.sync }),
	]
}

export const ProfilesSettings = ProfilesDef.make({
	init: () => ({ nameDraft: null, resetRev: 0, resetEdit: 0 }),
	update: {
		Signaled: ($, { signal }) =>
			SheetSignal.match(signal, {
				OpenedSheet: () =>
					evolve($, {
						nameDraft: null,
						resetRev: Math.max($.model.resetRev, $.model.nameDraft?.field.rev ?? 0),
						resetEdit: $.model.resetEdit + 1,
					}),
				// A name still being typed is kept, as leaving its field would.
				ClosedSheet: () => saved($),
				SwitchedProfile: () => $.model,
				ReceivedExtensions: () => $.model,
				// Escape in a name being typed puts the name back first; a second one closes the sheet.
				PressedEscape: ({ page }) =>
					page === "Profiles"
						? evolve($, {
								nameDraft: null,
								resetRev: Math.max($.model.resetRev, $.model.nameDraft?.field.rev ?? 0),
								resetEdit: $.model.resetEdit + 1,
							})
						: $.model,
			}),
		ClickedAction: ($, { id }) => $.run(runAction(id)),
		ClickedProfile: ($, { id }) => $.run(send(ShellCommand.cases.SelectProfile.make({ id }))),
		ClickedProfileMore: ($, { id }) =>
			$.run(
				TesseraCommand.measure(MoreButton.at(id), (rect) =>
					ProfilesMessage.CompletedMeasureMore({
						id,
						...Result.match(rect, {
							onFailure: () => ({ x: 0, y: 0 }),
							onSuccess: ({ x, y, width, height }) => ({
								x: Math.round(x + width / 2),
								y: Math.round(y + height / 2),
							}),
						}),
					}),
				),
			),
		CompletedMeasureMore: ($, { id, x, y }) =>
			$.run(send(ShellCommand.cases.ShowProfileMenu.make({ id, x, y }))),
		ChangedProfileName: ($, { id, ...edit }) => {
			// Typing in another profile's field first keeps what was typed in the last one.
			const save = $.model.nameDraft !== null && $.model.nameDraft.id !== id ? saveName($.model) : null
			const current: TextField.State =
				$.model.nameDraft !== null && $.model.nameDraft.id === id
					? $.model.nameDraft.field
					: { text: "", rev: $.model.resetRev, edit: $.model.resetEdit }
			const field = TextField.changed(current, edit)
			const next = evolve($, { nameDraft: { id, field } })
			return save === null ? next : next.run(save)
		},
		PressedProfileNameEnter: saved,
		BlurredProfileName: saved,
	},
	subscriptions: () => [sheetSignals((signal) => ProfilesMessage.Signaled({ signal }))],
	view: (h, model) => TsPage(h).children(Profiles(h, h.props, model)),
}).pipe(Component.provide(SendShellCommand.layer))
