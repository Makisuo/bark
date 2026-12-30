/**
 * The browser's bars and the controls in them (`App.ts`): the window's own buttons, navigation, and the
 * address wherever the user put it, in the Dia-style top bar, the unified top bar off macOS with the app
 * menu's menus, or the sidebar as Arc has it.
 */
import {
	runnableExtensions,
	type AddressBarPlace,
	APP_MENUS,
	BrowserState,
	hasOverlay,
	paletteModeOf,
	type Tab,
} from "@bark/protocol"
import { Match } from "effect"
import { activeTab, displayAddress } from "../tabs.ts"
import {
	AddressBox,
	AddressDisplay,
	AppMenuTrigger,
	ChromeBarGroup,
	CopyLinkTrigger,
	NavigationButton,
	PinnedExtensionTrigger,
	SiteControlsTrigger,
	TopChromeBar,
	UnifiedChromeBar,
	WindowCaptionGroup,
} from "../tessera/chrome-bars.ts"
import { addressPath } from "../top-bar.ts"
import { barkThemes } from "../design/index.ts"
import {
	AllMenusButton,
	appMenuButton,
	AppMessage,
	AppModel,
	type H,
	pinnedExtensionButton,
	SiteControlsButton,
} from "./def.ts"
import { ModStrip } from "./Widget.ts"

/** Off macOS, the window's minimize, maximize and close buttons. */
const CaptionButtons = (h: H) =>
	h
		.extension(WindowCaptionGroup, { style: "Windows" })
		.key("caption-buttons")
		.on("press", ({ button }) => AppMessage.ClickedWindowButton({ button }))

/**
 * Off macOS, the unified top bar's app menus: one button that opens them all, and where the bar has room their
 * names (File, Edit, …). Beside Windows' caption buttons and a centred address it has none.
 */
const AppMenus = (h: H, named: boolean) =>
	h
		.extension(ChromeBarGroup, { kind: "menus" })
		.key("app-menus")
		.children(
			h
				.extension(AppMenuTrigger, { menu: null })
				.key("all-menus")
				.ref(AllMenusButton)
				.on("press", () => AppMessage.ClickedAppMenu({ menu: null })),
			...(named ? APP_MENUS : []).map((menu) =>
				h
					.extension(AppMenuTrigger, { menu })
					.key(menu)
					.ref(appMenuButton(menu))
					.on("press", () => AppMessage.ClickedAppMenu({ menu })),
			),
		)

/** The unified top chrome bar (Windows and Linux). */
export const UnifiedBar = (h: H, model: AppModel) => {
	const browser = model.browser
	const tab = activeTab(browser)
	const controlling = hasOverlay(browser, "SiteControls")
	return h
		.extension(UnifiedChromeBar, {})
		.theme(barkThemes.topBar)
		.key("unified-bar")
		.children(
			h
				.extension(ChromeBarGroup, { kind: "start" })
				.key("start")
				.children(AppMenus(h, browser?.windowButtons !== "Caption"), ...NavButtons(h, browser)),
			h
				.extension(ChromeBarGroup, { kind: "center" })
				.key("center")
				.children(
					Address(h, browser, true).children(
						h
							.extension(ChromeBarGroup, { kind: "addressLeading" })
							.key("leading")
							.children(tab !== undefined && SiteControlsOpener(h, controlling)),
						AddressSite(h, tab, "Unified"),
						h
							.extension(ChromeBarGroup, { kind: "addressTrailing" })
							.key("trailing")
							.children(
								tab !== undefined && CopyLinkButton(h, model.copiedLink, true),
								ReloadButton(h, model, "address"),
							),
					),
				),
			h
				.extension(ChromeBarGroup, { kind: "end" })
				.key("end")
				.children(
					browser !== null && PinnedExtensions(h, browser),
					Match.value(browser?.windowButtons ?? "Windows").pipe(
						Match.whenOr("System", "FullScreen", "Windows", () => CaptionButtons(h)),
						Match.whenOr("Hidden", "Caption", () => null),
						Match.exhaustive,
					),
				),
		)
}

/** The Dia-style top bar over the page stage. */
export const TopBar = (h: H, model: AppModel) => {
	const browser = model.browser
	const tab = activeTab(browser)
	return h
		.extension(TopChromeBar, {})
		.theme(barkThemes.topBar)
		.key("top-bar")
		.children(
			browser?.windowButtons === "Windows" && !browser.sidebarVisible && CaptionButtons(h),
			...NavButtons(h, browser),
			ReloadButton(h, model, "icon"),
			Address(h, browser, false).children(AddressSite(h, tab, "TopBar"), AddressActions(h, model)),
			h
				.extension(ChromeBarGroup, { kind: "topBarEnd" })
				.key("top-bar-end")
				.children(browser !== null && PinnedExtensions(h, browser)),
		)
}

/** The sidebar toggle, Back and Forward navigation buttons. */
export const NavButtons = (h: H, browser: BrowserState | null) => {
	const tab = activeTab(browser)
	return [
		h
			.extension(NavigationButton, {
				action: "sidebar",
				sidebarVisible: browser?.sidebarVisible !== false,
			})
			.key("nav-sidebar")
			.on("press", () => AppMessage.ClickedToggleSidebar()),
		h
			.extension(NavigationButton, { action: "back", disabled: tab?.canGoBack !== true })
			.key("nav-back")
			.on("press", () => AppMessage.ClickedBack()),
		h
			.extension(NavigationButton, { action: "forward", disabled: tab?.canGoForward !== true })
			.key("nav-forward")
			.on("press", () => AppMessage.ClickedForward()),
	]
}

/** Narrow sidebar navigation: Back, Forward, and the overflow menu trigger. */
export const NarrowNavButtons = (h: H, browser: BrowserState | null) => {
	const tab = activeTab(browser)
	return [
		h
			.extension(NavigationButton, { action: "back", disabled: tab?.canGoBack !== true })
			.key("nav-back")
			.on("press", () => AppMessage.ClickedBack()),
		h
			.extension(NavigationButton, { action: "forward", disabled: tab?.canGoForward !== true })
			.key("nav-forward")
			.on("press", () => AppMessage.ClickedForward()),
		h
			.extension(NavigationButton, { action: "more" })
			.key("nav-more")
			.on("press", ({ x, y }) => AppMessage.ClickedNavigationMore({ x, y })),
	]
}

/** Reload button keyed by click count so its arrow spins on each press. */
export const ReloadButton = (h: H, model: AppModel, appearance: "icon" | "address") =>
	h
		.extension(NavigationButton, {
			action: "reload",
			reloads: model.reloads,
			disabled: activeTab(model.browser) === undefined,
			appearance,
		})
		.key("nav-reload")
		.on("press", () => AppMessage.ClickedReload())

const PinnedExtensions = (h: H, browser: BrowserState) => [
	ModStrip(h, browser, "toolbar", (id, command) =>
		AppMessage.ClickedModCommand({ profile: browser.activeProfileId, id, command }),
	),
	h
		.extension(ChromeBarGroup, { kind: "extensions" })
		.key("pinned-extensions")
		.children(
			runnableExtensions(browser)
				.filter((e) => e.pinned)
				.map((e) =>
					h
						.extension(PinnedExtensionTrigger, {
							name: e.name,
							title: e.face?.title,
							icon: e.face?.icon ?? e.icon,
							badge: e.badge,
						})
						.key(e.id)
						.ref(pinnedExtensionButton(e.id))
						.on("press", () => AppMessage.ClickedPinnedExtension({ id: e.id, menu: false }))
						.on("contextMenu", () => AppMessage.ClickedPinnedExtension({ id: e.id, menu: true })),
				),
		),
]

const Address = (h: H, browser: BrowserState | null, showShine: boolean) =>
	h
		.extension(AddressBox, {
			editing: browser !== null && paletteModeOf(browser) === "CurrentTab",
			loading: activeTab(browser)?.loading === true,
			showShine,
		})
		.key("address")

const AddressSite = (h: H, tab: Tab | undefined, place: AddressBarPlace) => {
	const host = displayAddress(tab?.url ?? "")
	const { withTitle, withPath } = Match.value(place).pipe(
		Match.when("TopBar", () => ({ withTitle: true, withPath: true })),
		Match.when("Unified", () => ({ withTitle: false, withPath: true })),
		Match.when("Sidebar", () => ({ withTitle: false, withPath: false })),
		Match.exhaustive,
	)
	const title = !withTitle || tab === undefined || tab.title === "" || tab.title === host ? null : tab.title
	const path = withPath ? addressPath(tab?.url ?? "") : ""
	return h
		.extension(AddressDisplay, {
			url: tab?.url ?? "",
			host,
			title,
			path,
			notSecure: tab?.certificateError === true,
		})
		.key("address-site")
		.on("press", () => AppMessage.ClickedAddress())
}

const CopyLinkButton = (h: H, copied: boolean, unified = false) =>
	h
		.extension(CopyLinkTrigger, { copied, unified })
		.key("copy-link")
		.on("press", () => AppMessage.ClickedCopyLink())

const SiteControlsOpener = (h: H, controlling: boolean) =>
	h
		.extension(SiteControlsTrigger, { open: controlling })
		.key("site-controls")
		.ref(SiteControlsButton)
		.on("press", () => AppMessage.ClickedSiteControls())

const AddressActions = (h: H, model: AppModel) => {
	const controlling = hasOverlay(model.browser, "SiteControls")
	return (
		activeTab(model.browser) !== undefined &&
		h
			.extension(ChromeBarGroup, { kind: "actions", open: controlling })
			.key("address-actions")
			.children(CopyLinkButton(h, model.copiedLink), SiteControlsOpener(h, controlling))
	)
}

/** The address pill in the sidebar (Arc style). */
export const SidebarAddress = (h: H, model: AppModel) => {
	const browser = model.browser
	return Address(h, browser, true)
		.key("sidebar-address")
		.children(
			AddressSite(h, activeTab(browser), "Sidebar"),
			browser !== null && PinnedExtensions(h, browser),
			AddressActions(h, model),
		)
}
