/**
 * Tessera extension for Bark's Arc & Chromium import sheets (`ArcImport.ts`, `ChromiumImport.ts`).
 * Draws the shared `arc-*` sheet surface, tinted cards, tiles, extension chips, progress bar and footer,
 * keeping `rune/Imports.ts` and every ARIA / keyboard contract intact while both screens are `barkScreen`.
 */
import { UI } from "@mapletechlabs/tessera/ui"
import { Schema } from "effect"
import { ariaFlag } from "../aria.ts"
import { NativeClass } from "../native-contract.ts"
import type { Drawn } from "./overlays.ts"

const TileData = Schema.Struct({
	id: Schema.String,
	initial: Schema.String,
	favicon: Schema.NullOr(Schema.String),
})

const TilesData = Schema.Struct({
	items: Schema.Array(TileData),
	more: Schema.Int,
})

const RadioCardData = Schema.Struct({
	id: Schema.String,
	monogram: Schema.String,
	icon: Schema.NullOr(Schema.String),
	title: Schema.String,
	meta: Schema.String,
	picked: Schema.Boolean,
	tint: Schema.Array(Schema.String),
})

const ToggleCardData = Schema.Struct({
	id: Schema.String,
	extraClass: Schema.String,
	titleAttr: Schema.NullOr(Schema.String),
	pressed: Schema.Boolean,
	disabled: Schema.Boolean,
	tint: Schema.Array(Schema.String),
	swatchGlyph: Schema.NullOr(Schema.String),
	swatchText: Schema.NullOr(Schema.String),
	swatchMonogram: Schema.Boolean,
	title: Schema.String,
	meta: Schema.String,
	tiles: Schema.NullOr(TilesData),
	tilesBeforeTick: Schema.Boolean,
	privacy: Schema.NullOr(Schema.String),
})

const ExtensionChipData = Schema.Struct({
	id: Schema.String,
	name: Schema.String,
	initial: Schema.String,
	icon: Schema.NullOr(Schema.String),
	installed: Schema.Boolean,
	on: Schema.Boolean,
})

const ListItemData = Schema.Union([
	Schema.TaggedStruct("Label", { text: Schema.String }),
	Schema.TaggedStruct("RadioGroup", {
		ariaLabel: Schema.String,
		cards: Schema.Array(RadioCardData),
	}),
	Schema.TaggedStruct("Card", { card: ToggleCardData }),
	Schema.TaggedStruct("Extensions", {
		tint: Schema.Array(Schema.String),
		pressed: Schema.NullOr(Schema.Literals(["true", "false", "mixed"])),
		disabled: Schema.Boolean,
		meta: Schema.String,
		chips: Schema.Array(ExtensionChipData),
	}),
])

const SummarySegment = Schema.Struct({
	bold: Schema.Boolean,
	text: Schema.String,
})

const BodyData = Schema.Union([
	Schema.TaggedStruct("None", {}),
	Schema.TaggedStruct("Skeleton", { tallFirst: Schema.Boolean }),
	Schema.TaggedStruct("List", {
		ariaLabel: Schema.NullOr(Schema.String),
		items: Schema.Array(ListItemData),
	}),
	Schema.TaggedStruct("Progress", {
		fraction: Schema.Finite,
		valueMin: Schema.NullOr(Schema.String),
		valueMax: Schema.NullOr(Schema.String),
		valueNow: Schema.NullOr(Schema.String),
		stepLine: Schema.String,
		stepCount: Schema.NullOr(Schema.String),
		showKeychain: Schema.Boolean,
	}),
])

export const ImportSheetOverlay = UI.extension({
	name: "bark.importSheetOverlay",
	props: Schema.Struct({
		open: Schema.Boolean,
		leaving: Schema.Boolean,
		stage: Schema.String,
		importing: Schema.Boolean,
		titleId: Schema.String,
		glow: Schema.Array(Schema.String),
		focusRev: Schema.Int,
		header: Schema.NullOr(
			Schema.Struct({
				doneEmblem: Schema.Boolean,
				title: Schema.String,
				detail: Schema.NullOr(Schema.String),
				summary: Schema.NullOr(Schema.Array(SummarySegment)),
				skipped: Schema.NullOr(Schema.String),
				reason: Schema.NullOr(Schema.String),
				problems: Schema.Array(Schema.String),
			}),
		),
		body: BodyData,
		footer: Schema.NullOr(
			Schema.Struct({
				note: Schema.String,
				quiet: Schema.NullOr(Schema.Struct({ label: Schema.String, action: Schema.String })),
				primary: Schema.NullOr(
					Schema.Struct({ label: Schema.String, disabled: Schema.Boolean, action: Schema.String }),
				),
			}),
		),
	}),
	events: {
		dismiss: Schema.Struct({}),
		action: Schema.Struct({ id: Schema.String }),
		enterQuiet: Schema.Struct({}),
		pickRadio: Schema.Struct({ id: Schema.String }),
		toggleCard: Schema.Struct({ id: Schema.String }),
		toggleExtensions: Schema.Struct({}),
		toggleExtension: Schema.Struct({ id: Schema.String }),
	},
	platforms: ["web"],
})

const decodeSheet = Schema.decodeUnknownOption(ImportSheetOverlay.props)
const decodeKey = Schema.decodeUnknownOption(Schema.Struct({ key: Schema.String }))

export const importExtensions: ReadonlyArray<readonly [string, Drawn]> = [
	[
		ImportSheetOverlay.name,
		{
			create: (kit, fire) => {
				const node = kit.el("div", { class: "arc-layer" })
				let scrim: typeof node | undefined
				let dialog: typeof node | undefined
				let glowNode: typeof node | undefined
				const contentNodes: Array<typeof node> = []
				let lastFocusRev = 0

				const tick = (some = false) => {
					const span = kit.el("span", { class: "arc-tick" })
					kit.append(
						span,
						kit.el("span", {
							class: `icon icon-${some ? "minus" : "check"}`,
							"aria-hidden": "true",
						}),
					)
					return span
				}

				const renderTiles = (tiles: typeof TilesData.Type) => {
					const wrap = kit.el("span", { class: "arc-tiles", "aria-hidden": "true" })
					for (const item of tiles.items) {
						const tile = kit.el("span", { class: "arc-tile", "data-initial": item.initial })
						if (item.favicon === null) {
							const letter = kit.el("span", { class: "arc-tile-letter" })
							kit.append(letter, kit.text(item.initial))
							kit.append(tile, letter)
						} else {
							kit.append(
								tile,
								kit.el("img", { src: item.favicon, alt: "", draggable: "false" }),
							)
						}
						kit.append(wrap, tile)
					}
					if (tiles.more > 0) {
						const more = kit.el("span", { class: "arc-more" })
						kit.append(more, kit.text(`+${tiles.more}`))
						kit.append(wrap, more)
					}
					return wrap
				}

				const clearContent = () => {
					for (const child of contentNodes) kit.remove(child)
					contentNodes.length = 0
				}

				return {
					node,
					set: (args) => {
						const decoded = decodeSheet(args)
						if (decoded._tag === "None") return
						const v = decoded.value
						if (!v.open) {
							kit.attr(node, "class", "arc-layer")
							if (scrim !== undefined) {
								kit.remove(scrim)
								scrim = undefined
							}
							if (dialog !== undefined) {
								kit.remove(dialog)
								dialog = undefined
								glowNode = undefined
							}
							contentNodes.length = 0
							return
						}
						kit.attr(node, "class", v.leaving ? `arc-layer ${NativeClass.leaving}` : "arc-layer")
						if (scrim === undefined) {
							scrim = kit.el("div", { class: NativeClass.arcScrim })
							kit.on(scrim, {
								pointerdown: (_payload, onMessage) => fire("dismiss", {}, onMessage),
							})
							kit.append(node, scrim)
						}
						if (dialog === undefined) {
							dialog = kit.el("div", {
								role: "dialog",
								"aria-modal": "true",
								tabindex: "-1",
							})
							glowNode = kit.el("span", { class: "arc-glow", "aria-hidden": "true" })
							kit.append(dialog, glowNode)
							kit.append(node, dialog)
						}
						const sheetClasses = [NativeClass.arcSheet, `arc-${v.stage.toLowerCase()}`]
						if (v.importing) sheetClasses.push("importing")
						kit.attr(dialog, "class", sheetClasses.join(" "))
						kit.attr(dialog, "aria-labelledby", v.titleId)
						kit.attr(dialog, "bark-tint", v.glow.join(","))

						clearContent()

						if (v.header !== null) {
							const hdr = kit.el("header", { class: "arc-header" })
							const emblem = kit.el("span", {
								class: v.header.doneEmblem ? "arc-emblem done" : "arc-emblem",
								"aria-hidden": "true",
							})
							kit.append(
								emblem,
								kit.el("span", {
									class: v.header.doneEmblem ? "icon icon-check" : "mark",
									"aria-hidden": "true",
								}),
							)
							kit.append(hdr, emblem)
							const title = kit.el("h1", { class: "arc-title", id: v.titleId })
							kit.append(title, kit.text(v.header.title))
							kit.append(hdr, title)
							if (v.header.detail !== null) {
								const detail = kit.el("p", { class: "arc-detail" })
								kit.append(detail, kit.text(v.header.detail))
								kit.append(hdr, detail)
							}
							if (v.header.summary !== null) {
								const summary = kit.el("p", { class: "arc-detail arc-summary" })
								for (const seg of v.header.summary) {
									if (seg.bold) {
										const strong = kit.el("strong")
										kit.append(strong, kit.text(seg.text))
										kit.append(summary, strong)
									} else {
										kit.append(summary, kit.text(seg.text))
									}
								}
								kit.append(hdr, summary)
							}
							if (v.header.skipped !== null) {
								const skipped = kit.el("p", { class: "arc-skipped" })
								kit.append(skipped, kit.text(v.header.skipped))
								kit.append(hdr, skipped)
							}
							if (v.header.reason !== null) {
								const reason = kit.el("p", { class: "arc-reason" })
								kit.append(reason, kit.text(v.header.reason))
								kit.append(hdr, reason)
							}
							if (v.header.problems.length > 0) {
								const box = kit.el("div", { class: "arc-problems" })
								const h2 = kit.el("h2")
								kit.append(
									h2,
									kit.text(
										v.header.problems.length === 1
											? "One thing didn’t make it"
											: "A few things didn’t make it",
									),
								)
								const ul = kit.el("ul")
								for (const prob of v.header.problems) {
									const li = kit.el("li")
									kit.append(li, kit.text(prob))
									kit.append(ul, li)
								}
								kit.append(box, h2)
								kit.append(box, ul)
								kit.append(hdr, box)
							}
							contentNodes.push(hdr)
							kit.append(dialog, hdr)
						}

						if (v.body._tag === "Skeleton") {
							const skel = kit.el("div", {
								class: "arc-list arc-skeleton",
								"aria-hidden": "true",
							})
							kit.append(
								skel,
								kit.el("span", { class: v.body.tallFirst ? "arc-bone tall" : "arc-bone" }),
							)
							kit.append(skel, kit.el("span", { class: "arc-bone" }))
							kit.append(skel, kit.el("span", { class: "arc-bone" }))
							contentNodes.push(skel)
							kit.append(dialog, skel)
						} else if (v.body._tag === "List") {
							const list = kit.el("div", {
								class: "arc-list",
								role: v.body.ariaLabel === null ? undefined : "group",
								"aria-label": v.body.ariaLabel ?? undefined,
							})
							for (const item of v.body.items) {
								if (item._tag === "Label") {
									const h2 = kit.el("h2", { class: "arc-label" })
									kit.append(h2, kit.text(item.text))
									kit.append(list, h2)
								} else if (item._tag === "RadioGroup") {
									const rg = kit.el("div", {
										class: "arc-list",
										role: "radiogroup",
										"aria-label": item.ariaLabel,
									})
									for (const card of item.cards) {
										const btn = kit.el("button", {
											type: "button",
											class: "arc-card arc-space",
											role: "radio",
											"aria-checked": ariaFlag(card.picked),
											"aria-pressed": ariaFlag(card.picked),
											"bark-tint": card.tint.join(","),
										})
										const sw = kit.el("span", {
											class:
												card.icon === null
													? "arc-swatch monogram"
													: "arc-swatch own-icon",
											"data-initial": card.monogram,
											"aria-hidden": "true",
										})
										kit.append(
											sw,
											card.icon === null
												? kit.text(card.monogram)
												: kit.el("img", {
														src: card.icon,
														alt: "",
														draggable: "false",
													}),
										)
										const txt = kit.el("span", { class: "arc-card-text" })
										const tSpan = kit.el("span", { class: "arc-card-title" })
										kit.append(tSpan, kit.text(card.title))
										const mSpan = kit.el("span", { class: "arc-card-meta" })
										kit.append(mSpan, kit.text(card.meta))
										kit.append(txt, tSpan)
										kit.append(txt, mSpan)
										kit.append(btn, sw)
										kit.append(btn, txt)
										kit.append(btn, tick())
										const id = card.id
										kit.on(btn, {
											click: (_payload, onMessage) =>
												fire("pickRadio", { id }, onMessage),
										})
										kit.append(rg, btn)
									}
									kit.append(list, rg)
								} else if (item._tag === "Card") {
									const c = item.card
									const btn = kit.el("button", {
										type: "button",
										class: c.extraClass === "" ? "arc-card" : `arc-card ${c.extraClass}`,
										"aria-pressed": ariaFlag(c.pressed),
										title: c.titleAttr ?? undefined,
										disabled: c.disabled ? "" : undefined,
										"bark-tint": c.tint.join(","),
									})
									const sw = kit.el("span", {
										class: c.swatchMonogram ? "arc-swatch monogram" : "arc-swatch",
										"aria-hidden": c.swatchGlyph === null ? "true" : undefined,
									})
									if (c.swatchGlyph !== null) {
										kit.append(
											sw,
											kit.el("span", {
												class: `icon icon-${c.swatchGlyph}`,
												"aria-hidden": "true",
											}),
										)
									} else if (c.swatchText !== null) {
										kit.append(sw, kit.text(c.swatchText))
									}
									const txt = kit.el("span", { class: "arc-card-text" })
									const tSpan = kit.el("span", { class: "arc-card-title" })
									kit.append(tSpan, kit.text(c.title))
									const mSpan = kit.el("span", { class: "arc-card-meta" })
									kit.append(mSpan, kit.text(c.meta))
									kit.append(txt, tSpan)
									kit.append(txt, mSpan)
									kit.append(btn, sw)
									kit.append(btn, txt)
									if (c.tiles !== null && c.tilesBeforeTick)
										kit.append(btn, renderTiles(c.tiles))
									kit.append(btn, tick())
									if (c.tiles !== null && !c.tilesBeforeTick)
										kit.append(btn, renderTiles(c.tiles))
									if (c.privacy !== null) {
										const priv = kit.el("span", { class: "arc-privacy" })
										kit.append(
											priv,
											kit.el("span", {
												class: "icon icon-lock",
												"aria-hidden": "true",
											}),
										)
										kit.append(priv, kit.text(c.privacy))
										kit.append(btn, priv)
									}
									const id = c.id
									kit.on(btn, {
										click: (_payload, onMessage) =>
											c.disabled ? false : fire("toggleCard", { id }, onMessage),
									})
									kit.append(list, btn)
								} else if (item._tag === "Extensions") {
									const box = kit.el("div", {
										class:
											item.pressed === "false" && !item.disabled
												? "arc-card arc-extensions off"
												: "arc-card arc-extensions",
										"bark-tint": item.tint.join(","),
									})
									const head = kit.el("button", {
										type: "button",
										class: "arc-card-head",
										"aria-pressed": item.pressed ?? undefined,
										disabled: item.disabled ? "" : undefined,
									})
									const sw = kit.el("span", { class: "arc-swatch" })
									kit.append(
										sw,
										kit.el("span", { class: "icon icon-puzzle", "aria-hidden": "true" }),
									)
									const txt = kit.el("span", { class: "arc-card-text" })
									const tSpan = kit.el("span", { class: "arc-card-title" })
									kit.append(tSpan, kit.text("Extensions"))
									const mSpan = kit.el("span", { class: "arc-card-meta" })
									kit.append(mSpan, kit.text(item.meta))
									kit.append(txt, tSpan)
									kit.append(txt, mSpan)
									kit.append(head, sw)
									kit.append(head, txt)
									kit.append(head, tick(item.pressed === "mixed"))
									kit.on(head, {
										click: (_payload, onMessage) =>
											item.disabled ? false : fire("toggleExtensions", {}, onMessage),
									})
									const chips = kit.el("div", {
										class: "arc-chips",
										role: "group",
										"aria-label": "Extensions",
									})
									for (const ext of item.chips) {
										const chipClasses = ["arc-chip"]
										if (ext.installed) chipClasses.push("installed")
										else if (!ext.on) chipClasses.push("off")
										const chip = kit.el("button", {
											type: "button",
											class: chipClasses.join(" "),
											"aria-pressed": ext.installed ? undefined : ariaFlag(ext.on),
											"aria-label": ext.installed
												? `${ext.name}, already in Bark`
												: ext.name,
											title: ext.installed
												? `${ext.name} is already in Bark`
												: ext.name,
											disabled: ext.installed ? "" : undefined,
										})
										const tile = kit.el("span", { class: "arc-tile" })
										if (ext.icon === null) {
											const letter = kit.el("span", {
												class: "arc-tile-letter",
												"aria-hidden": "true",
											})
											kit.append(letter, kit.text(ext.initial))
											kit.append(tile, letter)
										} else {
											kit.append(
												tile,
												kit.el("img", { src: ext.icon, alt: "", draggable: "false" }),
											)
										}
										const nameSpan = kit.el("span", { class: "arc-chip-name" })
										kit.append(nameSpan, kit.text(ext.name))
										const markSpan = kit.el("span", {
											class: "arc-chip-mark",
											"aria-hidden": "true",
										})
										kit.append(
											markSpan,
											kit.el("span", {
												class: "icon icon-check",
												"aria-hidden": "true",
											}),
										)
										kit.append(chip, tile)
										kit.append(chip, nameSpan)
										kit.append(chip, markSpan)
										const id = ext.id
										kit.on(chip, {
											click: (_payload, onMessage) =>
												ext.installed
													? false
													: fire("toggleExtension", { id }, onMessage),
										})
										kit.append(chips, chip)
									}
									kit.append(box, head)
									kit.append(box, chips)
									kit.append(list, box)
								}
							}
							contentNodes.push(list)
							kit.append(dialog, list)
						} else if (v.body._tag === "Progress") {
							const prog = kit.el("div", { class: "arc-progress" })
							const bar = kit.el("div", {
								class: "arc-bar",
								role: "progressbar",
								"aria-label": "Import progress",
								"aria-valuemin": v.body.valueMin ?? undefined,
								"aria-valuemax": v.body.valueMax ?? undefined,
								"aria-valuenow": v.body.valueNow ?? undefined,
							})
							kit.append(
								bar,
								kit.el("span", {
									class: "arc-bar-fill",
									"data-fraction": String(v.body.fraction),
								}),
							)
							const step = kit.el("p", { class: "arc-step", "aria-live": "polite" })
							const lineSpan = kit.el("span")
							kit.append(lineSpan, kit.text(v.body.stepLine))
							kit.append(step, lineSpan)
							if (v.body.stepCount !== null) {
								const countSpan = kit.el("span", { class: "arc-step-count" })
								kit.append(countSpan, kit.text(v.body.stepCount))
								kit.append(step, countSpan)
							}
							kit.append(prog, bar)
							kit.append(prog, step)
							if (v.body.showKeychain) {
								const kc = kit.el("p", { class: "arc-keychain" })
								kit.append(
									kc,
									kit.el("span", { class: "icon icon-lock", "aria-hidden": "true" }),
								)
								const kcSpan = kit.el("span")
								kit.append(kcSpan, kit.text("macOS may ask to let Bark use "))
								const strong = kit.el("strong")
								kit.append(strong, kit.text("“Arc Safe Storage”"))
								kit.append(kcSpan, strong)
								kit.append(
									kcSpan,
									kit.text(
										" from your Keychain. It’s fine to allow it: that is the key to Arc’s sign-ins, and they stay on this Mac.",
									),
								)
								kit.append(kc, kcSpan)
								kit.append(prog, kc)
							}
							contentNodes.push(prog)
							kit.append(dialog, prog)
						}

						if (v.footer !== null) {
							const foot = kit.el("footer", { class: "arc-footer" })
							const note = kit.el("span", { class: "arc-note" })
							if (v.footer.note !== "") kit.append(note, kit.text(v.footer.note))
							kit.append(foot, note)
							if (v.footer.quiet !== null) {
								const qAction = v.footer.quiet.action
								const qBtn = kit.el("button", { type: "button", class: "arc-button" })
								kit.append(qBtn, kit.text(v.footer.quiet.label))
								kit.on(
									qBtn,
									{
										click: (_payload, onMessage) =>
											fire("action", { id: qAction }, onMessage),
										keydown: (payload, onMessage) => {
											const k = decodeKey(payload)
											return k._tag === "Some" && k.value.key === "Enter"
												? fire("enterQuiet", {}, onMessage)
												: false
										},
									},
									{ keydown: { preventDefault: true } },
								)
								kit.append(foot, qBtn)
							}
							if (v.footer.primary !== null) {
								const pAction = v.footer.primary.action
								const pBtn = kit.el("button", {
									type: "button",
									class: "arc-button primary",
									"aria-disabled": ariaFlag(v.footer.primary.disabled),
								})
								const pSpan = kit.el("span")
								kit.append(pSpan, kit.text(v.footer.primary.label))
								const kbd = kit.el("kbd", { "aria-hidden": "true" })
								kit.append(kbd, kit.text("↵"))
								kit.append(pBtn, pSpan)
								kit.append(pBtn, kbd)
								kit.on(pBtn, {
									click: (_payload, onMessage) =>
										fire("action", { id: pAction }, onMessage),
								})
								kit.append(foot, pBtn)
							}
							contentNodes.push(foot)
							kit.append(dialog, foot)
						}

						if (v.focusRev !== lastFocusRev) {
							lastFocusRev = v.focusRev
							const target = dialog
							kit.later(() => kit.html.focus(kit.element(target), { preventScroll: false }))
						}
					},
				}
			},
		},
	],
]
