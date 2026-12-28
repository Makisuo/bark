/**
 * Domain-typed Tessera extensions for Bark's root browser window, sidebar shell, profile workspace,
 * bottom bar, floating-sidebar edge triggers, and status/update cards (`App.ts`).
 * Views pass pure domain state; all HTML elements, Rune classes, and ARIA hooks stay here.
 */
import { ProfileIcon, UpdatedCardRow, WindowButton, WindowButtons } from "@bark/protocol"
import type { View } from "@effect/ui"
import { extension } from "@mapletechlabs/tessera"
import { Schema } from "effect"
import { ariaFlag } from "../aria.ts"
import { bucketRing, DECLARED, NativeClass, nativeAttributes } from "../native-contract.ts"
import { TAB_DRAG } from "../SplitDrop.ts"
import { FOLDER_DRAG } from "../app/def.ts"
import type { Drawn } from "./extensions.ts"
import type { Kit } from "./primitives.ts"

const Empty = Schema.Struct({})
const PointPayload = Schema.Struct({ x: Schema.Finite, y: Schema.Finite })
const DataOnlyDrop = Schema.Struct({ data: Schema.Record(Schema.String, Schema.String) })
const SidebarEdge = Schema.Literals(["Previous", "Next"])

/** Root browser window frame; listens for pointer enter/leave while the sidebar is hidden and floating-enabled. */
export const BrowserWindow = extension({
	name: "bark.browserWindow",
	content: "elements",
	props: Schema.Struct({
		edgeListens: Schema.Boolean,
	}),
	events: {
		enterWindow: PointPayload,
		leaveWindow: PointPayload,
	},
	platforms: ["web"],
})

/** Draggable resize edge between the sidebar and the page stage; double-click resets width. */
export const SidebarResizeEdge = extension({
	name: "bark.sidebarResizeEdge",
	props: Empty,
	events: {
		reset: Empty,
	},
	platforms: ["web"],
})

/** Main stage holding the page panes, empty start page, and side panel. */
export const PageStage = extension({
	name: "bark.pageStage",
	content: "elements",
	props: Empty,
	platforms: ["web"],
})

/** Invisible pointer zone at the hidden sidebar's edge (`strip` or `slack`). */
export const EdgeTriggerZone = extension({
	name: "bark.edgeTriggerZone",
	props: Schema.Struct({
		zone: Schema.Literals(["slack", "strip"]),
	}),
	events: {
		enter: PointPayload,
		leave: PointPayload,
	},
	platforms: ["web"],
})

/** Collapsible/floating sidebar column. */
export const SidebarShell = extension({
	name: "bark.sidebarShell",
	content: "elements",
	props: Schema.Struct({
		dragging: Schema.Boolean,
		floating: Schema.Boolean,
		narrow: Schema.Boolean,
		hidden: Schema.Boolean,
	}),
	events: {
		enterFloating: Empty,
		leaveFloating: PointPayload,
	},
	platforms: ["web"],
})

/** Top row of the sidebar holding window buttons (System/FullScreen/Windows/Hidden), spacer, and nav children. */
export const SidebarTitlebar = extension({
	name: "bark.sidebarTitlebar",
	content: "elements",
	props: Schema.Struct({
		narrow: Schema.Boolean,
		windowButtons: WindowButtons,
		hasNav: Schema.Boolean,
	}),
	events: {
		windowButton: Schema.Struct({ button: WindowButton }),
	},
	platforms: ["web"],
})

const EdgeDropData = Schema.Struct({
	edge: SidebarEdge,
	held: Schema.Boolean,
	away: Schema.Boolean,
})

/** Horizontal profile carousel (`profile-viewport` + `profile-track`) with optional drag-to-page side strips. */
export const ProfileCarousel = extension({
	name: "bark.profileCarousel",
	content: "elements",
	props: Schema.Struct({
		dragging: Schema.Boolean,
		edgeDrops: Schema.Array(EdgeDropData),
	}),
	events: {
		dragOverEdge: Schema.Struct({ edge: SidebarEdge }),
		dropEdge: Schema.Struct({ edge: SidebarEdge, data: Schema.Record(Schema.String, Schema.String) }),
	},
	platforms: ["web"],
})

/** One profile's tab workspace pane inside the carousel. */
export const ProfilePaneView = extension({
	name: "bark.profilePane",
	content: "elements",
	props: Schema.Struct({
		name: Schema.String,
		active: Schema.Boolean,
		private: Schema.Boolean,
	}),
	platforms: ["web"],
})

/** Profile name header above Pinned tabs (private banner or collapsible/renamable profile button with drop target). */
export const ProfileHeaderBar = extension({
	name: "bark.profileHeader",
	props: Schema.Struct({
		name: Schema.String,
		icon: ProfileIcon,
		private: Schema.Boolean,
		collapsed: Schema.Boolean,
		hasPinned: Schema.Boolean,
		takesPin: Schema.Boolean,
		dropHighlight: Schema.Boolean,
	}),
	events: {
		toggle: Empty,
		renameByKey: Empty,
		renameByPointer: PointPayload,
		contextMenu: PointPayload,
		dragOver: Empty,
		drop: DataOnlyDrop,
	},
	platforms: ["web"],
})

/** Scrollable container holding live folders, Pinned tabs, divider, New Tab, and Today tabs. */
export const TabScrollList = extension({
	name: "bark.tabScrollList",
	content: "elements",
	props: Empty,
	platforms: ["web"],
})

/** Hairline divider parting Pinned from Today, with an optional Clear Today action. */
export const ZoneDivider = extension({
	name: "bark.zoneDivider",
	props: Schema.Struct({
		clearable: Schema.Boolean,
	}),
	events: {
		clear: Empty,
	},
	platforms: ["web"],
})

/** "New Tab" row above Today tabs. */
export const NewTabRow = extension({
	name: "bark.newTabRow",
	props: Schema.Struct({
		opening: Schema.Boolean,
	}),
	events: {
		press: Empty,
	},
	platforms: ["web"],
})

/** Sidebar bottom bar container. */
export const SidebarFooter = extension({
	name: "bark.sidebarFooter",
	content: "elements",
	props: Empty,
	platforms: ["web"],
})

/** Start cluster inside the sidebar bottom bar (bucket + feedback). */
export const FooterStartGroup = extension({
	name: "bark.footerStartGroup",
	content: "elements",
	props: Empty,
	platforms: ["web"],
})

/** Profiles navigation bar inside the sidebar bottom bar. */
export const ProfileSpacesNav = extension({
	name: "bark.profileSpacesNav",
	content: "elements",
	props: Empty,
	platforms: ["web"],
})

/** Downloads bucket button with active progress ring (supports `.ref(BucketButton)`). */
export const DownloadsBucketButton = extension({
	name: "bark.downloadsBucketButton",
	props: Schema.Struct({
		busy: Schema.Boolean,
		known: Schema.Boolean,
		progressPercent: Schema.Int,
		open: Schema.Boolean,
	}),
	events: {
		enter: Empty,
		leave: Empty,
		press: Empty,
	},
	platforms: ["web"],
})

/** Send Feedback icon button beside the Downloads bucket. */
export const FeedbackTrigger = extension({
	name: "bark.feedbackTrigger",
	props: Schema.Struct({
		open: Schema.Boolean,
	}),
	events: {
		press: Empty,
	},
	platforms: ["web"],
})

/** One profile space switcher button in the bottom bar (with drag-to-move drop target and context menu). */
export const ProfileSpaceButton = extension({
	name: "bark.profileSpaceButton",
	props: Schema.Struct({
		id: Schema.String,
		name: Schema.String,
		icon: ProfileIcon,
		private: Schema.Boolean,
		active: Schema.Boolean,
		editing: Schema.Boolean,
		dropping: Schema.Boolean,
		acceptsDrop: Schema.Boolean,
	}),
	events: {
		editTheme: Empty,
		contextMenu: PointPayload,
		dragOver: Empty,
		dragOverRejected: Empty,
		dropTab: Schema.Struct({ tab: Schema.String }),
	},
	platforms: ["web"],
})

/** Bottom bar "+" New Menu button (supports `.ref(NewMenuButton)`). */
export const NewMenuTrigger = extension({
	name: "bark.newMenuTrigger",
	props: Schema.Struct({
		open: Schema.Boolean,
	}),
	events: {
		press: Empty,
	},
	platforms: ["web"],
})

/** Status bar shown while an agent is connected or driving tabs. */
export const AgentStatusBar = extension({
	name: "bark.agentStatusBar",
	props: Schema.Struct({
		connected: Schema.Boolean,
		tabCount: Schema.Int,
	}),
	events: {
		stop: Empty,
	},
	platforms: ["web"],
})

/** Update status banner (`Checking`, `Downloading`, `UpToDate`, `Failed`) or "An update is ready!" restart card. */
export const UpdateStatusBanner = extension({
	name: "bark.updateStatusBanner",
	props: Schema.Struct({
		kind: Schema.Literals(["Checking", "Downloading", "UpToDate", "Failed", "Ready"]),
		version: Schema.String,
		message: Schema.optional(Schema.String),
	}),
	events: {
		restart: Empty,
	},
	platforms: ["web"],
})

/** "Bark updated!" celebratory card with twinkling stars, dismiss trigger, and action rows. */
export const UpdatedNoticeCard = extension({
	name: "bark.updatedNoticeCard",
	props: Schema.Struct({
		version: Schema.String,
		rows: Schema.Array(UpdatedCardRow),
	}),
	events: {
		dismiss: Empty,
		selectRow: Schema.Struct({ row: UpdatedCardRow }),
	},
	platforms: ["web"],
})

// BOUNDARY: host event payloads from Rune or TestHost.
const decodePoint = Schema.decodeUnknownOption(
	Schema.Struct({ x: Schema.optional(Schema.Finite), y: Schema.optional(Schema.Finite) }),
)
const decodeDrop = Schema.decodeUnknownOption(
	Schema.Struct({ data: Schema.optional(Schema.Record(Schema.String, Schema.String)) }),
)
const decodeKey = Schema.decodeUnknownOption(
	Schema.Struct({
		key: Schema.String,
		meta: Schema.optional(Schema.Boolean),
		ctrl: Schema.optional(Schema.Boolean),
		alt: Schema.optional(Schema.Boolean),
		shift: Schema.optional(Schema.Boolean),
		composing: Schema.optional(Schema.Boolean),
	}),
)

const decodeWindow = Schema.decodeUnknownOption(BrowserWindow.props)
const decodeEdgeZone = Schema.decodeUnknownOption(EdgeTriggerZone.props)
const decodeSidebar = Schema.decodeUnknownOption(SidebarShell.props)
const decodeTitlebar = Schema.decodeUnknownOption(SidebarTitlebar.props)
const decodeCarousel = Schema.decodeUnknownOption(ProfileCarousel.props)
const decodePane = Schema.decodeUnknownOption(ProfilePaneView.props)
const decodeProfileHeader = Schema.decodeUnknownOption(ProfileHeaderBar.props)
const decodeDivider = Schema.decodeUnknownOption(ZoneDivider.props)
const decodeNewTab = Schema.decodeUnknownOption(NewTabRow.props)
const decodeBucket = Schema.decodeUnknownOption(DownloadsBucketButton.props)
const decodeFeedback = Schema.decodeUnknownOption(FeedbackTrigger.props)
const decodeSpace = Schema.decodeUnknownOption(ProfileSpaceButton.props)
const decodeNewMenu = Schema.decodeUnknownOption(NewMenuTrigger.props)
const decodeAgent = Schema.decodeUnknownOption(AgentStatusBar.props)
const decodeUpdate = Schema.decodeUnknownOption(UpdateStatusBanner.props)
const decodeUpdatedCard = Schema.decodeUnknownOption(UpdatedNoticeCard.props)

const pointOf = (payload: unknown) => {
	const p = decodePoint(payload)
	return p._tag === "Some" ? { x: p.value.x ?? 0, y: p.value.y ?? 0 } : { x: 0, y: 0 }
}

const dropDataOf = (payload: unknown) => {
	const d = decodeDrop(payload)
	return d._tag === "Some" ? (d.value.data ?? {}) : {}
}

const dropOpts = (accepts: ReadonlyArray<string>) =>
	// SAFETY: Effect UI's dropTarget attaches accepts & dropEffect on dragover/drop options.
	({ accepts, dropEffect: "move" }) as unknown as View.EventOptions

const buildProfileMark = <N>(kit: Kit<N>, icon: ProfileIcon, isPrivate: boolean) => {
	if (isPrivate) {
		return kit.el("span", { class: "icon profile-glyph glyph-private", "aria-hidden": "true" })
	}
	if (icon._tag === "Glyph") {
		return kit.el("span", { class: `icon profile-glyph glyph-${icon.name}`, "aria-hidden": "true" })
	}
	const emoji = kit.el("span", { class: "profile-emoji", "aria-hidden": "true" })
	kit.append(emoji, kit.text(icon.emoji))
	return emoji
}

const UPDATED_ROWS = {
	WhatsNew: { glyph: "heart", text: "What’s new" },
	Star: { glyph: "star", text: "Star on GitHub" },
} as const satisfies Record<UpdatedCardRow, { readonly glyph: string; readonly text: string }>

const UPDATED_STARS = ["star-0", "star-1", "star-2", "star-3", "star-4"] as const

const initialBool = (args: unknown, field: string) =>
	typeof args === "object" &&
	args !== null &&
	field in args &&
	(args as Readonly<Record<string, unknown>>)[field] === true

const initialKind = (args: unknown) =>
	typeof args === "object" &&
	args !== null &&
	"kind" in args &&
	typeof (args as { kind?: unknown }).kind === "string"
		? (args as { kind: string }).kind
		: ""

const trackPlaced = <N>(kit: Kit<N>, parent: N) => {
	const list: Array<N> = []
	const prune = () => {
		for (let i = list.length - 1; i >= 0; i--) {
			const child = list[i]
			if (child === undefined) continue
			let attached = false
			for (const a of kit.ancestors(child)) {
				if (a === parent) {
					attached = true
					break
				}
			}
			if (!attached) list.splice(i, 1)
		}
	}
	return {
		place: (child: N, ref: N | undefined) => {
			prune()
			const existing = list.indexOf(child)
			if (existing !== -1) list.splice(existing, 1)
			const at = ref !== undefined ? list.indexOf(ref) : -1
			if (at === -1) list.push(child)
			else list.splice(at, 0, child)
			kit.append(parent, child, ref)
			return true
		},
		first: (): N | undefined => {
			prune()
			return list[0]
		},
	}
}

export const chromeShellExtensions: ReadonlyArray<readonly [string, Drawn]> = [
	[
		BrowserWindow.name,
		{
			create: (kit, fire) => {
				const node = kit.el("div", { class: NativeClass.app })
				let listening = false
				return {
					node,
					set: (args) => {
						const decoded = decodeWindow(args)
						if (decoded._tag === "None") return
						const { edgeListens } = decoded.value
						kit.attr(
							node,
							"class",
							edgeListens ? `${NativeClass.app} ${NativeClass.edgeWindow}` : NativeClass.app,
						)
						if (edgeListens !== listening) {
							listening = edgeListens
							kit.on(
								node,
								edgeListens
									? {
											pointerenter: (p, on) => fire("enterWindow", pointOf(p), on),
											pointerleave: (p, on) => fire("leaveWindow", pointOf(p), on),
										}
									: {},
							)
						}
					},
				}
			},
		},
	],
	[
		SidebarResizeEdge.name,
		{
			create: (kit, fire) => {
				const node = kit.el("div", { class: NativeClass.sidebarEdge, "aria-hidden": "true" })
				kit.on(node, { dblclick: (_p, on) => fire("reset", {}, on) })
				return { node, set: () => {} }
			},
		},
	],
	[
		PageStage.name,
		{
			create: (kit) => ({
				node: kit.el("main", { class: NativeClass.content }),
				set: () => {},
			}),
		},
	],
	[
		EdgeTriggerZone.name,
		{
			create: (kit, fire) => {
				const node = kit.el("div", { "aria-hidden": "true" })
				kit.on(node, {
					pointerenter: (p, on) => fire("enter", pointOf(p), on),
					pointerleave: (p, on) => fire("leave", pointOf(p), on),
				})
				return {
					node,
					set: (args) => {
						const decoded = decodeEdgeZone(args)
						if (decoded._tag === "None") return
						kit.attr(node, "class", `edge-zone edge-${decoded.value.zone}`)
					},
				}
			},
		},
	],
	[
		SidebarShell.name,
		{
			create: (kit, fire) => {
				const node = kit.el("aside", { class: NativeClass.sidebar })
				let floating = false
				return {
					node,
					set: (args) => {
						const decoded = decodeSidebar(args)
						if (decoded._tag === "None") return
						const v = decoded.value
						const classes: string[] = [NativeClass.sidebar]
						if (v.dragging) classes.push(NativeClass.dragging)
						if (v.floating) classes.push("floating")
						if (v.narrow) classes.push("narrow-sidebar")
						kit.attr(node, "class", classes.join(" "))
						kit.prop(node, "inert", v.hidden && !v.floating)
						if (v.floating !== floating) {
							floating = v.floating
							kit.on(
								node,
								v.floating
									? {
											pointerenter: (_p, on) => fire("enterFloating", {}, on),
											pointerleave: (p, on) => fire("leaveFloating", pointOf(p), on),
										}
									: {},
							)
						}
					},
				}
			},
		},
	],
	[
		SidebarTitlebar.name,
		{
			create: (kit, fire) => {
				const node = kit.el("div", { class: "titlebar" })
				const placed = trackPlaced(kit, node)
				let controlsNode: typeof node | undefined
				let spacerNode: typeof node | undefined
				let lastKey = ""
				return {
					node,
					place: placed.place,
					set: (args) => {
						const decoded = decodeTitlebar(args)
						if (decoded._tag === "None") return
						const v = decoded.value
						kit.attr(node, "class", v.narrow ? "titlebar narrow" : "titlebar")
						const key = `${v.windowButtons}|${v.hasNav ? "1" : "0"}`
						if (key === lastKey) return
						lastKey = key
						const firstChild = placed.first()
						if (controlsNode !== undefined) {
							kit.remove(controlsNode)
							controlsNode = undefined
						}
						if (v.windowButtons === "System") {
							controlsNode = kit.el("div", { class: "traffic-lights" })
						} else if (v.windowButtons === "FullScreen") {
							controlsNode = kit.el("div", {
								class: `traffic-lights ${NativeClass.windowButtons}`,
							})
							const close = kit.el("button", {
								type: "button",
								class: `${NativeClass.windowButton} ${NativeClass.close}`,
								"aria-label": "Close",
							})
							kit.on(close, {
								click: (_p, on) => fire("windowButton", { button: "Close" }, on),
							})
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
							kit.on(zoom, { click: (_p, on) => fire("windowButton", { button: "Zoom" }, on) })
							kit.append(controlsNode, close)
							kit.append(controlsNode, min)
							kit.append(controlsNode, zoom)
						} else if (v.windowButtons === "Windows") {
							controlsNode = kit.el("div")
							const specs: ReadonlyArray<{ cls: string; label: string; button: WindowButton }> =
								[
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
								kit.on(b, {
									click: (_p, on) => fire("windowButton", { button: spec.button }, on),
								})
								kit.append(controlsNode, b)
							}
						}
						if (controlsNode !== undefined)
							kit.append(node, controlsNode, spacerNode ?? firstChild)
						if (v.hasNav && spacerNode === undefined) {
							spacerNode = kit.el("div", { class: "spacer" })
							kit.append(node, spacerNode, firstChild)
						} else if (!v.hasNav && spacerNode !== undefined) {
							kit.remove(spacerNode)
							spacerNode = undefined
						}
					},
				}
			},
		},
	],
	[
		ProfileCarousel.name,
		{
			create: (kit, fire) => {
				const viewport = kit.el("div", { class: NativeClass.profileViewport })
				const track = kit.el("div", { class: NativeClass.profileTrack })
				kit.append(viewport, track)
				const edgeMap = new Map<
					"Previous" | "Next",
					{ readonly el: typeof viewport; away: boolean; cls: string }
				>()
				const accepts = dropOpts([TAB_DRAG])
				return {
					node: viewport,
					content: track,
					set: (args) => {
						const decoded = decodeCarousel(args)
						if (decoded._tag === "None") return
						const v = decoded.value
						kit.attr(
							viewport,
							"class",
							v.dragging
								? `${NativeClass.profileViewport} ${NativeClass.dragging}`
								: NativeClass.profileViewport,
						)
						const wanted = new Set(v.edgeDrops.map((strip) => strip.edge))
						for (const [edge, entry] of edgeMap) {
							if (!wanted.has(edge)) {
								kit.remove(entry.el)
								edgeMap.delete(edge)
							}
						}
						for (const strip of v.edgeDrops) {
							const cls = `sidebar-edge-drop ${strip.edge.toLowerCase()}${strip.held ? " held" : ""}`
							const existing = edgeMap.get(strip.edge)
							if (existing !== undefined) {
								existing.away = strip.away
								if (existing.cls !== cls) {
									existing.cls = cls
									kit.attr(existing.el, "class", cls)
								}
							} else {
								const el = kit.el("div", {
									class: cls,
									"aria-hidden": "true",
									"data-edge": strip.edge,
								})
								const entry = { el, away: strip.away, cls }
								kit.on(
									el,
									{
										dragover: (_p, on) => fire("dragOverEdge", { edge: strip.edge }, on),
										drop: (p, on) =>
											entry.away
												? fire(
														"dropEdge",
														{ edge: strip.edge, data: dropDataOf(p) },
														on,
													)
												: false,
									},
									{ dragover: accepts, drop: accepts },
								)
								edgeMap.set(strip.edge, entry)
								kit.append(viewport, el)
							}
						}
					},
				}
			},
		},
	],
	[
		ProfilePaneView.name,
		{
			create: (kit) => {
				const node = kit.el("div", { class: "profile-pane" })
				return {
					node,
					set: (args) => {
						const decoded = decodePane(args)
						if (decoded._tag === "None") return
						const v = decoded.value
						const classes: string[] = ["profile-pane"]
						if (v.active) classes.push("active")
						if (v.private) classes.push("private")
						kit.attr(node, "class", classes.join(" "))
						kit.attr(node, "aria-label", v.name)
						kit.prop(node, "inert", !v.active)
					},
				}
			},
		},
	],
	[
		ProfileHeaderBar.name,
		{
			create: (kit, fire, initialArgs) => {
				const isPrivate = initialBool(initialArgs, "private")
				const node = isPrivate
					? kit.el("div", {
							class: `${NativeClass.profileHeader} private`,
							title: "Private: nothing here is kept, and it all goes when you close it or quit",
						})
					: kit.el("button", {
							type: "button",
							class: NativeClass.profileHeader,
							"aria-keyshortcuts": "F2 Meta+Enter",
						})
				let markNode: typeof node | undefined
				const nameSpan = kit.el("span", { class: NativeClass.profileHeaderName })
				const nameText = kit.text("")
				kit.append(nameSpan, nameText)
				kit.append(node, nameSpan)
				let trailingNode: typeof node | undefined
				let lastMarkKey = ""
				let lastTrailingKey = ""
				let lastListenerKey = ""
				let hasPinned = false
				let takesPin = true
				return {
					node,
					focus: node,
					set: (args) => {
						const decoded = decodeProfileHeader(args)
						if (decoded._tag === "None") return
						const v = decoded.value
						hasPinned = v.hasPinned
						takesPin = v.takesPin
						kit.setText(nameText, v.name)
						const markKey = v.private
							? "private"
							: v.icon._tag === "Glyph"
								? `g:${v.icon.name}`
								: `e:${v.icon.emoji}`
						if (markKey !== lastMarkKey) {
							lastMarkKey = markKey
							if (markNode !== undefined) kit.remove(markNode)
							markNode = buildProfileMark(kit, v.icon, v.private)
							kit.append(node, markNode, nameSpan)
						}
						if (v.private) {
							if (lastTrailingKey !== "private") {
								lastTrailingKey = "private"
								if (trailingNode !== undefined) kit.remove(trailingNode)
								trailingNode = kit.el("span", { class: "private-note" })
								kit.append(trailingNode, kit.text("Nothing is kept"))
								kit.append(node, trailingNode)
							}
							if (lastListenerKey !== "private") {
								lastListenerKey = "private"
								const accepts = dropOpts([TAB_DRAG, FOLDER_DRAG])
								kit.on(
									node,
									{
										dragover: (_p, on) => fire("dragOver", {}, on),
										drop: (p, on) => fire("drop", { data: dropDataOf(p) }, on),
										contextmenu: (p, on) => fire("contextMenu", pointOf(p), on),
									},
									{
										dragover: accepts,
										drop: accepts,
										contextmenu: { preventDefault: true },
									},
								)
							}
							return
						}

						const classes: string[] = [NativeClass.profileHeader]
						if (v.collapsed) classes.push("collapsed")
						if (v.dropHighlight) classes.push("drop-pin")
						kit.attr(node, "class", classes.join(" "))
						kit.attr(
							node,
							"title",
							!v.hasPinned
								? `Double-click or press F2 to rename ${v.name}`
								: `${v.collapsed ? "Show" : "Collapse"} Pinned Tabs. Double-click or press F2 to rename ${v.name}`,
						)
						kit.attr(node, "aria-expanded", v.hasPinned ? ariaFlag(!v.collapsed) : undefined)

						const trailingKey = v.hasPinned ? (v.collapsed ? "right" : "down") : "none"
						if (trailingKey !== lastTrailingKey) {
							lastTrailingKey = trailingKey
							if (trailingNode !== undefined) {
								kit.remove(trailingNode)
								trailingNode = undefined
							}
							if (v.hasPinned) {
								trailingNode = kit.el("span", { class: "profile-chevron" })
								kit.append(
									trailingNode,
									kit.el("span", {
										class: `icon icon-chevron-${v.collapsed ? "right" : "down"}`,
										"aria-hidden": "true",
									}),
								)
								kit.append(node, trailingNode)
							}
						}

						const acceptsList = v.collapsed
							? v.takesPin
								? [TAB_DRAG]
								: []
							: [TAB_DRAG, FOLDER_DRAG]
						const listenerKey = acceptsList.join(",")
						if (listenerKey !== lastListenerKey) {
							lastListenerKey = listenerKey
							const accepts = dropOpts(acceptsList)
							kit.on(
								node,
								{
									dragover: (_p, on) => (takesPin ? fire("dragOver", {}, on) : false),
									drop: (p, on) =>
										takesPin ? fire("drop", { data: dropDataOf(p) }, on) : false,
									click: (_p, on) => (hasPinned ? fire("toggle", {}, on) : false),
									keydown: (p, on) => {
										const k = decodeKey(p)
										if (k._tag === "None") return false
										const { key, meta, ctrl, alt, shift, composing } = k.value
										if (composing || ctrl || alt || shift) return false
										if (key === "F2" || (meta && key === "Enter"))
											return fire("renameByKey", {}, on)
										if (!meta && (key === "Enter" || key === " "))
											return hasPinned
												? fire("toggle", {}, on)
												: fire("renameByKey", {}, on)
										return false
									},
									dblclick: (p, on) => fire("renameByPointer", pointOf(p), on),
									contextmenu: (p, on) => fire("contextMenu", pointOf(p), on),
								},
								{
									dragover: accepts,
									drop: accepts,
									keydown: { preventDefault: true },
									contextmenu: { preventDefault: true },
								},
							)
						}
					},
				}
			},
		},
	],
	[
		TabScrollList.name,
		{
			create: (kit) => ({
				node: kit.el("div", { class: NativeClass.tabScroll }),
				set: () => {},
			}),
		},
	],
	[
		ZoneDivider.name,
		{
			create: (kit, fire) => {
				const node = kit.el("div", { class: "divider" })
				kit.append(node, kit.el("hr"))
				let clearBtn: typeof node | undefined
				return {
					node,
					set: (args) => {
						const decoded = decodeDivider(args)
						if (decoded._tag === "None") return
						if (decoded.value.clearable && clearBtn === undefined) {
							clearBtn = kit.el("button", { type: "button", class: "clear" })
							kit.append(
								clearBtn,
								kit.el("span", { class: "icon icon-clear", "aria-hidden": "true" }),
							)
							kit.append(clearBtn, kit.text("Clear"))
							kit.on(clearBtn, { click: (_p, on) => fire("clear", {}, on) })
							kit.append(node, clearBtn)
						} else if (!decoded.value.clearable && clearBtn !== undefined) {
							kit.remove(clearBtn)
							clearBtn = undefined
						}
					},
				}
			},
		},
	],
	[
		NewTabRow.name,
		{
			create: (kit, fire) => {
				const node = kit.el("button", { type: "button", class: "new-tab" })
				kit.append(node, kit.el("span", { class: "icon icon-plus", "aria-hidden": "true" }))
				kit.append(node, kit.text("New Tab"))
				kit.on(node, { click: (_p, on) => fire("press", {}, on) })
				return {
					node,
					focus: node,
					set: (args) => {
						const decoded = decodeNewTab(args)
						if (decoded._tag === "None") return
						kit.attr(node, "class", decoded.value.opening ? "new-tab opening" : "new-tab")
					},
				}
			},
		},
	],
	[
		SidebarFooter.name,
		{
			create: (kit) => ({
				node: kit.el("footer", { class: "bottom-bar" }),
				set: () => {},
			}),
		},
	],
	[
		FooterStartGroup.name,
		{
			create: (kit) => ({
				node: kit.el("div", { class: "bottom-start" }),
				set: () => {},
			}),
		},
	],
	[
		ProfileSpacesNav.name,
		{
			create: (kit) => ({
				node: kit.el("nav", { class: "spaces", "aria-label": "Profiles" }),
				set: () => {},
			}),
		},
	],
	[
		DownloadsBucketButton.name,
		{
			create: (kit, fire) => {
				const node = kit.el("button", {
					type: "button",
					class: NativeClass.bucket,
					"aria-label": "Downloads",
					title: "Downloads",
				})
				kit.append(node, kit.el("span", { class: "icon icon-downloads", "aria-hidden": "true" }))
				kit.on(node, {
					pointerenter: (_p, on) => fire("enter", {}, on),
					pointerleave: (_p, on) => fire("leave", {}, on),
					click: (_p, on) => fire("press", {}, on),
				})
				return {
					node,
					focus: node,
					set: (args) => {
						const decoded = decodeBucket(args)
						if (decoded._tag === "None") return
						const v = decoded.value
						const classes: string[] = [NativeClass.bucket]
						if (v.busy) classes.push("busy")
						if (!v.known) classes.push("indeterminate")
						if (v.open) classes.push("open")
						kit.attr(node, "class", classes.join(" "))
						const pct = v.busy ? String(v.progressPercent) : undefined
						kit.attr(node, "data-progress", pct)
						const arc = nativeAttributes({ arc: pct !== undefined ? bucketRing(pct) : undefined })
						kit.attr(node, `${DECLARED}arc`, arc[`${DECLARED}arc`])
					},
				}
			},
		},
	],
	[
		FeedbackTrigger.name,
		{
			create: (kit, fire) => {
				const node = kit.el("button", {
					type: "button",
					class: "feedback-button",
					"aria-label": "Send Feedback",
					title: "Send Feedback (⌥⌘F)",
					"aria-haspopup": "dialog",
				})
				kit.append(node, kit.el("span", { class: "icon icon-chat", "aria-hidden": "true" }))
				kit.on(node, { click: (_p, on) => fire("press", {}, on) })
				return {
					node,
					focus: node,
					set: (args) => {
						const decoded = decodeFeedback(args)
						if (decoded._tag === "None") return
						kit.attr(
							node,
							"class",
							decoded.value.open ? "feedback-button open" : "feedback-button",
						)
					},
				}
			},
		},
	],
	[
		ProfileSpaceButton.name,
		{
			create: (kit, fire) => {
				const node = kit.el("button", { type: "button", class: "space" })
				let markNode: typeof node | undefined
				let lastMarkKey = ""
				let active = false
				let isPrivate = false
				let acceptsDrop = false
				const accepts = dropOpts([TAB_DRAG])
				kit.on(
					node,
					{
						click: (_p, on) => (active && !isPrivate ? fire("editTheme", {}, on) : false),
						contextmenu: (p, on) => fire("contextMenu", pointOf(p), on),
						dragover: (_p, on) =>
							acceptsDrop ? fire("dragOver", {}, on) : fire("dragOverRejected", {}, on),
						drop: (p, on) => {
							const tab = dropDataOf(p)[TAB_DRAG]
							return acceptsDrop && tab !== undefined ? fire("dropTab", { tab }, on) : false
						},
					},
					{ dragover: accepts, drop: accepts, contextmenu: { preventDefault: true } },
				)
				return {
					node,
					focus: node,
					set: (args) => {
						const decoded = decodeSpace(args)
						if (decoded._tag === "None") return
						const v = decoded.value
						active = v.active
						isPrivate = v.private
						acceptsDrop = v.acceptsDrop
						const classes: string[] = ["space"]
						if (v.active) classes.push("active")
						if (v.active && v.editing) classes.push("editing")
						if (v.private) classes.push("private")
						if (v.dropping) classes.push("drop-into")
						kit.attr(node, "class", classes.join(" "))
						kit.attr(node, "title", v.active && !v.private ? `${v.name}: Edit Theme` : v.name)
						kit.attr(node, "aria-label", v.name)
						kit.attr(node, "aria-current", v.active ? "true" : "false")
						kit.attr(node, "data-select-profile", v.active ? undefined : v.id)
						const markKey = v.private
							? "private"
							: v.icon._tag === "Glyph"
								? `g:${v.icon.name}`
								: `e:${v.icon.emoji}`
						if (markKey !== lastMarkKey) {
							lastMarkKey = markKey
							if (markNode !== undefined) kit.remove(markNode)
							markNode = buildProfileMark(kit, v.icon, v.private)
							kit.append(node, markNode)
						}
					},
				}
			},
		},
	],
	[
		NewMenuTrigger.name,
		{
			create: (kit, fire) => {
				const node = kit.el("button", {
					type: "button",
					class: `icon-button ${NativeClass.newButton}`,
					"aria-label": "New",
					"aria-haspopup": "menu",
				})
				kit.append(node, kit.el("span", { class: "icon icon-plus", "aria-hidden": "true" }))
				kit.on(node, { click: (_p, on) => fire("press", {}, on) })
				return {
					node,
					focus: node,
					set: (args) => {
						const decoded = decodeNewMenu(args)
						if (decoded._tag === "None") return
						const { open } = decoded.value
						kit.attr(
							node,
							"class",
							open
								? `icon-button ${NativeClass.newButton} open`
								: `icon-button ${NativeClass.newButton}`,
						)
						kit.attr(node, "aria-expanded", ariaFlag(open))
					},
				}
			},
		},
	],
	[
		AgentStatusBar.name,
		{
			create: (kit, fire) => {
				const node = kit.el("div", { class: "agent-bar", role: "status" })
				kit.append(node, kit.el("span", { class: "agent-orb", "aria-hidden": "true" }))
				const label = kit.el("span", { class: "agent-label" })
				const labelText = kit.text("")
				kit.append(label, labelText)
				const stop = kit.el("button", { type: "button", class: "agent-stop" })
				kit.append(stop, kit.text("Stop"))
				kit.on(stop, { click: (_p, on) => fire("stop", {}, on) })
				kit.append(node, label)
				kit.append(node, stop)
				return {
					node,
					set: (args) => {
						const decoded = decodeAgent(args)
						if (decoded._tag === "None") return
						const v = decoded.value
						const tabs = v.tabCount === 1 ? "1 tab" : `${v.tabCount} tabs`
						kit.setText(
							labelText,
							v.connected ? `Agent connected · ${tabs}` : `Agent used ${tabs}`,
						)
					},
				}
			},
		},
	],
	[
		UpdateStatusBanner.name,
		{
			create: (kit, fire, initialArgs) => {
				const ready = initialKind(initialArgs) === "Ready"
				if (ready) {
					const node = kit.el("button", { type: "button", class: "update-card ready" })
					const textWrap = kit.el("div", { class: "update-card-text" })
					const title = kit.el("span", { class: "update-card-title" })
					kit.append(title, kit.text("An update is ready!"))
					const sub = kit.el("span", { class: "update-card-subtitle" })
					kit.append(sub, kit.text("Click to restart"))
					kit.append(textWrap, title)
					kit.append(textWrap, sub)
					const heart = kit.el("span", { class: "update-heart", "aria-hidden": "true" })
					kit.append(
						heart,
						kit.el("span", { class: "icon icon-heart-ring", "aria-hidden": "true" }),
					)
					const body = kit.el("span", { class: "update-heart-body" })
					kit.append(
						body,
						kit.el("span", { class: "icon icon-update-heart-rim", "aria-hidden": "true" }),
					)
					const win = kit.el("span", { class: "update-arrow-window" })
					kit.append(
						win,
						kit.el("span", { class: "icon icon-update-arrow-strip", "aria-hidden": "true" }),
					)
					kit.append(body, win)
					kit.append(heart, body)
					kit.append(node, textWrap)
					kit.append(node, heart)
					kit.on(node, { click: (_p, on) => fire("restart", {}, on) })
					return {
						node,
						focus: node,
						set: (args) => {
							const decoded = decodeUpdate(args)
							if (decoded._tag === "None") return
							const { version } = decoded.value
							kit.attr(node, "title", `Restart Bark to update to ${version}`)
							kit.attr(node, "aria-label", `Restart to Update to ${version}`)
						},
					}
				}
				const node = kit.el("div", { class: "update-bar", role: "status" })
				let iconNode: typeof node | undefined
				const label = kit.el("span", { class: "update-label" })
				const labelText = kit.text("")
				kit.append(label, labelText)
				kit.append(node, label)
				let lastGlyph: string | null = null
				return {
					node,
					set: (args) => {
						const decoded = decodeUpdate(args)
						if (decoded._tag === "None") return
						const v = decoded.value
						let look = "busy"
						let glyph: string | null = null
						let text = ""
						if (v.kind === "Checking") {
							look = "busy"
							glyph = "reload"
							text = "Checking for updates…"
						} else if (v.kind === "Downloading") {
							look = "busy"
							glyph = "downloads"
							text = "Downloading the update…"
						} else if (v.kind === "UpToDate") {
							look = "done"
							glyph = "check"
							text = `Bark ${v.version} is up to date`
						} else {
							look = "failed"
							glyph = null
							text = v.message ?? ""
						}
						kit.attr(node, "class", `update-bar ${look}`)
						kit.attr(node, "title", text)
						kit.setText(labelText, text)
						if (glyph !== lastGlyph) {
							lastGlyph = glyph
							if (iconNode !== undefined) {
								kit.remove(iconNode)
								iconNode = undefined
							}
							if (glyph !== null) {
								iconNode = kit.el("span", {
									class: `icon icon-${glyph}`,
									"aria-hidden": "true",
								})
								kit.append(node, iconNode, label)
							}
						}
					},
				}
			},
		},
	],
	[
		UpdatedNoticeCard.name,
		{
			create: (kit, fire) => {
				const node = kit.el("div", { class: "update-card updated", role: "group" })
				const head = kit.el("div", { class: "update-card-head" })
				const nameWrap = kit.el("span", { class: "update-card-name" })
				const title = kit.el("span", { class: "update-card-title" })
				kit.append(title, kit.text("Bark updated!"))
				kit.append(nameWrap, title)
				for (const star of UPDATED_STARS) {
					kit.append(
						nameWrap,
						kit.el("span", { class: `icon icon-twinkle ${star}`, "aria-hidden": "true" }),
					)
				}
				const close = kit.el("button", {
					type: "button",
					class: "update-card-close",
					title: "Dismiss",
					"aria-label": "Dismiss",
				})
				kit.append(close, kit.el("span", { class: "icon icon-close", "aria-hidden": "true" }))
				kit.on(close, { click: (_p, on) => fire("dismiss", {}, on) })
				kit.append(head, nameWrap)
				kit.append(head, close)
				kit.append(node, head)
				const rowNodes: Array<typeof node> = []
				let lastRowsKey = ""
				return {
					node,
					set: (args) => {
						const decoded = decodeUpdatedCard(args)
						if (decoded._tag === "None") return
						const v = decoded.value
						kit.attr(node, "aria-label", `Bark updated to ${v.version}`)
						const key = v.rows.join(",")
						if (key === lastRowsKey) return
						lastRowsKey = key
						for (const old of rowNodes) kit.remove(old)
						rowNodes.length = 0
						for (const row of v.rows) {
							const meta = UPDATED_ROWS[row]
							const btn = kit.el("button", { type: "button", class: "update-card-row" })
							const tile = kit.el("span", { class: "update-card-tile" })
							kit.append(
								tile,
								kit.el("span", { class: `icon icon-${meta.glyph}`, "aria-hidden": "true" }),
							)
							const label = kit.el("span")
							kit.append(label, kit.text(meta.text))
							kit.append(btn, tile)
							kit.append(btn, label)
							kit.append(
								btn,
								kit.el("span", { class: "icon icon-arrow-right", "aria-hidden": "true" }),
							)
							kit.on(btn, { click: (_p, on) => fire("selectRow", { row }, on) })
							rowNodes.push(btn)
							kit.append(node, btn)
						}
					},
				}
			},
		},
	],
]
