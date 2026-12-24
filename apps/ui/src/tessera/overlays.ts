/**
 * Tessera extensions for Bark's overlay menus, split drop target, Little Arc window and move menu.
 * Each extension keeps its native Rune classes and ARIA semantics while its owning screen is `barkScreen`.
 */
import type { View } from "@effect/ui"
import { UI } from "@mapletechlabs/tessera/ui"
import { Schema } from "effect"
import { ariaFlag } from "../aria.ts"
import { NativeClass, nativeAttributes } from "../native-contract.ts"
import type { Kit } from "./primitives.ts"

interface Drawing<N> {
	readonly node: N
	// BOUNDARY: an extension's `args` reach the host as a prop, untyped; each drawing decodes its own.
	readonly set: (args: unknown) => void
}

export type Fire = (
	event: string,
	payload?: unknown,
	onMessage?: (options: View.EventOptions) => void,
) => boolean

export interface Drawn {
	readonly create: <N>(kit: Kit<N>, fire: Fire) => Drawing<N>
}

const DropPoint = Schema.Struct({
	x: Schema.Finite,
	y: Schema.Finite,
	width: Schema.Finite,
	height: Schema.Finite,
})

const decodeDropPoint = Schema.decodeUnknownOption(DropPoint)
const decodePoint = Schema.decodeUnknownOption(Schema.Struct({ x: Schema.Finite, y: Schema.Finite }))
const decodeInputValue = Schema.decodeUnknownOption(Schema.Struct({ value: Schema.String }))
const decodeKey = Schema.decodeUnknownOption(
	Schema.Struct({ key: Schema.String, composing: Schema.optional(Schema.Boolean) }),
)

export const SplitDropOverlay = UI.extension({
	name: "bark.splitDropOverlay",
	props: Schema.Struct({
		open: Schema.Boolean,
		/** What the page says to a tab over it that would not land there. */
		hint: Schema.NullOr(Schema.String),
		card: Schema.NullOr(Schema.Struct({ title: Schema.String, snapshot: Schema.NullOr(Schema.String) })),
		preview: Schema.NullOr(
			Schema.Struct({ kind: Schema.Literals(["insert", "replace"]), label: Schema.String }),
		),
		accepts: Schema.String,
	}),
	events: {
		dragover: DropPoint,
		dragleave: Schema.Struct({}),
		drop: DropPoint,
	},
	platforms: ["web"],
})

const BarkMenuRowData = Schema.Union([
	Schema.TaggedStruct("Action", {
		label: Schema.String,
		enabled: Schema.Boolean,
		checked: Schema.NullOr(Schema.Boolean),
		highlighted: Schema.Boolean,
	}),
	Schema.TaggedStruct("Submenu", {
		label: Schema.String,
		enabled: Schema.Boolean,
		highlighted: Schema.Boolean,
	}),
	Schema.TaggedStruct("Header", {
		label: Schema.String,
	}),
	Schema.TaggedStruct("Separator", {}),
])

const BarkMenuColumnData = Schema.Struct({
	level: Schema.Int,
	left: Schema.Finite,
	top: Schema.Finite,
	height: Schema.Finite,
	rows: Schema.Array(BarkMenuRowData),
})

export const BarkMenuOverlay = UI.extension({
	name: "bark.menuOverlay",
	props: Schema.Struct({
		open: Schema.Boolean,
		leaving: Schema.Boolean,
		label: Schema.String,
		columns: Schema.Array(BarkMenuColumnData),
		reveal: Schema.NullOr(Schema.Struct({ level: Schema.Int, index: Schema.Int, rev: Schema.Int })),
	}),
	events: {
		dismiss: Schema.Struct({}),
		hoverRow: Schema.Struct({ level: Schema.Int, index: Schema.Int }),
		leaveRow: Schema.Struct({ level: Schema.Int }),
		clickRow: Schema.Struct({ level: Schema.Int, index: Schema.Int }),
	},
	platforms: ["web"],
})

const NewMenuRowData = Schema.Struct({
	id: Schema.String,
	index: Schema.Int,
	glyph: Schema.String,
	title: Schema.String,
	enabled: Schema.Boolean,
	highlighted: Schema.Boolean,
	keys: Schema.NullOr(Schema.Array(Schema.String)),
})

export const NewMenuOverlay = UI.extension({
	name: "bark.newMenuOverlay",
	props: Schema.Struct({
		open: Schema.Boolean,
		leaving: Schema.Boolean,
		groups: Schema.Array(Schema.Array(NewMenuRowData)),
	}),
	events: {
		dismiss: Schema.Struct({}),
		clickRow: Schema.Struct({ id: Schema.String }),
		hoverRow: Schema.Struct({ index: Schema.Int }),
		leaveRow: Schema.Struct({}),
	},
	platforms: ["web"],
})

const LittleMoveRowData = Schema.Struct({
	id: Schema.String,
	letter: Schema.String,
	name: Schema.String,
	highlighted: Schema.Boolean,
})

export const LittleMoveCard = UI.extension({
	name: "bark.littleMoveCard",
	props: Schema.Struct({
		search: Schema.String,
		rows: Schema.Array(LittleMoveRowData),
		focusRev: Schema.Int,
	}),
	events: {
		input: Schema.Struct({ value: Schema.String }),
		key: Schema.Struct({ key: Schema.String }),
		hoverRow: Schema.Struct({ index: Schema.Int }),
		clickRow: Schema.Struct({ id: Schema.String }),
	},
	platforms: ["web"],
})

const LittleArcModData = Schema.Struct({
	id: Schema.String,
	name: Schema.String,
	profile: Schema.String,
	key: Schema.String,
	width: Schema.Finite,
	commandId: Schema.NullOr(Schema.String),
	commandTitle: Schema.NullOr(Schema.String),
})

const LittleArcToastData = Schema.Struct({
	id: Schema.Finite,
	glyph: Schema.String,
	text: Schema.String,
})

export const LittleArcChrome = UI.extension({
	name: "bark.littleArcChrome",
	props: Schema.Struct({
		page: Schema.NullOr(
			Schema.Struct({
				drawnOwnButtons: Schema.Boolean,
				canGoBack: Schema.Boolean,
				canGoForward: Schema.Boolean,
				loading: Schema.Boolean,
				favicon: Schema.NullOr(Schema.String),
				letter: Schema.String,
				title: Schema.String,
				address: Schema.String,
				saying: Schema.Boolean,
				copied: Schema.Boolean,
				moveOpen: Schema.Boolean,
				openInShortcut: Schema.String,
				openInBarkShortcut: Schema.String,
				openInBarkKeys: Schema.Array(Schema.String),
				said: Schema.NullOr(LittleArcToastData),
				mods: Schema.Array(LittleArcModData),
			}),
		),
	}),
	events: {
		back: Schema.Struct({}),
		forward: Schema.Struct({}),
		reload: Schema.Struct({}),
		copyLink: Schema.Struct({}),
		openIn: Schema.Struct({}),
		openInBark: Schema.Struct({}),
		clickMod: Schema.Struct({ id: Schema.String, command: Schema.String }),
	},
	platforms: ["web"],
})

export const FolderPreviewOverlay = UI.extension({
	name: "bark.folderPreviewOverlay",
	props: Schema.Struct({
		open: Schema.Boolean,
		leaving: Schema.Boolean,
		name: Schema.String,
		query: Schema.String,
		highlighted: Schema.Int,
		focusRev: Schema.Int,
		reveal: Schema.NullOr(Schema.Struct({ index: Schema.Int, rev: Schema.Int })),
		rows: Schema.Array(
			Schema.Struct({
				id: Schema.String,
				title: Schema.String,
				url: Schema.String,
				favicon: Schema.NullOr(Schema.String),
				letter: Schema.String,
			}),
		),
	}),
	events: {
		pressOutside: Schema.Struct({}),
		leavePreview: Schema.Struct({}),
		enterPreview: Schema.Struct({}),
		clickFolder: Schema.Struct({}),
		rightClickFolder: Schema.Struct({ x: Schema.Finite, y: Schema.Finite }),
		enterCard: Schema.Struct({}),
		pressQuery: Schema.Struct({}),
		inputQuery: Schema.Struct({ value: Schema.String }),
		keyQuery: Schema.Struct({ key: Schema.String }),
		hoverRow: Schema.Struct({ index: Schema.Int, x: Schema.Finite, y: Schema.Finite }),
		clickRow: Schema.Struct({ id: Schema.String }),
	},
	platforms: ["web"],
})

const splitDrop = Schema.decodeUnknownOption(SplitDropOverlay.props)
const barkMenu = Schema.decodeUnknownOption(BarkMenuOverlay.props)
const newMenu = Schema.decodeUnknownOption(NewMenuOverlay.props)
const littleMove = Schema.decodeUnknownOption(LittleMoveCard.props)
const littleArc = Schema.decodeUnknownOption(LittleArcChrome.props)
const folderPreview = Schema.decodeUnknownOption(FolderPreviewOverlay.props)

/** A menu column and its rows as drawn, leaving out which row is highlighted. */
const menuColumnKey = (label: string, col: typeof BarkMenuColumnData.Type) =>
	JSON.stringify([
		label,
		col.level,
		col.left,
		col.top,
		col.height,
		col.rows.map((row) => ("highlighted" in row ? { ...row, highlighted: false } : row)),
	])

/** The New menu's rows as drawn, leaving out which row is highlighted. */
const newMenuRowsKey = (groups: ReadonlyArray<ReadonlyArray<typeof NewMenuRowData.Type>>) =>
	JSON.stringify(groups.map((group) => group.map((row) => ({ ...row, highlighted: false }))))

/** The Little Arc space picker's rows as drawn, leaving out which row is highlighted. */
const littleMoveRowsKey = (rows: ReadonlyArray<typeof LittleMoveRowData.Type>) =>
	JSON.stringify(rows.map((row) => ({ ...row, highlighted: false })))

/** A folder preview's list state as drawn, leaving out which row is highlighted. */
const folderPreviewRowsKey = (
	name: string,
	hasQuery: boolean,
	rows: ReadonlyArray<{
		readonly id: string
		readonly title: string
		readonly url: string
		readonly favicon: string | null
		readonly letter: string
	}>,
) => JSON.stringify([name, rows.length === 0 ? hasQuery : rows])

const clearChildren = <N>(kit: Kit<N>, list: Array<N>) => {
	for (const each of list) kit.remove(each)
	list.length = 0
}

export const overlayExtensions: ReadonlyArray<readonly [string, Drawn]> = [
	[
		SplitDropOverlay.name,
		{
			create: (kit, fire) => {
				const node = kit.el("div", { class: "split-drop" })
				let card: { node: typeof node; title: typeof node; image: typeof node } | undefined
				let hint: { node: typeof node; label: typeof node } | undefined
				let preview: { node: typeof node; label: typeof node } | undefined
				let surfaceNode: typeof node | undefined
				let accepts = ""
				return {
					node,
					set: (args) => {
						const decoded = splitDrop(args)
						if (decoded._tag === "None") return
						const v = decoded.value
						kit.attr(node, "class", v.open ? "split-drop open" : "split-drop")
						// Keep the same picture mounted across the free and snapped poses. Its title
						// stays underneath while the snapshot loads, or when none is available.
						if (v.open && v.card) {
							if (!card) {
								card = {
									node: kit.el("div", {
										class: NativeClass.splitDropCard,
										"aria-hidden": "true",
									}),
									title: kit.text(v.card.title),
									image: kit.el("img", { class: NativeClass.splitDropImage, alt: "" }),
								}
								kit.append(card.node, card.title)
								kit.append(card.node, card.image)
								kit.append(node, card.node, hint?.node ?? preview?.node ?? surfaceNode)
							} else kit.setText(card.title, v.card.title)
							kit.attr(card.image, "src", v.card.snapshot ?? undefined)
						} else if (card) {
							kit.remove(card.node)
							card = undefined
						}
						if (!v.open) {
							if (hint !== undefined) {
								kit.remove(hint.node)
								hint = undefined
							}
							if (preview !== undefined) {
								kit.remove(preview.node)
								preview = undefined
							}
							if (surfaceNode !== undefined) {
								kit.remove(surfaceNode)
								surfaceNode = undefined
							}
							return
						}
						if (v.hint !== null) {
							if (hint === undefined) {
								hint = {
									node: kit.el("p", { class: "split-drop-hint" }),
									label: kit.text(v.hint),
								}
								kit.append(hint.node, hint.label)
								kit.append(node, hint.node, preview?.node ?? surfaceNode)
							} else kit.setText(hint.label, v.hint)
						} else if (hint !== undefined) {
							kit.remove(hint.node)
							hint = undefined
						}
						if (v.preview !== null) {
							const cls = `${NativeClass.splitDropPreview} ${v.preview.kind}`
							if (preview === undefined) {
								preview = {
									node: kit.el("div", { class: cls, role: "status" }),
									label: kit.text(v.preview.label),
								}
								kit.append(preview.node, preview.label)
								kit.append(node, preview.node, surfaceNode)
							} else {
								kit.attr(preview.node, "class", cls)
								kit.setText(preview.label, v.preview.label)
							}
						} else if (preview !== undefined) {
							kit.remove(preview.node)
							preview = undefined
						}
						if (surfaceNode === undefined || accepts !== v.accepts) {
							if (surfaceNode !== undefined) kit.remove(surfaceNode)
							accepts = v.accepts
							surfaceNode = kit.el("div", { class: NativeClass.splitDropSurface })
							// SAFETY: `Html.Host` extends `View.EventOptions` for `drop` with `accepts`/`dropEffect`.
							const dropOpts = {
								accepts: [v.accepts],
								dropEffect: "move",
								preventDefault: "always",
							} as unknown as View.EventOptions
							kit.on(
								surfaceNode,
								{
									dragover: (payload, onMessage) => {
										const pt = decodeDropPoint(payload)
										return pt._tag === "Some"
											? fire("dragover", pt.value, onMessage)
											: false
									},
									dragleave: (_payload, onMessage) => fire("dragleave", {}, onMessage),
									drop: (payload, onMessage) => {
										const pt = decodeDropPoint(payload)
										return pt._tag === "Some" ? fire("drop", pt.value, onMessage) : false
									},
								},
								{ drop: dropOpts },
							)
							kit.append(node, surfaceNode)
						}
					},
				}
			},
		},
	],
	[
		BarkMenuOverlay.name,
		{
			create: (kit, fire) => {
				const node = kit.el("div", { class: NativeClass.barkMenuLayer })
				let backdrop: typeof node | undefined
				/** The columns drawn, by level. */
				const columns: Array<{ key: string; node: typeof node; rows: Map<number, typeof node> }> = []
				const dropColumns = (from: number) => {
					for (const column of columns.splice(from)) kit.remove(column.node)
				}
				let lastRevealRev = -1
				const reveal = (at: { level: number; index: number; rev: number } | null) => {
					if (at === null || at.rev === lastRevealRev) return
					lastRevealRev = at.rev
					const target = columns[at.level]?.rows.get(at.index)
					if (target !== undefined)
						kit.later(() => kit.html.scrollIntoView(kit.element(target), { block: "nearest" }))
				}
				const rowClass = (highlighted: boolean) =>
					highlighted ? `${NativeClass.barkMenuRow} highlighted` : NativeClass.barkMenuRow
				return {
					node,
					set: (args) => {
						const decoded = barkMenu(args)
						if (decoded._tag === "None") return
						const v = decoded.value
						if (!v.open) {
							kit.attr(node, "class", NativeClass.barkMenuLayer)
							if (backdrop !== undefined) {
								kit.remove(backdrop)
								backdrop = undefined
							}
							dropColumns(0)
							return
						}
						kit.attr(
							node,
							"class",
							v.leaving
								? `${NativeClass.barkMenuLayer} ${NativeClass.leaving}`
								: NativeClass.barkMenuLayer,
						)
						if (backdrop === undefined) {
							backdrop = kit.el("div", { class: NativeClass.barkMenuBackdrop })
							kit.on(
								backdrop,
								{
									pointerdown: (_payload, onMessage) => fire("dismiss", {}, onMessage),
									contextmenu: (_payload, onMessage) => fire("dismiss", {}, onMessage),
								},
								{ contextmenu: { preventDefault: true } },
							)
							kit.append(node, backdrop)
						}
						// A column keeps its node while all but its highlight holds, so a submenu opening or closing
						// leaves the others alone. Made anew, a column plays its entrance again over its own exit,
						// and Rune hears the pointer leave the old row and enter the new one, which moves the
						// highlight and makes the rows anew again, and a press on a row is let go on a part that
						// is no longer there, which is no click.
						for (const [level, col] of v.columns.entries()) {
							const key = menuColumnKey(v.label, col)
							const drawn = columns[level]
							if (drawn?.key === key) {
								for (const [index, row] of col.rows.entries()) {
									const btn = drawn.rows.get(index)
									if (
										btn === undefined ||
										(row._tag !== "Action" && row._tag !== "Submenu")
									)
										continue
									kit.attr(btn, "class", rowClass(row.highlighted))
									if (row._tag === "Submenu")
										kit.attr(btn, "aria-expanded", ariaFlag(row.highlighted))
								}
								continue
							}
							dropColumns(level)
							const rows = new Map<number, typeof node>()
							const colNode = kit.el("div", {
								class:
									col.level > 0 ? `${NativeClass.barkMenu} submenu` : NativeClass.barkMenu,
								role: "menu",
								"data-height": String(col.height),
								"data-left": String(col.left),
								"data-top": String(col.top),
								"aria-label": v.label,
							})
							for (const [index, row] of col.rows.entries()) {
								if (row._tag === "Header") {
									const hdr = kit.el("div", {
										class: "bark-menu-header",
										role: "presentation",
									})
									kit.append(hdr, kit.text(row.label))
									kit.append(colNode, hdr)
								} else if (row._tag === "Separator") {
									kit.append(
										colNode,
										kit.el("hr", { class: "bark-menu-rule", role: "separator" }),
									)
								} else {
									const checked = row._tag === "Action" ? row.checked : null
									const submenu = row._tag === "Submenu"
									const btn = kit.el("button", {
										type: "button",
										class: rowClass(row.highlighted),
										role: checked === null ? "menuitem" : "menuitemradio",
										tabindex: "-1",
										"aria-checked": checked === null ? undefined : ariaFlag(checked),
										"aria-haspopup": submenu ? "menu" : undefined,
										"aria-expanded": submenu ? ariaFlag(row.highlighted) : undefined,
										disabled: row.enabled ? undefined : "",
									})
									const checkSpan = kit.el("span", { class: "bark-menu-check" })
									if (checked === true)
										kit.append(
											checkSpan,
											kit.el("span", {
												class: "icon icon-check",
												"aria-hidden": "true",
											}),
										)
									const labelSpan = kit.el("span", { class: "bark-menu-label" })
									kit.append(labelSpan, kit.text(row.label))
									kit.append(btn, checkSpan)
									kit.append(btn, labelSpan)
									if (submenu)
										kit.append(
											btn,
											kit.el("span", {
												class: "icon icon-chevron-right",
												"aria-hidden": "true",
											}),
										)
									kit.on(btn, {
										pointerenter: () => fire("hoverRow", { level: col.level, index }),
										pointerleave: () => fire("leaveRow", { level: col.level }),
										click: (_payload, onMessage) =>
											row.enabled
												? fire("clickRow", { level: col.level, index }, onMessage)
												: false,
									})
									rows.set(index, btn)
									kit.append(colNode, btn)
								}
							}
							columns.push({ key, node: colNode, rows })
							kit.append(node, colNode)
						}
						dropColumns(v.columns.length)
						reveal(v.reveal)
					},
				}
			},
		},
	],
	[
		NewMenuOverlay.name,
		{
			create: (kit, fire) => {
				const node = kit.el("div", { class: NativeClass.newMenuLayer })
				let backdrop: typeof node | undefined
				let card: typeof node | undefined
				const rows: Array<typeof node> = []
				const rowNodes = new Map<number, typeof node>()
				let drawnRows = ""
				const rowClass = (highlighted: boolean) =>
					highlighted ? `${NativeClass.newMenuRow} highlighted` : NativeClass.newMenuRow
				return {
					node,
					set: (args) => {
						const decoded = newMenu(args)
						if (decoded._tag === "None") return
						const v = decoded.value
						if (!v.open) {
							kit.attr(node, "class", NativeClass.newMenuLayer)
							if (backdrop !== undefined) {
								kit.remove(backdrop)
								backdrop = undefined
							}
							if (card !== undefined) {
								kit.remove(card)
								card = undefined
							}
							rows.length = 0
							rowNodes.clear()
							drawnRows = ""
							return
						}
						kit.attr(
							node,
							"class",
							v.leaving
								? `${NativeClass.newMenuLayer} ${NativeClass.leaving}`
								: NativeClass.newMenuLayer,
						)
						if (backdrop === undefined) {
							backdrop = kit.el("div", { class: NativeClass.siteBackdrop })
							kit.on(backdrop, {
								pointerdown: (_payload, onMessage) => fire("dismiss", {}, onMessage),
							})
							kit.append(node, backdrop)
						}
						if (card === undefined) {
							card = kit.el("div", {
								class: NativeClass.newMenu,
								role: "menu",
								"aria-label": "New",
							})
							kit.append(node, card)
						}
						kit.attr(card, "inert", v.leaving ? "" : undefined)
						const next = newMenuRowsKey(v.groups)
						if (next === drawnRows) {
							for (const group of v.groups)
								for (const row of group) {
									const btn = rowNodes.get(row.index)
									if (btn !== undefined) kit.attr(btn, "class", rowClass(row.highlighted))
								}
							return
						}
						drawnRows = next
						clearChildren(kit, rows)
						rowNodes.clear()
						for (const [groupIndex, group] of v.groups.entries()) {
							if (groupIndex > 0) {
								const rule = kit.el("hr", { class: "new-menu-rule", role: "separator" })
								rows.push(rule)
								kit.append(card, rule)
							}
							for (const row of group) {
								const btn = kit.el("button", {
									type: "button",
									class: rowClass(row.highlighted),
									role: "menuitem",
									tabindex: "-1",
									disabled: row.enabled ? undefined : "",
								})
								kit.append(
									btn,
									kit.el("span", {
										class: `icon icon-${row.glyph}`,
										"aria-hidden": "true",
									}),
								)
								const titleSpan = kit.el("span", { class: "new-menu-title" })
								kit.append(titleSpan, kit.text(row.title))
								kit.append(btn, titleSpan)
								if (row.keys !== null) {
									const kbd = kit.el("kbd", { class: "new-menu-shortcut" })
									for (const cap of row.keys) {
										const s = kit.el("span")
										kit.append(s, kit.text(cap))
										kit.append(kbd, s)
									}
									kit.append(btn, kbd)
								}
								kit.on(btn, {
									click: (_payload, onMessage) =>
										row.enabled ? fire("clickRow", { id: row.id }, onMessage) : false,
									pointerenter: () => fire("hoverRow", { index: row.index }),
									pointerleave: () => fire("leaveRow", {}),
								})
								rows.push(btn)
								rowNodes.set(row.index, btn)
								kit.append(card, btn)
							}
						}
					},
				}
			},
		},
	],
	[
		LittleMoveCard.name,
		{
			create: (kit, fire) => {
				const node = kit.el("div", { class: "little-move", role: "menu", "aria-label": "Open in" })
				const searchWrap = kit.el("div", { class: "little-move-search" })
				kit.append(searchWrap, kit.el("span", { class: "icon icon-search", "aria-hidden": "true" }))
				const input = kit.el("input", {
					type: "text",
					"aria-label": "Search Spaces",
					placeholder: "Search Spaces…",
					spellcheck: "false",
					autocomplete: "off",
				})
				kit.prop(input, "value", "")
				kit.on(
					input,
					{
						input: (payload, onMessage) => {
							const v = decodeInputValue(payload)
							return v._tag === "Some"
								? fire("input", { value: v.value.value }, onMessage)
								: false
						},
						keydown: (payload, onMessage) => {
							const k = decodeKey(payload)
							if (
								k._tag === "None" ||
								k.value.composing === true ||
								!["Enter", "Escape", "ArrowUp", "ArrowDown"].includes(k.value.key)
							)
								return false
							return fire("key", { key: k.value.key }, onMessage)
						},
					},
					{ keydown: { preventDefault: true } },
				)
				kit.append(searchWrap, input)
				kit.append(node, searchWrap)
				let body: typeof node | undefined
				let rowNodes: Array<typeof node> = []
				let drawnRows = ""
				let lastFocusRev = 0
				const rowClass = (highlighted: boolean) =>
					highlighted ? "little-move-row highlighted" : "little-move-row"
				return {
					node,
					set: (args) => {
						const decoded = littleMove(args)
						if (decoded._tag === "None") return
						const v = decoded.value
						kit.prop(input, "value", v.search)
						if (v.focusRev !== lastFocusRev) {
							lastFocusRev = v.focusRev
							kit.later(() => kit.html.focus(kit.element(input), { preventScroll: false }))
						}
						const next = littleMoveRowsKey(v.rows)
						if (next === drawnRows) {
							for (const [index, row] of v.rows.entries()) {
								const btn = rowNodes[index]
								if (btn !== undefined) kit.attr(btn, "class", rowClass(row.highlighted))
							}
							return
						}
						drawnRows = next
						if (body !== undefined) kit.remove(body)
						rowNodes = []
						if (v.rows.length === 0) {
							body = kit.el("div", { class: "little-move-empty" })
							kit.append(body, kit.text("No results"))
						} else {
							body = kit.el("div", { class: "little-move-list" })
							for (const [index, row] of v.rows.entries()) {
								const btn = kit.el("button", {
									type: "button",
									role: "menuitem",
									class: rowClass(row.highlighted),
								})
								const tile = kit.el("span", {
									class: "little-move-tile",
									"aria-hidden": "true",
								})
								kit.append(tile, kit.text(row.letter))
								const name = kit.el("span", { class: "little-move-name" })
								kit.append(name, kit.text(row.name))
								kit.append(btn, tile)
								kit.append(btn, name)
								kit.on(btn, {
									pointerenter: () => fire("hoverRow", { index }),
									click: (_payload, onMessage) =>
										fire("clickRow", { id: row.id }, onMessage),
								})
								rowNodes.push(btn)
								kit.append(body, btn)
							}
						}
						kit.append(node, body)
					},
				}
			},
		},
	],
	[
		LittleArcChrome.name,
		{
			create: (kit, fire) => {
				const node = kit.el("div", { class: NativeClass.littleArc })
				kit.append(node, kit.el("div", { class: "backdrop" }))
				let toolbar: typeof node | undefined
				let modKeySig = ""
				let modStripNode: typeof node | undefined
				let lastToastId: number | null = null
				return {
					node,
					set: (args) => {
						const decoded = littleArc(args)
						if (decoded._tag === "None") return
						const page = decoded.value.page
						if (page === null) {
							if (toolbar !== undefined) {
								kit.remove(toolbar)
								toolbar = undefined
								modStripNode = undefined
								modKeySig = ""
								lastToastId = null
							}
							return
						}
						const nextModSig = page.mods.map((m) => `${m.key}:${m.commandId ?? ""}`).join("|")
						if (toolbar !== undefined && nextModSig !== modKeySig) {
							kit.remove(toolbar)
							toolbar = undefined
							modStripNode = undefined
						}
						if (toolbar !== undefined) kit.remove(toolbar)
						modKeySig = nextModSig
						toolbar = kit.el("div", { class: "little-arc-toolbar" })
						if (!page.drawnOwnButtons)
							kit.append(toolbar, kit.el("div", { class: "traffic-lights" }))
						const iconBtn = (
							glyphName: string,
							label: string,
							event: string,
							opts?: {
								disabled?: boolean
								extraClass?: string
								attrs?: Record<string, string | undefined>
								spark?: boolean
							},
						) => {
							const btn = kit.el("button", {
								type: "button",
								class: opts?.extraClass ? `icon-button ${opts.extraClass}` : "icon-button",
								title: label,
								"aria-label": label,
								disabled: opts?.disabled ? "" : undefined,
								...opts?.attrs,
							})
							kit.append(
								btn,
								kit.el("span", { class: `icon icon-${glyphName}`, "aria-hidden": "true" }),
							)
							if (opts?.spark) {
								const spark = kit.el("span", {
									class: NativeClass.spark,
									"aria-hidden": "true",
								})
								for (let i = 0; i < 8; i++) kit.append(spark, kit.el("span"))
								kit.append(btn, spark)
							}
							kit.on(btn, {
								click: (_payload, onMessage) =>
									opts?.disabled ? false : fire(event, {}, onMessage),
							})
							return btn
						}
						kit.append(toolbar, iconBtn("back", "Back", "back", { disabled: !page.canGoBack }))
						kit.append(
							toolbar,
							iconBtn("forward", "Forward", "forward", { disabled: !page.canGoForward }),
						)
						kit.append(
							toolbar,
							iconBtn("reload", "Reload", "reload", {
								extraClass: page.loading ? "loading" : undefined,
							}),
						)
						const site = kit.el("div", {
							class: page.saying ? "little-arc-site saying" : "little-arc-site",
						})
						const pageRow = kit.el("div", { class: NativeClass.littleArcPage })
						if (page.favicon === null) {
							const ph = kit.el("span", { class: "favicon placeholder", "aria-hidden": "true" })
							kit.append(ph, kit.text(page.letter))
							kit.append(pageRow, ph)
						} else {
							kit.append(
								pageRow,
								kit.el("img", { class: NativeClass.favicon, src: page.favicon, alt: "" }),
							)
						}
						const titleSpan = kit.el("span", { class: "little-arc-title" })
						kit.append(titleSpan, kit.text(page.title || page.address))
						kit.append(pageRow, titleSpan)
						if (page.title !== "") {
							const addrSpan = kit.el("span", { class: "little-arc-address" })
							kit.append(addrSpan, kit.text(page.address))
							kit.append(pageRow, addrSpan)
						}
						kit.append(site, pageRow)
						const saidWrap = kit.el("div", {
							class: NativeClass.littleArcSaid,
							role: "status",
							"aria-live": "polite",
						})
						if (page.said !== null) {
							lastToastId = page.said.id
							const toastEl = kit.el("div", { class: NativeClass.littleArcToast })
							kit.append(
								toastEl,
								kit.el("span", {
									class: `icon icon-${page.said.glyph}`,
									"aria-hidden": "true",
								}),
							)
							const toastText = kit.el("span", { class: "toast-text" })
							kit.append(toastText, kit.text(page.said.text))
							kit.append(toastEl, toastText)
							kit.append(saidWrap, toastEl)
						} else if (lastToastId !== null) {
							lastToastId = null
						}
						kit.append(site, saidWrap)
						kit.append(toolbar, site)
						if (page.mods.length > 0) {
							if (modStripNode === undefined) {
								modStripNode = kit.el("div", {
									class: "mod-strip",
									"aria-label": "Bark mods",
								})
								for (const mod of page.mods) {
									const compact = kit.el("div", {
										class: "mod-compact",
										title: mod.name,
										"bark-style": JSON.stringify({
											layout: "row",
											expand: false,
											radius: 7,
											background: "key",
										}),
									})
									const frameEl = kit.el("div", {
										class: "mod-widget mod-widget-littleArc",
										"data-mod": mod.id,
										"data-surface": "littleArc",
										"data-command": "",
										"data-profile": mod.profile,
										"data-width": String(mod.width),
										"data-height": "28",
									})
									kit.append(compact, frameEl)
									if (mod.commandId !== null && mod.commandTitle !== null) {
										const title = `Pop out ${mod.commandTitle}`
										const expandBtn = kit.el("button", {
											type: "button",
											class: "mod-expand",
											"aria-label": title,
											title,
										})
										kit.append(
											expandBtn,
											kit.el("span", {
												class: "icon icon-expand",
												"aria-hidden": "true",
											}),
										)
										const cmdId = mod.commandId
										kit.on(expandBtn, {
											click: (_payload, onMessage) =>
												fire("clickMod", { id: mod.id, command: cmdId }, onMessage),
										})
										kit.append(compact, expandBtn)
									}
									kit.append(modStripNode, compact)
								}
							}
							kit.append(toolbar, modStripNode)
						}
						kit.append(
							toolbar,
							iconBtn(page.copied ? "check" : "link", "Copy Link", "copyLink", {
								spark: page.copied,
							}),
						)
						kit.append(
							toolbar,
							iconBtn("chevron-down", "Open in…", "openIn", {
								extraClass: page.moveOpen ? "active" : undefined,
								attrs: {
									"aria-haspopup": "menu",
									"aria-expanded": page.moveOpen ? "true" : "false",
									"aria-keyshortcuts": page.openInShortcut,
								},
							}),
						)
						const openBtn = kit.el("button", {
							type: "button",
							class: "little-arc-open",
							title: "Move this page into Bark's window as a tab",
							"aria-keyshortcuts": page.openInBarkShortcut,
						})
						const openLabel = kit.el("span")
						kit.append(openLabel, kit.text("Open in Bark"))
						kit.append(openBtn, openLabel)
						const keysSpan = kit.el("span", { class: "little-arc-keys", "aria-hidden": "true" })
						for (const key of page.openInBarkKeys) {
							const kbd = kit.el("kbd")
							kit.append(kbd, kit.text(key))
							kit.append(keysSpan, kbd)
						}
						kit.append(openBtn, keysSpan)
						kit.on(openBtn, { click: (_payload, onMessage) => fire("openInBark", {}, onMessage) })
						kit.append(toolbar, openBtn)
						kit.append(node, toolbar)
					},
				}
			},
		},
	],
	[
		FolderPreviewOverlay.name,
		{
			create: (kit, fire) => {
				const node = kit.el("div")
				let outside: typeof node | undefined
				let anchor: typeof node | undefined
				let card: typeof node | undefined
				let input: typeof node | undefined
				let listArea: typeof node | undefined
				let rowNodes: Array<typeof node> = []
				let drawnRows = ""
				let lastFocusRev = 0
				let lastRevealRev = -1
				const PREVIEW_KEYS = new Set(["ArrowDown", "ArrowUp", "Enter", "Escape"])
				const reveal = (at: { index: number; rev: number } | null) => {
					if (at === null || at.rev === lastRevealRev) return
					lastRevealRev = at.rev
					const target = rowNodes[at.index]
					if (target !== undefined)
						kit.later(() => kit.html.scrollIntoView(kit.element(target), { block: "nearest" }))
				}
				const rowClass = (lit: boolean) => (lit ? "fp-row highlighted" : "fp-row")
				return {
					node,
					set: (args) => {
						const decoded = folderPreview(args)
						if (decoded._tag === "None") return
						const v = decoded.value
						if (!v.open) {
							kit.attr(node, "class", undefined)
							if (outside !== undefined) {
								kit.remove(outside)
								outside = undefined
							}
							if (anchor !== undefined) {
								kit.remove(anchor)
								anchor = undefined
							}
							if (card !== undefined) {
								kit.remove(card)
								card = undefined
							}
							input = undefined
							listArea = undefined
							rowNodes = []
							drawnRows = ""
							return
						}
						kit.attr(node, "class", v.leaving ? NativeClass.leaving : undefined)
						if (outside === undefined) {
							outside = kit.el("div", { class: "fp-outside" })
							kit.on(outside, {
								pointerdown: (_payload, onMessage) => fire("pressOutside", {}, onMessage),
								pointerenter: () => fire("leavePreview", {}),
							})
							kit.append(node, outside)
						}
						if (anchor === undefined) {
							anchor = kit.el("button", { type: "button", class: "fp-anchor", tabindex: "-1" })
							kit.on(
								anchor,
								{
									pointerenter: () => fire("enterPreview", {}),
									pointerleave: () => fire("leavePreview", {}),
									click: (_payload, onMessage) => fire("clickFolder", {}, onMessage),
									contextmenu: (payload, onMessage) => {
										const pt = decodePoint(payload)
										return pt._tag === "Some"
											? fire("rightClickFolder", pt.value, onMessage)
											: false
									},
								},
								{ contextmenu: { preventDefault: true } },
							)
							kit.append(node, anchor)
						}
						kit.attr(anchor, "aria-label", `Open ${v.name}`)
						if (card === undefined) {
							card = kit.el("div", { class: NativeClass.folderPreview, role: "dialog" })
							kit.on(card, {
								pointerenter: () => fire("enterCard", {}),
								pointerleave: () => fire("leavePreview", {}),
							})
							const searchWrap = kit.el("div", { class: "fp-search" })
							kit.append(
								searchWrap,
								kit.el("span", { class: "icon icon-search", "aria-hidden": "true" }),
							)
							input = kit.el("input", {
								type: "text",
								role: "combobox",
								"aria-autocomplete": "list",
								"aria-expanded": "true",
								"aria-controls": "fp-rows",
								placeholder: "Search…",
								spellcheck: "false",
								autocomplete: "off",
							})
							kit.prop(input, "value", "")
							kit.on(
								input,
								{
									pointerdown: () => fire("pressQuery", {}),
									input: (payload, onMessage) => {
										const iv = decodeInputValue(payload)
										return iv._tag === "Some"
											? fire("inputQuery", { value: iv.value.value }, onMessage)
											: false
									},
									keydown: (payload, onMessage) => {
										const k = decodeKey(payload)
										if (
											k._tag === "None" ||
											k.value.composing === true ||
											!PREVIEW_KEYS.has(k.value.key)
										)
											return false
										return fire("keyQuery", { key: k.value.key }, onMessage)
									},
								},
								{ keydown: { preventDefault: true } },
							)
							kit.append(searchWrap, input)
							kit.append(card, searchWrap)
							kit.append(node, card)
						}
						kit.attr(card, "aria-label", v.name)
						kit.attr(card, "data-rows", String(v.rows.length))
						kit.attr(card, "inert", v.leaving ? "" : undefined)
						if (input !== undefined) {
							kit.attr(input, "aria-label", `Search ${v.name}`)
							kit.attr(
								input,
								"aria-activedescendant",
								v.rows.length === 0 ? undefined : `fp-row-${v.highlighted}`,
							)
							kit.prop(input, "value", v.query)
							if (v.focusRev !== lastFocusRev) {
								lastFocusRev = v.focusRev
								const target = input
								kit.later(() => kit.html.focus(kit.element(target), { preventScroll: false }))
							}
						}
						const next = folderPreviewRowsKey(v.name, v.query !== "", v.rows)
						if (next === drawnRows) {
							for (const [at, btn] of rowNodes.entries()) {
								const lit = at === v.highlighted
								kit.attr(btn, "class", rowClass(lit))
								kit.attr(btn, "aria-selected", ariaFlag(lit))
							}
							return reveal(v.reveal)
						}
						drawnRows = next
						if (listArea !== undefined) {
							kit.remove(listArea)
							listArea = undefined
						}
						rowNodes = []
						if (v.rows.length === 0) {
							if (v.query !== "") {
								listArea = kit.el("div", { class: "fp-empty" })
								kit.append(listArea, kit.text("No tabs matching that search 🤔"))
								kit.append(card, listArea)
							}
						} else {
							listArea = kit.el("div", {
								class: "fp-rows",
								id: "fp-rows",
								role: "listbox",
								"aria-label": `Tabs in ${v.name}`,
							})
							for (const [at, row] of v.rows.entries()) {
								const lit = at === v.highlighted
								const btn = kit.el("button", {
									type: "button",
									class: rowClass(lit),
									id: `fp-row-${at}`,
									role: "option",
									"aria-selected": ariaFlag(lit),
									title: row.url,
									tabindex: "-1",
								})
								if (row.favicon === null) {
									const ph = kit.el("span", {
										class: "favicon placeholder",
										"aria-hidden": "true",
									})
									kit.append(ph, kit.text(row.letter))
									kit.append(btn, ph)
								} else {
									kit.append(
										btn,
										kit.el("img", {
											class: NativeClass.favicon,
											src: row.favicon,
											alt: "",
											loading: "lazy",
											...nativeAttributes({ monogram: row.letter || "•" }),
										}),
									)
								}
								const titleSpan = kit.el("span", { class: "fp-title" })
								kit.append(titleSpan, kit.text(row.title))
								kit.append(btn, titleSpan)
								kit.on(btn, {
									pointerenter: (payload) => {
										const pt = decodePoint(payload)
										return pt._tag === "Some"
											? fire("hoverRow", { index: at, x: pt.value.x, y: pt.value.y })
											: false
									},
									click: (_payload, onMessage) =>
										fire("clickRow", { id: row.id }, onMessage),
								})
								rowNodes.push(btn)
								kit.append(listArea, btn)
							}
							kit.append(card, listArea)
						}
						reveal(v.reveal)
					},
				}
			},
		},
	],
]
