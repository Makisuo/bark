/**
 * The tab switcher (⌃⇥), Arc's `ModalItemSwitcher`: the tabs last shown, newest first, as cards in a panel centred
 * on the window, while ⌃ is held. The shell owns the gesture (`recent-tabs.ts`, `browser.ts`): which cards, which is
 * selected, and going there when ⌃ is let go. This draws them, and lets the pointer pick: moving over a card selects
 * it, a click goes there, Escape or a press outside stays where it began. As in Arc it has no animation: it appears,
 * moves its selection and goes from one frame to the next.
 *
 * Adapted from artile's switcher in Bark #59.
 */
import { BrowserState, hasOverlay, ShellCommand, type Tab, type TabId } from "@bark/protocol"
import { Component, Subscription, UiSchema } from "@effect/ui"
import { HtmlSubscription } from "@effect/ui/html"
import { Layer, Schema, Stream } from "effect"
import { barkScreen } from "./tessera/screen.ts"
import { barkThemes } from "./design/index.ts"
import { finishExit } from "./overlay-exit.ts"
import { send, SendShellCommand } from "./SendShellCommand.ts"
import { ShellBridge } from "./ShellBridge.ts"
import { titleOf } from "./tabs.ts"
import { Favicon, TabCardThumb } from "./tessera/extensions.ts"

const TabSwitcherMessage = UiSchema.TaggedEnum({
	ChangedBrowserState: { state: BrowserState },
	PointedCard: { index: Schema.Int },
	ClickedCard: { index: Schema.Int },
	PressedKey: { key: Schema.String },
	PressedOutside: {},
})

const TabSwitcherModel = Schema.Struct({ browser: Schema.NullOr(BrowserState) })
type TabSwitcherModel = typeof TabSwitcherModel.Type

const TabSwitcherDef = barkScreen({
	name: "TabSwitcher",
	model: TabSwitcherModel,
	message: TabSwitcherMessage,
})
type H = Component.Helper<typeof TabSwitcherDef>

const isOpen = (browser: BrowserState | null) => hasOverlay(browser, "TabSwitcher")

const point = (index: number) => send(ShellCommand.cases.PointTabSwitcher.make({ index }))
const end = (go: boolean) => send(ShellCommand.cases.EndTabSwitcher.make({ go }))

/** A card's tab, among the profile on screen's: one closed since the switcher opened has none. */
const tabOf = (browser: BrowserState, id: TabId): Tab | undefined => browser.tabs.find((tab) => tab.id === id)

const Card = (h: H, tab: Tab, index: number, selected: boolean) => {
	const title = titleOf(tab)
	return h.item
		.key(tab.id)
		.appearance("switcher")
		.current(selected)
		.title(title)
		.leading(h.extension(TabCardThumb, { title, favicon: tab.favicon, snapshot: tab.snapshot }))
		.trailing(h.extension(Favicon, { title, favicon: tab.favicon }))
		.on("hover", TabSwitcherMessage.PointedCard({ index }))
		.on("press", TabSwitcherMessage.ClickedCard({ index }))
}

const STEP_KEYS = new Map([
	["ArrowRight", 1],
	["ArrowLeft", -1],
])

export const TabSwitcher = TabSwitcherDef.make({
	init: () => ({ browser: null }),
	update: {
		ChangedBrowserState: ($, { state }) => {
			const next = $.evolve({ browser: state })
			// It has no exit to wait out: closed, its view can go at once.
			return isOpen($.model.browser) && !isOpen(state) ? next.run(finishExit) : next
		},
		PointedCard: ($, { index }) => {
			const { browser } = $.model
			return hasOverlay(browser, "TabSwitcher") && browser.overlay.index !== index
				? $.run(point(index))
				: $.model
		},
		ClickedCard: ($, { index }) => $.run(point(index)).run(end(true)),
		PressedKey: ($, { key }) => {
			const { browser } = $.model
			if (!hasOverlay(browser, "TabSwitcher")) return $.model
			const step = STEP_KEYS.get(key)
			const { tabs, index } = browser.overlay
			if (step !== undefined) return $.run(point((index + step + tabs.length) % tabs.length))
			if (key === "Escape") return $.run(end(false))
			if (key === "Enter") return $.run(end(true))
			return $.model
		},
		PressedOutside: ($) => $.run(end(false)),
	},
	subscriptions: ({ model }) => [
		isOpen(model.browser) &&
			HtmlSubscription.onDocument("keydown", ({ key }) =>
				key === "Escape" || key === "Enter" || STEP_KEYS.has(key)
					? TabSwitcherMessage.PressedKey({ key })
					: undefined,
			),
		Subscription.make(
			"browserState",
			Stream.unwrap(ShellBridge.useSync((bridge) => bridge.statesWhen(isOpen))).pipe(
				Stream.map((state) => TabSwitcherMessage.ChangedBrowserState({ state })),
			),
		),
	],
	view: (h, model) => {
		const { browser } = model
		const open = hasOverlay(browser, "TabSwitcher")
		return h.sheet
			.theme(barkThemes.switcher)
			.open(open)
			.appearance("card")
			.chrome("none")
			.title("Recent Tabs")
			.on("dismiss", () => TabSwitcherMessage.PressedOutside())
			.children(
				open &&
					h.list
						.role("listbox")
						.label("Recent Tabs")
						.children(
							...browser.overlay.tabs.flatMap((id, at) => {
								const tab = tabOf(browser, id)
								return tab === undefined
									? []
									: [Card(h, tab, at, at === browser.overlay.index)]
							}),
						),
			)
	},
}).pipe(Component.provide(Layer.mergeAll(SendShellCommand.layer)))
