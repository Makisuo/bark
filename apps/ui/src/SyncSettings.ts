import { type SyncRequest, SyncStatus } from "@bark/protocol"
import { Command, Component, UiSchema } from "@effect/ui"
import { TextField } from "@mapletechlabs/tessera"
import { Effect, Match, Redacted, Schema } from "effect"
import { barkScreen } from "./tessera/screen.ts"
import { ShellBridge } from "./ShellBridge.ts"
import { SettingRow } from "./settings/ts-parts.ts"

const Secret = Schema.Redacted(Schema.String)
const Operation = Schema.Literals(["Create", "Join", "Now", "Disconnect"])
const Setup = Operation.pick(["Create", "Join"])
const Message = UiSchema.TaggedEnum({
	Begin: { mode: Setup },
	Edited: { confirm: Schema.Boolean, value: Secret, rev: Schema.Finite, edit: Schema.Finite },
	Submit: { operation: Operation },
	Cancel: {},
})

const blank = (edit = 0) => ({
	mode: null,
	passphrase: Redacted.make(""),
	passphraseRev: 0,
	passphraseEdit: edit,
	confirmation: Redacted.make(""),
	confirmationRev: 0,
	confirmationEdit: edit,
})

/** Redact command arguments too. Only the dedicated, overlay-only IPC message carries the secret. */
class SendSync extends Command.Service<SendSync>()("settings/SendSync", {
	args: { operation: Operation, passphrase: Secret },
	success: Component.Noop,
}) {
	static readonly layer = this.toLayer(
		ShellBridge.useSync(
			(bridge) =>
				({ operation, passphrase }) =>
					Effect.sync(() => {
						const request: SyncRequest = Match.value(operation).pipe(
							Match.whenOr("Create", "Join", (_tag) => ({
								_tag,
								passphrase: Redacted.value(passphrase),
							})),
							Match.whenOr("Now", "Disconnect", (_tag) => ({ _tag })),
							Match.exhaustive,
						)
						bridge.sync(request)
						return Component.noop
					}),
		),
	)
}

export const SyncSettings = barkScreen({
	name: "SyncSettings",
	props: SyncStatus,
	model: Schema.Struct({
		mode: Schema.NullOr(Setup),
		passphrase: Secret,
		passphraseRev: Schema.Finite,
		passphraseEdit: Schema.Finite,
		confirmation: Secret,
		confirmationRev: Schema.Finite,
		confirmationEdit: Schema.Finite,
	}),
	message: Message,
})
	.make({
		init: () => blank(0),
		update: {
			Begin: ($, { mode }) =>
				$.evolve({ ...blank(Math.max($.model.passphraseEdit, $.model.confirmationEdit) + 1), mode }),
			Edited: ($, { confirm, value, rev, edit }) => {
				if (confirm)
					return edit === $.model.confirmationEdit
						? $.evolve({ confirmation: value, confirmationRev: rev })
						: $.model
				return edit === $.model.passphraseEdit
					? $.evolve({ passphrase: value, passphraseRev: rev })
					: $.model
			},
			Cancel: ($) => $.evolve(blank(Math.max($.model.passphraseEdit, $.model.confirmationEdit) + 1)),
			Submit: ($, { operation }) =>
				$.evolve(blank(Math.max($.model.passphraseEdit, $.model.confirmationEdit) + 1)).run(
					SendSync.make({ operation, passphrase: $.model.passphrase }),
				),
		},
		view: (
			h,
			{
				mode,
				passphrase,
				passphraseRev,
				passphraseEdit,
				confirmation,
				confirmationRev,
				confirmationEdit,
			},
		) => {
			const { connected, busy, lastSync, problem } = h.props
			const create = mode === "Create"
			const value = Redacted.value(passphrase)
			const confirmValue = Redacted.value(confirmation)
			const mismatch = create && value !== confirmValue
			const disabled = value.trim().length < 12 || value.length > 1024 || mismatch
			const button = (label: string, message: typeof Message.Type, primary = false, inactive = false) =>
				h.button
					.variant(primary ? "primary" : "secondary")
					.disabled(busy || inactive)
					.label(label)
					.on("press", () => message)
			const field = (confirm: boolean) => {
				const label = confirm
					? "Repeat passphrase"
					: create
						? "New passphrase · at least 12 characters"
						: "Sync passphrase"
				const state: TextField.State = confirm
					? { text: confirmValue, rev: confirmationRev, edit: confirmationEdit }
					: { text: value, rev: passphraseRev, edit: passphraseEdit }
				return h.textField
					.key(confirm ? "confirm" : "passphrase")
					.secret()
					.label(label)
					.placeholder(label)
					.value(state)
					.on("change", (edit) =>
						Message.Edited({
							confirm,
							value: Redacted.make(edit.value.slice(0, 1024)),
							rev: edit.rev,
							edit: edit.edit,
						}),
					)
			}
			const status = busy
				? "Syncing…"
				: connected
					? lastSync === null
						? "Sync is on"
						: "Last synced " + new Date(lastSync).toLocaleTimeString()
					: "Sync is off"
			const detail = connected
				? "Bark checks every minute. Disconnecting keeps your local data and the encrypted folder."
				: "Share profiles, pinned web tabs, folders, themes, address bar position and quit confirmation through a folder such as iCloud Drive. Private profiles stay here."
			const instructions = create
				? "Choose a unique passphrase and keep it in a password manager. Bark can’t recover it. Bark creates a new Bark Sync folder inside the folder you choose."
				: "Use your original passphrase and choose the folder containing Bark Sync. Your pins will merge. Matching profiles and preferences will use the folder’s settings."
			const controls = connected
				? [
						button("Sync now", Message.Submit({ operation: "Now" }), true),
						button("Disconnect", Message.Submit({ operation: "Disconnect" })),
					]
				: mode
					? [
							button("Choose folder…", Message.Submit({ operation: mode }), true, disabled),
							button("Cancel", Message.Cancel()),
						]
					: [
							button("Set up sync", Message.Begin({ mode: "Create" }), true),
							button("Join existing sync", Message.Begin({ mode: "Join" })),
						]
			return h.section
				.appearance("sidebar")
				.title("Encrypted folder sync")
				.ref(SettingRow.at("Encrypted folder sync"))
				.children(
					h.frame.surface("card").children(
						h.property
							.appearance("column")
							.label(status)
							.description(detail)
							.children(
								problem !== null &&
									problem !== "" &&
									h.banner.appearance("bar").tone("danger").description(problem),
							),
						!busy &&
							mode &&
							!connected &&
							h.property
								.appearance("column")
								.description(instructions)
								.children(
									field(false),
									create && field(true),
									mismatch &&
										confirmValue !== "" &&
										h.text.tone("danger").children("Passphrases don’t match."),
								),
						h.property.appearance("justified").children(...controls),
					),
				)
		},
	})
	.pipe(Component.provide(SendSync.layer))
