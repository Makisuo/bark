/**
 * The keyboard shortcuts sheet (⌘/, or Help ▸ Keyboard Shortcuts): every shortcut, by what it acts on
 * (`shortcut-list.ts`) with the user's keys, and a field to search them by name or by their keys spelled out
 * ("command e" finds ⌘E). Escape, ⌘/ again or a press outside closes it. Settings ▸ Shortcuts changes them.
 *
 * It is a Tessera screen (`barkScreen`), drawn in the overlay's view while `BrowserState.overlay` is `Shortcuts`:
 * a sheet like the command palette's, its search field over sections of shortcut rows. It fades away as the
 * palette does.
 */
import { BrowserState, hasOverlay } from "@bark/protocol"
import { Component, Renderer, Subscription, UiSchema } from "@effect/ui"
import { HtmlSubscription } from "@effect/ui/html"
import { TesseraCommand, TextField } from "@mapletechlabs/tessera"
import { Layer, Schema, Stream } from "effect"
import { barkScreen } from "./tessera/screen.ts"
import { barkThemes } from "./design/index.ts"
import { displayKeys, isMac } from "./keys.ts"
import { SendShellCommand } from "./SendShellCommand.ts"
import { ShellBridge } from "./ShellBridge.ts"
import { type ShortcutRow, type ShortcutSection, shortcutMatches } from "./shortcut-list.ts"
import {
	closeOverlay,
	finishExit,
	PALETTE_EXIT_MS,
	silent,
	WaitForExit,
	waitForExit,
} from "./overlay-exit.ts"

const ShortcutsMessage = UiSchema.TaggedEnum({
	ChangedBrowserState: { state: BrowserState },
	ChangedQuery: TextField.ChangePayload.fields,
	PressedEscape: {},
	ClickedClose: {},
	PressedOutside: {},
	CompletedWaitForExit: {},
})

const ShortcutsModel = Schema.Struct({
	browser: Schema.NullOr(BrowserState),
	/** What the sheet showed when it closed, which it keeps showing while it fades. */
	leaving: Schema.NullOr(BrowserState),
	query: TextField.State,
})
type ShortcutsModel = typeof ShortcutsModel.Type

const ShortcutsDef = barkScreen({ name: "Shortcuts", model: ShortcutsModel, message: ShortcutsMessage })

type H = Component.Helper<typeof ShortcutsDef>

const Query = Renderer.ref("Shortcuts.query")

const isOpen = (browser: BrowserState | null) => hasOverlay(browser, "Shortcuts")

/** The state it draws: the browser's while it is open, and the one it closed on while it fades. */
const shownOf = (model: ShortcutsModel) => (isOpen(model.browser) ? model.browser : model.leaving)

const Row = (h: H, row: ShortcutRow, mac: boolean) =>
	h.item
		.key(row.title)
		.title(row.title)
		.shortcut(displayKeys(row.keys, mac).join(mac ? " " : "+"))

const Section = (h: H, section: ShortcutSection, mac: boolean) =>
	h.section
		.key(section.title)
		.appearance("list")
		.title(section.title)
		.children(section.rows.map((row) => Row(h, row, mac)))

const ShortcutsNoDeps = ShortcutsDef.make({
	init: () => ({ browser: null, leaving: null, query: TextField.empty }),
	update: {
		ChangedBrowserState: ($, { state }) => {
			const wasOpen = isOpen($.model.browser)
			if (isOpen(state))
				// Opened, or again mid-fade: it starts over on every shortcut, with the field ready to type in.
				return wasOpen
					? $.evolve({ browser: state })
					: $.evolve({
							browser: state,
							leaving: null,
							query: TextField.set($.model.query, ""),
						}).run(TesseraCommand.focus(Query, silent))
			return wasOpen
				? $.evolve({ browser: state, leaving: $.model.browser }).run(
						waitForExit(PALETTE_EXIT_MS, ShortcutsMessage.CompletedWaitForExit()),
					)
				: $.evolve({ browser: state })
		},
		ChangedQuery: ($, edit) => {
			const query = TextField.changed($.model.query, edit)
			return query === $.model.query ? $.model : $.evolve({ query })
		},
		PressedEscape: ($) => $.run(closeOverlay),
		ClickedClose: ($) => $.run(closeOverlay),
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
			HtmlSubscription.onDocument("keydown", ({ key, composing, defaultPrevented }) =>
				key === "Escape" && !composing && !defaultPrevented
					? ShortcutsMessage.PressedEscape()
					: undefined,
			),
		Subscription.make(
			"browserState",
			Stream.unwrap(ShellBridge.useSync((bridge) => bridge.statesWhen(isOpen))).pipe(
				Stream.map((state) => ShortcutsMessage.ChangedBrowserState({ state })),
			),
		),
	],
	view: (h, model) => {
		const browser = shownOf(model)
		const open = isOpen(model.browser)
		const sections = browser === null ? [] : shortcutMatches(model.query.text, browser)
		return h.sheet
			.theme(barkThemes.palette)
			.open(open)
			.chrome("none")
			.placement("top")
			.width("wide")
			.detent("large")
			.title("Keyboard Shortcuts")
			.on("dismiss", () => ShortcutsMessage.PressedOutside())
			.children(
				browser !== null && [
					h.searchField
						.ref(Query)
						.appearance("bare")
						.label("Search shortcuts")
						.placeholder("Search by name or keys, like “command e”…")
						.value(model.query)
						.keys(["Escape"])
						.trailing(
							h.button
								.variant("secondary")
								.circle()
								.icon("close")
								.iconOnly()
								.label("Close")
								.on("press", () => ShortcutsMessage.ClickedClose()),
						)
						.on("change", (edit) => ShortcutsMessage.ChangedQuery(edit))
						.on("key", () => ShortcutsMessage.PressedEscape()),
					sections.length === 0
						? h.emptyState.description(
								"No matching shortcuts. Try another name, or keys like “shift command k”.",
							)
						: h.list
								.label("Keyboard Shortcuts")
								.children(sections.map((section) => Section(h, section, isMac(browser)))),
				],
			)
	},
})

export const Shortcuts = ShortcutsNoDeps.pipe(
	Component.provide(Layer.mergeAll(WaitForExit.layer, SendShellCommand.layer)),
)
