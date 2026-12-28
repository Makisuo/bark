/**
 * Settings ▸ Shortcuts, as Arc's: every action's keys, to change, and who gets them while a website has the
 * keyboard. The search finds an action by its name or its keys spelled out ("command e" finds ⌘E). What is typed
 * in it is the page's own, kept while the sheet shows another section.
 */
import {
	ActionId,
	BrowserState,
	priorityOf,
	ShellCommand,
	SHORTCUT_PRIORITIES,
	shortcutChanged,
	shortcutOf,
	ShortcutPriority,
	shortcutPriorityDescription,
	shortcutPriorityLabel,
} from "@bark/protocol"
import { Component, UiSchema } from "@effect/ui"
import { TextField } from "@mapletechlabs/tessera"
import { Schema } from "effect"
import { barkScreen } from "../tessera/screen.ts"
import { isMac, shortcutKeys } from "../keys.ts"
import { send, SendShellCommand } from "../SendShellCommand.ts"
import { shortcutMatches } from "../shortcut-list.ts"
import { TsGroup, TsPage, TsRow } from "./ts-parts.ts"
import { settingsStyles } from "../design/index.ts"

const ShortcutsMessage = UiSchema.TaggedEnum({
	PressedShortcutSearch: {},
	ChangedShortcutQuery: TextField.ChangePayload.fields,
	ClickedRecordShortcut: { id: ActionId },
	ChangedShortcutPriority: { id: ActionId, priority: Schema.String },
	ClickedResetShortcut: { id: Schema.NullOr(ActionId) },
})

const ShortcutsDef = barkScreen({
	name: "ShortcutsSettings",
	props: BrowserState,
	model: Schema.Struct({
		/** What is typed in the search: an action's name, or keys spelled out ("command e"). */
		shortcutQuery: TextField.State,
	}),
	message: ShortcutsMessage,
})
type H = Component.Helper<typeof ShortcutsDef>

const isPriority = Schema.is(ShortcutPriority)

/** Stops Settings ▸ Shortcuts listening for keys. */
export const stopListening = send(ShellCommand.cases.RecordShortcut.make({ id: null }))

/**
 * One action's row: its keys, which a click listens for anew (the next keys pressed become its, Delete takes them
 * away, Escape keeps them), who gets them first while a website has the keyboard, and a reset once changed.
 */
const ShortcutRowView = (h: H, browser: BrowserState, title: string, id: ActionId) => {
	const mac = isMac(browser)
	const listening = browser.recordingShortcut === id
	const keys = shortcutOf(id, browser.keyBindings)
	const priority = priorityOf(id, browser.keyBindings)
	const keyButton = h.button
		.variant(listening ? "primary" : "secondary")
		.toggle()
		.selected(listening)
		.label(`${title} shortcut`)
		.on("press", () => ShortcutsMessage.ClickedRecordShortcut({ id }))
	return TsRow(
		h,
		title,
		listening ? "Press the new keys. Delete removes them, Escape keeps them." : null,
		listening
			? keyButton.detail("Type Shortcut…")
			: keys === null
				? keyButton.detail("None")
				: keyButton.shortcut(shortcutKeys(keys, mac).join(mac ? " " : "+")),
		h.select
			.label(`${title} priority`)
			.placeholder(shortcutPriorityDescription(priority))
			.disabled(keys === null)
			.options(SHORTCUT_PRIORITIES.map((each) => ({ value: each, label: shortcutPriorityLabel(each) })))
			.value(priority)
			.on("change", ({ value }) => ShortcutsMessage.ChangedShortcutPriority({ id, priority: value })),
		shortcutChanged(id, browser.keyBindings) &&
			h.button
				.variant("secondary")
				.label(`Reset ${title} shortcut`)
				.detail("Reset")
				.on("press", () => ShortcutsMessage.ClickedResetShortcut({ id })),
	).key(id)
}

export const ShortcutsSettings = ShortcutsDef.make({
	init: () => ({ shortcutQuery: TextField.empty }),
	update: {
		// Back in the search, keys are for it: Delete edits the search, not the shortcut listened for.
		PressedShortcutSearch: ($) => ($.props.recordingShortcut == null ? $.model : $.run(stopListening)),
		ChangedShortcutQuery: ($, edit) => {
			const shortcutQuery = TextField.changed($.model.shortcutQuery, edit)
			const next = shortcutQuery === $.model.shortcutQuery ? $.model : $.evolve({ shortcutQuery })
			return $.props.recordingShortcut == null ? next : $.evolve({ shortcutQuery }).run(stopListening)
		},
		// A second click on the keys being listened for stops listening.
		ClickedRecordShortcut: ($, { id }) =>
			$.run(
				send(
					ShellCommand.cases.RecordShortcut.make({
						id: $.props.recordingShortcut === id ? null : id,
					}),
				),
			),
		ChangedShortcutPriority: ($, { id, priority }) =>
			isPriority(priority)
				? $.run(send(ShellCommand.cases.SetShortcutPriority.make({ id, priority })))
				: $.model,
		ClickedResetShortcut: ($, { id }) => $.run(send(ShellCommand.cases.ResetShortcut.make({ id }))),
	},
	view: (h, { shortcutQuery }) => {
		const browser = h.props
		// Only the actions' rows: a section left with only the numbered keys, which none can change, goes too.
		const sections = shortcutMatches(shortcutQuery.text, browser, true).flatMap((section) => {
			const rows = section.rows.flatMap(({ action, title }) =>
				action === undefined ? [] : [{ action, title }],
			)
			return rows.length === 0 ? [] : [{ title: section.title, rows }]
		})
		const changed =
			Object.keys(browser.keyBindings.keys).length + Object.keys(browser.keyBindings.priorities).length
		return TsPage(h).children(
			h.text
				.style(settingsStyles.intro())
				.tone("muted")
				.children(
					"Click a shortcut to change its keys. While a website has the keyboard, Prefer Websites lets it use the keys first, and Use Both gives them to Bark when pressed twice.",
				),
			h.textField
				.label("Search shortcuts")
				.placeholder("Search by name or keys, like “command e”")
				.value(shortcutQuery)
				.on("focus", () => ShortcutsMessage.PressedShortcutSearch())
				.on("change", (edit) => ShortcutsMessage.ChangedShortcutQuery(edit)),
			...(sections.length === 0
				? [h.emptyState.description("No shortcuts match.")]
				: sections.map((section) =>
						TsGroup(
							h,
							section.title,
							section.rows.map((row) => ShortcutRowView(h, browser, row.title, row.action)),
						).key(section.title),
					)),
			TsGroup(h, null, [
				TsRow(
					h,
					"Reset all shortcuts",
					"Use Bark’s keys and priorities for every action.",
					h.button
						.variant("secondary")
						.disabled(changed === 0)
						.label("Reset All")
						.on("press", () => ShortcutsMessage.ClickedResetShortcut({ id: null })),
				),
			]),
		)
	},
}).pipe(Component.provide(SendShellCommand.layer))
