/**
 * Tessera extension for Bark's first-launch onboarding steps (`Onboarding.ts`).
 * Draws the `ob-*` surface over the intro's paper, preserving `rune/Welcome.ts` and every ARIA / keyboard
 * contract while `Onboarding.ts` is `barkScreen`.
 */
import type { View } from "@effect/ui"
import { UI } from "@mapletechlabs/tessera/ui"
import { Equal, Schema } from "effect"
import { ariaFlag } from "../aria.ts"
import { NativeClass } from "../native-contract.ts"
import type { Drawn } from "./overlays.ts"

const ObTileData = Schema.Struct({
	id: Schema.String,
	initial: Schema.String,
	favicon: Schema.NullOr(Schema.String),
})

const ObTilesData = Schema.Struct({
	items: Schema.Array(ObTileData),
	more: Schema.Int,
})

const ObPartRowData = Schema.Struct({
	id: Schema.String,
	extraClass: Schema.String,
	role: Schema.NullOr(Schema.Literals(["switch", "radio"])),
	checked: Schema.NullOr(Schema.Boolean),
	pressed: Schema.Boolean,
	enterAction: Schema.NullOr(Schema.String),
	swatchGlyph: Schema.NullOr(Schema.String),
	swatchLetter: Schema.NullOr(Schema.String),
	swatchIcon: Schema.NullOr(Schema.String),
	title: Schema.String,
	meta: Schema.String,
	tiles: Schema.NullOr(ObTilesData),
})

const ObSwatchData = Schema.Struct({
	id: Schema.String,
	name: Schema.String,
	selected: Schema.Boolean,
})

const ObNoteData = Schema.Union([
	Schema.TaggedStruct("Plain", {
		glyph: Schema.NullOr(Schema.String),
		text: Schema.String,
	}),
	Schema.TaggedStruct("Privacy", {
		text: Schema.String,
		linkLabel: Schema.String,
		linkTitle: Schema.String,
	}),
	Schema.TaggedStruct("Keychain", {}),
])

const ObBodyBlock = Schema.Union([
	Schema.TaggedStruct("Skeleton", { count: Schema.Int }),
	Schema.TaggedStruct("Parts", {
		extraClass: Schema.String,
		role: Schema.NullOr(Schema.Literals(["group", "radiogroup"])),
		ariaLabel: Schema.NullOr(Schema.String),
		rows: Schema.Array(ObPartRowData),
	}),
	Schema.TaggedStruct("Note", { note: ObNoteData }),
	Schema.TaggedStruct("Progress", {
		fraction: Schema.Finite,
		valueMin: Schema.NullOr(Schema.String),
		valueMax: Schema.NullOr(Schema.String),
		valueNow: Schema.NullOr(Schema.String),
		showKeychain: Schema.Boolean,
	}),
	Schema.TaggedStruct("Skipped", { text: Schema.String }),
	Schema.TaggedStruct("Problems", { items: Schema.Array(Schema.String) }),
	Schema.TaggedStruct("ThemePreview", {
		themeName: Schema.String,
		swatches: Schema.Array(ObSwatchData),
	}),
])

export const OnboardingView = UI.extension({
	name: "bark.onboardingView",
	props: Schema.Struct({
		ready: Schema.Boolean,
		step: Schema.String,
		stepKey: Schema.String,
		leaving: Schema.Boolean,
		focusRev: Schema.Int,
		title: Schema.String,
		detail: Schema.String,
		blocks: Schema.Array(ObBodyBlock),
		footer: Schema.NullOr(
			Schema.Struct({
				aside: Schema.NullOr(Schema.String),
				showNotNow: Schema.Boolean,
				primaryLabel: Schema.String,
				primaryDisabled: Schema.Boolean,
			}),
		),
		dots: Schema.Struct({
			index: Schema.Int,
			count: Schema.Int,
		}),
	}),
	events: {
		primary: Schema.Struct({}),
		notNow: Schema.Struct({}),
		enterNotNow: Schema.Struct({}),
		clickPart: Schema.Struct({ id: Schema.String }),
		enterPart: Schema.Struct({ id: Schema.String }),
		clickPrivacy: Schema.Struct({}),
		enterPrivacy: Schema.Struct({}),
		pickTheme: Schema.Struct({ id: Schema.String }),
	},
	platforms: ["web"],
})

type ObView = typeof OnboardingView.props.Type
/** Shows what comes next on the parts already drawn, or says that they have to be drawn again. */
type Update<A> = (next: A) => boolean

const isUsage = (extraClass: string) => extraClass === "ob-usage"

/** A Return a part takes is its own: the document, which presses the main button for one, must see it cancelled. */
const taken = (onMessage: ((options: View.EventOptions) => void) | undefined) =>
	onMessage && ((options: View.EventOptions) => onMessage({ ...options, preventDefault: true }))

const decodeOb = Schema.decodeUnknownOption(OnboardingView.props)
const decodeKey = Schema.decodeUnknownOption(Schema.Struct({ key: Schema.String }))

export const welcomeExtensions: ReadonlyArray<readonly [string, Drawn]> = [
	[
		OnboardingView.name,
		{
			create: (kit, fire) => {
				const node = kit.el("div", { class: NativeClass.obLayer })
				kit.append(node, kit.el("div", { class: NativeClass.obWindow, "aria-hidden": "true" }))
				let obBox: typeof node | undefined
				let stepNode: typeof node | undefined
				let stepKey: string | undefined
				/** What the step holds, and how it takes the next view of the same step. */
				let contents: Array<typeof node> = []
				let updateStep: Update<ObView> = () => false
				let dotsNode: typeof node | undefined
				let dots: ObView["dots"] | undefined
				let lastFocusRev = 0

				const renderNote = (note: typeof ObNoteData.Type) => {
					const p = kit.el("p", { class: "ob-note" })
					if (note._tag === "Plain") {
						if (note.glyph !== null)
							kit.append(
								p,
								kit.el("span", { class: `icon icon-${note.glyph}`, "aria-hidden": "true" }),
							)
						kit.append(p, kit.text(note.text))
					} else if (note._tag === "Privacy") {
						kit.append(p, kit.el("span", { class: "icon icon-lock", "aria-hidden": "true" }))
						const span = kit.el("span")
						kit.append(span, kit.text(note.text))
						const link = kit.el("button", {
							type: "button",
							class: "ob-link",
							title: note.linkTitle,
						})
						kit.append(link, kit.text(note.linkLabel))
						kit.on(
							link,
							{
								click: (_payload, onMessage) => fire("clickPrivacy", {}, onMessage),
								keydown: (payload, onMessage) => {
									const k = decodeKey(payload)
									return k._tag === "Some" && k.value.key === "Enter"
										? fire("enterPrivacy", {}, taken(onMessage))
										: false
								},
							},
							{ keydown: { preventDefault: true } },
						)
						kit.append(span, link)
						kit.append(p, span)
					} else {
						kit.append(p, kit.el("span", { class: "icon icon-lock", "aria-hidden": "true" }))
						const span = kit.el("span")
						kit.append(span, kit.text("macOS may ask to let Bark use "))
						const strong = kit.el("strong")
						kit.append(strong, kit.text("“Arc Safe Storage”"))
						kit.append(span, strong)
						kit.append(
							span,
							kit.text(
								" from your Keychain. It’s fine to allow it: that is the key to Arc’s sign-ins, and they stay on this Mac.",
							),
						)
						kit.append(p, span)
					}
					return p
				}

				const renderTiles = (tiles: typeof ObTilesData.Type) => {
					const wrap = kit.el("span", { class: "ob-tiles", "aria-hidden": "true" })
					for (const item of tiles.items) {
						const tile = kit.el("span", { class: "ob-tile", "data-initial": item.initial })
						if (item.favicon === null) {
							const letter = kit.el("span", { class: "ob-tile-letter" })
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
						const more = kit.el("span", { class: "ob-more" })
						kit.append(more, kit.text(`+${tiles.more}`))
						kit.append(wrap, more)
					}
					return wrap
				}

				/** Draws what a step holds into `step`, and how it takes the step's next view (`updateStep`). */
				const drawStep = (v: ObView, step: typeof node) => {
					contents = []
					const put = (part: typeof node) => {
						contents.push(part)
						kit.append(step, part)
					}
					const h1 = kit.el("h1", { class: "ob-title", id: "ob-title" })
					const title = kit.text(v.title)
					kit.append(h1, title)
					const detail = kit.el("p", { class: "ob-detail" })
					const detailText = kit.text(v.detail)
					kit.append(detail, detailText)
					put(h1)
					put(detail)

					const blocks: Array<Update<ObView["blocks"][number]>> = []
					let privacy: typeof node | undefined
					for (const block of v.blocks) {
						// A block with nothing that changes in place is drawn again when it does.
						let update: Update<typeof block> = (next) => Equal.equals(next, block)
						if (block._tag === "Skeleton") {
							const skel = kit.el("div", {
								class: "ob-parts ob-skeleton",
								"aria-hidden": "true",
							})
							for (let i = 0; i < block.count; i++)
								kit.append(skel, kit.el("span", { class: "ob-bone" }))
							put(skel)
						} else if (block._tag === "Parts") {
							const classOf = (extra: string) =>
								extra === "" ? "ob-parts" : `ob-parts ${extra}`
							const rows: Array<Update<typeof ObPartRowData.Type>> = []
							const parts = kit.el("div", {
								class: classOf(block.extraClass),
								role: block.role ?? undefined,
								"aria-label": block.ariaLabel ?? undefined,
							})
							for (const row of block.rows) {
								const btn = kit.el("button", {
									type: "button",
									class: `${NativeClass.obPart} ${row.extraClass}`,
									role: row.role ?? undefined,
									"aria-checked": row.checked === null ? undefined : ariaFlag(row.checked),
									"aria-pressed": ariaFlag(row.pressed),
								})
								const sw = kit.el("span", {
									class:
										row.swatchIcon === null
											? "ob-part-swatch"
											: "ob-part-swatch own-icon",
									"data-initial": row.swatchLetter ?? undefined,
									"aria-hidden": row.swatchLetter !== null ? "true" : undefined,
								})
								if (row.swatchGlyph !== null) {
									kit.append(
										sw,
										kit.el("span", {
											class: `icon icon-${row.swatchGlyph}`,
											"aria-hidden": "true",
										}),
									)
								} else if (row.swatchIcon !== null) {
									kit.append(
										sw,
										kit.el("img", { src: row.swatchIcon, alt: "", draggable: "false" }),
									)
								} else if (row.swatchLetter !== null) {
									const letter = kit.el("span", { class: "ob-tile-letter" })
									kit.append(letter, kit.text(row.swatchLetter))
									kit.append(sw, letter)
								}
								const txt = kit.el("span", { class: "ob-part-text" })
								const tSpan = kit.el("span", { class: "ob-part-title" })
								const titleText = kit.text(row.title)
								kit.append(tSpan, titleText)
								const mSpan = kit.el("span", { class: "ob-part-meta" })
								const metaText = kit.text(row.meta)
								kit.append(mSpan, metaText)
								kit.append(txt, tSpan)
								kit.append(txt, mSpan)
								kit.append(btn, sw)
								kit.append(btn, txt)
								if (row.tiles !== null) kit.append(btn, renderTiles(row.tiles))
								const tick = kit.el("span", { class: "ob-tick" })
								kit.append(
									tick,
									kit.el("span", { class: "icon icon-check", "aria-hidden": "true" }),
								)
								kit.append(btn, tick)
								const id = row.id
								const enterId = row.enterAction
								if (enterId !== null) {
									kit.on(
										btn,
										{
											click: (_payload, onMessage) =>
												fire("clickPart", { id }, onMessage),
											keydown: (payload, onMessage) => {
												const k = decodeKey(payload)
												return k._tag === "Some" && k.value.key === "Enter"
													? fire("enterPart", { id: enterId }, taken(onMessage))
													: false
											},
										},
										{ keydown: { preventDefault: true } },
									)
								} else {
									kit.on(btn, {
										click: (_payload, onMessage) => fire("clickPart", { id }, onMessage),
									})
								}
								kit.append(parts, btn)
								rows.push((next) => {
									const { checked, pressed, title, meta } = row
									if (!Equal.equals({ ...next, checked, pressed, title, meta }, row))
										return false
									kit.setText(titleText, next.title)
									kit.setText(metaText, next.meta)
									kit.attr(
										btn,
										"aria-checked",
										next.checked === null ? undefined : ariaFlag(next.checked),
									)
									kit.attr(btn, "aria-pressed", ariaFlag(next.pressed))
									return true
								})
							}
							update = (next) => {
								if (
									next._tag !== "Parts" ||
									next.role !== block.role ||
									next.ariaLabel !== block.ariaLabel ||
									// The usage block is drawn in the privacy card, which the others are not.
									isUsage(next.extraClass) !== isUsage(block.extraClass) ||
									next.rows.length !== rows.length
								)
									return false
								kit.attr(parts, "class", classOf(next.extraClass))
								return next.rows.every((row, i) => rows[i]?.(row) === true)
							}
							if (isUsage(block.extraClass)) {
								privacy = kit.el("div", { class: NativeClass.obPrivacy })
								kit.append(privacy, parts)
								put(privacy)
							} else put(parts)
						} else if (block._tag === "Note") {
							if (block.note._tag === "Privacy" && privacy) {
								kit.append(
									privacy,
									kit.el("div", { class: "ob-divider", "aria-hidden": "true" }),
								)
								kit.append(privacy, renderNote(block.note))
							} else put(renderNote(block.note))
						} else if (block._tag === "Progress") {
							const prog = kit.el("div", { class: "ob-progress" })
							const bar = kit.el("div", {
								class: NativeClass.obBar,
								role: "progressbar",
								"aria-label": "Import progress",
								"aria-valuemin": block.valueMin ?? undefined,
								"aria-valuemax": block.valueMax ?? undefined,
								"aria-valuenow": block.valueNow ?? undefined,
							})
							const fill = kit.el("span", {
								class: "ob-bar-fill",
								"data-fraction": String(block.fraction),
							})
							kit.append(bar, fill)
							kit.append(prog, bar)
							let keychain: typeof node | undefined
							const showKeychain = (shown: boolean) => {
								if (shown === (keychain !== undefined)) return
								if (keychain !== undefined) kit.remove(keychain)
								keychain = shown ? renderNote({ _tag: "Keychain" }) : undefined
								if (keychain !== undefined) kit.append(prog, keychain)
							}
							showKeychain(block.showKeychain)
							put(prog)
							update = (next) => {
								if (next._tag !== "Progress") return false
								kit.attr(bar, "aria-valuemin", next.valueMin ?? undefined)
								kit.attr(bar, "aria-valuemax", next.valueMax ?? undefined)
								kit.attr(bar, "aria-valuenow", next.valueNow ?? undefined)
								kit.attr(fill, "data-fraction", String(next.fraction))
								showKeychain(next.showKeychain)
								return true
							}
						} else if (block._tag === "Skipped") {
							const p = kit.el("p", { class: "ob-detail ob-skipped" })
							kit.append(p, kit.text(block.text))
							put(p)
						} else if (block._tag === "Problems") {
							const ul = kit.el("ul", { class: "ob-problems" })
							for (const prob of block.items) {
								const li = kit.el("li")
								kit.append(li, kit.text(prob))
								kit.append(ul, li)
							}
							put(ul)
						} else if (block._tag === "ThemePreview") {
							const nameP = kit.el("p", { class: "ob-theme-name", "aria-live": "polite" })
							const nameText = kit.text(block.themeName)
							kit.append(nameP, nameText)
							const buttons: Array<typeof node> = []

							const swatches = kit.el("div", {
								class: "ob-swatches",
								role: "group",
								"aria-label": "Themes",
							})
							for (const sw of block.swatches) {
								const btn = kit.el("button", {
									type: "button",
									class: NativeClass.obSwatch,
									title: sw.name,
									"data-theme": sw.id,
									"aria-label": sw.name,
									"aria-pressed": ariaFlag(sw.selected),
								})
								const id = sw.id
								kit.on(btn, {
									click: (_payload, onMessage) => fire("pickTheme", { id }, onMessage),
								})
								buttons.push(btn)
								kit.append(swatches, btn)
							}
							put(swatches)
							put(nameP)
							update = (next) => {
								if (
									next._tag !== "ThemePreview" ||
									next.swatches.length !== buttons.length ||
									next.swatches.some((sw, i) => sw.id !== block.swatches[i]?.id)
								)
									return false
								kit.setText(nameText, next.themeName)
								buttons.forEach((button, i) => {
									const sw = next.swatches[i]
									if (!sw) return
									kit.attr(button, "aria-pressed", ariaFlag(sw.selected))
									kit.attr(button, "aria-label", sw.name)
									kit.attr(button, "title", sw.name)
								})
								return true
							}
						}
						blocks.push(update)
					}

					const footer = v.footer
					let updateFooter: Update<ObView["footer"]> = (next) => next === null
					if (footer !== null) {
						const foot = kit.el("footer", { class: "ob-footer" })
						if (footer.aside !== null) {
							const aside = kit.el("span", { class: "ob-aside" })
							kit.append(aside, kit.text(footer.aside))
							kit.append(foot, aside)
						}
						let secondary: typeof foot | undefined
						if (footer.showNotNow) {
							const notNow = kit.el("button", {
								type: "button",
								class: NativeClass.obButton,
							})
							kit.append(notNow, kit.text("Not Now"))
							kit.on(
								notNow,
								{
									click: (_payload, onMessage) => fire("notNow", {}, onMessage),
									keydown: (payload, onMessage) => {
										const k = decodeKey(payload)
										return k._tag === "Some" && k.value.key === "Enter"
											? fire("enterNotNow", {}, taken(onMessage))
											: false
									},
								},
								{ keydown: { preventDefault: true } },
							)
							secondary = notNow
						}
						const primary = kit.el("button", {
							type: "button",
							class: "ob-button primary",
							"aria-disabled": ariaFlag(footer.primaryDisabled),
						})
						const label = kit.el("span")
						const labelText = kit.text(footer.primaryLabel)
						kit.append(label, labelText)
						const kbd = kit.el("kbd", { "aria-hidden": "true" })
						kit.append(kbd, kit.text("↵"))
						kit.append(primary, label)
						kit.append(primary, kbd)
						kit.on(primary, {
							click: (_payload, onMessage) => fire("primary", {}, onMessage),
						})
						kit.append(foot, primary)
						if (secondary) kit.append(foot, secondary)
						put(foot)
						updateFooter = (next) => {
							if (
								next === null ||
								next.aside !== footer.aside ||
								next.showNotNow !== footer.showNotNow
							)
								return false
							kit.setText(labelText, next.primaryLabel)
							kit.attr(primary, "aria-disabled", ariaFlag(next.primaryDisabled))
							return true
						}
					}

					updateStep = (next) => {
						kit.setText(title, next.title)
						kit.setText(detailText, next.detail)
						return (
							next.blocks.length === blocks.length &&
							next.blocks.every((block, i) => blocks[i]?.(block) === true) &&
							updateFooter(next.footer)
						)
					}
				}

				const renderDots = (at: ObView["dots"]) => {
					const row = kit.el("div", {
						class: NativeClass.obDots,
						"data-index": String(at.index),
						role: "img",
						"aria-label": `Step ${at.index + 1} of ${at.count}`,
					})
					for (let i = 0; i < at.count; i++)
						kit.append(row, kit.el("span", { class: i > at.index ? "ob-dot after" : "ob-dot" }))
					kit.append(row, kit.el("span", { class: "ob-dot-here" }))
					return row
				}

				return {
					node,
					set: (args) => {
						const decoded = decodeOb(args)
						if (decoded._tag === "None") return
						const v = decoded.value
						if (!v.ready) {
							if (obBox !== undefined) {
								kit.remove(obBox)
								obBox = undefined
								stepNode = undefined
								stepKey = undefined
							}
							if (dotsNode !== undefined) {
								kit.remove(dotsNode)
								dotsNode = undefined
								dots = undefined
							}
							return
						}
						if (obBox === undefined) {
							obBox = kit.el("div", {
								role: "group",
								"aria-labelledby": "ob-title",
								tabindex: "-1",
							})
							kit.append(
								obBox,
								kit.el("div", { class: NativeClass.obLogo, "aria-hidden": "true" }),
							)
							kit.append(node, obBox)
						}
						const obClasses = [NativeClass.ob, `ob-${v.step.toLowerCase()}`]
						if (v.leaving) obClasses.push(NativeClass.leaving)
						kit.attr(obBox, "class", obClasses.join(" "))

						// Rune plays the entrance whenever `ob-step` is a new part, so a step keeps its own for as
						// long as it is on screen. What changes on it is changed in place, which keeps keyboard
						// focus and Rune's motion too, or drawn again inside it when it has other parts.
						if (stepNode === undefined || stepKey !== v.stepKey) {
							if (stepNode !== undefined) kit.remove(stepNode)
							stepNode = kit.el("div", {
								class: NativeClass.obStep,
								"data-step-key": v.stepKey,
							})
							stepKey = v.stepKey
							kit.append(obBox, stepNode)
							drawStep(v, stepNode)
						} else if (!updateStep(v)) {
							for (const part of contents) kit.remove(part)
							drawStep(v, stepNode)
						}

						if (dotsNode === undefined || !Equal.equals(dots, v.dots)) {
							if (dotsNode !== undefined) kit.remove(dotsNode)
							dots = v.dots
							dotsNode = renderDots(v.dots)
							kit.append(node, dotsNode)
						}

						if (v.focusRev !== lastFocusRev) {
							lastFocusRev = v.focusRev
							const target = obBox
							kit.later(() => kit.html.focus(kit.element(target), { preventScroll: false }))
						}
					},
				}
			},
		},
	],
]
