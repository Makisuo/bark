/**
 * Domain-typed Tessera extensions for Bark's sidebar tabs, favorites, splits, groups, folders,
 * live folders, inline rename inputs, drop zones, and drag ghost (`app/TabRows.ts`, `app/Folders.ts`).
 * Views pass pure domain state; all HTML elements, Rune classes, drag handles, and ARIA stay here.
 */
import type { View } from "@effect/ui"
import { UI } from "@mapletechlabs/tessera/ui"
import { Schema } from "effect"
import { ariaFlag } from "../aria.ts"
import { DECLARED, DRAG_HANDLE, NativeClass, nativeAttributes } from "../native-contract.ts"
import { TAB_DRAG } from "../SplitDrop.ts"
import { firstGlyph } from "../tabs.ts"
import { iconTone } from "../theme.ts"
import { FOLDER_DRAG, SHARED_DRAG } from "../app/def.ts"
import type { Drawn } from "./extensions.ts"
import type { Kit } from "./primitives.ts"

const Empty = Schema.Struct({})
const PointPayload = Schema.Struct({ x: Schema.Finite, y: Schema.Finite })
const BoxPayload = Schema.Struct({
	x: Schema.Finite,
	y: Schema.Finite,
	width: Schema.Finite,
	height: Schema.Finite,
})
const DropPayload = Schema.Struct({
	x: Schema.Finite,
	y: Schema.Finite,
	width: Schema.Finite,
	height: Schema.Finite,
	data: Schema.Record(Schema.String, Schema.String),
})
const DataOnlyDrop = Schema.Struct({ data: Schema.Record(Schema.String, Schema.String) })
const SelectPayload = Schema.Struct({ meta: Schema.Boolean, shift: Schema.Boolean })
const DropEdge = Schema.Literals(["none", "before", "after"])
const DropState = Schema.Literals(["none", "before", "after", "onto"])

/** Drop-target wrapper for Favorites, Pinned, Today, or an empty Pinned folder. */
export const TabDropArea = UI.extension({
	name: "bark.tabDropArea",
	content: "elements",
	props: Schema.Struct({
		zone: Schema.Literals(["favorites", "pinned", "today", "folderEmpty"]),
		empty: Schema.Boolean,
		collapsed: Schema.optional(Schema.Boolean),
	}),
	events: {
		dragOver: Empty,
		drop: DataOnlyDrop,
	},
	platforms: ["web"],
})

/** Tab list container (`favorites` grid, `tabs` list, `group` sublist, or `folderChildren` sublist). */
export const TabList = UI.extension({
	name: "bark.tabList",
	content: "elements",
	props: Schema.Struct({
		kind: Schema.Literals(["favorites", "tabs", "group", "folderChildren"]),
		settle: Schema.optional(Schema.Boolean),
		columnsAt: Schema.optional(Schema.Finite),
		virtual: Schema.optional(Schema.Boolean),
	}),
	platforms: ["web"],
})

/** Inline rename row under the Favorites grid (holds the tab's favicon and InlineNameField child). */
export const FavoriteRenameRow = UI.extension({
	name: "bark.favoriteRenameRow",
	content: "elements",
	props: Schema.Struct({
		title: Schema.String,
		favicon: Schema.NullOr(Schema.String),
	}),
	platforms: ["web"],
})

/** Inline rename wrapper inside a Pinned tab row (holds the tab's favicon and InlineNameField child). */
export const TabRenameSlot = UI.extension({
	name: "bark.tabRenameSlot",
	content: "elements",
	props: Schema.Struct({
		title: Schema.String,
		favicon: Schema.NullOr(Schema.String),
		current: Schema.Boolean,
	}),
	platforms: ["web"],
})

/** Inline rename text field for a tab or Pinned folder (`TabNameInput` / `FolderNameInput`). */
export const InlineNameField = UI.extension({
	name: "bark.inlineNameField",
	props: Schema.Struct({
		kind: Schema.Literals(["tab", "folder"]),
		placeholder: Schema.String,
		maxLength: Schema.Int,
		value: Schema.String,
	}),
	events: {
		change: Schema.Struct({ value: Schema.String }),
		submit: Empty,
		escape: Empty,
		blur: Empty,
	},
	platforms: ["web"],
})

/** A single Favorite tile (local or shared from another profile) in the Favorites grid. */
export const FavoriteTileItem = UI.extension({
	name: "bark.favoriteTile",
	props: Schema.Struct({
		tabId: Schema.String,
		dragId: Schema.String,
		shared: Schema.Boolean,
		title: Schema.String,
		label: Schema.String,
		favicon: Schema.NullOr(Schema.String),
		tint: Schema.NullOr(Schema.String),
		active: Schema.Boolean,
		current: Schema.Boolean,
		lifted: Schema.Boolean,
		driven: Schema.Boolean,
		loading: Schema.Boolean,
		dropEdge: DropEdge,
	}),
	events: {
		select: SelectPayload,
		dragStart: Empty,
		dragEnd: Empty,
		dragOver: BoxPayload,
		drop: DropPayload,
		middleClick: Empty,
		contextMenu: PointPayload,
	},
	platforms: ["web"],
})

/** Placeholder gap tile in the Favorites grid while dragging a tab over it. */
export const FavoriteGapSlot = UI.extension({
	name: "bark.favoriteGap",
	props: Empty,
	events: {
		dragOver: Empty,
		drop: DataOnlyDrop,
	},
	platforms: ["web"],
})

const PinAwayData = Schema.Struct({
	url: Schema.String,
	title: Schema.String,
	favicon: Schema.NullOr(Schema.String),
	hovered: Schema.Boolean,
})

/** A Pinned or Today tab row (handles drag/drop, pin-home, mute, close/archive, and optional rename slot child). */
export const TabRowItem = UI.extension({
	name: "bark.tabRow",
	content: "elements",
	props: Schema.Struct({
		tabId: Schema.String,
		zone: Schema.Literals(["Pinned", "Today"]),
		title: Schema.String,
		url: Schema.String,
		favicon: Schema.NullOr(Schema.String),
		active: Schema.Boolean,
		current: Schema.Boolean,
		picked: Schema.Boolean,
		lifted: Schema.Boolean,
		openedBehind: Schema.Boolean,
		driven: Schema.Boolean,
		loading: Schema.Boolean,
		folded: Schema.Boolean,
		dropState: DropState,
		closeAction: Schema.Literals(["Keep", "Archive", "Close"]),
		pinAway: Schema.NullOr(PinAwayData),
		sound: Schema.Literals(["none", "audible", "muted"]),
		renaming: Schema.Boolean,
	}),
	events: {
		select: SelectPayload,
		doubleClick: Empty,
		close: Empty,
		archive: Empty,
		pinHome: Empty,
		enterPinHome: Empty,
		leavePinHome: Empty,
		toggleSound: Empty,
		middleClick: Empty,
		contextMenu: PointPayload,
		dragStart: Empty,
		dragEnd: Empty,
		dragOver: BoxPayload,
		drop: DropPayload,
	},
	platforms: ["web"],
})

const SplitMemberData = Schema.Struct({
	id: Schema.String,
	title: Schema.String,
	url: Schema.String,
	favicon: Schema.NullOr(Schema.String),
	focused: Schema.Boolean,
	current: Schema.Boolean,
	picked: Schema.Boolean,
	lifted: Schema.Boolean,
	driven: Schema.Boolean,
	loading: Schema.Boolean,
})

/** A Split View row in Pinned or Today showing its member tabs side by side. */
export const SplitTabRowItem = UI.extension({
	name: "bark.splitTabRow",
	props: Schema.Struct({
		firstTabId: Schema.String,
		zone: Schema.Literals(["Pinned", "Today"]),
		active: Schema.Boolean,
		dropState: DropState,
		members: Schema.Array(SplitMemberData),
	}),
	events: {
		select: Schema.Struct({ id: Schema.String, meta: Schema.Boolean, shift: Schema.Boolean }),
		close: Schema.Struct({ id: Schema.String }),
		middleClick: Schema.Struct({ id: Schema.String }),
		contextMenu: Schema.Struct({ id: Schema.String, x: Schema.Finite, y: Schema.Finite }),
		dragStart: Schema.Struct({ id: Schema.String }),
		dragEnd: Empty,
		dragOver: BoxPayload,
		drop: DropPayload,
	},
	platforms: ["web"],
})

/** A Pinned folder container item (holds PinnedFolderHeader, PinnedFolderBody, and optional collapsed active row). */
export const PinnedFolderItem = UI.extension({
	name: "bark.pinnedFolder",
	content: "elements",
	props: Schema.Struct({
		collapsed: Schema.Boolean,
		dropState: DropState,
	}),
	platforms: ["web"],
})

/** Draggable/droppable header of a Pinned folder (supports `.ref(HoveredFolderHeader)` and InlineNameField child). */
export const PinnedFolderHeader = UI.extension({
	name: "bark.pinnedFolderHeader",
	content: "elements",
	props: Schema.Struct({
		folderId: Schema.String,
		name: Schema.String,
		collapsed: Schema.Boolean,
		dropInto: Schema.Boolean,
		renaming: Schema.Boolean,
	}),
	events: {
		toggle: Empty,
		rename: Empty,
		contextMenu: PointPayload,
		enter: Empty,
		leave: Empty,
		dragStart: Empty,
		dragEnd: Empty,
		dragOver: BoxPayload,
		drop: DropPayload,
	},
	platforms: ["web"],
})

/** Collapsible body of a Pinned folder whose children are its nested rows. */
export const PinnedFolderBody = UI.extension({
	name: "bark.pinnedFolderBody",
	content: "elements",
	props: Schema.Struct({
		collapsed: Schema.Boolean,
	}),
	platforms: ["web"],
})

/** A Today tab group (coloured header with count and close trigger, plus optional TabList child when open). */
export const TabGroupItem = UI.extension({
	name: "bark.tabGroup",
	content: "elements",
	props: Schema.Struct({
		name: Schema.String,
		color: Schema.String,
		collapsed: Schema.Boolean,
		count: Schema.Int,
	}),
	events: {
		toggle: Empty,
		close: Empty,
	},
	platforms: ["web"],
})

const LiveFolderItemData = Schema.Struct({
	url: Schema.String,
	title: Schema.String,
	repository: Schema.String,
	number: Schema.Int,
	role: Schema.String,
	draft: Schema.Boolean,
	failing: Schema.Boolean,
	active: Schema.Boolean,
})

/** Container holding a profile's live folders above Pinned tabs. */
export const LiveFolderList = UI.extension({
	name: "bark.liveFolderList",
	content: "elements",
	props: Empty,
	platforms: ["web"],
})

/** A live folder above Pinned (e.g. GitHub Pull Requests) with status indicator and item list. */
export const LiveFolderCard = UI.extension({
	name: "bark.liveFolder",
	props: Schema.Struct({
		name: Schema.String,
		collapsed: Schema.Boolean,
		status: Schema.Literals(["SignedOut", "Loading", "Failed", "Ready"]),
		error: Schema.NullOr(Schema.String),
		emptyText: Schema.NullOr(Schema.String),
		items: Schema.Array(LiveFolderItemData),
	}),
	events: {
		toggle: Empty,
		connect: Empty,
		openItem: Schema.Struct({ url: Schema.String }),
		contextMenu: PointPayload,
	},
	platforms: ["web"],
})

/** Floating card following the pointer during a tab drag (morphing between Row and Favorite Tile). */
export const DragGhostCard = UI.extension({
	name: "bark.dragGhost",
	props: Schema.Struct({
		tabId: Schema.String,
		title: Schema.String,
		favicon: Schema.NullOr(Schema.String),
		shape: Schema.Literals(["Row", "Tile"]),
		count: Schema.Int,
		favorites: Schema.Int,
	}),
	platforms: ["web"],
})

// BOUNDARY: host event payloads from Rune or TestHost.
const decodePoint = Schema.decodeUnknownOption(
	Schema.Struct({ x: Schema.optional(Schema.Finite), y: Schema.optional(Schema.Finite) }),
)
const decodeClick = Schema.decodeUnknownOption(
	Schema.Struct({ meta: Schema.optional(Schema.Boolean), shift: Schema.optional(Schema.Boolean) }),
)
const decodeBox = Schema.decodeUnknownOption(
	Schema.Struct({
		x: Schema.optional(Schema.Finite),
		y: Schema.optional(Schema.Finite),
		width: Schema.optional(Schema.Finite),
		height: Schema.optional(Schema.Finite),
	}),
)
const decodeDrop = Schema.decodeUnknownOption(
	Schema.Struct({
		x: Schema.optional(Schema.Finite),
		y: Schema.optional(Schema.Finite),
		width: Schema.optional(Schema.Finite),
		height: Schema.optional(Schema.Finite),
		data: Schema.optional(Schema.Record(Schema.String, Schema.String)),
	}),
)
const decodeKey = Schema.decodeUnknownOption(
	Schema.Struct({ key: Schema.String, composing: Schema.optional(Schema.Boolean) }),
)
const decodeMouseUp = Schema.decodeUnknownOption(Schema.Struct({ button: Schema.optional(Schema.Finite) }))
const decodeValue = Schema.decodeUnknownOption(Schema.Struct({ value: Schema.String }))

const decodeDropArea = Schema.decodeUnknownOption(TabDropArea.props)
const decodeTabList = Schema.decodeUnknownOption(TabList.props)
const decodeFavRename = Schema.decodeUnknownOption(FavoriteRenameRow.props)
const decodeTabRenameSlot = Schema.decodeUnknownOption(TabRenameSlot.props)
const decodeInlineName = Schema.decodeUnknownOption(InlineNameField.props)
const decodeFavTile = Schema.decodeUnknownOption(FavoriteTileItem.props)
const decodeTabRow = Schema.decodeUnknownOption(TabRowItem.props)
const decodeSplitRow = Schema.decodeUnknownOption(SplitTabRowItem.props)
const decodeFolderItem = Schema.decodeUnknownOption(PinnedFolderItem.props)
const decodeFolderHeader = Schema.decodeUnknownOption(PinnedFolderHeader.props)
const decodeFolderBody = Schema.decodeUnknownOption(PinnedFolderBody.props)
const decodeTabGroup = Schema.decodeUnknownOption(TabGroupItem.props)
const decodeLiveFolder = Schema.decodeUnknownOption(LiveFolderCard.props)
const decodeDragGhost = Schema.decodeUnknownOption(DragGhostCard.props)

const pointOf = (payload: unknown) => {
	const p = decodePoint(payload)
	return p._tag === "Some" ? { x: p.value.x ?? 0, y: p.value.y ?? 0 } : { x: 0, y: 0 }
}

const selectOf = (payload: unknown) => {
	const c = decodeClick(payload)
	return c._tag === "Some"
		? { meta: c.value.meta === true, shift: c.value.shift === true }
		: { meta: false, shift: false }
}

const boxOf = (payload: unknown) => {
	const b = decodeBox(payload)
	return b._tag === "Some"
		? { x: b.value.x ?? 0, y: b.value.y ?? 0, width: b.value.width ?? 0, height: b.value.height ?? 0 }
		: { x: 0, y: 0, width: 0, height: 0 }
}

const dropOf = (payload: unknown) => {
	const d = decodeDrop(payload)
	return d._tag === "Some"
		? {
				x: d.value.x ?? 0,
				y: d.value.y ?? 0,
				width: d.value.width ?? 0,
				height: d.value.height ?? 0,
				data: d.value.data ?? {},
			}
		: { x: 0, y: 0, width: 0, height: 0, data: {} }
}

const dropOpts = (accepts: ReadonlyArray<string>) =>
	// SAFETY: Effect UI's dropTarget attaches accepts & dropEffect on dragover/drop options.
	({ accepts, dropEffect: "move" }) as unknown as View.EventOptions

const dragOpts = (data: Readonly<Record<string, string>>) =>
	// SAFETY: Effect UI's draggable attaches data & effectAllowed on dragstart options.
	({ data, effectAllowed: "move" }) as unknown as View.EventOptions

const buildFavicon = <N>(kit: Kit<N>, title: string, favicon: string | null) => {
	const letter = firstGlyph(title).toUpperCase()
	if (favicon === null) {
		const span = kit.el("span", { class: "favicon placeholder", "aria-hidden": "true" })
		kit.append(span, kit.text(letter))
		return span
	}
	return kit.el("img", {
		class: NativeClass.favicon,
		src: favicon,
		alt: "",
		loading: "lazy",
		...nativeAttributes({ monogram: letter || "•" }),
	})
}

/** A page can change its title many times while loading or playing. Update the text in place and
 * keep its picture, including the fallback letter, independent of the title and agent indicator. */
const tabLabel = <N>(kit: Kit<N>, button: N) => {
	const title = kit.el("span", { class: NativeClass.tabTitle })
	const text = kit.text("")
	kit.append(title, text)
	kit.append(button, title)
	let body = title
	let icon: N | undefined
	let agent: N | undefined
	let lastTitle: string | undefined
	let lastIcon: string | null | undefined
	return (v: typeof TabRowItem.props.Type, homing: boolean) => {
		if (v.title !== lastTitle) kit.setText(text, v.title)
		if (homing && body === title) {
			body = kit.el("span", { class: "tab-text" })
			const sub = kit.el("span", { class: "tab-subtitle" })
			kit.append(sub, kit.text("Back to Pinned URL"))
			kit.append(body, title)
			kit.append(body, sub)
			kit.append(button, body, agent)
		} else if (!homing && body !== title) {
			kit.append(button, title, body)
			kit.remove(body)
			body = title
		}
		const src = v.pinAway === null ? v.favicon : undefined
		if (src !== lastIcon || (src === null && v.title !== lastTitle)) {
			if (icon !== undefined) kit.remove(icon)
			icon = src === undefined ? undefined : buildFavicon(kit, v.title, src)
			if (icon !== undefined) kit.append(button, icon, body)
		} else if (icon !== undefined && v.title !== lastTitle) {
			kit.attr(icon, `${DECLARED}monogram`, firstGlyph(v.title).toUpperCase() || "•")
		}
		lastTitle = v.title
		lastIcon = src
		if (v.driven && agent === undefined) {
			agent = kit.el("span", {
				class: NativeClass.tabAgent,
				role: "img",
				title: "An agent is acting on this tab",
				"aria-label": "An agent is acting on this tab",
			})
			kit.append(agent, kit.el("span", { class: "agent-orb", "aria-hidden": "true" }))
			kit.append(button, agent)
		} else if (!v.driven && agent !== undefined) {
			kit.remove(agent)
			agent = undefined
		}
	}
}

const dropClassName = (state: "none" | "before" | "after" | "onto") =>
	state === "none" ? undefined : `drop-${state}`

const initialZone = (args: unknown) =>
	typeof args === "object" &&
	args !== null &&
	"zone" in args &&
	typeof (args as { zone?: unknown }).zone === "string"
		? (args as { zone: string }).zone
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

export const chromeTabExtensions: ReadonlyArray<readonly [string, Drawn]> = [
	[
		TabDropArea.name,
		{
			create: (kit, fire, initialArgs) => {
				const zone = initialZone(initialArgs)
				if (zone === "folderEmpty") {
					const li = kit.el("li")
					const box = kit.el("div", { class: "pinned-folder-empty" })
					kit.append(box, kit.text("Empty"))
					kit.append(li, box)
					const accepts = dropOpts([TAB_DRAG, FOLDER_DRAG])
					kit.on(
						box,
						{
							dragover: (_p, on) => fire("dragOver", {}, on),
							drop: (p, on) => fire("drop", { data: dropOf(p).data }, on),
						},
						{ dragover: accepts, drop: accepts },
					)
					return { node: li, set: () => {} }
				}
				const node = kit.el("div")
				let hintNode: typeof node | undefined
				let listenerKey = ""
				return {
					node,
					set: (args) => {
						const decoded = decodeDropArea(args)
						if (decoded._tag === "None") return
						const v = decoded.value
						const classes: string[] = []
						if (v.zone === "favorites") classes.push(NativeClass.favoritesZone)
						else if (v.zone === "pinned") classes.push("pinned-zone")
						else classes.push("today-zone")
						if (v.empty) classes.push(NativeClass.empty)
						if (v.collapsed === true) classes.push("collapsed")
						kit.attr(node, "class", classes.join(" "))

						const hintText =
							v.empty && v.collapsed !== true
								? v.zone === "favorites"
									? "Drop here to add to Favorites"
									: v.zone === "pinned"
										? "Drop here to pin"
										: undefined
								: undefined
						if (hintText !== undefined) {
							if (hintNode === undefined) {
								hintNode = kit.el("span", { class: "zone-hint" })
								kit.append(hintNode, kit.text(hintText))
								kit.append(node, hintNode)
							}
						} else if (hintNode !== undefined) {
							kit.remove(hintNode)
							hintNode = undefined
						}

						const nextKey = v.collapsed === true ? "none" : v.zone
						if (nextKey !== listenerKey) {
							listenerKey = nextKey
							if (v.collapsed === true) {
								kit.on(node, {})
							} else {
								const accepts = dropOpts(
									v.zone === "favorites"
										? [TAB_DRAG, SHARED_DRAG]
										: v.zone === "pinned"
											? [TAB_DRAG, FOLDER_DRAG]
											: [TAB_DRAG],
								)
								kit.on(
									node,
									{
										dragover: (_p, on) => fire("dragOver", {}, on),
										drop: (p, on) => fire("drop", { data: dropOf(p).data }, on),
									},
									{ dragover: accepts, drop: accepts },
								)
							}
						}
					},
				}
			},
		},
	],
	[
		TabList.name,
		{
			create: (kit) => {
				const node = kit.el("ul")
				let lastVirtual: boolean | undefined
				let lastSettle: boolean | undefined
				let lastCols: string | undefined
				return {
					node,
					set: (args) => {
						const decoded = decodeTabList(args)
						if (decoded._tag === "None") return
						const v = decoded.value
						const cls =
							v.kind === "favorites"
								? "favorites"
								: v.kind === "group"
									? "tabs tab-group-tabs"
									: v.kind === "folderChildren"
										? "tabs pinned-folder-children"
										: "tabs"
						kit.attr(node, "class", cls)
						const nextSettle = v.settle === true
						if (nextSettle !== lastSettle) {
							lastSettle = nextSettle
							const attrs = nativeAttributes({ settle: nextSettle || undefined })
							kit.attr(node, `${DECLARED}settle`, attrs[`${DECLARED}settle`])
						}
						const nextCols = v.columnsAt !== undefined ? String(v.columnsAt) : undefined
						if (nextCols !== lastCols) {
							lastCols = nextCols
							const attrs = nativeAttributes({ columnsAt: nextCols })
							kit.attr(node, `${DECLARED}columnsAt`, attrs[`${DECLARED}columnsAt`])
						}
						const nextVirtual = v.virtual === true
						if (nextVirtual !== lastVirtual) {
							lastVirtual = nextVirtual
							const attrs = nativeAttributes({ virtual: nextVirtual || undefined })
							kit.attr(node, `${DECLARED}virtual`, attrs[`${DECLARED}virtual`])
						}
					},
				}
			},
		},
	],
	[
		FavoriteRenameRow.name,
		{
			create: (kit) => {
				const node = kit.el("div", { class: "favorite-rename" })
				const placed = trackPlaced(kit, node)
				let favNode: typeof node | undefined
				let lastFavKey = ""
				return {
					node,
					place: placed.place,
					set: (args) => {
						const decoded = decodeFavRename(args)
						if (decoded._tag === "None") return
						const { title, favicon } = decoded.value
						const key = `${firstGlyph(title).toUpperCase()}|${favicon ?? ""}`
						if (key !== lastFavKey) {
							lastFavKey = key
							const firstChild = favNode
							const next = buildFavicon(kit, title, favicon)
							kit.append(node, next, firstChild ?? placed.first())
							if (firstChild !== undefined) kit.remove(firstChild)
							favNode = next
						}
					},
				}
			},
		},
	],
	[
		TabRenameSlot.name,
		{
			create: (kit) => {
				const node = kit.el("span", { class: "tab-rename" })
				const placed = trackPlaced(kit, node)
				let favNode: typeof node | undefined
				let lastFavKey = ""
				return {
					node,
					place: placed.place,
					set: (args) => {
						const decoded = decodeTabRenameSlot(args)
						if (decoded._tag === "None") return
						const { title, favicon, current } = decoded.value
						kit.attr(node, "aria-current", current ? "page" : undefined)
						const key = `${firstGlyph(title).toUpperCase()}|${favicon ?? ""}`
						if (key !== lastFavKey) {
							lastFavKey = key
							const firstChild = favNode
							const next = buildFavicon(kit, title, favicon)
							kit.append(node, next, firstChild ?? placed.first())
							if (firstChild !== undefined) kit.remove(firstChild)
							favNode = next
						}
					},
				}
			},
		},
	],
	[
		InlineNameField.name,
		{
			create: (kit, fire) => {
				const node = kit.el("input", {
					type: "text",
					spellcheck: "false",
					autocomplete: "off",
				})
				kit.prop(node, "value", "")
				kit.on(node, {
					input: (payload, on) => {
						const decoded = decodeValue(payload)
						if (decoded._tag === "None") return false
						kit.prop(node, "value", decoded.value.value)
						return fire("change", { value: decoded.value.value }, on)
					},
					keydown: (payload, on) => {
						const decoded = decodeKey(payload)
						if (decoded._tag === "None" || decoded.value.composing === true) return false
						if (decoded.value.key === "Enter") return fire("submit", {}, on)
						if (decoded.value.key === "Escape") return fire("escape", {}, on)
						return false
					},
					blur: (_payload, on) => fire("blur", {}, on),
				})
				return {
					node,
					focus: node,
					set: (args) => {
						const decoded = decodeInlineName(args)
						if (decoded._tag === "None") return
						const v = decoded.value
						kit.attr(node, "class", v.kind === "tab" ? "tab-name-input" : "pinned-folder-input")
						kit.attr(node, "aria-label", v.kind === "tab" ? "Tab Name" : "Folder Name")
						kit.attr(node, "placeholder", v.placeholder)
						kit.attr(node, "maxlength", String(v.maxLength))
						kit.prop(node, "value", v.value)
					},
				}
			},
		},
	],
	[
		FavoriteTileItem.name,
		{
			create: (kit, fire) => {
				const node = kit.el("li", { class: "favorite", draggable: "true" })
				const btn = kit.el("button", {
					type: "button",
					class: NativeClass.favoriteSelect,
					...DRAG_HANDLE,
				})
				kit.append(node, btn)
				kit.on(btn, { click: (p, on) => fire("select", selectOf(p), on) })
				let favNode: typeof node | undefined
				let lastFavKey = ""
				let lastDragKey = ""
				return {
					node,
					set: (args) => {
						const decoded = decodeFavTile(args)
						if (decoded._tag === "None") return
						const v = decoded.value
						const tone = iconTone(v.tint)
						const classes: string[] = ["favorite"]
						if (v.active) classes.push("active")
						if (v.lifted) classes.push("lifted")
						if (v.driven) classes.push("driven")
						if (v.loading) classes.push("loading")
						if (v.tint !== null) classes.push("tinted")
						if (tone === "Light") classes.push("icon-light")
						if (tone === "Dark") classes.push("icon-dark")
						const dc = dropClassName(v.dropEdge)
						if (dc !== undefined) classes.push(dc)
						kit.attr(node, "class", classes.join(" "))
						kit.attr(node, "data-tab", v.tabId)
						kit.attr(node, "bark-tint", v.tint ?? undefined)

						kit.attr(btn, "title", v.label)
						kit.attr(btn, "aria-label", v.label)
						kit.attr(btn, "aria-current", v.current ? "page" : undefined)
						if (v.shared) {
							kit.attr(btn, `${DECLARED}matched`, undefined)
							kit.attr(btn, "data-select-tab", undefined)
						} else {
							const matched = nativeAttributes({ matched: v.tabId })
							kit.attr(btn, `${DECLARED}matched`, matched[`${DECLARED}matched`])
							kit.attr(btn, "data-select-tab", v.tabId)
						}

						const favKey = `${firstGlyph(v.title).toUpperCase()}|${v.favicon ?? ""}`
						if (favKey !== lastFavKey) {
							lastFavKey = favKey
							if (favNode !== undefined) kit.remove(favNode)
							favNode = buildFavicon(kit, v.title, v.favicon)
							kit.append(btn, favNode)
						}

						const dragKey = `${v.shared ? "s" : "l"}:${v.dragId}`
						if (dragKey !== lastDragKey) {
							lastDragKey = dragKey
							const drag = v.shared
								? dragOpts({ [SHARED_DRAG]: v.dragId })
								: dragOpts({ [TAB_DRAG]: v.dragId })
							const accepts = dropOpts([TAB_DRAG, SHARED_DRAG])
							kit.on(
								node,
								{
									dragstart: (_p, on) => fire("dragStart", {}, on),
									dragend: (_p, on) => fire("dragEnd", {}, on),
									dragover: (p, on) => fire("dragOver", boxOf(p), on),
									drop: (p, on) => fire("drop", dropOf(p), on),
									mouseup: (p, on) => {
										const m = decodeMouseUp(p)
										return m._tag === "Some" && m.value.button === 1
											? fire("middleClick", {}, on)
											: false
									},
									contextmenu: (p, on) => fire("contextMenu", pointOf(p), on),
								},
								{
									dragstart: drag,
									dragover: accepts,
									drop: accepts,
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
		FavoriteGapSlot.name,
		{
			create: (kit, fire) => {
				const node = kit.el("li", { class: NativeClass.favoriteGap, "aria-hidden": "true" })
				const accepts = dropOpts([TAB_DRAG])
				kit.on(
					node,
					{
						dragover: (_p, on) => fire("dragOver", {}, on),
						drop: (p, on) => fire("drop", { data: dropOf(p).data }, on),
					},
					{ dragover: accepts, drop: accepts },
				)
				return { node, set: () => {} }
			},
		},
	],
	[
		TabRowItem.name,
		{
			create: (kit, fire) => {
				const node = kit.el("li", { class: NativeClass.tab, draggable: "true" })
				let lastDragKey = ""
				let homeBtn: typeof node | undefined
				let homeFav: typeof node | undefined
				let homeSlash: typeof node | undefined
				let lastHomeFavKey = ""
				let selectBtn: typeof node | undefined
				let label: ReturnType<typeof tabLabel> | undefined
				let currentZone: "Pinned" | "Today" = "Today"
				let soundBtn: typeof node | undefined
				let soundIcon: typeof node | undefined
				let closeBtn: typeof node | undefined
				let currentCloseAction: "Close" | "Archive" | "Keep" = "Close"
				return {
					node,
					set: (args) => {
						const decoded = decodeTabRow(args)
						if (decoded._tag === "None") return
						const v = decoded.value
						currentZone = v.zone
						currentCloseAction = v.closeAction
						const classes: string[] = [NativeClass.tab]
						if (v.active) classes.push("active")
						if (v.picked) classes.push("picked")
						if (v.lifted) classes.push("lifted")
						if (v.openedBehind) classes.push("behind")
						if (v.driven) classes.push("driven")
						if (v.loading) classes.push("loading")
						const dc = dropClassName(v.dropState)
						if (dc !== undefined) classes.push(dc)
						kit.attr(node, "class", classes.join(" "))
						kit.attr(node, "data-tab", v.tabId)
						kit.attr(node, "data-picked", v.picked ? "true" : undefined)
						const matched = nativeAttributes({ matched: v.folded ? undefined : v.tabId })
						kit.attr(node, `${DECLARED}matched`, matched[`${DECLARED}matched`])

						const dragKey = `${v.zone}:${v.tabId}`
						if (dragKey !== lastDragKey) {
							lastDragKey = dragKey
							const accepts = dropOpts(
								v.zone === "Pinned" ? [TAB_DRAG, FOLDER_DRAG] : [TAB_DRAG],
							)
							kit.on(
								node,
								{
									dragstart: (_p, on) => fire("dragStart", {}, on),
									dragend: (_p, on) => fire("dragEnd", {}, on),
									dragover: (p, on) => fire("dragOver", boxOf(p), on),
									drop: (p, on) => fire("drop", dropOf(p), on),
									mouseup: (p, on) => {
										const m = decodeMouseUp(p)
										return m._tag === "Some" && m.value.button === 1
											? fire("middleClick", {}, on)
											: false
									},
									contextmenu: (p, on) => fire("contextMenu", pointOf(p), on),
								},
								{
									dragstart: dragOpts({ [TAB_DRAG]: v.tabId }),
									dragover: accepts,
									drop: accepts,
									contextmenu: { preventDefault: true },
								},
							)
						}

						if (v.renaming) {
							if (homeBtn !== undefined) {
								kit.remove(homeBtn)
								homeBtn = undefined
								homeFav = undefined
								homeSlash = undefined
								lastHomeFavKey = ""
							}
							if (selectBtn !== undefined) {
								kit.remove(selectBtn)
								selectBtn = undefined
								label = undefined
							}
							if (soundBtn !== undefined) {
								kit.remove(soundBtn)
								soundBtn = undefined
								soundIcon = undefined
							}
							if (closeBtn !== undefined) {
								kit.remove(closeBtn)
								closeBtn = undefined
							}
							return
						}

						const pin = v.pinAway
						const homing = pin !== null && pin.hovered

						if (pin !== null) {
							if (homeBtn === undefined) {
								homeBtn = kit.el("button", { type: "button", class: "tab-home" })
								homeSlash = kit.el("span", {
									class: "icon icon-slash",
									"aria-hidden": "true",
								})
								kit.append(homeBtn, homeSlash)
								kit.on(homeBtn, {
									click: (_p, on) => fire("pinHome", {}, on),
									pointerenter: (_p, on) => fire("enterPinHome", {}, on),
									pointerleave: (_p, on) => fire("leavePinHome", {}, on),
								})
								kit.append(node, homeBtn, selectBtn ?? soundBtn ?? closeBtn)
							}
							kit.attr(homeBtn, "class", homing ? "tab-home hovered" : "tab-home")
							kit.attr(
								homeBtn,
								"aria-label",
								`Back to Pinned URL: ${pin.title === "" ? pin.url : pin.title}`,
							)
							kit.attr(homeBtn, "title", pin.url)
							const favTitle = homing ? pin.title || pin.url : v.title
							const favUrl = homing ? pin.favicon : v.favicon
							const favKey = `${firstGlyph(favTitle).toUpperCase()}|${favUrl ?? ""}`
							if (favKey !== lastHomeFavKey) {
								lastHomeFavKey = favKey
								if (homeFav !== undefined) kit.remove(homeFav)
								homeFav = buildFavicon(kit, favTitle, favUrl)
								kit.append(homeBtn, homeFav, homeSlash)
							}
						} else if (homeBtn !== undefined) {
							kit.remove(homeBtn)
							homeBtn = undefined
							homeFav = undefined
							homeSlash = undefined
							lastHomeFavKey = ""
						}

						const selectClasses: string[] = [NativeClass.tabSelect]
						if (pin !== null) selectClasses.push("away")
						if (v.picked) selectClasses.push(NativeClass.inPicks)
						if (selectBtn === undefined) {
							selectBtn = kit.el("button", {
								type: "button",
								class: selectClasses.join(" "),
								...DRAG_HANDLE,
							})
							kit.on(selectBtn, {
								click: (p, on) => fire("select", selectOf(p), on),
								dblclick: (_p, on) =>
									currentZone === "Pinned" ? fire("doubleClick", {}, on) : false,
							})
							kit.append(node, selectBtn, soundBtn ?? closeBtn)
						}
						kit.attr(selectBtn, "class", selectClasses.join(" "))
						kit.attr(selectBtn, "title", v.url)
						kit.attr(selectBtn, "aria-current", v.current ? "page" : undefined)
						kit.attr(selectBtn, "data-select-tab", v.tabId)
						label ??= tabLabel(kit, selectBtn)
						label(v, homing)

						if (v.sound !== "none") {
							const muted = v.sound === "muted"
							if (soundBtn === undefined) {
								soundBtn = kit.el("button", { type: "button", class: "tab-sound" })
								soundIcon = kit.el("span", {
									class: "icon icon-sound",
									"aria-hidden": "true",
								})
								kit.append(soundBtn, soundIcon)
								kit.on(soundBtn, { click: (_p, on) => fire("toggleSound", {}, on) })
								kit.append(node, soundBtn, closeBtn)
							}
							kit.attr(soundBtn, "class", muted ? "tab-sound muted" : "tab-sound")
							kit.attr(soundBtn, "aria-label", muted ? `Unmute ${v.title}` : `Mute ${v.title}`)
							kit.attr(soundBtn, "title", muted ? "Unmute Tab" : "Mute Tab")
							if (soundIcon !== undefined)
								kit.attr(soundIcon, "class", `icon icon-${muted ? "muted" : "sound"}`)
						} else if (soundBtn !== undefined) {
							kit.remove(soundBtn)
							soundBtn = undefined
							soundIcon = undefined
						}

						if (!homing) {
							if (closeBtn === undefined) {
								closeBtn = kit.el("button", { type: "button", class: "tab-close" })
								const morph = kit.el("span", { class: "close-morph", "aria-hidden": "true" })
								kit.append(morph, kit.el("span", { class: "close-bar" }))
								kit.append(morph, kit.el("span", { class: "close-bar" }))
								kit.append(closeBtn, morph)
								kit.on(closeBtn, {
									click: (_p, on) =>
										currentCloseAction === "Archive"
											? fire("archive", {}, on)
											: fire("close", {}, on),
								})
								kit.append(node, closeBtn)
							}
							kit.attr(
								closeBtn,
								"class",
								v.closeAction === "Keep" ? "tab-close keeps" : "tab-close",
							)
							kit.attr(
								closeBtn,
								"aria-label",
								v.closeAction === "Keep"
									? `Close ${v.title} and Keep It Pinned`
									: v.closeAction === "Archive"
										? `Archive ${v.title}`
										: `Close ${v.title}`,
							)
							kit.attr(
								closeBtn,
								"title",
								v.closeAction === "Keep"
									? v.current
										? "Close and Keep Pinned ⌘W"
										: "Close and Keep Pinned"
									: v.closeAction === "Archive"
										? "Archive This Tab"
										: "Close Tab",
							)
						} else if (closeBtn !== undefined) {
							kit.remove(closeBtn)
							closeBtn = undefined
						}
					},
				}
			},
		},
	],
	[
		SplitTabRowItem.name,
		{
			create: (kit, fire) => {
				const node = kit.el("li", {
					class: `${NativeClass.tab} split-row`,
					"aria-label": "Split View",
				})
				const partsList = kit.el("ul", { class: "split-parts" })
				kit.append(node, partsList)
				const partNodes: Array<typeof node> = []
				let lastZone = ""
				let lastJson = ""
				return {
					node,
					set: (args) => {
						const decoded = decodeSplitRow(args)
						if (decoded._tag === "None") return
						const v = decoded.value
						const classes: string[] = [NativeClass.tab, "split-row"]
						if (v.active) classes.push("active")
						const dc = dropClassName(v.dropState)
						if (dc !== undefined) classes.push(dc)
						kit.attr(node, "class", classes.join(" "))
						kit.attr(node, "data-tab", v.firstTabId)

						if (v.zone !== lastZone) {
							lastZone = v.zone
							const accepts = dropOpts(
								v.zone === "Pinned" ? [TAB_DRAG, FOLDER_DRAG] : [TAB_DRAG],
							)
							kit.on(
								node,
								{
									dragover: (p, on) => fire("dragOver", boxOf(p), on),
									drop: (p, on) => fire("drop", dropOf(p), on),
								},
								{ dragover: accepts, drop: accepts },
							)
						}

						const json = JSON.stringify(v.members)
						if (json === lastJson) return
						lastJson = json
						for (const old of partNodes) kit.remove(old)
						partNodes.length = 0
						for (const m of v.members) {
							const pClasses: string[] = [NativeClass.splitPart]
							if (m.focused) pClasses.push(NativeClass.focused)
							if (m.lifted) pClasses.push("lifted")
							if (m.driven) pClasses.push("driven")
							if (m.loading) pClasses.push("loading")
							const li = kit.el("li", { class: pClasses.join(" "), draggable: "true" })
							kit.on(
								li,
								{
									dragstart: (_p, on) => fire("dragStart", { id: m.id }, on),
									dragend: (_p, on) => fire("dragEnd", {}, on),
									mouseup: (p, on) => {
										const mu = decodeMouseUp(p)
										return mu._tag === "Some" && mu.value.button === 1
											? fire("middleClick", { id: m.id }, on)
											: false
									},
									contextmenu: (p, on) =>
										fire("contextMenu", { id: m.id, ...pointOf(p) }, on),
								},
								{
									dragstart: dragOpts({ [TAB_DRAG]: m.id }),
									contextmenu: { preventDefault: true },
								},
							)
							const btn = kit.el("button", {
								type: "button",
								class: m.picked
									? `${NativeClass.tabSelect} ${NativeClass.inPicks}`
									: NativeClass.tabSelect,
								...DRAG_HANDLE,
								title: m.url,
								"aria-label": m.title,
								"aria-current": m.current ? "page" : undefined,
								"data-select-tab": m.id,
							})
							kit.append(btn, buildFavicon(kit, m.title, m.favicon))
							const titleEl = kit.el("span", { class: NativeClass.tabTitle })
							kit.append(titleEl, kit.text(m.title))
							kit.append(btn, titleEl)
							if (m.driven) {
								const agent = kit.el("span", {
									class: NativeClass.tabAgent,
									role: "img",
									title: "An agent is acting on this tab",
									"aria-label": "An agent is acting on this tab",
								})
								kit.append(
									agent,
									kit.el("span", { class: "agent-orb", "aria-hidden": "true" }),
								)
								kit.append(btn, agent)
							}
							kit.on(btn, {
								click: (p, on) => fire("select", { id: m.id, ...selectOf(p) }, on),
							})
							const closeBtn = kit.el("button", {
								type: "button",
								class: "tab-close",
								"aria-label": `Close ${m.title}`,
							})
							kit.append(
								closeBtn,
								kit.el("span", { class: "icon icon-close", "aria-hidden": "true" }),
							)
							kit.on(closeBtn, { click: (_p, on) => fire("close", { id: m.id }, on) })
							kit.append(li, btn)
							kit.append(li, closeBtn)
							partNodes.push(li)
							kit.append(partsList, li)
						}
					},
				}
			},
		},
	],
	[
		PinnedFolderItem.name,
		{
			create: (kit) => {
				const node = kit.el("li", { class: "pinned-folder" })
				return {
					node,
					set: (args) => {
						const decoded = decodeFolderItem(args)
						if (decoded._tag === "None") return
						const v = decoded.value
						const classes: string[] = ["pinned-folder"]
						if (v.collapsed) classes.push("collapsed")
						const dc = dropClassName(v.dropState)
						if (dc !== undefined) classes.push(dc)
						kit.attr(node, "class", classes.join(" "))
					},
				}
			},
		},
	],
	[
		PinnedFolderHeader.name,
		{
			create: (kit, fire) => {
				const node = kit.el("div", { class: "pinned-folder-header", draggable: "true" })
				const placed = trackPlaced(kit, node)
				let lastFolderId = ""
				let ownNode: typeof node | undefined
				let lastHeadKey = ""
				return {
					node,
					place: placed.place,
					set: (args) => {
						const decoded = decodeFolderHeader(args)
						if (decoded._tag === "None") return
						const v = decoded.value
						kit.attr(
							node,
							"class",
							v.dropInto ? "pinned-folder-header drop-into" : "pinned-folder-header",
						)
						kit.attr(node, "data-folder-header", v.folderId)
						if (v.folderId !== lastFolderId) {
							lastFolderId = v.folderId
							const accepts = dropOpts([TAB_DRAG, FOLDER_DRAG])
							kit.on(
								node,
								{
									dragstart: (_p, on) => fire("dragStart", {}, on),
									dragend: (_p, on) => fire("dragEnd", {}, on),
									dragover: (p, on) => fire("dragOver", boxOf(p), on),
									drop: (p, on) => fire("drop", dropOf(p), on),
									contextmenu: (p, on) => fire("contextMenu", pointOf(p), on),
									pointerenter: (_p, on) => fire("enter", {}, on),
									pointerleave: (_p, on) => fire("leave", {}, on),
								},
								{
									dragstart: dragOpts({ [FOLDER_DRAG]: v.folderId }),
									dragover: accepts,
									drop: accepts,
									contextmenu: { preventDefault: true },
								},
							)
						}
						const headKey = `${v.renaming ? "r" : "b"}|${v.collapsed ? "c" : "o"}|${v.name}`
						if (headKey === lastHeadKey) return
						lastHeadKey = headKey
						const prevOwn = ownNode
						const glyphName = v.collapsed ? "folder" : "folder-open"
						if (v.renaming) {
							const wrap = kit.el("span", { class: "pinned-folder-glyph" })
							kit.append(
								wrap,
								kit.el("span", { class: `icon icon-${glyphName}`, "aria-hidden": "true" }),
							)
							ownNode = wrap
						} else {
							const btn = kit.el("button", {
								type: "button",
								class: "pinned-folder-toggle",
								...DRAG_HANDLE,
								"aria-expanded": ariaFlag(!v.collapsed),
								title: v.name,
							})
							kit.append(
								btn,
								kit.el("span", { class: `icon icon-${glyphName}`, "aria-hidden": "true" }),
							)
							const nameSpan = kit.el("span", { class: NativeClass.pinnedFolderName })
							kit.append(nameSpan, kit.text(v.name))
							kit.append(btn, nameSpan)
							kit.on(btn, {
								click: (_p, on) => fire("toggle", {}, on),
								dblclick: (_p, on) => fire("rename", {}, on),
							})
							ownNode = btn
						}
						kit.append(node, ownNode, prevOwn ?? placed.first())
						if (prevOwn !== undefined) kit.remove(prevOwn)
					},
				}
			},
		},
	],
	[
		PinnedFolderBody.name,
		{
			create: (kit) => {
				const node = kit.el("div", { class: NativeClass.pinnedFolderBody })
				const clip = kit.el("div", { class: "pinned-folder-clip" })
				const ul = kit.el("ul", { class: "tabs pinned-folder-children" })
				kit.append(clip, ul)
				kit.append(node, clip)
				return {
					node,
					content: ul,
					set: (args) => {
						const decoded = decodeFolderBody(args)
						if (decoded._tag === "None") return
						const { collapsed } = decoded.value
						kit.attr(
							node,
							"class",
							collapsed
								? `${NativeClass.pinnedFolderBody} folded`
								: NativeClass.pinnedFolderBody,
						)
						kit.prop(node, "inert", collapsed)
					},
				}
			},
		},
	],
	[
		TabGroupItem.name,
		{
			create: (kit, fire) => {
				const node = kit.el("li", { class: "tab-group" })
				const header = kit.el("div", { class: NativeClass.tabGroupHeader })
				const toggle = kit.el("button", { type: "button", class: "tab-group-toggle" })
				kit.append(toggle, kit.el("span", { class: "tab-group-dot" }))
				const nameSpan = kit.el("span", { class: "tab-group-name" })
				const nameText = kit.text("")
				kit.append(nameSpan, nameText)
				const countSpan = kit.el("span", { class: "tab-group-count" })
				const countText = kit.text("")
				kit.append(countSpan, countText)
				kit.append(toggle, nameSpan)
				kit.append(toggle, countSpan)
				kit.on(toggle, { click: (_p, on) => fire("toggle", {}, on) })
				const close = kit.el("button", { type: "button", class: "tab-close" })
				kit.append(close, kit.el("span", { class: "icon icon-close", "aria-hidden": "true" }))
				kit.on(close, { click: (_p, on) => fire("close", {}, on) })
				kit.append(header, toggle)
				kit.append(header, close)
				kit.append(node, header)
				return {
					node,
					set: (args) => {
						const decoded = decodeTabGroup(args)
						if (decoded._tag === "None") return
						const v = decoded.value
						const cls = v.collapsed
							? `tab-group group-${v.color.toLowerCase()} collapsed`
							: `tab-group group-${v.color.toLowerCase()}`
						kit.attr(node, "class", cls)
						kit.attr(toggle, "aria-expanded", ariaFlag(!v.collapsed))
						kit.attr(
							toggle,
							"aria-label",
							`${v.name}, ${v.count} ${v.count === 1 ? "tab" : "tabs"}`,
						)
						kit.attr(toggle, "title", v.name)
						kit.setText(nameText, v.name)
						kit.setText(countText, String(v.count))
						kit.attr(close, "aria-label", `Close the tabs in ${v.name}`)
					},
				}
			},
		},
	],
	[
		LiveFolderList.name,
		{
			create: (kit) => ({
				node: kit.el("div", { class: "live-folders" }),
				set: () => {},
			}),
		},
	],
	[
		LiveFolderCard.name,
		{
			create: (kit, fire) => {
				const node = kit.el("div", { class: "live-folder" })
				kit.on(
					node,
					{ contextmenu: (p, on) => fire("contextMenu", pointOf(p), on) },
					{ contextmenu: { preventDefault: true } },
				)
				const header = kit.el("div", { class: "live-folder-header" })
				const toggle = kit.el("button", { type: "button", class: "live-folder-toggle" })
				kit.append(toggle, kit.el("span", { class: "icon icon-folder", "aria-hidden": "true" }))
				const nameSpan = kit.el("span", { class: "live-folder-name" })
				const nameText = kit.text("")
				kit.append(nameSpan, nameText)
				kit.append(toggle, nameSpan)
				kit.on(toggle, { click: (_p, on) => fire("toggle", {}, on) })
				kit.append(header, toggle)
				kit.append(node, header)
				let statusNode: typeof node | undefined
				let listNode: typeof node | undefined
				let lastJson = ""
				return {
					node,
					set: (args) => {
						const decoded = decodeLiveFolder(args)
						if (decoded._tag === "None") return
						const v = decoded.value
						const json = JSON.stringify(v)
						if (json === lastJson) return
						lastJson = json
						kit.attr(node, "class", v.collapsed ? "live-folder collapsed" : "live-folder")
						kit.attr(toggle, "aria-expanded", ariaFlag(!v.collapsed))
						kit.attr(toggle, "title", v.name)
						kit.setText(nameText, v.name)

						if (statusNode !== undefined) kit.remove(statusNode)
						if (v.status === "SignedOut") {
							const keyBtn = kit.el("button", {
								type: "button",
								class: "live-folder-key",
								"aria-label": "Sign in to GitHub",
								title: "Sign in to GitHub",
							})
							kit.append(
								keyBtn,
								kit.el("span", { class: "icon icon-key", "aria-hidden": "true" }),
							)
							kit.on(keyBtn, { click: (_p, on) => fire("connect", {}, on) })
							statusNode = keyBtn
						} else if (v.status === "Loading") {
							statusNode = kit.el("span", {
								class: "live-folder-spinner",
								role: "status",
								"aria-label": "Loading",
							})
						} else if (v.status === "Failed") {
							const failed = kit.el("span", {
								class: "live-folder-failed",
								role: "img",
								title: v.error ?? "Could not reach GitHub",
								"aria-label": "Could not reach GitHub",
							})
							kit.append(failed, kit.text("!"))
							statusNode = failed
						} else {
							const count = kit.el("span", { class: "live-folder-count" })
							kit.append(count, kit.text(String(v.items.length)))
							statusNode = count
						}
						kit.append(header, statusNode)

						if (listNode !== undefined) {
							kit.remove(listNode)
							listNode = undefined
						}
						if (!v.collapsed) {
							listNode = kit.el("ul", { class: "tabs live-folder-items" })
							for (const item of v.items) {
								const cls: string[] = [NativeClass.tab, "live-folder-item"]
								if (item.role === "Reviewer") cls.push("review")
								if (item.active) cls.push("active")
								if (item.draft) cls.push("draft")
								if (item.failing) cls.push("failing")
								const li = kit.el("li", { class: cls.join(" ") })
								const btn = kit.el("button", {
									type: "button",
									class: NativeClass.tabSelect,
									...DRAG_HANDLE,
									title: `${item.repository} #${item.number}${item.draft ? " (draft)" : ""}${item.role === "Reviewer" ? " · review requested" : ""}${item.failing ? " · checks failing" : ""}`,
									"aria-current": item.active ? "page" : undefined,
								})
								const glyphWrap = kit.el("span", { class: "live-folder-item-glyph" })
								kit.append(
									glyphWrap,
									kit.el("span", {
										class: "icon icon-pull-request",
										"aria-hidden": "true",
									}),
								)
								const titleEl = kit.el("span", { class: NativeClass.tabTitle })
								kit.append(titleEl, kit.text(item.title))
								kit.append(btn, glyphWrap)
								kit.append(btn, titleEl)
								kit.on(btn, { click: (_p, on) => fire("openItem", { url: item.url }, on) })
								kit.append(li, btn)
								kit.append(listNode, li)
							}
							if (v.emptyText !== null) {
								const emptyLi = kit.el("li", { class: "live-folder-empty" })
								kit.append(emptyLi, kit.text(v.emptyText))
								kit.append(listNode, emptyLi)
							}
							kit.append(node, listNode)
						}
					},
				}
			},
		},
	],
	[
		DragGhostCard.name,
		{
			create: (kit) => {
				const node = kit.el("div", { class: NativeClass.dragGhost, "aria-hidden": "true" })
				const parts: Array<typeof node> = []
				let lastJson = ""
				return {
					node,
					set: (args) => {
						const decoded = decodeDragGhost(args)
						if (decoded._tag === "None") return
						const v = decoded.value
						const json = JSON.stringify(v)
						if (json === lastJson) return
						lastJson = json
						kit.attr(
							node,
							"class",
							v.shape === "Tile"
								? `${NativeClass.dragGhost} ${NativeClass.dragGhostTile}`
								: NativeClass.dragGhost,
						)
						const nat = nativeAttributes({ favorites: String(v.favorites), matched: v.tabId })
						kit.attr(node, `${DECLARED}favorites`, nat[`${DECLARED}favorites`])
						kit.attr(node, `${DECLARED}matched`, nat[`${DECLARED}matched`])
						for (const old of parts) kit.remove(old)
						parts.length = 0
						const fav = buildFavicon(kit, v.title, v.favicon)
						parts.push(fav)
						kit.append(node, fav)
						if (v.shape === "Row") {
							const t = kit.el("span", { class: NativeClass.tabTitle })
							kit.append(t, kit.text(v.title))
							parts.push(t)
							kit.append(node, t)
							if (v.count > 1) {
								const c = kit.el("span", { class: "drag-ghost-count" })
								kit.append(c, kit.text(String(v.count)))
								parts.push(c)
								kit.append(node, c)
							}
						}
					},
				}
			},
		},
	],
]
