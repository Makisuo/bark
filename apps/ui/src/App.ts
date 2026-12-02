/**
 * The browser's own UI: the sidebar with the address field, the extensions' buttons and the tabs. The
 * active tab is not drawn here: the shell lays its view over the space right of the sidebar.
 */
import { BrowserState, ShellCommand, type Tab, TabId, UiRequest } from "@bark/protocol"
import { Command, Component, Mount, Subscription, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Layer, Match, Schema, Stream } from "effect"
import { ShellBridge } from "./ShellBridge.ts"

const AppMessage = UiSchema.TaggedEnum({
	ChangedBrowserState: { state: BrowserState },
	ReceivedUiRequest: { request: UiRequest },
	FocusedAddress: {},
	BlurredAddress: {},
	UpdatedAddress: { value: Schema.String },
	SubmittedAddress: {},
	PressedEscapeInAddress: {},
	ClickedTab: { id: TabId },
	ClickedCloseTab: { id: TabId },
	ClickedNewTab: {},
	ClickedBack: {},
	ClickedForward: {},
	ClickedReload: {},
})

class SendShellCommand extends Command.Service<SendShellCommand>()("shell/SendShellCommand", {
	args: { command: ShellCommand },
	success: Component.Noop,
}) {
	static readonly layer = this.toLayer(
		Effect.gen(function* () {
			const bridge = yield* ShellBridge
			return ({ command }) => bridge.send(command).pipe(Effect.as(Component.noop))
		}),
	)
}

/** Focuses the address field whenever the shell asks for it (Cmd+L, Cmd+T), and reports the request. */
const FollowUiRequests = Mount.makeStream("FollowUiRequests", { args: {} }, (node: HTMLInputElement) =>
	Stream.unwrap(ShellBridge.useSync((bridge) => bridge.requests)).pipe(
		Stream.tap(() =>
			Effect.sync(() => {
				node.focus()
				node.select()
			}),
		),
	),
)

const BrowserActionList = Html.customElement({ tag: "browser-action-list", properties: {} })

const AppDef = Html.component({
	name: "App",
	model: Schema.Struct({
		browser: Schema.NullOr(BrowserState),
		address: Schema.String,
		editingAddress: Schema.Boolean,
		/** Whether the address field opens a new tab (Cmd+T) rather than navigating the active one. */
		openingTab: Schema.Boolean,
	}),
	message: AppMessage,
})

const activeTab = (browser: BrowserState | null): Tab | undefined =>
	browser === null ? undefined : browser.tabs.find((tab) => tab.id === browser.activeTabId)

const send = (command: ShellCommand) => SendShellCommand.make({ command })

/** The command for the active tab, if there is one. */
const forActiveTab = (browser: BrowserState | null, command: (id: TabId) => ShellCommand) => {
	const tab = activeTab(browser)
	return tab === undefined ? undefined : send(command(tab.id))
}

const submittedAddress = AppDef.update("SubmittedAddress", ($) => {
	const input = $.model.address
	const tab = activeTab($.model.browser)
	const command =
		$.model.openingTab || tab === undefined
			? ShellCommand.cases.OpenTab.make({ input })
			: ShellCommand.cases.NavigateTab.make({ id: tab.id, input })
	return $.evolve({ editingAddress: false, openingTab: false }).run(send(command))
})

const TabRow = AppDef.fragment((h, tab: Tab, active: boolean) =>
	h.li.class("tab", active && "active", tab.loading && "loading").children(
		h.button
			.class("tab-select")
			.attr("title", tab.url)
			.on("click", AppMessage.ClickedTab({ id: tab.id }))
			.children(
				tab.favicon === null
					? h.span.class("favicon placeholder")
					: h.img.class("favicon").attrs({ src: tab.favicon, alt: "" }),
				h.span.class("tab-title").children(tab.title === "" ? tab.url : tab.title),
			),
		h.button
			.class("tab-close")
			.attr("aria-label", `Close ${tab.title}`)
			.on("click", AppMessage.ClickedCloseTab({ id: tab.id }))
			.children("×"),
	),
)

const AppNoDeps = AppDef.make({
	init: () => ({ browser: null, address: "", editingAddress: false, openingTab: false }),
	update: {
		ChangedBrowserState: ($, { state }) => $.evolve({ browser: state }),
		ReceivedUiRequest: ($, { request }) =>
			Match.value(request).pipe(
				Match.when("FocusAddress", () => $.evolve({ editingAddress: true, openingTab: false })),
				Match.when("OpenNewTabPrompt", () =>
					$.evolve({ editingAddress: true, openingTab: true, address: "" }),
				),
				Match.exhaustive,
			),
		FocusedAddress: ($) =>
			$.model.editingAddress
				? $.model
				: $.evolve({ editingAddress: true, address: activeTab($.model.browser)?.url ?? "" }),
		BlurredAddress: ($) => $.evolve({ editingAddress: false, openingTab: false }),
		UpdatedAddress: ($, { value }) => $.evolve({ address: value }),
		SubmittedAddress: submittedAddress,
		PressedEscapeInAddress: ($) => $.evolve({ editingAddress: false, openingTab: false }),
		ClickedTab: ($, { id }) => $.run(send(ShellCommand.cases.SelectTab.make({ id }))),
		ClickedCloseTab: ($, { id }) => $.run(send(ShellCommand.cases.CloseTab.make({ id }))),
		ClickedNewTab: ($) => $.evolve({ editingAddress: true, openingTab: true, address: "" }),
		ClickedBack: ($) => {
			const command = forActiveTab($.model.browser, (id) => ShellCommand.cases.GoBack.make({ id }))
			return command === undefined ? $.model : $.run(command)
		},
		ClickedForward: ($) => {
			const command = forActiveTab($.model.browser, (id) => ShellCommand.cases.GoForward.make({ id }))
			return command === undefined ? $.model : $.run(command)
		},
		ClickedReload: ($) => {
			const command = forActiveTab($.model.browser, (id) => ShellCommand.cases.Reload.make({ id }))
			return command === undefined ? $.model : $.run(command)
		},
	},
	subscriptions: () => [
		Subscription.make(
			"browserState",
			Stream.unwrap(ShellBridge.useSync((bridge) => bridge.states)).pipe(
				Stream.map((state) => AppMessage.ChangedBrowserState({ state })),
			),
		),
	],
	view: (h, model) => {
		const tab = activeTab(model.browser)
		const tabs = model.browser?.tabs ?? []
		return h.div.class("app").children(
			h.aside.class("sidebar").children(
				h.div.class("titlebar").children(
					h.div.class("nav").children(
						h.button
							.attr("aria-label", "Back")
							.disabled(tab?.canGoBack !== true)
							.on("click", AppMessage.ClickedBack())
							.children("‹"),
						h.button
							.attr("aria-label", "Forward")
							.disabled(tab?.canGoForward !== true)
							.on("click", AppMessage.ClickedForward())
							.children("›"),
						h.button
							.attr("aria-label", "Reload")
							.disabled(tab === undefined)
							.on("click", AppMessage.ClickedReload())
							.children("↻"),
					),
				),
				h.form
					.class("address", model.openingTab && "opening-tab")
					.on("submit", AppMessage.SubmittedAddress())
					.children(
						h.input
							.attrs({
								type: "text",
								"aria-label": "Address",
								placeholder: model.openingTab ? "Search or enter a URL" : "",
								spellcheck: "false",
							})
							.value(model.editingAddress ? model.address : (tab?.url ?? ""))
							.onMount(
								FollowUiRequests().pipe(
									Mount.map((request) => AppMessage.ReceivedUiRequest({ request })),
								),
							)
							.on("focus", AppMessage.FocusedAddress())
							.on("blur", AppMessage.BlurredAddress())
							.on("input", ({ value }) => AppMessage.UpdatedAddress({ value }))
							.on(
								"keydown",
								({ key }) =>
									key === "Escape" ? AppMessage.PressedEscapeInAddress() : undefined,
								{ preventDefault: true },
							),
					),
				model.browser !== null &&
					BrowserActionList(h).class("extensions").attrs({
						partition: model.browser.partition,
						alignment: "bottom right",
					}),
				h.ul
					.class("tabs")
					.children(tabs.map((tab) => TabRow(h, tab, tab.id === model.browser?.activeTabId))),
				h.button.class("new-tab").on("click", AppMessage.ClickedNewTab()).children("+ New Tab"),
				h.footer
					.class("status")
					.children(`${model.browser?.extensions.length ?? 0} extensions · ${tabs.length} tabs`),
			),
			h.main
				.class("content")
				.children(
					tabs.length === 0 && h.p.class("empty").children("No tabs open. Press ⌘T to open one."),
				),
		)
	},
})

export const App = AppNoDeps.pipe(
	Component.provide(Layer.provideMerge(SendShellCommand.layer, ShellBridge.layer)),
)
