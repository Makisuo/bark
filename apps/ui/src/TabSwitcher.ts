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
import { Html, HtmlSubscription } from "@effect/ui/html"
import { Layer, Schema, Stream } from "effect"
import { Favicon } from "./Icon.ts"
import { finishExit } from "./overlay-exit.ts"
import { send, SendShellCommand } from "./SendShellCommand.ts"
import { ShellBridge } from "./ShellBridge.ts"
import { displayAddress, titleOf } from "./tabs.ts"

const TabSwitcherMessage = UiSchema.TaggedEnum({
	ChangedBrowserState: { state: BrowserState },
	PointedCard: { index: Schema.Int },
	ClickedCard: { index: Schema.Int },
	PressedKey: { key: Schema.String },
	PressedOutside: {},
})

const TabSwitcherModel = Schema.Struct({ browser: Schema.NullOr(BrowserState) })
type TabSwitcherModel = typeof TabSwitcherModel.Type

const TabSwitcherDef = Html.component({
	name: "TabSwitcher",
	model: TabSwitcherModel,
	message: TabSwitcherMessage,
})
type H = Component.Helper<typeof TabSwitcherDef>

const isOpen = (browser: BrowserState | null) => hasOverlay(browser, "TabSwitcher")

const point = (index: number) => send(ShellCommand.cases.PointTabSwitcher.make({ index }))
const end = (go: boolean) => send(ShellCommand.cases.EndTabSwitcher.make({ go }))

/** A card's id, which the switcher names as the card the keys are on (`aria-activedescendant`). */
const cardId = (id: TabId) => `tab-switcher-card-${id}`

/** A card's tab, among the profile on screen's: one closed since the switcher opened has none. */
const tabOf = (browser: BrowserState, id: TabId): Tab | undefined => browser.tabs.find((tab) => tab.id === id)

const Card = (h: H, tab: Tab, index: number, selected: boolean) => {
	const title = titleOf(tab)
	return h.button
		.key(tab.id)
		.class("tab-switcher-card", selected && "selected")
		.attrs({
			id: cardId(tab.id),
			role: "option",
			type: "button",
			tabindex: "-1",
			"aria-selected": String(selected),
			"aria-label": title,
			title: [title, displayAddress(tab.url)].filter(Boolean).join(" — "),
		})
		.on("mouseenter", TabSwitcherMessage.PointedCard({ index }))
		.on("click", TabSwitcherMessage.ClickedCard({ index }))
		.children(
			h.span
				.class("tab-switcher-thumb")
				.children(
					tab.snapshot === null
						? h.span.class("tab-switcher-fallback").children(Favicon(h, tab))
						: h.img.attrs({ src: tab.snapshot, alt: "", draggable: "false" }),
				),
			h.span
				.class("tab-switcher-label")
				.children(Favicon(h, tab), h.span.class("tab-switcher-title").children(title)),
		)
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
			Stream.unwrap(ShellBridge.useSync((bridge) => bridge.states)).pipe(
				Stream.map((state) => TabSwitcherMessage.ChangedBrowserState({ state })),
			),
		),
	],
	view: (h, model) => {
		const { browser } = model
		if (!hasOverlay(browser, "TabSwitcher")) return h.div.class("tab-switcher-layer")
		const { tabs, index } = browser.overlay
		const selected = tabs[index]
		return h.div.class("tab-switcher-layer", "open").children(
			h.div.class("tab-switcher-backdrop").on("pointerdown", TabSwitcherMessage.PressedOutside()),
			h.div
				.class("tab-switcher")
				.attrs({
					role: "listbox",
					"aria-label": "Recent Tabs",
					"aria-orientation": "horizontal",
					"aria-activedescendant": selected === undefined ? undefined : cardId(selected),
				})
				.children(
					tabs.flatMap((id, at) => {
						const tab = tabOf(browser, id)
						return tab === undefined ? [] : [Card(h, tab, at, at === index)]
					}),
				),
		)
	},
}).pipe(Component.provide(Layer.mergeAll(SendShellCommand.layer)))
