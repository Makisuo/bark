/**
 * Tessera extensions for Bark's Theme Editor (`ThemeEditor.ts`) and Site Controls (`SiteControls.ts`).
 * Each extension renders its native Rune surface (`te-*`, `site-*`, `boost-*`) with full ARIA and
 * pointer/input semantics while its screen is `barkScreen`.
 */
import { extension } from "@mapletechlabs/tessera"
import { ThemeTexture } from "@bark/protocol"
import { Schema } from "effect"
import { ariaFlag } from "../aria.ts"
import { NativeClass } from "../native-contract.ts"
import type { Drawn } from "./overlays.ts"
import { makeShaderPanel, ShaderPanelData, shaderPanelEvents } from "./shader-panel.ts"

const decodePoint = Schema.decodeUnknownOption(Schema.Struct({ x: Schema.Finite, y: Schema.Finite }))
const decodeValue = Schema.decodeUnknownOption(Schema.Struct({ value: Schema.String }))

const ThemeHandleData = Schema.Struct({
	color: Schema.String,
	x: Schema.Finite,
	y: Schema.Finite,
	primary: Schema.Boolean,
	active: Schema.Boolean,
})

const ThemePlaceData = Schema.Union([
	Schema.TaggedStruct("Theme", {
		id: Schema.String,
		name: Schema.String,
		color: Schema.String,
		selected: Schema.Boolean,
		deletable: Schema.Boolean,
	}),
	Schema.TaggedStruct("Import", {}),
])

export const ThemeEditorOverlay = extension({
	name: "bark.themeEditorOverlay",
	props: Schema.Struct({
		open: Schema.Boolean,
		leaving: Schema.Boolean,
		themeName: Schema.String,
		dark: Schema.Boolean,
		dragging: Schema.Boolean,
		glowCount: Schema.Int,
		mode: Schema.Literals(["Auto", "Light", "Dark"]),
		handles: Schema.Array(ThemeHandleData),
		canRemoveColor: Schema.Boolean,
		canAddColor: Schema.Boolean,
		places: Schema.Array(ThemePlaceData),
		canPrevPage: Schema.Boolean,
		canNextPage: Schema.Boolean,
		texture: ThemeTexture,
		intensity: Schema.Finite,
		grain: Schema.Finite,
		/** The panel a shader is written in, while it is open. */
		shader: Schema.NullOr(ShaderPanelData),
	}),
	events: {
		dismiss: Schema.Struct({}),
		selectMode: Schema.Struct({ mode: Schema.Literals(["Auto", "Light", "Dark"]) }),
		removeColor: Schema.Struct({}),
		addColor: Schema.Struct({}),
		shuffleColors: Schema.Struct({}),
		prevPage: Schema.Struct({}),
		nextPage: Schema.Struct({}),
		selectTheme: Schema.Struct({ id: Schema.String }),
		deleteTheme: Schema.Struct({ id: Schema.String }),
		importArcThemes: Schema.Struct({}),
		selectTexture: Schema.Struct({ texture: ThemeTexture }),
		changeIntensity: Schema.Struct({ value: Schema.Finite }),
		...shaderPanelEvents,
	},
	platforms: ["web"],
})

const SiteActionData = Schema.Struct({
	id: Schema.String,
	glyph: Schema.String,
	label: Schema.String,
	done: Schema.Boolean,
})

const SiteExtensionData = Schema.Struct({
	id: Schema.String,
	name: Schema.String,
	icon: Schema.NullOr(Schema.String),
	pinned: Schema.Boolean,
})

const SiteSettingRowData = Schema.Struct({
	id: Schema.String,
	glyph: Schema.String,
	title: Schema.String,
	state: Schema.String,
	on: Schema.Boolean,
	blocked: Schema.Boolean,
	disabled: Schema.Boolean,
	role: Schema.NullOr(Schema.Literal("switch")),
	ariaChecked: Schema.NullOr(Schema.Boolean),
	ariaPressed: Schema.NullOr(Schema.Boolean),
	ariaLabel: Schema.NullOr(Schema.String),
	titleAttr: Schema.NullOr(Schema.String),
})

const BoostFontChipData = Schema.Struct({
	font: Schema.String,
	label: Schema.String,
	chosen: Schema.Boolean,
})

const SiteBoostData = Schema.Union([
	Schema.TaggedStruct("None", {}),
	Schema.TaggedStruct("Create", { host: Schema.String }),
	Schema.TaggedStruct("Active", {
		host: Schema.String,
		enabled: Schema.Boolean,
		fonts: Schema.Array(BoostFontChipData),
		zapped: Schema.Int,
		codeHasContent: Schema.Boolean,
		codeState: Schema.String,
	}),
])

const SiteCodeEditorData = Schema.Struct({
	host: Schema.String,
	css: Schema.String,
	js: Schema.NullOr(Schema.String),
	changed: Schema.Boolean,
})

export const SiteControlsOverlay = extension({
	name: "bark.siteControlsOverlay",
	props: Schema.Struct({
		open: Schema.Boolean,
		leaving: Schema.Boolean,
		hasPopover: Schema.Boolean,
		actions: Schema.Array(SiteActionData),
		boost: SiteBoostData,
		showExtensions: Schema.Boolean,
		extensions: Schema.Array(SiteExtensionData),
		canAddExtension: Schema.Boolean,
		settings: Schema.Array(SiteSettingRowData),
		zoom: Schema.Int,
		canZoomOut: Schema.Boolean,
		canZoomIn: Schema.Boolean,
		secure: Schema.Boolean,
		securityLabel: Schema.String,
		securityTitle: Schema.String,
		code: Schema.NullOr(SiteCodeEditorData),
	}),
	events: {
		dismiss: Schema.Struct({}),
		action: Schema.Struct({ id: Schema.String, x: Schema.Finite, y: Schema.Finite }),
		clickExtension: Schema.Struct({ id: Schema.String }),
		pinExtension: Schema.Struct({ id: Schema.String }),
		addExtension: Schema.Struct({}),
		setting: Schema.Struct({ id: Schema.String }),
		zoomOut: Schema.Struct({}),
		zoomIn: Schema.Struct({}),
		more: Schema.Struct({ x: Schema.Finite, y: Schema.Finite }),
		createBoost: Schema.Struct({}),
		toggleBoost: Schema.Struct({}),
		pickBoostFont: Schema.Struct({ font: Schema.String }),
		zap: Schema.Struct({}),
		restoreZapped: Schema.Struct({}),
		editCode: Schema.Struct({}),
		updateCss: Schema.Struct({ value: Schema.String }),
		updateJs: Schema.Struct({ value: Schema.String }),
		saveCode: Schema.Struct({}),
		closeCode: Schema.Struct({}),
		deleteBoost: Schema.Struct({}),
	},
	platforms: ["web"],
})

const decodeThemeEditor = Schema.decodeUnknownOption(ThemeEditorOverlay.props)
const decodeSiteControls = Schema.decodeUnknownOption(SiteControlsOverlay.props)

const THEME_MODES = [
	{ mode: "Auto" as const, glyph: "sparkle", label: "Auto: follow the system" },
	{ mode: "Light" as const, glyph: "sun", label: "Light" },
	{ mode: "Dark" as const, glyph: "moon", label: "Dark" },
]

export const panelExtensions: ReadonlyArray<readonly [string, Drawn]> = [
	[
		ThemeEditorOverlay.name,
		{
			create: (kit, fire) => {
				const node = kit.el("div")
				let blank: typeof node | undefined
				let outside: typeof node | undefined
				let popover: typeof node | undefined
				let intensityInput: typeof node | undefined
				let dialNode: typeof node | undefined
				let padNode: typeof node | undefined
				let themesRow: typeof node | undefined
				const glowNodes: Array<typeof node> = []
				const padDynamic: Array<typeof node> = []
				const modeBtns = new Map<string, typeof node>()
				const textureBtns = new Map<string, typeof node>()
				let removeBtn: typeof node | undefined
				let addBtn: typeof node | undefined
				let prevBtn: typeof node | undefined
				let nextBtn: typeof node | undefined
				let themesList: typeof node | undefined
				const placeNodes: Array<typeof node> = []
				let shaderPanel: ReturnType<typeof makeShaderPanel<typeof node>> | undefined
				const closeShaderPanel = () => {
					if (shaderPanel !== undefined) kit.remove(shaderPanel.node)
					shaderPanel = undefined
				}

				return {
					node,
					set: (args) => {
						const decoded = decodeThemeEditor(args)
						if (decoded._tag === "None") return
						const v = decoded.value
						if (!v.open) {
							kit.attr(node, "class", undefined)
							if (blank !== undefined) {
								kit.remove(blank)
								blank = undefined
							}
							if (outside !== undefined) {
								kit.remove(outside)
								outside = undefined
							}
							if (popover !== undefined) {
								kit.remove(popover)
								popover = undefined
							}
							glowNodes.length = 0
							padDynamic.length = 0
							placeNodes.length = 0
							modeBtns.clear()
							textureBtns.clear()
							padNode = undefined
							themesRow = undefined
							themesList = undefined
							intensityInput = undefined
							dialNode = undefined
							removeBtn = undefined
							addBtn = undefined
							prevBtn = undefined
							nextBtn = undefined
							closeShaderPanel()
							return
						}
						kit.attr(node, "class", v.leaving ? `shown ${NativeClass.leaving}` : "shown")
						if (blank === undefined) {
							blank = kit.el("div", { class: NativeClass.tePageBlank, "aria-hidden": "true" })
							kit.append(node, blank)
						}
						while (glowNodes.length > v.glowCount) {
							const last = glowNodes.pop()
							if (last !== undefined) kit.remove(last)
						}
						while (glowNodes.length < v.glowCount) {
							const g = kit.el("span", { class: `te-glow at-${glowNodes.length}` })
							glowNodes.push(g)
							kit.append(blank, g)
						}
						if (outside === undefined) {
							outside = kit.el("div", { class: NativeClass.teOutside })
							kit.on(outside, {
								pointerdown: (_payload, onMessage) => fire("dismiss", {}, onMessage),
							})
							kit.append(node, outside)
						}
						if (popover === undefined) {
							popover = kit.el("div", { role: "dialog" })
							padNode = kit.el("div", { role: "group", "aria-label": "Colors" })
							const modes = kit.el("div", {
								class: "te-modes",
								role: "group",
								"aria-label": "Appearance",
							})
							for (const m of THEME_MODES) {
								const btn = kit.el("button", {
									type: "button",
									class: "te-mode",
									"aria-label": m.label,
									title: m.label,
								})
								kit.append(
									btn,
									kit.el("span", { class: `icon icon-${m.glyph}`, "aria-hidden": "true" }),
								)
								const mode = m.mode
								kit.on(btn, {
									click: (_payload, onMessage) => fire("selectMode", { mode }, onMessage),
								})
								modeBtns.set(mode, btn)
								kit.append(modes, btn)
							}
							kit.append(padNode, modes)
							const padBtns = kit.el("div", { class: "te-pad-buttons" })
							removeBtn = kit.el("button", {
								type: "button",
								class: "te-pad-button",
								"aria-label": "Remove a color",
								title: "Remove a color",
							})
							kit.append(
								removeBtn,
								kit.el("span", { class: "icon icon-minus", "aria-hidden": "true" }),
							)
							kit.on(removeBtn, {
								click: (_payload, onMessage) => fire("removeColor", {}, onMessage),
							})
							addBtn = kit.el("button", {
								type: "button",
								class: "te-pad-button",
								"aria-label": "Add a color",
								title: "Add a color",
							})
							kit.append(
								addBtn,
								kit.el("span", { class: "icon icon-plus", "aria-hidden": "true" }),
							)
							kit.on(addBtn, {
								click: (_payload, onMessage) => fire("addColor", {}, onMessage),
							})
							const shuffleBtn = kit.el("button", {
								type: "button",
								class: "te-pad-button",
								"aria-label": "Shuffle colors",
								title: "Shuffle colors",
							})
							kit.append(
								shuffleBtn,
								kit.el("span", { class: "icon icon-shuffle", "aria-hidden": "true" }),
							)
							kit.on(shuffleBtn, {
								click: (_payload, onMessage) => fire("shuffleColors", {}, onMessage),
							})
							kit.append(padBtns, removeBtn)
							kit.append(padBtns, addBtn)
							kit.append(padBtns, shuffleBtn)
							kit.append(padNode, padBtns)

							themesRow = kit.el("div", { class: "te-row" })
							prevBtn = kit.el("button", {
								type: "button",
								class: "te-page",
								"aria-label": "Previous themes",
								title: "Previous themes",
							})
							kit.append(
								prevBtn,
								kit.el("span", { class: "icon icon-chevron-left", "aria-hidden": "true" }),
							)
							kit.on(prevBtn, {
								click: (_payload, onMessage) => fire("prevPage", {}, onMessage),
							})
							themesList = kit.el("ul", { class: "te-themes", "aria-label": "Themes" })
							nextBtn = kit.el("button", {
								type: "button",
								class: "te-page",
								"aria-label": "More themes",
								title: "More themes",
							})
							kit.append(
								nextBtn,
								kit.el("span", { class: "icon icon-chevron-right", "aria-hidden": "true" }),
							)
							kit.on(nextBtn, {
								click: (_payload, onMessage) => fire("nextPage", {}, onMessage),
							})
							kit.append(themesRow, prevBtn)
							kit.append(themesRow, themesList)
							kit.append(themesRow, nextBtn)

							const textures = kit.el("div", {
								class: "te-textures",
								role: "group",
								"aria-label": "Texture",
							})
							for (const texture of ThemeTexture.literals) {
								const custom = texture === "Custom"
								const btn = kit.el("button", {
									type: "button",
									class: "te-texture",
									"data-texture": texture,
									"aria-label": texture,
									title: custom ? "Custom: write a shader" : texture,
								})
								if (custom)
									kit.append(
										btn,
										kit.el("span", { class: "icon icon-sliders", "aria-hidden": "true" }),
									)
								kit.on(btn, {
									click: (_payload, onMessage) =>
										fire("selectTexture", { texture }, onMessage),
								})
								textureBtns.set(texture, btn)
								kit.append(textures, btn)
							}

							const dials = kit.el("div", { class: "te-dials" })
							const wave = kit.el("label", { class: "te-wave", title: "Intensity" })
							kit.append(
								wave,
								kit.el("span", { class: "te-wave-track", "aria-hidden": "true" }),
							)
							kit.append(wave, kit.el("span", { class: "te-wave-line", "aria-hidden": "true" }))
							intensityInput = kit.el("input", {
								type: "range",
								min: "0",
								max: "100",
								step: "1",
								"aria-label": "Intensity",
							})
							kit.on(intensityInput, {
								input: (payload, onMessage) => {
									const iv = decodeValue(payload)
									return iv._tag === "Some"
										? fire(
												"changeIntensity",
												{ value: Number(iv.value.value) / 100 },
												onMessage,
											)
										: false
								},
							})
							kit.append(wave, intensityInput)
							dialNode = kit.el("div", {
								class: NativeClass.teDial,
								role: "slider",
								tabindex: "0",
								title: "Grain",
								"aria-label": "Grain",
								"aria-valuemin": "0",
								"aria-valuemax": "100",
							})
							kit.append(
								dialNode,
								kit.el("span", { class: "te-dial-ticks", "aria-hidden": "true" }),
							)
							kit.append(
								dialNode,
								kit.el("span", { class: "te-dial-knob", "aria-hidden": "true" }),
							)
							kit.append(
								dialNode,
								kit.el("span", { class: "te-dial-pointer", "aria-hidden": "true" }),
							)
							kit.append(dials, wave)
							kit.append(dials, dialNode)

							kit.append(popover, padNode)
							kit.append(popover, themesRow)
							kit.append(popover, textures)
							kit.append(popover, dials)
							kit.append(node, popover)
						}

						kit.attr(
							popover,
							"class",
							v.dark ? `${NativeClass.tePopover} ${NativeClass.dark}` : NativeClass.tePopover,
						)
						kit.attr(popover, "inert", v.leaving ? "" : undefined)
						kit.attr(popover, "aria-label", `Edit Theme: ${v.themeName}`)

						if (padNode !== undefined) {
							const padClasses: string[] = [NativeClass.tePad]
							if (v.dark) padClasses.push(NativeClass.dark)
							if (v.dragging) padClasses.push(NativeClass.dragging)
							kit.attr(padNode, "class", padClasses.join(" "))
							for (const [m, btn] of modeBtns) {
								const on = v.mode === m
								kit.attr(btn, "class", on ? "te-mode selected" : "te-mode")
								kit.attr(btn, "aria-pressed", ariaFlag(on))
							}
							for (const old of padDynamic) kit.remove(old)
							padDynamic.length = 0
							const padButtonsRef = removeBtn !== undefined ? undefined : undefined
							for (const handle of v.handles) {
								const cls = ["te-handle"]
								if (handle.primary) cls.push(NativeClass.primary)
								if (handle.active) cls.push("active")
								const hNode = kit.el("span", {
									class: cls.join(" "),
									"aria-hidden": "true",
									title: handle.color,
									"data-x": String(handle.x),
									"data-y": String(handle.y),
								})
								padDynamic.push(hNode)
								kit.append(padNode, hNode, padButtonsRef)
							}
						}
						for (const [texture, btn] of textureBtns) {
							const on = v.texture === texture
							kit.attr(btn, "class", on ? "te-texture selected" : "te-texture")
							kit.attr(btn, "aria-pressed", ariaFlag(on))
						}
						if (removeBtn !== undefined)
							kit.attr(removeBtn, "disabled", v.canRemoveColor ? undefined : "")
						if (addBtn !== undefined) kit.attr(addBtn, "disabled", v.canAddColor ? undefined : "")
						if (prevBtn !== undefined)
							kit.attr(prevBtn, "disabled", v.canPrevPage ? undefined : "")
						if (nextBtn !== undefined)
							kit.attr(nextBtn, "disabled", v.canNextPage ? undefined : "")
						if (themesList !== undefined) {
							for (const old of placeNodes) kit.remove(old)
							placeNodes.length = 0
							for (const place of v.places) {
								if (place._tag === "Import") {
									const li = kit.el("li", { class: "te-theme" })
									const btn = kit.el("button", {
										type: "button",
										class: `${NativeClass.teSwatch} te-import`,
										title: "Import the themes of your Arc spaces",
										"aria-label": "Import from Arc",
									})
									kit.append(
										btn,
										kit.el("span", { class: "icon icon-import", "aria-hidden": "true" }),
									)
									kit.on(btn, {
										click: (_payload, onMessage) =>
											fire("importArcThemes", {}, onMessage),
									})
									kit.append(li, btn)
									placeNodes.push(li)
									kit.append(themesList, li)
								} else {
									const li = kit.el("li", {
										class: place.selected ? "te-theme selected" : "te-theme",
									})
									const btn = kit.el("button", {
										type: "button",
										class: NativeClass.teSwatch,
										"data-theme": place.id,
										"data-color": place.color,
										title: place.name,
										"aria-label": place.name,
										"aria-pressed": ariaFlag(place.selected),
									})
									const id = place.id
									kit.on(btn, {
										click: (_payload, onMessage) =>
											fire("selectTheme", { id }, onMessage),
									})
									kit.append(li, btn)
									if (place.deletable) {
										const del = kit.el("button", {
											type: "button",
											class: "te-theme-delete",
											"aria-label": `Delete ${place.name}`,
											title: `Delete ${place.name}`,
										})
										kit.append(
											del,
											kit.el("span", {
												class: "icon icon-close",
												"aria-hidden": "true",
											}),
										)
										kit.on(del, {
											click: (_payload, onMessage) =>
												fire("deleteTheme", { id }, onMessage),
										})
										kit.append(li, del)
									}
									placeNodes.push(li)
									kit.append(themesList, li)
								}
							}
						}
						if (intensityInput !== undefined) {
							const pct = String(Math.round(v.intensity * 100))
							kit.attr(intensityInput, "value", pct)
							kit.prop(intensityInput, "value", pct)
						}
						if (dialNode !== undefined) {
							kit.attr(dialNode, "aria-valuenow", String(Math.round(v.grain * 100)))
							kit.attr(dialNode, "data-value", v.grain.toFixed(3))
						}
						if (v.shader === null) closeShaderPanel()
						else {
							if (shaderPanel === undefined) {
								shaderPanel = makeShaderPanel(kit, fire)
								kit.append(node, shaderPanel.node)
							}
							shaderPanel.set(v.shader, v.dark, v.leaving)
						}
					},
				}
			},
		},
	],
	[
		SiteControlsOverlay.name,
		{
			create: (kit, fire) => {
				const node = kit.el("div", { class: "site-layer" })
				let backdrop: typeof node | undefined
				let popover: typeof node | undefined
				let arrow: typeof node | undefined
				const bodyNodes: Array<typeof node> = []
				let cssArea: typeof node | undefined
				let jsArea: typeof node | undefined
				let saveBtn: typeof node | undefined
				let codeMode = false

				const clearBody = () => {
					for (const each of bodyNodes) kit.remove(each)
					bodyNodes.length = 0
					cssArea = undefined
					jsArea = undefined
					saveBtn = undefined
					codeMode = false
				}

				const rowContent = (glyphName: string, title: string, state: string) => {
					const iconWrap = kit.el("span", { class: "site-row-icon" })
					kit.append(
						iconWrap,
						kit.el("span", { class: `icon icon-${glyphName}`, "aria-hidden": "true" }),
					)
					const textWrap = kit.el("span", { class: "site-row-text" })
					const titleSpan = kit.el("span", { class: "site-row-title" })
					kit.append(titleSpan, kit.text(title))
					const stateSpan = kit.el("span", { class: "site-row-state" })
					kit.append(stateSpan, kit.text(state))
					kit.append(textWrap, titleSpan)
					kit.append(textWrap, stateSpan)
					return [iconWrap, textWrap] as const
				}

				return {
					node,
					set: (args) => {
						const decoded = decodeSiteControls(args)
						if (decoded._tag === "None") return
						const v = decoded.value
						if (!v.open) {
							kit.attr(node, "class", "site-layer")
							if (backdrop !== undefined) {
								kit.remove(backdrop)
								backdrop = undefined
							}
							if (popover !== undefined) {
								kit.remove(popover)
								popover = undefined
								arrow = undefined
							}
							clearBody()
							return
						}
						kit.attr(
							node,
							"class",
							v.leaving ? `site-layer ${NativeClass.leaving}` : "site-layer",
						)
						if (backdrop === undefined) {
							backdrop = kit.el("div", { class: NativeClass.siteBackdrop })
							kit.on(backdrop, {
								pointerdown: (_payload, onMessage) => fire("dismiss", {}, onMessage),
							})
							kit.append(node, backdrop)
						}
						if (!v.hasPopover) {
							if (popover !== undefined) {
								kit.remove(popover)
								popover = undefined
								arrow = undefined
								clearBody()
							}
							return
						}
						if (popover === undefined) {
							popover = kit.el("div", {
								class: NativeClass.sitePopover,
								role: "dialog",
								"aria-label": "Site Controls",
							})
							arrow = kit.el("span", { class: "site-arrow", "aria-hidden": "true" })
							kit.append(popover, arrow)
							kit.append(node, popover)
						}
						kit.attr(popover, "inert", v.leaving ? "" : undefined)

						if (v.code !== null) {
							// Keep textareas alive while typing in code editor so focus/selection never resets.
							if (
								codeMode &&
								cssArea !== undefined &&
								(jsArea !== undefined) === (v.code.js !== null) &&
								saveBtn !== undefined
							) {
								kit.prop(cssArea, "value", v.code.css)
								if (jsArea) kit.prop(jsArea, "value", v.code.js)
								kit.attr(saveBtn, "disabled", v.code.changed ? undefined : "")
								return
							}
							clearBody()
							codeMode = true
							const editor = kit.el("div", { class: "boost-code" })
							const header = kit.el("div", { class: "boost-code-header" })
							const back = kit.el("button", {
								type: "button",
								class: "site-round",
								"aria-label": "Back",
								title: "Back",
							})
							kit.append(
								back,
								kit.el("span", { class: "icon icon-chevron-left", "aria-hidden": "true" }),
							)
							kit.on(back, { click: (_payload, onMessage) => fire("closeCode", {}, onMessage) })
							const titleSpan = kit.el("span", { class: "boost-code-title" })
							kit.append(titleSpan, kit.text(v.code.host))
							kit.append(header, back)
							kit.append(header, titleSpan)
							kit.append(editor, header)

							const cssLabel = kit.el("label", { class: "boost-code-label" })
							kit.append(cssLabel, kit.text("CSS"))
							cssArea = kit.el("textarea", {
								class: "boost-code-field",
								spellcheck: "false",
								autocomplete: "off",
								placeholder: "body { … }",
							})
							kit.prop(cssArea, "value", v.code.css)
							kit.on(cssArea, {
								input: (payload, onMessage) => {
									const iv = decodeValue(payload)
									return iv._tag === "Some"
										? fire("updateCss", { value: iv.value.value }, onMessage)
										: false
								},
							})
							kit.append(cssLabel, cssArea)
							kit.append(editor, cssLabel)

							if (v.code.js !== null) {
								const jsLabel = kit.el("label", { class: "boost-code-label" })
								kit.append(jsLabel, kit.text("JavaScript"))
								jsArea = kit.el("textarea", {
									class: "boost-code-field",
									spellcheck: "false",
									autocomplete: "off",
									placeholder: "document.title = …",
								})
								kit.prop(jsArea, "value", v.code.js)
								kit.on(jsArea, {
									input: (payload, onMessage) => {
										const iv = decodeValue(payload)
										return iv._tag === "Some"
											? fire("updateJs", { value: iv.value.value }, onMessage)
											: false
									},
								})
								kit.append(jsLabel, jsArea)
								kit.append(editor, jsLabel)

								const note = kit.el("p", { class: "boost-code-note" })
								kit.append(
									note,
									kit.text(
										"The JavaScript runs in the site's own pages as they load, in every frame of the site. Saving a change to it reloads the page.",
									),
								)
								kit.append(editor, note)
							}
							const buttons = kit.el("div", { class: "boost-code-buttons" })
							const delBtn = kit.el("button", {
								type: "button",
								class: "boost-text-button danger",
							})
							kit.append(delBtn, kit.text("Delete Boost"))
							kit.on(delBtn, {
								click: (_payload, onMessage) => fire("deleteBoost", {}, onMessage),
							})
							saveBtn = kit.el("button", {
								type: "button",
								class: `boost-text-button ${NativeClass.primary}`,
								disabled: v.code.changed ? undefined : "",
							})
							kit.append(saveBtn, kit.text("Save"))
							kit.on(saveBtn, {
								click: (_payload, onMessage) => fire("saveCode", {}, onMessage),
							})
							kit.append(buttons, delBtn)
							kit.append(buttons, saveBtn)
							kit.append(editor, buttons)

							bodyNodes.push(editor)
							kit.append(popover, editor)
							return
						}

						clearBody()
						const actionsRow = kit.el("div", { class: "site-actions" })
						for (const act of v.actions) {
							const btn = kit.el("button", {
								type: "button",
								class: act.done ? "site-action done" : "site-action",
								"aria-label": act.label,
								"data-tip": act.label,
							})
							kit.append(
								btn,
								kit.el("span", { class: `icon icon-${act.glyph}`, "aria-hidden": "true" }),
							)
							if (act.done) {
								const spark = kit.el("span", {
									class: NativeClass.spark,
									"aria-hidden": "true",
								})
								for (let i = 0; i < 8; i++) kit.append(spark, kit.el("span"))
								kit.append(btn, spark)
							}
							const id = act.id
							kit.on(btn, {
								click: (payload, onMessage) => {
									const pt = decodePoint(payload)
									const x = pt._tag === "Some" ? pt.value.x : 0
									const y = pt._tag === "Some" ? pt.value.y : 0
									return fire("action", { id, x, y }, onMessage)
								},
							})
							kit.append(actionsRow, btn)
						}
						bodyNodes.push(actionsRow)
						kit.append(popover, actionsRow)

						const scroll = kit.el("div", { class: "site-scroll" })
						if (v.boost._tag !== "None") {
							const sec = kit.el("section")
							const appendZap = (zapped: number) => {
								const zapRow = kit.el("div", {
									class: zapped > 0 ? "site-row on" : "site-row",
								})
								const zapBtn = kit.el("button", { type: "button", class: "boost-row-button" })
								for (const part of rowContent(
									"zap",
									"Zap",
									zapped === 0 ? "Click an element to hide it" : `${zapped} hidden`,
								))
									kit.append(zapBtn, part)
								kit.on(zapBtn, { click: (_payload, onMessage) => fire("zap", {}, onMessage) })
								kit.append(zapRow, zapBtn)
								if (zapped > 0) {
									const restore = kit.el("button", {
										type: "button",
										class: "site-round",
										"aria-label": "Show Zapped Elements Again",
										title: "Show Again",
									})
									kit.append(
										restore,
										kit.el("span", { class: "icon icon-reload", "aria-hidden": "true" }),
									)
									kit.on(restore, {
										click: (_payload, onMessage) => fire("restoreZapped", {}, onMessage),
									})
									kit.append(zapRow, restore)
								}
								kit.append(sec, zapRow)
							}
							if (v.boost._tag === "Create") {
								const h2 = kit.el("h2", { class: "site-heading" })
								kit.append(h2, kit.text("Boost"))
								kit.append(sec, h2)
								const createBtn = kit.el("button", { type: "button", class: "site-row" })
								for (const part of rowContent(
									"sparkle",
									`Boost ${v.boost.host}`,
									"Change how it looks, for you",
								))
									kit.append(createBtn, part)
								kit.on(createBtn, {
									click: (_payload, onMessage) => fire("createBoost", {}, onMessage),
								})
								kit.append(sec, createBtn)
								appendZap(0)
							} else {
								const head = kit.el("div", { class: "boost-heading" })
								const h2 = kit.el("h2", { class: "site-heading" })
								kit.append(h2, kit.text("Boost"))
								const sw = kit.el("button", {
									type: "button",
									class: v.boost.enabled ? "boost-switch on" : "boost-switch",
									role: "switch",
									"aria-checked": ariaFlag(v.boost.enabled),
									"aria-label": `Boost ${v.boost.host}`,
									title: v.boost.enabled ? "Turn Off" : "Turn On",
								})
								kit.on(sw, {
									click: (_payload, onMessage) => fire("toggleBoost", {}, onMessage),
								})
								kit.append(head, h2)
								kit.append(head, sw)
								kit.append(sec, head)

								const settingsDiv = kit.el("div", {
									class: v.boost.enabled ? "boost-settings" : "boost-settings off",
								})
								const settingDiv = kit.el("div", { class: "boost-setting" })
								const labelSpan = kit.el("span", { class: "boost-setting-label" })
								kit.append(labelSpan, kit.text("Font"))
								const chips = kit.el("div", {
									class: "boost-chips",
									role: "group",
									"aria-label": "Font",
								})
								for (const chip of v.boost.fonts) {
									const btn = kit.el("button", {
										type: "button",
										class: chip.chosen ? "boost-chip chosen" : "boost-chip",
										"aria-label": chip.label,
										"aria-pressed": ariaFlag(chip.chosen),
										title: chip.label,
									})
									const sample = kit.el("span", {
										class: `boost-font font-${chip.font.toLowerCase()}`,
									})
									kit.append(sample, kit.text("Aa"))
									kit.append(btn, sample)
									const font = chip.font
									kit.on(btn, {
										click: (_payload, onMessage) =>
											fire("pickBoostFont", { font }, onMessage),
									})
									kit.append(chips, btn)
								}
								kit.append(settingDiv, labelSpan)
								kit.append(settingDiv, chips)
								kit.append(settingsDiv, settingDiv)
								kit.append(sec, settingsDiv)

								appendZap(v.boost.zapped)

								const codeBtn = kit.el("button", {
									type: "button",
									class: v.boost.codeHasContent ? "site-row on" : "site-row",
								})
								for (const part of rowContent("code", "Code", v.boost.codeState))
									kit.append(codeBtn, part)
								kit.on(codeBtn, {
									click: (_payload, onMessage) => fire("editCode", {}, onMessage),
								})
								kit.append(sec, codeBtn)
							}
							kit.append(scroll, sec)
						}

						if (v.showExtensions) {
							const sec = kit.el("section")
							const h2 = kit.el("h2", { class: "site-heading" })
							kit.append(h2, kit.text("Extensions"))
							const grid = kit.el("div", { class: "site-extensions" })
							for (const ext of v.extensions) {
								const tileWrap = kit.el("div", { class: "site-extension" })
								const tileBtn = kit.el("button", {
									type: "button",
									class: "site-tile",
									"aria-label": ext.name,
									title: ext.name,
								})
								if (ext.icon !== null) {
									kit.append(tileBtn, kit.el("img", { src: ext.icon, alt: "" }))
								} else {
									kit.append(
										tileBtn,
										kit.el("span", { class: "icon icon-puzzle", "aria-hidden": "true" }),
									)
								}
								const id = ext.id
								kit.on(tileBtn, {
									click: (_payload, onMessage) => fire("clickExtension", { id }, onMessage),
								})
								const pinBtn = kit.el("button", {
									type: "button",
									class: ext.pinned ? "site-pin pinned" : "site-pin",
									"aria-label": `Show ${ext.name} in the Address Bar`,
									"aria-pressed": ariaFlag(ext.pinned),
									title: ext.pinned ? "Unpin from Address Bar" : "Pin to Address Bar",
								})
								kit.append(
									pinBtn,
									kit.el("span", { class: "icon icon-pin", "aria-hidden": "true" }),
								)
								kit.on(pinBtn, {
									click: (_payload, onMessage) => fire("pinExtension", { id }, onMessage),
								})
								kit.append(tileWrap, tileBtn)
								kit.append(tileWrap, pinBtn)
								kit.append(grid, tileWrap)
							}
							if (v.canAddExtension) {
								const add = kit.el("button", {
									type: "button",
									class: "site-tile",
									"aria-label": "Add Extension",
									title: "Add Extension",
								})
								kit.append(
									add,
									kit.el("span", { class: "icon icon-plus", "aria-hidden": "true" }),
								)
								kit.on(add, {
									click: (_payload, onMessage) => fire("addExtension", {}, onMessage),
								})
								kit.append(grid, add)
							}
							kit.append(sec, h2)
							kit.append(sec, grid)
							kit.append(scroll, sec)
						}

						const settingsSec = kit.el("section", { class: "site-settings" })
						const settingsHeading = kit.el("h2", { class: "site-heading" })
						kit.append(settingsHeading, kit.text("Settings"))
						kit.append(settingsSec, settingsHeading)
						for (const row of v.settings) {
							const cls = ["site-row"]
							if (row.on) cls.push("on")
							if (row.blocked) cls.push("blocked")
							const btn = kit.el("button", {
								type: "button",
								class: cls.join(" "),
								role: row.role ?? undefined,
								"aria-checked":
									row.ariaChecked === null ? undefined : ariaFlag(row.ariaChecked),
								"aria-pressed":
									row.ariaPressed === null ? undefined : ariaFlag(row.ariaPressed),
								"aria-label": row.ariaLabel ?? undefined,
								title: row.titleAttr ?? undefined,
								disabled: row.disabled ? "" : undefined,
							})
							for (const part of rowContent(row.glyph, row.title, row.state))
								kit.append(btn, part)
							const id = row.id
							kit.on(btn, {
								click: (_payload, onMessage) =>
									row.disabled ? false : fire("setting", { id }, onMessage),
							})
							kit.append(settingsSec, btn)
						}
						const zoomRow = kit.el("div", { class: v.zoom !== 100 ? "site-row on" : "site-row" })
						for (const part of rowContent("zoom", "Zoom", `${v.zoom}%`)) kit.append(zoomRow, part)
						const zoomBtns = kit.el("div", { class: "site-zoom" })
						const outBtn = kit.el("button", {
							type: "button",
							class: "site-round",
							"aria-label": "Zoom Out",
							title: "Zoom Out",
							disabled: v.canZoomOut ? undefined : "",
						})
						kit.append(
							outBtn,
							kit.el("span", { class: "icon icon-minus", "aria-hidden": "true" }),
						)
						kit.on(outBtn, {
							click: (_payload, onMessage) =>
								v.canZoomOut ? fire("zoomOut", {}, onMessage) : false,
						})
						const inBtn = kit.el("button", {
							type: "button",
							class: "site-round",
							"aria-label": "Zoom In",
							title: "Zoom In",
							disabled: v.canZoomIn ? undefined : "",
						})
						kit.append(inBtn, kit.el("span", { class: "icon icon-plus", "aria-hidden": "true" }))
						kit.on(inBtn, {
							click: (_payload, onMessage) =>
								v.canZoomIn ? fire("zoomIn", {}, onMessage) : false,
						})
						kit.append(zoomBtns, outBtn)
						kit.append(zoomBtns, inBtn)
						kit.append(zoomRow, zoomBtns)
						kit.append(settingsSec, zoomRow)
						kit.append(scroll, settingsSec)
						bodyNodes.push(scroll)
						kit.append(popover, scroll)

						const footer = kit.el("footer", { class: "site-footer" })
						const secSpan = kit.el("span", {
							class: v.secure ? "site-secure" : "site-secure insecure",
							title: v.securityTitle,
						})
						kit.append(
							secSpan,
							kit.el("span", {
								class: `icon icon-${v.secure ? "lock" : "unlocked"}`,
								"aria-hidden": "true",
							}),
						)
						kit.append(secSpan, kit.text(v.securityLabel))
						const moreBtn = kit.el("button", {
							type: "button",
							class: "site-round",
							"aria-label": "More Site Controls",
							title: "More",
						})
						kit.append(
							moreBtn,
							kit.el("span", { class: "icon icon-more", "aria-hidden": "true" }),
						)
						kit.on(moreBtn, {
							click: (payload, onMessage) => {
								const pt = decodePoint(payload)
								const x = pt._tag === "Some" ? pt.value.x : 0
								const y = pt._tag === "Some" ? pt.value.y : 0
								return fire("more", { x, y }, onMessage)
							},
						})
						kit.append(footer, secSpan)
						kit.append(footer, moreBtn)
						bodyNodes.push(footer)
						kit.append(popover, footer)
					},
				}
			},
		},
	],
]
