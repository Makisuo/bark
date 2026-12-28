/**
 * Domain-typed Tessera extensions for Bark's page viewport (`app/Page.ts`) and mod surfaces
 * (`app/Mods.ts`, `app/Widget.ts`). Views pass pure domain data; all HTML/Rune hooks stay here.
 */
import { extension } from "@mapletechlabs/tessera"
import { Schema } from "effect"
import { DECLARED, NativeClass, nativeAttributes } from "../native-contract.ts"
import type { Drawn } from "./extensions.ts"

const Empty = Schema.Struct({})

const PaneContent = Schema.Union([
	Schema.TaggedStruct("None", {}),
	Schema.TaggedStruct("Waking", { snapshot: Schema.NullOr(Schema.String) }),
	Schema.TaggedStruct("Problem", {
		title: Schema.String,
		detail: Schema.String,
		code: Schema.NullOr(Schema.String),
		action: Schema.String,
	}),
])

const SplitPaneData = Schema.Struct({
	id: Schema.String,
	grow: Schema.optional(Schema.Finite),
	focused: Schema.Boolean,
	content: PaneContent,
})

/** Active tab or split view panes behind the shell's WebViews, with resize dividers and problem/waking states. */
export const SplitPagePanes = extension({
	name: "bark.splitPagePanes",
	props: Schema.Struct({
		orientation: Schema.Literals(["Horizontal", "Vertical"]),
		isSplit: Schema.Boolean,
		panes: Schema.Array(SplitPaneData),
	}),
	events: {
		resetSplit: Empty,
		reloadTab: Schema.Struct({ id: Schema.String }),
	},
	platforms: ["web"],
})

/** Blank start page shown when no tab is open, offering New Tab and Reopen Closed Tab shortcuts. */
export const EmptyStartPage = extension({
	name: "bark.emptyStartPage",
	props: Schema.Struct({
		newTabKeys: Schema.Array(Schema.String),
		reopenKeys: Schema.NullOr(Schema.Array(Schema.String)),
	}),
	events: {
		newTab: Empty,
		reopenClosedTab: Empty,
	},
	platforms: ["web"],
})

/** Extension side panel card docked at the right of the page stage. */
export const SidePanelFrame = extension({
	name: "bark.sidePanelFrame",
	props: Schema.Struct({
		name: Schema.String,
		icon: Schema.String,
	}),
	events: {
		close: Empty,
	},
	platforms: ["web"],
})

/** Sidebar card for a Bark mod (header + optional ModFrame child or text/link rows). */
export const SidebarModCard = extension({
	name: "bark.sidebarModCard",
	content: "elements",
	props: Schema.Struct({
		name: Schema.String,
		glyph: Schema.optional(Schema.String),
		failed: Schema.Boolean,
		failedText: Schema.String,
		refreshable: Schema.Boolean,
		loading: Schema.Boolean,
		refreshTitle: Schema.optional(Schema.String),
		hasWidget: Schema.Boolean,
		rows: Schema.Array(Schema.Struct({ text: Schema.String, url: Schema.NullOr(Schema.String) })),
	}),
	events: {
		refresh: Empty,
		openLink: Schema.Struct({ url: Schema.String }),
	},
	platforms: ["web"],
})

/** Sidebar provider button for password-manager / provider mods (e.g. 1Password). */
export const ModProviderButton = extension({
	name: "bark.modProviderButton",
	props: Schema.Struct({
		title: Schema.String,
		tooltip: Schema.String,
		disabled: Schema.Boolean,
	}),
	events: {
		press: Empty,
	},
	platforms: ["web"],
})

/** Toolbar strip container holding compact Bark mod widgets. */
export const ModToolbarStrip = extension({
	name: "bark.modToolbarStrip",
	content: "elements",
	props: Empty,
	platforms: ["web"],
})

/** Single compact mod widget slot in a toolbar strip, holding its ModFrame child and optional expand trigger. */
export const ModCompactSlot = extension({
	name: "bark.modCompactSlot",
	content: "elements",
	props: Schema.Struct({
		name: Schema.String,
		expandTitle: Schema.optional(Schema.String),
		expandGlyph: Schema.optional(Schema.Literals(["expand", "chevron-down"])),
	}),
	events: {
		expand: Empty,
	},
	platforms: ["web"],
})

const decodeSplitPanes = Schema.decodeUnknownOption(SplitPagePanes.props)
const decodeEmptyStart = Schema.decodeUnknownOption(EmptyStartPage.props)
const decodeSidePanel = Schema.decodeUnknownOption(SidePanelFrame.props)
const decodeSidebarMod = Schema.decodeUnknownOption(SidebarModCard.props)
const decodeModProvider = Schema.decodeUnknownOption(ModProviderButton.props)
const decodeModCompact = Schema.decodeUnknownOption(ModCompactSlot.props)

export const chromePageExtensions: ReadonlyArray<readonly [string, Drawn]> = [
	[
		SplitPagePanes.name,
		{
			create: (kit, fire) => {
				const node = kit.el("div", { class: NativeClass.splitPanes })
				interface PaneSlot {
					id: string
					readonly el: typeof node
					divider: typeof node | undefined
					contentEl: typeof node | undefined
					lastContentJson: string
				}
				let slots: Array<PaneSlot> = []
				const buildContent = (
					slot: PaneSlot,
					content: Schema.Schema.Type<typeof PaneContent>,
					isSplit: boolean,
				): typeof node | undefined => {
					if (content._tag === "Problem") {
						const prob = kit.el("div", { class: "page-problem", role: "alert" })
						const message = kit.el("div", { class: "page-problem-message" })
						kit.append(prob, message)
						const art = kit.el("div", {
							class: isSplit ? "page-problem-art compact" : "page-problem-art",
							"aria-hidden": "true",
						})
						for (const layer of ["sky", "hills", "cable"]) {
							kit.append(art, kit.el("span", { class: `icon icon-unplugged-${layer}` }))
						}
						kit.append(art, kit.el("span", { class: "mark" }))
						kit.append(message, art)
						const h2 = kit.el("h2", { class: "page-problem-title" })
						kit.append(h2, kit.text(content.title))
						const detail = kit.el("p", { class: "page-problem-detail" })
						kit.append(detail, kit.text(content.detail))
						kit.append(message, h2)
						kit.append(message, detail)
						const btn = kit.el("button", {
							type: "button",
							class: "page-problem-button reload-button",
						})
						kit.append(btn, kit.el("span", { class: "icon icon-reload", "aria-hidden": "true" }))
						kit.append(btn, kit.text(content.action))
						kit.on(btn, { click: (_p, on) => fire("reloadTab", { id: slot.id }, on) })
						kit.append(message, btn)
						if (content.code !== null) {
							const code = kit.el("p", { class: "page-problem-code" })
							kit.append(code, kit.text(content.code))
							kit.append(message, code)
						}
						return prob
					}
					if (content._tag === "Waking") {
						const waking = kit.el("div", { class: "page-waking", "aria-hidden": "true" })
						if (content.snapshot !== null) {
							kit.append(
								waking,
								kit.el("img", {
									class: NativeClass.pageWakingSnapshot,
									src: content.snapshot,
									alt: "",
									draggable: "false",
								}),
							)
						}
						kit.append(waking, kit.el("div", { class: "page-waking-line" }))
						return waking
					}
					return undefined
				}
				return {
					node,
					set: (args) => {
						const decoded = decodeSplitPanes(args)
						if (decoded._tag === "None") return
						const v = decoded.value
						kit.attr(
							node,
							"class",
							v.orientation === "Vertical"
								? `${NativeClass.splitPanes} vertical`
								: NativeClass.splitPanes,
						)
						const sameLayout =
							slots.length === v.panes.length &&
							slots.every((s, i) => (s.divider !== undefined) === (v.isSplit && i > 0))
						if (!sameLayout) {
							for (const slot of slots) {
								if (slot.divider !== undefined) kit.remove(slot.divider)
								kit.remove(slot.el)
							}
							slots = v.panes.map((pane, index) => {
								let divider: typeof node | undefined
								if (v.isSplit && index > 0) {
									divider = kit.el("div", {
										class: NativeClass.splitDivider,
										"aria-hidden": "true",
										...nativeAttributes({
											divider: true,
											splitAxis: v.orientation === "Vertical" ? "y" : undefined,
										}),
									})
									kit.on(divider, {
										dblclick: (_p, on) => fire("resetSplit", {}, on),
									})
									kit.append(node, divider)
								}
								const el = kit.el("div", { class: NativeClass.splitPane })
								kit.append(node, el)
								return { id: pane.id, el, divider, contentEl: undefined, lastContentJson: "" }
							})
						}
						const axis = v.orientation === "Vertical" ? "y" : undefined
						v.panes.forEach((pane, index) => {
							const slot = slots[index]
							if (slot === undefined) return
							slot.id = pane.id
							if (slot.divider !== undefined) {
								kit.attr(slot.divider, `${DECLARED}splitAxis`, axis)
							}
							const paneClass =
								v.isSplit && pane.focused
									? `${NativeClass.splitPane} ${NativeClass.focused}`
									: NativeClass.splitPane
							kit.attr(slot.el, "class", paneClass)
							const hasGrow = v.isSplit && pane.grow !== undefined
							kit.attr(slot.el, `${DECLARED}grow`, hasGrow ? String(pane.grow) : undefined)
							kit.attr(slot.el, `${DECLARED}shadow`, hasGrow ? "page" : undefined)
							const contentJson = JSON.stringify(pane.content)
							if (contentJson !== slot.lastContentJson) {
								slot.lastContentJson = contentJson
								if (slot.contentEl !== undefined) {
									kit.remove(slot.contentEl)
									slot.contentEl = undefined
								}
								const next = buildContent(slot, pane.content, v.isSplit)
								if (next !== undefined) {
									slot.contentEl = next
									kit.append(slot.el, next)
								}
							}
						})
					},
				}
			},
		},
	],
	[
		EmptyStartPage.name,
		{
			create: (kit, fire) => {
				const node = kit.el("div", { class: "empty-page" })
				const start = kit.el("div", { class: NativeClass.emptyStart })
				kit.append(start, kit.el("span", { class: "mark", "aria-hidden": "true" }))
				const title = kit.el("p", { class: "empty-title" })
				kit.append(title, kit.text("No tabs open"))
				kit.append(start, title)
				const searchBtn = kit.el("button", { type: "button", class: "empty-search" })
				kit.append(searchBtn, kit.el("span", { class: "icon icon-search", "aria-hidden": "true" }))
				const searchLabel = kit.el("span", { class: "empty-search-label" })
				kit.append(searchLabel, kit.text("Search or enter URL"))
				kit.append(searchBtn, searchLabel)
				const searchKeys = kit.el("span", { class: "empty-search-keys", "aria-hidden": "true" })
				kit.append(searchBtn, searchKeys)
				kit.on(searchBtn, { click: (_p, on) => fire("newTab", {}, on) })
				kit.append(start, searchBtn)
				kit.append(node, start)
				let searchKeyNodes: Array<typeof node> = []
				let reopenBtn: typeof node | undefined
				let lastJson = ""
				return {
					node,
					set: (args) => {
						const decoded = decodeEmptyStart(args)
						if (decoded._tag === "None") return
						const v = decoded.value
						const json = JSON.stringify(v)
						if (json === lastJson) return
						lastJson = json
						for (const old of searchKeyNodes) kit.remove(old)
						searchKeyNodes = v.newTabKeys.map((key) => {
							const kbd = kit.el("kbd")
							kit.append(kbd, kit.text(key))
							kit.append(searchKeys, kbd)
							return kbd
						})
						if (reopenBtn !== undefined) {
							kit.remove(reopenBtn)
							reopenBtn = undefined
						}
						if (v.reopenKeys !== null) {
							reopenBtn = kit.el("button", { type: "button", class: "empty-reopen" })
							kit.append(
								reopenBtn,
								kit.el("span", { class: "icon icon-reopen", "aria-hidden": "true" }),
							)
							const lbl = kit.el("span", { class: "empty-reopen-label" })
							kit.append(lbl, kit.text("Reopen Closed Tab"))
							kit.append(reopenBtn, lbl)
							const keysWrap = kit.el("span", {
								class: "empty-search-keys",
								"aria-hidden": "true",
							})
							for (const key of v.reopenKeys) {
								const kbd = kit.el("kbd")
								kit.append(kbd, kit.text(key))
								kit.append(keysWrap, kbd)
							}
							kit.append(reopenBtn, keysWrap)
							kit.on(reopenBtn, { click: (_p, on) => fire("reopenClosedTab", {}, on) })
							kit.append(start, reopenBtn)
						}
					},
				}
			},
		},
	],
	[
		SidePanelFrame.name,
		{
			create: (kit, fire) => {
				const node = kit.el("aside")
				const head = kit.el("div")
				let iconImg: typeof node | undefined
				const nameSpan = kit.el("span")
				const nameText = kit.text("")
				kit.append(nameSpan, nameText)
				const closeBtn = kit.el("button", {
					type: "button",
					class: "icon-button",
					title: "Close side panel",
					"aria-label": "Close side panel",
				})
				kit.append(closeBtn, kit.el("span", { class: "icon icon-close", "aria-hidden": "true" }))
				kit.on(closeBtn, { click: (_p, on) => fire("close", {}, on) })
				kit.append(head, nameSpan)
				kit.append(head, closeBtn)
				kit.append(node, head)
				let lastIcon = ""
				return {
					node,
					set: (args) => {
						const decoded = decodeSidePanel(args)
						if (decoded._tag === "None") return
						const v = decoded.value
						kit.attr(node, "aria-label", v.name)
						kit.setText(nameText, v.name)
						if (v.icon !== lastIcon) {
							lastIcon = v.icon
							if (iconImg !== undefined) {
								kit.remove(iconImg)
								iconImg = undefined
							}
							if (v.icon !== "") {
								iconImg = kit.el("img", { src: v.icon, alt: "", draggable: "false" })
								kit.append(head, iconImg, nameSpan)
							}
						}
					},
				}
			},
		},
	],
	[
		SidebarModCard.name,
		{
			create: (kit, fire) => {
				const node = kit.el("section", {
					class: "sidebar-mod",
					"bark-style": JSON.stringify({ background: "key", radius: 10, padding: "xs" }),
				})
				const header = kit.el("div", {
					class: "mod-header",
					"bark-style": JSON.stringify({
						layout: "row",
						gap: "sm",
						font: "label",
						foreground: "muted",
					}),
				})
				kit.append(node, header)
				const headerParts: Array<typeof node> = []
				const bodyParts: Array<typeof node> = []
				let lastJson = ""
				return {
					node,
					set: (args) => {
						const decoded = decodeSidebarMod(args)
						if (decoded._tag === "None") return
						const v = decoded.value
						const json = JSON.stringify(v)
						if (json === lastJson) return
						lastJson = json
						kit.attr(node, "class", v.rows.length > 1 ? "sidebar-mod mod-list" : "sidebar-mod")
						kit.attr(node, "aria-label", v.name)
						for (const old of headerParts) kit.remove(old)
						headerParts.length = 0
						if (v.glyph !== undefined) {
							const g = kit.el("span", { class: `icon icon-${v.glyph}`, "aria-hidden": "true" })
							headerParts.push(g)
							kit.append(header, g)
						}
						const nameEl = kit.el("span", { class: "live-folder-name" })
						kit.append(nameEl, kit.text(v.name))
						headerParts.push(nameEl)
						kit.append(header, nameEl)
						if (v.failed) {
							const st = kit.el("span", {
								role: "status",
								"bark-style": JSON.stringify({ font: "small" }),
							})
							kit.append(st, kit.text(v.failedText))
							headerParts.push(st)
							kit.append(header, st)
						}
						if (v.refreshable) {
							if (v.loading) {
								const sp = kit.el("span", {
									class: "live-folder-spinner",
									role: "status",
									"aria-label": "Refreshing",
								})
								headerParts.push(sp)
								kit.append(header, sp)
							} else {
								const btn = kit.el("button", {
									type: "button",
									class: "live-folder-key",
									"aria-label": `Refresh ${v.name}`,
									title: v.refreshTitle,
								})
								kit.append(
									btn,
									kit.el("span", { class: "icon icon-reload", "aria-hidden": "true" }),
								)
								kit.on(btn, { click: (_p, on) => fire("refresh", {}, on) })
								headerParts.push(btn)
								kit.append(header, btn)
							}
						}
						for (const old of bodyParts) kit.remove(old)
						bodyParts.length = 0
						if (!v.hasWidget) {
							if (v.loading && v.rows.length === 0) {
								const pending = kit.el("div", { class: "mod-row mod-pending" })
								kit.append(pending, kit.text("Refreshing…"))
								bodyParts.push(pending)
								kit.append(node, pending)
							}
							v.rows.forEach(({ text, url }, index) => {
								const numbered = nativeAttributes(
									v.rows.length > 1
										? {
												marker: String(index + 1),
												"margin-top": index > 0 ? "3" : undefined,
											}
										: {},
								)
								if (url === null) {
									const row = kit.el("div", { class: "mod-row", title: text, ...numbered })
									kit.append(row, kit.text(text))
									bodyParts.push(row)
									kit.append(node, row)
								} else {
									const row = kit.el("button", {
										type: "button",
										class: "mod-row",
										title: `${text}\n${url}`,
										...numbered,
									})
									kit.append(row, kit.text(text))
									kit.on(row, { click: (_p, on) => fire("openLink", { url }, on) })
									bodyParts.push(row)
									kit.append(node, row)
								}
							})
						}
					},
				}
			},
		},
	],
	[
		ModProviderButton.name,
		{
			create: (kit, fire) => {
				const node = kit.el("button", { type: "button", class: "mod-provider" })
				kit.append(node, kit.el("span", { class: "icon icon-key", "aria-hidden": "true" }))
				const span = kit.el("span")
				const spanText = kit.text("")
				kit.append(span, spanText)
				kit.append(node, span)
				kit.append(node, kit.el("span", { class: "icon icon-chevron-right", "aria-hidden": "true" }))
				let disabled = false
				kit.on(node, { click: (_p, on) => (disabled ? false : fire("press", {}, on)) })
				return {
					node,
					focus: node,
					set: (args) => {
						const decoded = decodeModProvider(args)
						if (decoded._tag === "None") return
						const v = decoded.value
						disabled = v.disabled
						kit.attr(node, "title", v.tooltip)
						kit.attr(node, "disabled", v.disabled ? "" : undefined)
						kit.setText(spanText, v.title)
					},
				}
			},
		},
	],
	[
		ModToolbarStrip.name,
		{
			create: (kit) => ({
				node: kit.el("div", { class: "mod-strip", "aria-label": "Bark mods" }),
				set: () => {},
			}),
		},
	],
	[
		ModCompactSlot.name,
		{
			create: (kit, fire) => {
				const node = kit.el("div", {
					class: "mod-compact",
					"bark-style": JSON.stringify({
						layout: "row",
						expand: false,
						radius: 7,
						background: "key",
					}),
				})
				let expandBtn: typeof node | undefined
				let lastExpand = ""
				return {
					node,
					place: (child, ref) => {
						kit.append(node, child, ref ?? expandBtn)
						return true
					},
					set: (args) => {
						const decoded = decodeModCompact(args)
						if (decoded._tag === "None") return
						const v = decoded.value
						kit.attr(node, "title", v.name)
						const key = `${v.expandTitle ?? ""}|${v.expandGlyph ?? ""}`
						if (key === lastExpand) return
						lastExpand = key
						if (expandBtn !== undefined) {
							kit.remove(expandBtn)
							expandBtn = undefined
						}
						if (v.expandTitle !== undefined && v.expandGlyph !== undefined) {
							expandBtn = kit.el("button", {
								type: "button",
								class: "mod-expand",
								"aria-label": v.expandTitle,
								title: v.expandTitle,
							})
							kit.append(
								expandBtn,
								kit.el("span", {
									class: `icon icon-${v.expandGlyph}`,
									"aria-hidden": "true",
								}),
							)
							kit.on(expandBtn, { click: (_p, on) => fire("expand", {}, on) })
							kit.append(node, expandBtn)
						}
					},
				}
			},
		},
	],
]
