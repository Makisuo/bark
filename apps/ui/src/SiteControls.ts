/**
 * The site controls, after Arc's: a popover under the address bar's sliders button with what can be done
 * to the page (share, copy its link, take its picture, inspect it), the extensions, what the site is
 * allowed, and whether the connection is secure. Its Boost section changes the site for the user, as
 * Arc's Boosts do: a switch turns the site's boost off and on, chips pick its font, colours and tint, Zap
 * picks elements on the page to hide, and Code opens the boost's CSS and JavaScript in the popover.
 *
 * It is drawn in the overlay's view, over the page (`apps/shell/src/browser.ts`), while `BrowserState.overlay` is `SiteControls`; a press outside it or
 * Escape closes it. The shell keeps everything it shows, so each row only says what was clicked.
 *
 * Closed, it shrinks back into its button before it goes: it keeps drawing what it last showed, with
 * `leaving` on its layer, for as long as `styles.css` takes to animate that, and then tells the shell,
 * which only then takes the overlay's view off the page (`FinishedOverlayExit`).
 */
import {
	actionAvailable,
	BOOST_COLORS,
	BOOST_FONTS,
	BOOST_TINTS,
	type Boost,
	type BoostChange,
	BoostColors,
	BoostFont,
	BoostId,
	BoostTint,
	BrowserState,
	hasOverlay,
	type Extension,
	privateOnScreen,
	securityOf,
	nextPermissionSetting,
	type PermissionSetting,
	Rect,
	ShellCommand,
	type Site,
	type SiteDarkMode,
	type SiteBlocking,
	SITE_PERMISSIONS,
	SitePermission,
	supports,
	type Tab,
	ZOOM_MAX,
	ZOOM_MIN,
} from "@bark/protocol"
import { Command, Component, Subscription, UiSchema } from "@effect/ui"
import { Html, HtmlSubscription } from "@effect/ui/html"
import { Effect, Layer, Match, Schema, Stream } from "effect"
import { type Glyph, Icon } from "./Icon.ts"
import { CHECK_MS } from "./motion.ts"
import { closeOverlay, finishExit, SITE_EXIT_MS, WaitForExit, waitForExit } from "./overlay-exit.ts"
import { Spark } from "./Spark.ts"
import { runAction, send, SendShellCommand } from "./SendShellCommand.ts"
import { ShellBridge } from "./ShellBridge.ts"
import { activeTab } from "./tabs.ts"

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
	ClickedEngine: {},
	ClickedDarkMode: {},
	ClickedSiteBlocking: {},
	ClickedZoomOut: {},
	ClickedZoomIn: {},
	ClickedMore: { x: Schema.Finite, y: Schema.Finite },
	ClickedCreateBoost: {},
	ClickedBoostSwitch: {},
	ClickedBoostFont: { font: BoostFont },
	ClickedBoostColors: { colors: BoostColors },
	ClickedBoostTint: { tint: BoostTint },
	ClickedZap: {},
	ClickedRestoreZapped: {},
	ClickedEditCode: {},
	UpdatedBoostCss: { value: Schema.String },
	UpdatedBoostJs: { value: Schema.String },
	ClickedSaveCode: {},
	ClickedCloseCode: {},
	ClickedDeleteBoost: {},
})
type SiteControlsMessage = typeof SiteControlsMessage.Type

const SiteControlsModel = Schema.Struct({
	browser: Schema.NullOr(BrowserState),
	/** What the site controls showed when they closed, which they keep showing while they animate away. */
	leaving: Schema.NullOr(BrowserState),
	feedback: Schema.NullOr(Feedback),
	/**
	 * The boost whose CSS and JavaScript are open in the popover, as edited and not saved yet. Kept when
	 * the popover closes, so a press outside does not lose the edit: opened again on that boost's site, it
	 * shows the code where it was.
	 */
	code: Schema.NullOr(
		Schema.Struct({
			id: BoostId,
			css: Schema.String,
			js: Schema.String,
			/** The CSS and JavaScript as they were when the edit began: only what changed from them is saved. */
			fromCss: Schema.String,
			fromJs: Schema.String,
		}),
	),
})
type SiteControlsModel = typeof SiteControlsModel.Type

const SiteControlsDef = Html.component({
	name: "SiteControls",
	model: SiteControlsModel,
	message: SiteControlsMessage,
})

type H = Component.Helper<typeof SiteControlsDef>

/** How long a top-row button shows its check (`CHECK_MS`), as the address bar's copy button does. */
class WaitAfterFeedback extends Command.Service<WaitAfterFeedback>()("site/WaitAfterFeedback", {
	args: {},
	success: SiteControlsMessage,
	// Another button's feedback restarts the wait, so the check stays for the whole time after the last.
	mode: "switch",
}) {
	static readonly layer = this.toLayer(
		Effect.succeed(() =>
			Effect.sleep(CHECK_MS).pipe(Effect.as(SiteControlsMessage.CompletedWaitAfterFeedback())),
		),
	)
}

/** The site controls' anchor while they are open, which is all that says they are. */
const anchorOf = (browser: BrowserState | null): Rect | null =>
	hasOverlay(browser, "SiteControls") ? browser.overlay.anchor : null

/** A button of the top row. Its label is its tooltip, which `styles.css` draws from `data-tip`. */
const ActionButton = (h: H, glyph: Glyph, label: string, done: boolean) =>
	h.button
		.class("site-action", done && "done")
		.attrs({ "aria-label": label, "data-tip": label })
		.children(Icon(h, glyph), done && Spark(h))

const Actions = (h: H, model: SiteControlsModel, browser: BrowserState) => {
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
		supports(browser, "DevTools") &&
			ActionButton(h, "code", "Developer Tools", false).on(
				"click",
				SiteControlsMessage.ClickedDeveloperTools(),
			),
	)
}

const ExtensionTile = (h: H, extension: Extension) =>
	h.div.class("site-extension").children(
		h.button
			.class("site-tile")
			.attrs({ "aria-label": extension.name, title: extension.name })
			.on("click", SiteControlsMessage.ClickedExtension({ id: extension.id }))
			.children(h.img.attrs({ alt: "" })),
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
			browser.extensions.map((extension) => ExtensionTile(h, extension)),
			!privateOnScreen(browser) &&
				h.button
					.class("site-tile")
					.attrs({ "aria-label": "Add Extension", title: "Add Extension" })
					.on("click", SiteControlsMessage.ClickedAddExtension())
					.children(Icon(h, "plus")),
		),
	)

/** Each permission's glyph, here and in the permission prompt. */
export const PERMISSION_GLYPHS = {
	Camera: "video",
	Microphone: "microphone",
	Location: "location",
	Notifications: "bell",
	Apps: "share",
} satisfies Record<SitePermission, Glyph>

const SETTING_LABELS = {
	Ask: "Ask",
	Allow: "Allowed",
	Block: "Blocked",
} satisfies Record<PermissionSetting, string>

/**
 * What the Dark Mode row says of its site: On or Off where the site is set, and Auto, with what it draws
 * now, where it follows the system's appearance (Settings ▸ Appearance ▸ Darken sites in Dark appearance).
 */
const darkModeLabel = (setting: SiteDarkMode, dark: boolean) =>
	Match.value(setting).pipe(
		Match.when("Dark", () => "On"),
		Match.when("Light", () => "Off"),
		Match.when("Auto", () => (dark ? "Auto (on)" : "Auto (off)")),
		Match.exhaustive,
	)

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

/** What the blocking row says: how many requests the page had blocked, where its engine counts them. */
const siteBlockingState = (blocking: SiteBlocking): string =>
	!blocking.on
		? "Paused on this site"
		: !blocking.counted
			? "On"
			: blocking.blocked === 1
				? "1 blocked"
				: `${blocking.blocked} blocked`

/**
 * Bark's own ad and tracker blocking on the site, while it is on in Settings: a switch that pauses it here,
 * and reloads the page so what it blocked loads.
 */
const BlockingRow = (h: H, blocking: SiteBlocking) =>
	h.button
		.class("site-row", blocking.on && "on")
		.attrs({
			role: "switch",
			"aria-checked": String(blocking.on),
			"aria-label": "Block trackers on this site",
			title: blocking.on ? `Allow trackers on ${blocking.host}` : `Block trackers on ${blocking.host}`,
		})
		.on("click", SiteControlsMessage.ClickedSiteBlocking())
		.children(RowContent(h, "shield", "Block trackers", siteBlockingState(blocking)))

/**
 * Which engine the tab's page is in, where both share the window: on for WebKit, whether the site is a
 * streaming service's, the person moved it, or its Widevine failed in Chromium and it moved by itself. A
 * press moves the site and the tab to the other engine, and a site taken back to Chromium stays there. A tab
 * that is not in its site's engine (a link took it there) goes to its site's engine, which is the other.
 */
const EngineRow = (h: H, browser: BrowserState) => {
	const trial = browser.engineTrial
	if (trial?.sameWindow !== true || !actionAvailable("ToggleSiteEngine", browser)) return null
	const webKit = trial.current === "WebKit"
	return h.button
		.class("site-row", webKit && "on")
		.attrs({
			"aria-pressed": String(webKit),
			title: "Open this site in WebKit, which plays protected video",
		})
		.on("click", SiteControlsMessage.ClickedEngine())
		.children(RowContent(h, "switch", "WebKit", webKit ? "On" : "Off"))
}

/**
 * What the engine cannot hold a site to (its permissions, its sound, drawing it dark) has no row to promise it:
 * Dark Mode is for a site's pages in an engine that can draw them dark (`Site.darkMode`), Chromium's. Opening
 * another app is the browser's own question on every engine, so what was answered can always be undone.
 */
const Settings = (h: H, site: Site, browser: BrowserState) =>
	h.section.children(
		h.h2.class("site-heading").children("Settings"),
		site.blocking !== undefined && BlockingRow(h, site.blocking),
		SITE_PERMISSIONS.filter(
			(permission) =>
				permission === "Apps" ||
				(supports(browser, "SitePermissions") &&
					(permission !== "Notifications" || supports(browser, "WebNotifications"))),
		).map((permission) => PermissionRow(h, permission, site)),
		supports(browser, "Sound") &&
			h.button
				.class("site-row", !site.muted && "on")
				.on("click", SiteControlsMessage.ClickedSound())
				.children(
					RowContent(h, site.muted ? "muted" : "sound", "Sound", site.muted ? "Muted" : "On"),
				),
		site.darkMode !== null &&
			h.button
				.class("site-row", site.darkMode && "on")
				.attrs({ "aria-pressed": String(site.darkMode) })
				.on("click", SiteControlsMessage.ClickedDarkMode())
				.children(
					RowContent(
						h,
						site.darkMode ? "moon" : "sun",
						"Dark Mode",
						darkModeLabel(site.darkModeSetting ?? "Auto", site.darkMode),
					),
				),
		EngineRow(h, browser),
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

const FONT_LABELS = {
	Original: "Site's Own",
	Sans: "Sans Serif",
	Serif: "Serif",
	Mono: "Monospace",
	Rounded: "Rounded",
} satisfies Record<BoostFont, string>

const COLORS_LABELS = {
	Original: "Original",
	Dark: "Dark",
	Grayscale: "Grey",
	Sepia: "Sepia",
} satisfies Record<BoostColors, string>

/** A choice among a few, drawn as one chip: what it is called, and the class and text of what it shows. */
interface Chip {
	readonly name: string
	readonly look: ReadonlyArray<string>
	readonly text: string
}

/** A row of chips, one per choice, the boost's own one pressed. */
const Chips = <A extends string>(
	h: H,
	label: string,
	choices: ReadonlyArray<A>,
	chosen: A,
	chip: (choice: A) => Chip,
	message: (choice: A) => SiteControlsMessage,
) =>
	h.div.class("boost-setting").children(
		h.span.class("boost-setting-label").children(label),
		h.div
			.class("boost-chips")
			.attrs({ role: "group", "aria-label": label })
			.children(
				choices.map((choice) => {
					const { name, look, text } = chip(choice)
					return h.button
						.class("boost-chip", choice === chosen && "chosen")
						.attrs({ "aria-label": name, "aria-pressed": String(choice === chosen), title: name })
						.on("click", message(choice))
						.children(h.span.class(...look).children(text))
				}),
			),
	)

/** A boost whose switch is off still shows its settings, dimmed, so it can be turned back on as it was. */
const BoostSettings = (h: H, boost: Boost) =>
	h.div.class("boost-settings", !boost.enabled && "off").children(
		Chips(
			h,
			"Font",
			BOOST_FONTS,
			boost.font,
			(font) => ({
				name: FONT_LABELS[font],
				look: ["boost-font", `font-${font.toLowerCase()}`],
				text: "Aa",
			}),
			(font) => SiteControlsMessage.ClickedBoostFont({ font }),
		),
		Chips(
			h,
			"Colours",
			BOOST_COLORS,
			boost.colors,
			(colors) => ({
				name: COLORS_LABELS[colors],
				look: ["boost-colors", `colors-${colors.toLowerCase()}`],
				text: COLORS_LABELS[colors],
			}),
			(colors) => SiteControlsMessage.ClickedBoostColors({ colors }),
		),
		Chips(
			h,
			"Tint",
			BOOST_TINTS,
			boost.tint,
			(tint) => ({
				name: tint === "None" ? "No Tint" : tint,
				look: ["boost-swatch", `tint-${tint.toLowerCase()}`],
				text: "",
			}),
			(tint) => SiteControlsMessage.ClickedBoostTint({ tint }),
		),
	)

const ZapRow = (h: H, boost: Boost | null) => {
	const zapped = boost?.zaps.length ?? 0
	return h.div.class("site-row", zapped > 0 && "on").children(
		h.button
			.class("boost-row-button")
			.on("click", SiteControlsMessage.ClickedZap())
			.children(
				RowContent(
					h,
					"zap",
					"Zap",
					zapped === 0 ? "Click an element to hide it" : `${zapped} hidden`,
				),
			),
		zapped > 0 &&
			h.button
				.class("site-round")
				.attrs({ "aria-label": "Show Zapped Elements Again", title: "Show Again" })
				.on("click", SiteControlsMessage.ClickedRestoreZapped())
				.children(Icon(h, "reload")),
	)
}

const codeState = (boost: Boost) => {
	const css = boost.css.trim() !== ""
	const js = boost.js.trim() !== ""
	if (css && js) return "CSS and JavaScript"
	if (css) return "CSS"
	if (js) return "JavaScript"
	return "Add CSS or JavaScript"
}

const BoostSection = (h: H, site: Site) => {
	const { boost, boostHost } = site
	if (boostHost === null) return false
	if (boost === null)
		return h.section.children(
			h.h2.class("site-heading").children("Boost"),
			h.button
				.class("site-row")
				.on("click", SiteControlsMessage.ClickedCreateBoost())
				.children(RowContent(h, "sparkle", `Boost ${boostHost}`, "Change how it looks, for you")),
			ZapRow(h, null),
		)
	return h.section.children(
		h.div.class("boost-heading").children(
			h.h2.class("site-heading").children("Boost"),
			h.button
				.class("boost-switch", boost.enabled && "on")
				.attrs({
					role: "switch",
					"aria-checked": String(boost.enabled),
					"aria-label": `Boost ${boost.host}`,
					title: boost.enabled ? "Turn Off" : "Turn On",
				})
				.on("click", SiteControlsMessage.ClickedBoostSwitch()),
		),
		BoostSettings(h, boost),
		ZapRow(h, boost),
		h.button
			.class("site-row", (boost.css.trim() !== "" || boost.js.trim() !== "") && "on")
			.on("click", SiteControlsMessage.ClickedEditCode())
			.children(RowContent(h, "code", "Code", codeState(boost))),
	)
}

/** What is edited of a boost's code in the popover. */
interface Code {
	readonly css: string
	readonly js: string
	readonly fromCss: string
	readonly fromJs: string
}

/** The boost's CSS and JavaScript, in place of the rest of the popover while they are open. */
const CodeEditor = (h: H, boost: Boost, code: Code) => {
	const changed = code.css !== code.fromCss || code.js !== code.fromJs
	return h.div.class("boost-code").children(
		h.div
			.class("boost-code-header")
			.children(
				h.button
					.class("site-round")
					.attrs({ "aria-label": "Back", title: "Back" })
					.on("click", SiteControlsMessage.ClickedCloseCode())
					.children(Icon(h, "chevron-left")),
				h.span.class("boost-code-title").children(boost.host),
			),
		h.label.class("boost-code-label").children(
			"CSS",
			h.textarea
				.class("boost-code-field")
				.attrs({ spellcheck: "false", autocomplete: "off", placeholder: "body { … }" })
				.value(code.css)
				.on("input", ({ value }) => SiteControlsMessage.UpdatedBoostCss({ value })),
		),
		h.label.class("boost-code-label").children(
			"JavaScript",
			h.textarea
				.class("boost-code-field")
				.attrs({ spellcheck: "false", autocomplete: "off", placeholder: "document.title = …" })
				.value(code.js)
				.on("input", ({ value }) => SiteControlsMessage.UpdatedBoostJs({ value })),
		),
		h.p
			.class("boost-code-note")
			.children(
				"The JavaScript runs in the site's own pages as they load, in every frame of the site. Saving a change to it reloads the page.",
			),
		h.div
			.class("boost-code-buttons")
			.children(
				h.button
					.class("boost-text-button", "danger")
					.on("click", SiteControlsMessage.ClickedDeleteBoost())
					.children("Delete Boost"),
				h.button
					.class("boost-text-button", "primary")
					.disabled(!changed)
					.on("click", SiteControlsMessage.ClickedSaveCode())
					.children("Save"),
			),
	)
}

/** The site's boost and the code open for it, when what is open is that boost's. */
const openCode = (model: SiteControlsModel, site: Site | null) => {
	const boost = site?.boost ?? null
	return model.code === null || boost === null || model.code.id !== boost.id
		? null
		: { boost, code: model.code }
}

/**
 * The command that makes `change` to the site's boost, or `null` when the site has none. Only the change
 * is sent, so the shell makes it on the boost as it is then.
 */
const saveBoost = (model: SiteControlsModel, change: BoostChange) => {
	const boost = model.browser?.site?.boost ?? null
	return boost === null ? null : send(ShellCommand.cases.ChangeBoost.make({ id: boost.id, change }))
}

/** The chip's look and words for the page's connection, and what it says under the pointer. */
const securityChip = (tab: Tab) =>
	Match.value(securityOf(tab)).pipe(
		Match.when("Secure", () => ({ secure: true, label: "Secure", title: "Connected over HTTPS" })),
		Match.when("NotSecure", () => ({
			secure: false,
			label: "Not Secure",
			title: "Not connected over HTTPS",
		})),
		Match.when("CertificateError", () => ({
			secure: false,
			label: "Not Secure",
			title: "Its certificate is not trusted, and you chose to visit it anyway",
		})),
		Match.exhaustive,
	)

const Footer = (h: H, tab: Tab) => {
	const { secure, label, title } = securityChip(tab)
	return h.footer.class("site-footer").children(
		h.span
			.class("site-secure", !secure && "insecure")
			.attr("title", title)
			.children(Icon(h, secure ? "lock" : "unlocked"), label),
		h.button
			.class("site-round")
			.attrs({ "aria-label": "More Site Controls", title: "More" })
			.on("click", ({ x, y }) => SiteControlsMessage.ClickedMore({ x, y }))
			.children(Icon(h, "more")),
	)
}

const SiteControlsNoDeps = SiteControlsDef.make({
	init: () => ({ browser: null, leaving: null, feedback: null, code: null }),
	update: {
		ChangedBrowserState: ($, { state }) => {
			// Open, or opened again mid-exit, which turns the exit around from wherever it got to.
			if (anchorOf(state) !== null) {
				const previous = activeTab($.model.browser)
				const current = activeTab(state)
				const sameVisit =
					anchorOf($.model.browser) !== null &&
					previous?.id === current?.id &&
					previous?.url === current?.url
				return $.evolve({
					browser: state,
					leaving: null,
					feedback: sameVisit ? $.model.feedback : null,
				})
			}
			return anchorOf($.model.browser) === null
				? $.evolve({ browser: state })
				: $.evolve({ browser: state, leaving: $.model.browser }).run(
						waitForExit(SITE_EXIT_MS, SiteControlsMessage.CompletedWaitForExit()),
					)
		},
		PressedOutside: ($) => {
			if (anchorOf($.model.browser) !== null) return $.run(closeOverlay)
			// A press while it animates away is meant for the page: the exit ends now, so the next one lands.
			return $.model.leaving === null
				? $.model
				: $.evolve({ leaving: null, feedback: null }).run(finishExit)
		},
		CompletedWaitForExit: ($) =>
			// Opened again, it would start without the last visit's check.
			$.model.leaving === null ? $.model : $.evolve({ leaving: null, feedback: null }).run(finishExit),
		PressedEscape: ($) => $.run(closeOverlay),
		ClickedShare: ($, { x, y }) =>
			$.run(send(ShellCommand.cases.ShareSite.make({ x: Math.round(x), y: Math.round(y) }))),
		ClickedCopyLink: ($) =>
			$.evolve({ feedback: "CopiedLink" }).run(runAction("CopyUrl")).run(WaitAfterFeedback.make({})),
		ClickedScreenshot: ($) =>
			$.evolve({ feedback: "TookScreenshot" })
				.run(send(ShellCommand.cases.CaptureSite.make({})))
				.run(WaitAfterFeedback.make({})),
		CompletedWaitAfterFeedback: ($) => $.evolve({ feedback: null }),
		ClickedDeveloperTools: ($) => $.run(runAction("OpenDevTools")).run(closeOverlay),
		ClickedExtension: ($, { id }) => {
			const anchor = anchorOf($.model.browser)
			return $.model.browser === null || anchor === null
				? $.model
				: $.run(
						send(
							ShellCommand.cases.ActivateExtension.make({
								id,
								profile: $.model.browser.activeProfileId,
								menu: false,
								anchor,
								alignment:
									$.model.browser.addressBar === "Sidebar" ? "bottom right" : "bottom left",
							}),
						),
					)
		},
		ClickedPinExtension: ($, { id }) =>
			$.run(send(ShellCommand.cases.ToggleExtensionPinned.make({ id }))),
		ClickedAddExtension: ($) =>
			$.run(send(ShellCommand.cases.OpenTab.make({ input: WEB_STORE_URL }))).run(closeOverlay),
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
		ClickedEngine: ($) => {
			const trial = $.model.browser?.engineTrial
			return $.run(
				runAction(trial?.current === trial?.siteEngine ? "ToggleSiteEngine" : "OpenInOtherEngine"),
			)
		},
		ClickedDarkMode: ($) => $.run(send(ShellCommand.cases.ToggleSiteDarkMode.make({}))),
		ClickedSiteBlocking: ($) => $.run(send(ShellCommand.cases.ToggleSiteBlocking.make({}))),
		ClickedZoomOut: ($) => $.run(send(ShellCommand.cases.ZoomSite.make({ direction: "Out" }))),
		ClickedZoomIn: ($) => $.run(send(ShellCommand.cases.ZoomSite.make({ direction: "In" }))),
		ClickedMore: ($, { x, y }) =>
			$.run(send(ShellCommand.cases.ShowSiteMenu.make({ x: Math.round(x), y: Math.round(y) }))),
		ClickedCreateBoost: ($) => $.run(send(ShellCommand.cases.CreateBoost.make({}))),
		ClickedBoostSwitch: ($) => {
			const save = saveBoost($.model, { enabled: !($.model.browser?.site?.boost?.enabled ?? false) })
			return save === null ? $.model : $.run(save)
		},
		// Picking a setting on a boost that is off turns it on, as that is what picking it asks to see.
		ClickedBoostFont: ($, { font }) => {
			const save = saveBoost($.model, { font, enabled: true })
			return save === null ? $.model : $.run(save)
		},
		ClickedBoostColors: ($, { colors }) => {
			const save = saveBoost($.model, { colors, enabled: true })
			return save === null ? $.model : $.run(save)
		},
		ClickedBoostTint: ($, { tint }) => {
			const save = saveBoost($.model, { tint, enabled: true })
			return save === null ? $.model : $.run(save)
		},
		ClickedZap: ($) => $.run(send(ShellCommand.cases.ZapElements.make({}))),
		ClickedRestoreZapped: ($) => {
			const save = saveBoost($.model, { zaps: [] })
			return save === null ? $.model : $.run(save)
		},
		ClickedEditCode: ($) => {
			const boost = $.model.browser?.site?.boost ?? null
			if (boost === null) return $.model
			// An edit left open for this boost comes back as it was.
			return $.model.code?.id === boost.id
				? $.model
				: $.evolve({
						code: {
							id: boost.id,
							css: boost.css,
							js: boost.js,
							fromCss: boost.css,
							fromJs: boost.js,
						},
					})
		},
		UpdatedBoostCss: ($, { value }) =>
			$.model.code === null ? $.model : $.evolve({ code: { ...$.model.code, css: value } }),
		UpdatedBoostJs: ($, { value }) =>
			$.model.code === null ? $.model : $.evolve({ code: { ...$.model.code, js: value } }),
		ClickedSaveCode: ($) => {
			const open = openCode($.model, $.model.browser?.site ?? null)
			if (open === null) return $.model
			const { css, js, fromCss, fromJs } = open.code
			// Only what was edited: CSS or JavaScript changed meanwhile elsewhere is kept.
			const cssChange: BoostChange = css === fromCss ? {} : { css }
			const change: BoostChange = js === fromJs ? cssChange : { ...cssChange, js }
			return $.evolve({ code: null }).run(
				send(ShellCommand.cases.ChangeBoost.make({ id: open.boost.id, change })),
			)
		},
		ClickedCloseCode: ($) => $.evolve({ code: null }),
		ClickedDeleteBoost: ($) => {
			const boost = $.model.browser?.site?.boost ?? null
			return boost === null
				? $.model
				: $.evolve({ code: null }).run(send(ShellCommand.cases.DeleteBoost.make({ id: boost.id })))
		},
	},
	subscriptions: ({ model }) => [
		Subscription.make(
			"browserState",
			Stream.unwrap(ShellBridge.useSync((bridge) => bridge.states)).pipe(
				Stream.map((state) => SiteControlsMessage.ChangedBrowserState({ state })),
			),
		),
		// A menu open over the popover (its "…") takes Escape for itself.
		anchorOf(model.browser) !== null &&
			model.browser?.menu === null &&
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
		const open = openCode(model, browser.site)
		return h.div.class("site-layer", leaving && "leaving").children(
			h.div.class("site-backdrop").on("pointerdown", SiteControlsMessage.PressedOutside()),
			browser.site !== null &&
				tab !== undefined &&
				h.div
					.class("site-popover")
					.attrs({
						role: "dialog",
						"aria-label": "Site Controls",
						inert: leaving ? "" : undefined,
					})
					.children(
						h.span.class("site-arrow").attr("aria-hidden", "true"),
						open === null
							? [
									Actions(h, model, browser),
									h.div
										.class("site-scroll")
										.children(
											BoostSection(h, browser.site),
											supports(browser, "Extensions") && Extensions(h, browser),
											Settings(h, browser.site, browser),
										),
									Footer(h, tab),
								]
							: CodeEditor(h, open.boost, open.code),
					),
		)
	},
})

export const SiteControls = SiteControlsNoDeps.pipe(
	Component.provide(
		Layer.mergeAll(
			WaitAfterFeedback.layer,
			WaitForExit.layer,

			SendShellCommand.layer,
		),
	),
)
