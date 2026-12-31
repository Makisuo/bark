/**
 * Domain-typed Tessera extensions for Bark's chrome bars (`app/Bars.ts`): TopBar, UnifiedBar,
 * SidebarAddress, window controls, navigation actions, app menu triggers, and pinned extension actions.
 * Views pass pure domain state; all HTML/Rune hooks stay inside this renderer module.
 */
import { AppMenu, WindowButton } from "@bark/protocol"
import { extension } from "@mapletechlabs/tessera"
import { Schema } from "effect"
import { ariaFlag } from "../aria.ts"
import { NativeClass } from "../native-contract.ts"
import type { Drawn } from "./extensions.ts"

const Empty = Schema.Struct({})
const PointPayload = Schema.Struct({ x: Schema.Finite, y: Schema.Finite })

/** Dia-style top bar over the page stage. */
export const TopChromeBar = extension({
	name: "bark.topChromeBar",
	content: "elements",
	props: Empty,
	platforms: ["web"],
})

/** Windows/Linux unified full-width top bar. */
export const UnifiedChromeBar = extension({
	name: "bark.unifiedChromeBar",
	content: "elements",
	props: Empty,
	platforms: ["web"],
})

/** Semantic grouping container inside a chrome bar (`start`, `center`, `end`, `menus`, `actions`, `extensions`, `addressLeading`, `addressTrailing`). */
export const ChromeBarGroup = extension({
	name: "bark.chromeBarGroup",
	content: "elements",
	props: Schema.Struct({
		kind: Schema.Literals([
			"start",
			"center",
			"end",
			"topBarEnd",
			"menus",
			"actions",
			"extensions",
			"addressLeading",
			"addressTrailing",
		]),
		open: Schema.optional(Schema.Boolean),
	}),
	platforms: ["web"],
})

/** Window controls: macOS full-screen traffic lights or Windows/Linux caption buttons. */
export const WindowCaptionGroup = extension({
	name: "bark.windowCaptions",
	props: Schema.Struct({
		style: Schema.Literals(["FullScreen", "Windows"]),
	}),
	events: {
		press: Schema.Struct({ button: WindowButton }),
	},
	platforms: ["web"],
})

/** Navigation toolbar button (sidebar toggle, back, forward, reload, or narrow overflow menu). */
export const NavigationButton = extension({
	name: "bark.navButton",
	props: Schema.Struct({
		action: Schema.Literals(["sidebar", "back", "forward", "reload", "more"]),
		sidebarVisible: Schema.optional(Schema.Boolean),
		disabled: Schema.optional(Schema.Boolean),
		reloads: Schema.optional(Schema.Int),
		appearance: Schema.optional(Schema.Literals(["icon", "address"])),
	}),
	events: {
		press: PointPayload,
	},
	platforms: ["web"],
})

/** Unified bar app-menu trigger button (either a named menu like File/Edit or the narrow overflow Menu button). */
export const AppMenuTrigger = extension({
	name: "bark.appMenuTrigger",
	props: Schema.Struct({
		menu: Schema.NullOr(AppMenu),
	}),
	events: {
		press: Empty,
	},
	platforms: ["web"],
})

/** Address bar pill box (lit while loading, marked while palette edits it, optional animated shine rim). */
export const AddressBox = extension({
	name: "bark.addressBox",
	content: "elements",
	props: Schema.Struct({
		editing: Schema.Boolean,
		loading: Schema.Boolean,
		showShine: Schema.Boolean,
	}),
	platforms: ["web"],
})

/** Clickable site address readout inside the address bar (placeholder, not-secure badge, host, title, path). */
export const AddressDisplay = extension({
	name: "bark.addressDisplay",
	props: Schema.Struct({
		url: Schema.String,
		host: Schema.String,
		title: Schema.NullOr(Schema.String),
		path: Schema.String,
		notSecure: Schema.Boolean,
	}),
	events: {
		press: Empty,
	},
	platforms: ["web"],
})

/** Copy Link address button with checkmark and 8-ray burst spark when copied. */
export const CopyLinkTrigger = extension({
	name: "bark.copyLinkTrigger",
	props: Schema.Struct({
		copied: Schema.Boolean,
		unified: Schema.optional(Schema.Boolean),
	}),
	events: {
		press: Empty,
	},
	platforms: ["web"],
})

/** Site Controls sliders button anchored for the SiteControls popover. */
export const SiteControlsTrigger = extension({
	name: "bark.siteControlsTrigger",
	props: Schema.Struct({
		open: Schema.Boolean,
	}),
	events: {
		press: Empty,
	},
	platforms: ["web"],
})

/** Pinned browser extension toolbar button with icon and optional badge. */
export const PinnedExtensionTrigger = extension({
	name: "bark.pinnedExtensionTrigger",
	props: Schema.Struct({
		name: Schema.String,
		/** What the extension says its button is, in place of its name. */
		title: Schema.optional(Schema.String),
		icon: Schema.optional(Schema.String),
		badge: Schema.optional(Schema.Struct({ text: Schema.String, color: Schema.String })),
	}),
	events: {
		press: Empty,
		contextMenu: PointPayload,
	},
	platforms: ["web"],
})

const decodePoint = Schema.decodeUnknownOption(
	Schema.Struct({ x: Schema.optional(Schema.Finite), y: Schema.optional(Schema.Finite) }),
)
const decodeBarGroup = Schema.decodeUnknownOption(ChromeBarGroup.props)
const decodeCaptions = Schema.decodeUnknownOption(WindowCaptionGroup.props)
const decodeNav = Schema.decodeUnknownOption(NavigationButton.props)
const decodeAppMenu = Schema.decodeUnknownOption(AppMenuTrigger.props)
const decodeAddressBox = Schema.decodeUnknownOption(AddressBox.props)
const decodeAddressDisplay = Schema.decodeUnknownOption(AddressDisplay.props)
const decodeCopyLink = Schema.decodeUnknownOption(CopyLinkTrigger.props)
const decodeSiteControls = Schema.decodeUnknownOption(SiteControlsTrigger.props)
const decodePinnedExt = Schema.decodeUnknownOption(PinnedExtensionTrigger.props)

const pointOf = (payload: unknown) => {
	const p = decodePoint(payload)
	return p._tag === "Some" ? { x: p.value.x ?? 0, y: p.value.y ?? 0 } : { x: 0, y: 0 }
}

const initialKind = (args: unknown) =>
	typeof args === "object" &&
	args !== null &&
	"kind" in args &&
	typeof (args as { kind?: unknown }).kind === "string"
		? (args as { kind: string }).kind
		: ""

export const chromeBarExtensions: ReadonlyArray<readonly [string, Drawn]> = [
	[
		TopChromeBar.name,
		{
			create: (kit) => ({
				node: kit.el("header", { class: NativeClass.topBar }),
				set: () => {},
			}),
		},
	],
	[
		UnifiedChromeBar.name,
		{
			create: (kit) => ({
				node: kit.el("header", { class: NativeClass.unifiedBar }),
				set: () => {},
			}),
		},
	],
	[
		ChromeBarGroup.name,
		{
			create: (kit, _fire, initialArgs) => {
				const kind = initialKind(initialArgs)
				const node = kit.el(kind === "menus" ? "nav" : "div", {
					"aria-label": kind === "menus" ? "Menu" : undefined,
				})
				return {
					node,
					set: (args) => {
						const decoded = decodeBarGroup(args)
						if (decoded._tag === "None") return
						const v = decoded.value
						if (v.kind === "topBarEnd") kit.attr(node, "class", "top-bar-end")
						else if (v.kind === "extensions") kit.attr(node, "class", "extensions")
						else if (v.kind === "actions")
							kit.attr(
								node,
								"class",
								v.open === true ? "address-actions open" : "address-actions",
							)
						else if (v.kind === "menus") kit.attr(node, "class", "app-menus")
						else if (v.kind === "start") kit.attr(node, "class", "unified-start")
						else if (v.kind === "center") kit.attr(node, "class", "unified-center")
						else if (v.kind === "end") kit.attr(node, "class", "unified-end")
						else if (v.kind === "addressLeading") kit.attr(node, "class", "unified-leading")
						else if (v.kind === "addressTrailing") kit.attr(node, "class", "unified-trailing")
						else kit.attr(node, "class", undefined)
					},
				}
			},
		},
	],
	[
		WindowCaptionGroup.name,
		{
			create: (kit, fire) => {
				const node = kit.el("div")
				let renderedStyle: "FullScreen" | "Windows" | undefined
				const buttons: Array<typeof node> = []
				return {
					node,
					set: (args) => {
						const decoded = decodeCaptions(args)
						if (decoded._tag === "None") return
						const { style } = decoded.value
						if (style === renderedStyle) return
						renderedStyle = style
						for (const old of buttons) kit.remove(old)
						buttons.length = 0
						if (style === "FullScreen") {
							kit.attr(node, "class", `traffic-lights ${NativeClass.windowButtons}`)
							const close = kit.el("button", {
								type: "button",
								class: `${NativeClass.windowButton} ${NativeClass.close}`,
								"aria-label": "Close",
							})
							kit.on(close, { click: (_p, on) => fire("press", { button: "Close" }, on) })
							const min = kit.el("button", {
								type: "button",
								class: `${NativeClass.windowButton} ${NativeClass.minimize}`,
								"aria-label": "Minimize",
								disabled: "",
							})
							const zoom = kit.el("button", {
								type: "button",
								class: `${NativeClass.windowButton} zoom`,
								"aria-label": "Exit Full Screen",
							})
							kit.on(zoom, { click: (_p, on) => fire("press", { button: "Zoom" }, on) })
							for (const b of [close, min, zoom]) {
								buttons.push(b)
								kit.append(node, b)
							}
						} else {
							kit.attr(node, "class", undefined)
							const specs: ReadonlyArray<{
								cls: string
								label: string
								button: WindowButton
							}> = [
								{
									cls: `caption-button ${NativeClass.minimize}`,
									label: "Minimize",
									button: "Minimize",
								},
								{ cls: "caption-button maximize", label: "Maximize", button: "Zoom" },
								{
									cls: `caption-button ${NativeClass.close}`,
									label: "Close",
									button: "Close",
								},
							]
							for (const spec of specs) {
								const b = kit.el("button", {
									type: "button",
									class: spec.cls,
									title: spec.label,
									"aria-label": spec.label,
								})
								kit.on(b, { click: (_p, on) => fire("press", { button: spec.button }, on) })
								buttons.push(b)
								kit.append(node, b)
							}
						}
					},
				}
			},
		},
	],
	[
		NavigationButton.name,
		{
			create: (kit, fire) => {
				const node = kit.el("button", { type: "button", class: "icon-button" })
				let iconNode: typeof node | undefined
				let lastIconKey = ""
				kit.on(node, { click: (p, on) => fire("press", pointOf(p), on) })
				return {
					node,
					focus: node,
					set: (args) => {
						const decoded = decodeNav(args)
						if (decoded._tag === "None") return
						const v = decoded.value
						const look = v.appearance === "address" ? "address-button" : "icon-button"
						let classes = look
						let label = ""
						let title: string | undefined
						let ariaExpanded: string | undefined
						let ariaHaspopup: string | undefined
						let glyph = "sidebar"
						let iconKey = ""
						if (v.action === "sidebar") {
							const visible = v.sidebarVisible !== false
							label = visible ? "Hide Sidebar" : "Show Sidebar"
							title = label
							ariaExpanded = ariaFlag(visible)
							glyph = "sidebar"
							iconKey = glyph
						} else if (v.action === "back") {
							label = "Back"
							title = "Back"
							glyph = "back"
							iconKey = glyph
						} else if (v.action === "forward") {
							label = "Forward"
							title = "Forward"
							glyph = "forward"
							iconKey = glyph
						} else if (v.action === "reload") {
							const reloads = v.reloads ?? 0
							classes = reloads > 0 ? `${look} reload-button turned` : `${look} reload-button`
							label = "Reload"
							glyph = "reload"
							iconKey = `reload-${reloads}`
						} else {
							classes = "icon-button navigation-more"
							label = "More Navigation"
							title = "More"
							ariaHaspopup = "menu"
							glyph = "more"
							iconKey = glyph
						}
						kit.attr(node, "class", classes)
						kit.attr(node, "aria-label", label)
						kit.attr(node, "title", title)
						kit.attr(node, "aria-expanded", ariaExpanded)
						kit.attr(node, "aria-haspopup", ariaHaspopup)
						kit.attr(node, "disabled", v.disabled === true ? "" : undefined)
						if (iconKey !== lastIconKey) {
							lastIconKey = iconKey
							if (iconNode !== undefined) kit.remove(iconNode)
							iconNode = kit.el("span", { class: `icon icon-${glyph}`, "aria-hidden": "true" })
							kit.append(node, iconNode)
						}
					},
				}
			},
		},
	],
	[
		AppMenuTrigger.name,
		{
			create: (kit, fire) => {
				const node = kit.el("button", { type: "button", "aria-haspopup": "menu" })
				let content: typeof node | undefined
				let lastKey = ""
				kit.on(node, { click: (_p, on) => fire("press", {}, on) })
				return {
					node,
					focus: node,
					set: (args) => {
						const decoded = decodeAppMenu(args)
						if (decoded._tag === "None") return
						const { menu } = decoded.value
						const key = menu === null ? "__all__" : menu
						if (key === lastKey) return
						lastKey = key
						if (content !== undefined) kit.remove(content)
						if (menu === null) {
							kit.attr(node, "class", "icon-button all-menus")
							kit.attr(node, "aria-label", "Menu")
							kit.attr(node, "title", "Menu")
							content = kit.el("span", { class: "icon icon-more", "aria-hidden": "true" })
							kit.append(node, content)
						} else {
							kit.attr(node, "class", NativeClass.appMenu)
							kit.attr(node, "aria-label", undefined)
							kit.attr(node, "title", undefined)
							content = kit.text(menu)
							kit.append(node, content)
						}
					},
				}
			},
		},
	],
	[
		AddressBox.name,
		{
			create: (kit) => {
				const node = kit.el("div", { class: NativeClass.address })
				let shine: typeof node | undefined
				return {
					node,
					place: (child, ref) => {
						kit.append(node, child, ref ?? shine)
						return true
					},
					set: (args) => {
						const decoded = decodeAddressBox(args)
						if (decoded._tag === "None") return
						const v = decoded.value
						const parts: string[] = [NativeClass.address]
						if (v.editing) parts.push("editing")
						if (v.loading) parts.push("loading")
						kit.attr(node, "class", parts.join(" "))
						if (v.showShine && shine === undefined) {
							shine = kit.el("span", { class: "address-shine", "aria-hidden": "true" })
							const rim = kit.el("span", { class: "address-rim" })
							kit.append(rim, kit.el("i"))
							kit.append(rim, kit.el("i"))
							kit.append(shine, rim)
							kit.append(shine, kit.el("b"))
							kit.append(shine, kit.el("b"))
							kit.append(node, shine)
						} else if (!v.showShine && shine !== undefined) {
							kit.remove(shine)
							shine = undefined
						}
					},
				}
			},
		},
	],
	[
		AddressDisplay.name,
		{
			create: (kit, fire) => {
				const node = kit.el("button", {
					type: "button",
					class: "address-site",
					"aria-label": "Search or enter URL",
				})
				let placeholderEl: typeof node | undefined
				let notSecureEl: typeof node | undefined
				let hostEl: typeof node | undefined
				let hostText: typeof node | undefined
				let titleEl: typeof node | undefined
				let titleText: typeof node | undefined
				let pathEl: typeof node | undefined
				let pathText: typeof node | undefined
				kit.on(node, { click: (_p, on) => fire("press", {}, on) })
				return {
					node,
					focus: node,
					set: (args) => {
						const decoded = decodeAddressDisplay(args)
						if (decoded._tag === "None") return
						const v = decoded.value
						kit.attr(node, "title", v.url)
						if (v.host === "") {
							if (notSecureEl !== undefined) {
								kit.remove(notSecureEl)
								notSecureEl = undefined
							}
							if (hostEl !== undefined) {
								kit.remove(hostEl)
								hostEl = undefined
								hostText = undefined
							}
							if (titleEl !== undefined) {
								kit.remove(titleEl)
								titleEl = undefined
								titleText = undefined
							}
							if (pathEl !== undefined) {
								kit.remove(pathEl)
								pathEl = undefined
								pathText = undefined
							}
							if (placeholderEl === undefined) {
								placeholderEl = kit.el("span", { class: "address-placeholder" })
								kit.append(placeholderEl, kit.text("Search or Enter URL…"))
								kit.append(node, placeholderEl)
							}
							return
						}
						if (placeholderEl !== undefined) {
							kit.remove(placeholderEl)
							placeholderEl = undefined
						}
						if (v.notSecure) {
							if (notSecureEl === undefined) {
								notSecureEl = kit.el("span", {
									class: "address-not-secure",
									title: "Its certificate is not trusted, and you chose to visit it anyway",
								})
								kit.append(
									notSecureEl,
									kit.el("span", { class: "icon icon-unlocked", "aria-hidden": "true" }),
								)
								kit.append(notSecureEl, kit.text("Not Secure"))
								kit.append(node, notSecureEl, hostEl ?? titleEl ?? pathEl)
							}
						} else if (notSecureEl !== undefined) {
							kit.remove(notSecureEl)
							notSecureEl = undefined
						}
						if (hostEl === undefined || hostText === undefined) {
							hostEl = kit.el("span", { class: "address-text" })
							hostText = kit.text(v.host)
							kit.append(hostEl, hostText)
							kit.append(node, hostEl, titleEl ?? pathEl)
						} else {
							kit.setText(hostText, v.host)
						}
						if (v.title !== null) {
							const text = ` / ${v.title}`
							if (titleEl === undefined || titleText === undefined) {
								titleEl = kit.el("span", { class: "address-title" })
								titleText = kit.text(text)
								kit.append(titleEl, titleText)
								kit.append(node, titleEl, pathEl)
							} else {
								kit.setText(titleText, text)
							}
						} else if (titleEl !== undefined) {
							kit.remove(titleEl)
							titleEl = undefined
							titleText = undefined
						}
						if (v.path !== "") {
							if (pathEl === undefined || pathText === undefined) {
								pathEl = kit.el("span", { class: "address-path" })
								pathText = kit.text(v.path)
								kit.append(pathEl, pathText)
								kit.append(node, pathEl)
							} else {
								kit.setText(pathText, v.path)
							}
						} else if (pathEl !== undefined) {
							kit.remove(pathEl)
							pathEl = undefined
							pathText = undefined
						}
					},
				}
			},
		},
	],
	[
		CopyLinkTrigger.name,
		{
			create: (kit, fire) => {
				const node = kit.el("button", {
					type: "button",
					class: NativeClass.addressButton,
					"aria-label": "Copy Link",
					title: "Copy Link",
				})
				const icon = kit.el("span", { class: "icon icon-link", "aria-hidden": "true" })
				kit.append(node, icon)
				let spark: typeof node | undefined
				kit.on(node, { click: (_p, on) => fire("press", {}, on) })
				return {
					node,
					focus: node,
					set: (args) => {
						const decoded = decodeCopyLink(args)
						if (decoded._tag === "None") return
						const v = decoded.value
						const classes: string[] = [NativeClass.addressButton]
						if (v.unified === true) classes.push("unified-copy")
						if (v.copied) classes.push(NativeClass.copied)
						kit.attr(node, "class", classes.join(" "))
						kit.attr(icon, "class", `icon icon-${v.copied ? "check" : "link"}`)
						if (v.copied && spark === undefined) {
							spark = kit.el("span", { class: NativeClass.spark, "aria-hidden": "true" })
							for (let i = 0; i < 8; i++) kit.append(spark, kit.el("span"))
							kit.append(node, spark)
						} else if (!v.copied && spark !== undefined) {
							kit.remove(spark)
							spark = undefined
						}
					},
				}
			},
		},
	],
	[
		SiteControlsTrigger.name,
		{
			create: (kit, fire) => {
				const node = kit.el("button", {
					type: "button",
					class: `${NativeClass.addressButton} site-controls-button`,
					"aria-label": "Site Controls",
					title: "Site Controls",
				})
				kit.append(node, kit.el("span", { class: "icon icon-sliders", "aria-hidden": "true" }))
				kit.on(node, { click: (_p, on) => fire("press", {}, on) })
				return {
					node,
					focus: node,
					set: (args) => {
						const decoded = decodeSiteControls(args)
						if (decoded._tag === "None") return
						const { open } = decoded.value
						kit.attr(
							node,
							"class",
							open
								? `${NativeClass.addressButton} site-controls-button active`
								: `${NativeClass.addressButton} site-controls-button`,
						)
						kit.attr(node, "aria-expanded", ariaFlag(open))
					},
				}
			},
		},
	],
	[
		PinnedExtensionTrigger.name,
		{
			create: (kit, fire) => {
				const node = kit.el("button", { type: "button", class: "extension-action" })
				let iconEl: typeof node | undefined
				let badgeEl: typeof node | undefined
				let lastKey = ""
				kit.on(
					node,
					{
						click: (_p, on) => fire("press", {}, on),
						contextmenu: (p, on) => fire("contextMenu", pointOf(p), on),
					},
					{ contextmenu: { preventDefault: true } },
				)
				return {
					node,
					focus: node,
					set: (args) => {
						const decoded = decodePinnedExt(args)
						if (decoded._tag === "None") return
						const v = decoded.value
						kit.attr(
							node,
							"aria-label",
							v.badge === undefined ? v.name : `${v.name}, ${v.badge.text}`,
						)
						kit.attr(node, "title", v.title ?? v.name)
						const key = `${v.icon ?? ""}|${v.badge?.text ?? ""}|${v.badge?.color ?? ""}`
						if (key === lastKey) return
						lastKey = key
						if (iconEl !== undefined) kit.remove(iconEl)
						if (badgeEl !== undefined) {
							kit.remove(badgeEl)
							badgeEl = undefined
						}
						iconEl =
							v.icon !== undefined
								? kit.el("img", { src: v.icon, alt: "" })
								: kit.el("span", { class: "icon icon-puzzle", "aria-hidden": "true" })
						kit.append(node, iconEl)
						if (v.badge !== undefined) {
							badgeEl = kit.el("span", {
								class: "extension-badge",
								"data-color": v.badge.color,
							})
							kit.append(badgeEl, kit.text(v.badge.text))
							kit.append(node, badgeEl)
						}
					},
				}
			},
		},
	],
]
