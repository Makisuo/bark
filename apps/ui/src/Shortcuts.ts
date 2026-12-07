/**
 * The keyboard shortcuts sheet (⌘/, or Help ▸ Keyboard Shortcuts): every shortcut, by what it acts on
 * (`shortcut-list.ts`), with a field to search them by name. Escape, ⌘/ again or a press outside closes it.
 *
 * It is drawn in the overlay's view while `BrowserState.overlay` is `Shortcuts`, as a panel like the
 * command palette's (it borrows its look from `.palette-layer`), and fades away as the palette does.
 */
import { BrowserState, ShellCommand } from "@bark/protocol"
import { Command, Component, Subscription, UiSchema } from "@effect/ui"
import { Html, HtmlCommand, HtmlSubscription } from "@effect/ui/html"
import { Effect, Layer, Schema, Stream } from "effect"
import { Icon } from "./Icon.ts"
import { displayKeys, isMac } from "./keys.ts"
import { send, SendShellCommand } from "./SendShellCommand.ts"
import { ShellBridge } from "./ShellBridge.ts"
import { type ShortcutRow, type ShortcutSection, shortcutMatches } from "./shortcut-list.ts"
import { shownTheme, themeStyle } from "./theme.ts"

const ShortcutsMessage = UiSchema.TaggedEnum({
	ChangedBrowserState: { state: BrowserState },
	UpdatedQuery: { value: Schema.String },
	PressedEscape: {},
	PressedOutside: {},
	CompletedWaitForExit: {},
})

const ShortcutsModel = Schema.Struct({
	browser: Schema.NullOr(BrowserState),
	/** What the sheet showed when it closed, which it keeps showing while it fades. */
	leaving: Schema.NullOr(BrowserState),
	query: Schema.String,
})
type ShortcutsModel = typeof ShortcutsModel.Type

const ShortcutsDef = Html.component({ name: "Shortcuts", model: ShortcutsModel, message: ShortcutsMessage })

type H = Component.Helper<typeof ShortcutsDef>

const QueryInput = Html.ref("Shortcuts.query", "input")
const silent = () => Component.noop

/** How long the exit takes: the palette's, whose `.palette-layer.leaving` it borrows. */
class WaitForExit extends Command.Service<WaitForExit>()("shortcuts/WaitForExit", {
	args: {},
	success: ShortcutsMessage,
	mode: "switch",
}) {
	static readonly layer = this.toLayer(
		Effect.succeed(() =>
			Effect.sleep("120 millis").pipe(Effect.as(ShortcutsMessage.CompletedWaitForExit())),
		),
	)
}

const isOpen = (browser: BrowserState | null) => browser?.overlay?._tag === "Shortcuts"

const close = send(ShellCommand.cases.CloseOverlay.make({}))
const finishExit = send(ShellCommand.cases.FinishedOverlayExit.make({}))

/** The state it draws: the browser's while it is open, and the one it closed on while it fades. */
const shownOf = (model: ShortcutsModel) => (isOpen(model.browser) ? model.browser : model.leaving)

const Row = (h: H, row: ShortcutRow, mac: boolean) =>
	h.li
		.class("palette-row", "shortcuts-row")
		.children(
			h.span.class("palette-title").children(row.title),
			h.span
				.class("palette-keys")
				.children(displayKeys(row.keys, mac).map((key) => h.kbd.children(key))),
		)

const Section = (h: H, section: ShortcutSection, mac: boolean) =>
	h.section
		.class("shortcuts-section")
		.attr("aria-label", section.title)
		.children(
			h.h2.class("palette-heading").children(section.title),
			h.ul.class("shortcuts-rows").children(section.rows.map((row) => Row(h, row, mac))),
		)

const ShortcutsNoDeps = ShortcutsDef.make({
	init: () => ({ browser: null, leaving: null, query: "" }),
	update: {
		ChangedBrowserState: ($, { state }) => {
			const wasOpen = isOpen($.model.browser)
			if (isOpen(state))
				// Opened, or again mid-fade: it starts over on every shortcut, with the field ready to type in.
				return wasOpen
					? $.evolve({ browser: state })
					: $.evolve({ browser: state, leaving: null, query: "" }).run(
							HtmlCommand.focus(QueryInput, silent),
						)
			return wasOpen
				? $.evolve({ browser: state, leaving: $.model.browser }).run(WaitForExit.make({}))
				: $.evolve({ browser: state })
		},
		UpdatedQuery: ($, { value }) => $.evolve({ query: value }),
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
			HtmlSubscription.onDocument("keydown", ({ key }) =>
				key === "Escape" ? ShortcutsMessage.PressedEscape() : undefined,
			),
		Subscription.make(
			"browserState",
			Stream.unwrap(ShellBridge.useSync((bridge) => bridge.states)).pipe(
				Stream.map((state) => ShortcutsMessage.ChangedBrowserState({ state })),
			),
		),
	],
	view: (h, model) => {
		const browser = shownOf(model)
		const open = isOpen(model.browser)
		if (browser === null) return h.div.class("palette-layer", "shortcuts-layer")
		const sections = shortcutMatches(model.query)
		return h.div
			.class("palette-layer", "shortcuts-layer", open ? "open" : "leaving")
			.style(themeStyle(shownTheme(browser).backdrop))
			.children(
				h.div.class("palette-backdrop").on("pointerdown", ShortcutsMessage.PressedOutside()),
				h.div
					.class("palette", "shortcuts")
					.attrs({ role: "dialog", "aria-label": "Keyboard Shortcuts" })
					.attr("inert", open ? undefined : "")
					.children(
						h.label.class("palette-field").children(
							Icon(h, "search"),
							h.input
								.ref(QueryInput)
								.attrs({
									type: "text",
									"aria-label": "Search shortcuts",
									placeholder: "Search Keyboard Shortcuts…",
									spellcheck: "false",
									autocomplete: "off",
								})
								.value(model.query)
								.on("input", ({ value }) => ShortcutsMessage.UpdatedQuery({ value })),
						),
						sections.length === 0
							? h.div.class("archive-empty").children("No shortcut matches.")
							: h.div
									.class("palette-results", "shortcuts-results")
									.children(sections.map((section) => Section(h, section, isMac(browser)))),
					),
			)
	},
})

export const Shortcuts = ShortcutsNoDeps.pipe(
	Component.provide(
		Layer.mergeAll(WaitForExit.layer, SendShellCommand.layer).pipe(Layer.provideMerge(ShellBridge.layer)),
	),
)
