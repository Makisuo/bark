/**
 * The site controls, after Arc's: a popover under the address bar's sliders button with what can be done
 * to the page (share, copy its link, take its picture, inspect it), the extensions, what the site is
 * allowed, and whether the connection is secure. It is drawn in the overlay's view, over the page
 * (`apps/shell/src/browser.ts`), while `BrowserState.overlay` is `SiteControls`; a press outside it or
 * Escape closes it. The shell keeps everything it shows, so each row only says what was clicked.
 *
 * Closed, it shrinks back into its button before it goes: it keeps drawing what it last showed, with
 * `leaving` on its layer, for as long as `styles.css` takes to animate that, and then tells the shell,
 * which only then takes the overlay's view off the page (`FinishedOverlayExit`).
 */
import {
	BrowserState,
	type Extension,
	isSecure,
	nextPermissionSetting,
	type PermissionSetting,
	Rect,
	ShellCommand,
	type Site,
	SITE_PERMISSIONS,
	SitePermission,
	type Tab,
	ZOOM_MAX,
	ZOOM_MIN,
} from "@bark/protocol"
import { Command, Component, Subscription, UiSchema } from "@effect/ui"
import { Html, HtmlSubscription } from "@effect/ui/html"
import { Effect, Layer, Schema, Stream } from "effect"
import { type Glyph, Icon } from "./Icon.ts"
import { send, SendShellCommand } from "./SendShellCommand.ts"
import { ShellBridge } from "./ShellBridge.ts"
import { activeTab } from "./tabs.ts"
import { shownTheme, themeStyle } from "./theme.ts"

const WEB_STORE_URL = "https://chromewebstore.google.com"

/** What a button of the top row just did, shown as a check in its place for a moment. */
const Feedback = Schema.Literals(["CopiedLink", "TookScreenshot"])

const SiteControlsMessage = UiSchema.TaggedEnum({
	ChangedBrowserState: { state: BrowserState },
	PressedOutside: {},
	CompletedWaitForExit: {},
	PressedEscape: {},
	ClickedShare: { x: Schema.Finite, y: Schema.Finite },
	ClickedCopyLink: {},
	ClickedScreenshot: {},
	CompletedWaitAfterFeedback: {},
	ClickedDeveloperTools: {},
	ClickedExtension: { id: Schema.String },
	ClickedPinExtension: { id: Schema.String },
	ClickedAddExtension: {},
	ClickedPermission: { permission: SitePermission },
	ClickedSound: {},
	ClickedZoomOut: {},
	ClickedZoomIn: {},
	ClickedMore: { x: Schema.Finite, y: Schema.Finite },
})
type SiteControlsMessage = typeof SiteControlsMessage.Type

const SiteControlsModel = Schema.Struct({
	browser: Schema.NullOr(BrowserState),
	/** What the site controls showed when they closed, which they keep showing while they animate away. */
	leaving: Schema.NullOr(BrowserState),
	feedback: Schema.NullOr(Feedback),
})
type SiteControlsModel = typeof SiteControlsModel.Type

const SiteControlsDef = Html.component({
	name: "SiteControls",
	model: SiteControlsModel,
	message: SiteControlsMessage,
})

type H = Component.Helper<typeof SiteControlsDef>

/** How long a top-row button shows its check, as the address bar's copy button does. */
class WaitAfterFeedback extends Command.Service<WaitAfterFeedback>()("site/WaitAfterFeedback", {
	args: {},
	success: SiteControlsMessage,
	// Another button's feedback restarts the wait, so the check stays for the whole time after the last.
	mode: "switch",
}) {
	static readonly layer = this.toLayer(
		Effect.succeed(() =>
			Effect.sleep("1500 millis").pipe(Effect.as(SiteControlsMessage.CompletedWaitAfterFeedback())),
		),
	)
}

/**
 * How long the exit takes: `.site-layer.leaving` in `styles.css` is done a frame before this is.
 */
class WaitForExit extends Command.Service<WaitForExit>()("site/WaitForExit", {
	args: {},
	success: SiteControlsMessage,
	// Closed, opened and closed again within one exit, only the last close's wait ends it.
	mode: "switch",
}) {
	static readonly layer = this.toLayer(
		Effect.succeed(() =>
			Effect.sleep("150 millis").pipe(Effect.as(SiteControlsMessage.CompletedWaitForExit())),
		),
	)
}

/**
 * Closes the site controls and clicks the extension's toolbar button: its popup opens under the sliders
 * button, or the extension hears `action.onClicked`. This is the call `<browser-action-list>` makes for
 * its own buttons (`ShellBridge.activateExtension`).
 */
class ActivateExtension extends Command.Service<ActivateExtension>()("site/ActivateExtension", {
	args: { id: Schema.String, partition: Schema.String, anchor: Rect },
	success: Component.Noop,
}) {
	static readonly layer = this.toLayer(
		Effect.gen(function* () {
			const bridge = yield* ShellBridge
			return ({ id, partition, anchor }) =>
				// Closed first: the popup is a window that goes away when it loses the keyboard, which closing
				// the overlay after it would take.
				bridge.send(ShellCommand.cases.CloseOverlay.make({})).pipe(
					Effect.andThen(
						bridge.activateExtension(partition, {
							eventType: "click",
							extensionId: id,
							tabId: -1,
							alignment: "bottom right",
							anchorRect: anchor,
						}),
					),
					Effect.as(Component.noop),
				)
		}),
	)
}

/** The site controls' anchor while they are open, which is all that says they are. */
const anchorOf = (browser: BrowserState | null): Rect | null =>
	browser?.overlay?._tag === "SiteControls" ? browser.overlay.anchor : null

const close = send(ShellCommand.cases.CloseOverlay.make({}))
const finishExit = send(ShellCommand.cases.FinishedOverlayExit.make({}))

/** The extension's toolbar icon, which `electron-chrome-extensions` serves over `crx://`. */
const extensionIcon = (extension: Extension, partition: string) =>
	`crx://extension-icon/${extension.id}/32/2?${new URLSearchParams({ tabId: "-1", partition }).toString()}`

/** A button of the top row. Its label is its tooltip, which `styles.css` draws from `data-tip`. */
const ActionButton = (h: H, glyph: Glyph, label: string, done: boolean) =>
	h.button
		.class("site-action", done && "done")
		.attrs({ "aria-label": label, "data-tip": label })
		.children(Icon(h, glyph))

const Actions = (h: H, model: SiteControlsModel) => {
	const copied = model.feedback === "CopiedLink"
	const captured = model.feedback === "TookScreenshot"
	return h.div.class("site-actions").children(
		ActionButton(h, "share", "Share…", false).on("click", ({ x, y }) =>
			SiteControlsMessage.ClickedShare({ x, y }),
		),
		ActionButton(h, copied ? "check" : "link", copied ? "Copied" : "Copy Link", copied).on(
			"click",
			SiteControlsMessage.ClickedCopyLink(),
		),
		ActionButton(
			h,
			captured ? "check" : "camera",
			captured ? "Copied, and Saved to Downloads" : "Screenshot",
			captured,
		).on("click", SiteControlsMessage.ClickedScreenshot()),
		ActionButton(h, "code", "Developer Tools", false).on(
			"click",
			SiteControlsMessage.ClickedDeveloperTools(),
		),
	)
}

const ExtensionTile = (h: H, extension: Extension, partition: string) =>
	h.div.class("site-extension").children(
		h.button
			.class("site-tile")
			.attrs({ "aria-label": extension.name, title: extension.name })
			.on("click", SiteControlsMessage.ClickedExtension({ id: extension.id }))
			.children(h.img.attrs({ src: extensionIcon(extension, partition), alt: "" })),
		h.button
			.class("site-pin", extension.pinned && "pinned")
			.attrs({
				"aria-label": `Show ${extension.name} in the Address Bar`,
				"aria-pressed": String(extension.pinned),
				title: extension.pinned ? "Unpin from Address Bar" : "Pin to Address Bar",
			})
			.on("click", SiteControlsMessage.ClickedPinExtension({ id: extension.id }))
			.children(Icon(h, "pin")),
	)

const Extensions = (h: H, browser: BrowserState) =>
	h.section.children(
		h.h2.class("site-heading").children("Extensions"),
		h.div.class("site-extensions").children(
			browser.extensions.map((extension) => ExtensionTile(h, extension, browser.partition)),
			h.button
				.class("site-tile")
				.attrs({ "aria-label": "Add Extension", title: "Add Extension" })
				.on("click", SiteControlsMessage.ClickedAddExtension())
				.children(Icon(h, "plus")),
		),
	)

const PERMISSION_GLYPHS = {
	Camera: "video",
	Microphone: "microphone",
	Location: "location",
	Notifications: "bell",
} satisfies Record<SitePermission, Glyph>

const SETTING_LABELS = {
	Ask: "Ask",
	Allow: "Allowed",
	Block: "Blocked",
} satisfies Record<PermissionSetting, string>

const RowContent = (h: H, glyph: Glyph, title: string, state: string) => [
	h.span.class("site-row-icon").children(Icon(h, glyph)),
	h.span
		.class("site-row-text")
		.children(
			h.span.class("site-row-title").children(title),
			h.span.class("site-row-state").children(state),
		),
]

const PermissionRow = (h: H, permission: SitePermission, site: Site) => {
	const setting = site.permissions[permission]
	return h.button
		.class("site-row", setting === "Allow" && "on", setting === "Block" && "blocked")
		.disabled(site.origin === null)
		.on("click", SiteControlsMessage.ClickedPermission({ permission }))
		.children(RowContent(h, PERMISSION_GLYPHS[permission], permission, SETTING_LABELS[setting]))
}

const Settings = (h: H, site: Site) =>
	h.section.children(
		h.h2.class("site-heading").children("Settings"),
		SITE_PERMISSIONS.map((permission) => PermissionRow(h, permission, site)),
		h.button
			.class("site-row", !site.muted && "on")
			.on("click", SiteControlsMessage.ClickedSound())
			.children(RowContent(h, site.muted ? "muted" : "sound", "Sound", site.muted ? "Muted" : "On")),
		h.div.class("site-row", site.zoom !== 100 && "on").children(
			RowContent(h, "zoom", "Zoom", `${site.zoom}%`),
			h.div.class("site-zoom").children(
				h.button
					.class("site-round")
					.attrs({ "aria-label": "Zoom Out", title: "Zoom Out" })
					.disabled(site.zoom <= ZOOM_MIN)
					.on("click", SiteControlsMessage.ClickedZoomOut())
					.children(Icon(h, "minus")),
				h.button
					.class("site-round")
					.attrs({ "aria-label": "Zoom In", title: "Zoom In" })
					.disabled(site.zoom >= ZOOM_MAX)
					.on("click", SiteControlsMessage.ClickedZoomIn())
					.children(Icon(h, "plus")),
			),
		),
	)

const Footer = (h: H, tab: Tab) => {
	const secure = isSecure(tab.url)
	return h.footer.class("site-footer").children(
		h.span
			.class("site-secure", !secure && "insecure")
			.children(Icon(h, secure ? "lock" : "unlocked"), secure ? "Secure" : "Not Secure"),
		h.button
			.class("site-round")
			.attrs({ "aria-label": "More Site Controls", title: "More" })
			.on("click", ({ x, y }) => SiteControlsMessage.ClickedMore({ x, y }))
			.children(Icon(h, "more")),
	)
}

const SiteControlsNoDeps = SiteControlsDef.make({
	init: () => ({ browser: null, leaving: null, feedback: null }),
	update: {
		ChangedBrowserState: ($, { state }) => {
			// Open, or opened again mid-exit, which turns the exit around from wherever it got to.
			if (anchorOf(state) !== null) return $.evolve({ browser: state, leaving: null })
			return anchorOf($.model.browser) === null
				? $.evolve({ browser: state })
				: $.evolve({ browser: state, leaving: $.model.browser }).run(WaitForExit.make({}))
		},
		PressedOutside: ($) => {
			if (anchorOf($.model.browser) !== null) return $.run(close)
			// A press while it animates away is meant for the page: the exit ends now, so the next one lands.
			return $.model.leaving === null
				? $.model
				: $.evolve({ leaving: null, feedback: null }).run(finishExit)
		},
		CompletedWaitForExit: ($) =>
			// Opened again, it would start without the last visit's check.
			$.model.leaving === null ? $.model : $.evolve({ leaving: null, feedback: null }).run(finishExit),
		PressedEscape: ($) => $.run(close),
		ClickedShare: ($, { x, y }) =>
			$.run(send(ShellCommand.cases.ShareSite.make({ x: Math.round(x), y: Math.round(y) }))),
		ClickedCopyLink: ($) =>
			$.evolve({ feedback: "CopiedLink" })
				.run(send(ShellCommand.cases.RunAction.make({ id: "CopyUrl" })))
				.run(WaitAfterFeedback.make({})),
		ClickedScreenshot: ($) =>
			$.evolve({ feedback: "TookScreenshot" })
				.run(send(ShellCommand.cases.CaptureSite.make({})))
				.run(WaitAfterFeedback.make({})),
		CompletedWaitAfterFeedback: ($) => $.evolve({ feedback: null }),
		ClickedDeveloperTools: ($) =>
			$.run(send(ShellCommand.cases.RunAction.make({ id: "OpenDevTools" }))).run(close),
		ClickedExtension: ($, { id }) => {
			const anchor = anchorOf($.model.browser)
			return $.model.browser === null || anchor === null
				? $.model
				: $.run(ActivateExtension.make({ id, partition: $.model.browser.partition, anchor }))
		},
		ClickedPinExtension: ($, { id }) =>
			$.run(send(ShellCommand.cases.ToggleExtensionPinned.make({ id }))),
		ClickedAddExtension: ($) =>
			$.run(send(ShellCommand.cases.OpenTab.make({ input: WEB_STORE_URL }))).run(close),
		ClickedPermission: ($, { permission }) => {
			const site = $.model.browser?.site
			return site === null || site === undefined
				? $.model
				: $.run(
						send(
							ShellCommand.cases.SetSitePermission.make({
								permission,
								setting: nextPermissionSetting(site.permissions[permission]),
							}),
						),
					)
		},
		ClickedSound: ($) => $.run(send(ShellCommand.cases.ToggleSiteMuted.make({}))),
		ClickedZoomOut: ($) => $.run(send(ShellCommand.cases.ZoomSite.make({ direction: "Out" }))),
		ClickedZoomIn: ($) => $.run(send(ShellCommand.cases.ZoomSite.make({ direction: "In" }))),
		ClickedMore: ($, { x, y }) =>
			$.run(send(ShellCommand.cases.ShowSiteMenu.make({ x: Math.round(x), y: Math.round(y) }))),
	},
	subscriptions: ({ model }) => [
		Subscription.make(
			"browserState",
			Stream.unwrap(ShellBridge.useSync((bridge) => bridge.states)).pipe(
				Stream.map((state) => SiteControlsMessage.ChangedBrowserState({ state })),
			),
		),
		anchorOf(model.browser) !== null &&
			HtmlSubscription.onDocument("keydown", ({ key }) =>
				key === "Escape" ? SiteControlsMessage.PressedEscape() : undefined,
			),
	],
	view: (h, model) => {
		const leaving = anchorOf(model.browser) === null
		const browser = leaving ? model.leaving : model.browser
		const anchor = anchorOf(browser)
		const tab = activeTab(browser)
		if (browser === null || anchor === null) return h.div.class("site-layer")
		return h.div
			.class("site-layer", leaving && "leaving")
			.style({
				...themeStyle(shownTheme(browser).backdrop),
				"--anchor-x": `${anchor.x + anchor.width / 2}px`,
				"--anchor-bottom": `${anchor.y + anchor.height}px`,
			})
			.children(
				h.div.class("site-backdrop").on("pointerdown", SiteControlsMessage.PressedOutside()),
				browser.site !== null &&
					tab !== undefined &&
					h.div
						.class("site-popover")
						.attrs({ role: "dialog", "aria-label": "Site Controls" })
						.children(
							h.span.class("site-arrow").attr("aria-hidden", "true"),
							Actions(h, model),
							h.div
								.class("site-scroll")
								.children(Extensions(h, browser), Settings(h, browser.site)),
							Footer(h, tab),
						),
			)
	},
})

export const SiteControls = SiteControlsNoDeps.pipe(
	Component.provide(
		Layer.mergeAll(
			WaitAfterFeedback.layer,
			WaitForExit.layer,
			ActivateExtension.layer,
			SendShellCommand.layer,
		).pipe(Layer.provideMerge(ShellBridge.layer)),
	),
)
