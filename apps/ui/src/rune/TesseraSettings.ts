/**
 * Rune styles for Tessera Settings screens and controls (`barkThemes.settings`),
 * resolved declaratively from `BarkDesign.ts` via `settingsStyles`, `controlStyles`, and `extensionStyles`.
 * Only viewport-responsive frame dimensions and live `BrowserState`-driven values (theme backdrops,
 * grain, slider ranges, select option lists, tab indicator shift) are computed dynamically here.
 */
import { backdropOf, type BrowserState } from "@bark/protocol"
import type { PrimitiveStateKey } from "@mapletechlabs/tessera/style"
import { grainOpacity, shownTheme } from "../theme.ts"
import { barkThemes, controlStyles, extensionStyles, resolveStyle, settingsStyles } from "./BarkDesign.ts"
import type { Node } from "./Host.ts"
import { tag, part, partOf, option, ownerOf } from "./TesseraParts.ts"
import { backdropPaint } from "./Styles.ts"
import { NAV_SEARCH, settingsFrame, themeColumns, columnsOf, TILES } from "../design/Settings.ts"
import { NAV_ROW } from "../design/Tokens.ts"
import { numberRow } from "./Wire.ts"

type Size = { width: number; height: number }
type Attributes = Record<string, string>

const THEME = barkThemes.settings

/** Names a part the host moves between patches (`settings_player.rs`), and the part it goes by. */
function bindPlayer(a: Attributes, part: "indicator" | "tile" | "switch" | "knob", owner?: Node) {
	a.settingsPlayer = part
	if (owner) a.settingsOwner = String(owner.id)
}

const { height: ROW_HEIGHT, gap: ROW_GAP } = NAV_ROW
const DIVIDER = "ink-text@0.09"
const SELECT_FACE = [12, 20, 6] as const

const choicesOf = (select: Node) => {
	const options = select.children.filter((child) => child.tag === "option")
	const value = select.attrs.get("value")
	return { options, chosen: options.find((each) => each.attrs.get("value") === value) ?? options[0] }
}

const themed = (backdrop: Parameters<typeof backdropPaint>[0], strength = 1): Attributes => ({
	...backdropPaint(backdrop),
	flat: "1",
	backdrop: String(strength),
})

/** Whether `n` sits inside the Settings theme (`.theme(barkThemes.settings)`). */
export const inSettingsPage = (n: Node): boolean => n.style?.themeName === "settings"

/** Styles text nodes inside a Tessera Settings page. */
export function tesseraSettingsText(n: Node, a: Attributes): boolean {
	if (n.style?.themeName !== "settings") return false
	const parent = n.parent
	if (
		(part(parent) === "description" &&
			part(parent?.parent) === "text" &&
			tag(parent?.parent?.parent) === "property") ||
		parent?.tsStyle === settingsStyles.intro() ||
		(tag(parent) === "text" &&
			(parent?.parent?.tsStyle === settingsStyles.page || partOf(parent?.parent, "content", "section")))
	) {
		a.wrap = "1"
		a.pretty = "wrap"
	} else if (
		(part(parent) === "label" &&
			part(parent?.parent) === "text" &&
			tag(parent?.parent?.parent) === "property") ||
		tag(parent) === "banner" ||
		partOf(parent, "description", "banner") ||
		tag(parent) === "emptyState" ||
		partOf(parent, "title", "emptyState") ||
		partOf(parent, "description", "emptyState")
	) {
		a.wrap = "1"
	}
	if (
		tag(parent) === "emptyState" ||
		partOf(parent, "title", "emptyState") ||
		partOf(parent, "description", "emptyState")
	)
		a.centerText = "1"
	if (part(parent) === "choice" && option(parent, "selected") === undefined) a.hoverColor = "ink-text"
	return true
}

/** Styles Tessera nodes inside the Settings sheet & standalone Settings pages (`barkThemes.settings`). */
export function tesseraSettingsStyle(
	n: Node,
	a: Attributes,
	{ width: w, height: h }: Size,
	state: BrowserState | null,
): boolean {
	if (n.style?.themeName !== "settings") return false
	const t = tag(n)
	const p = part(n)
	const ownStyle = n.tsStyle
	const frame = settingsFrame(w, h)

	// 1. Settings sheet backdrop & panel (dynamic responsive frame over declarative style)
	if (partOf(n, "backdrop", "sheet")) {
		Object.assign(a, resolveStyle(settingsStyles.sheetBackdrop, { theme: THEME }))
		return true
	}
	if (partOf(n, "panel", "sheet")) {
		Object.assign(a, resolveStyle(settingsStyles.sheetPanel, { theme: THEME }), {
			width: String(frame.width),
			height: String(frame.height),
			absolute: "1",
			left: String((w - frame.width) / 2),
			top: String((h - frame.height) / 2),
		})
		return true
	}

	// 2. Explicit `.style(...)` attached directly on Settings containers & elements
	if (ownStyle !== undefined && ownStyle !== settingsStyles.windowPreviewGroup) {
		if (ownStyle === settingsStyles.nav) {
			Object.assign(a, resolveStyle(ownStyle, { theme: THEME }), { width: String(frame.nav) })
			if (state) {
				const { backdrop } = shownTheme(state)
				Object.assign(a, themed(backdrop, 0.4), {
					grain: String(grainOpacity(backdrop.grain)),
					grainTile: "120",
				})
			}
			return true
		}
		if (ownStyle === settingsStyles.navHeader) {
			Object.assign(a, resolveStyle(ownStyle, { theme: THEME }), { height: String(frame.header) })
			if (frame.compact) {
				delete a["padding-left"]
				delete a["padding-right"]
				a.justify = "center"
			}
			return true
		}
		if (ownStyle === settingsStyles.navTitle) {
			if (frame.compact) a.hidden = "1"
			else Object.assign(a, resolveStyle(ownStyle, { theme: THEME }))
			return true
		}
		if (ownStyle === settingsStyles.panel) {
			Object.assign(a, resolveStyle(ownStyle, { theme: THEME }), {
				before: numberRow("before", [-1, 0, null, 0, 1, null, null], DIVIDER),
			})
			return true
		}
		if (ownStyle === settingsStyles.panelHeader) {
			Object.assign(a, resolveStyle(ownStyle, { theme: THEME }), {
				height: String(frame.header),
				"padding-left": String(frame.gutter),
				"padding-right": String(frame.gutter - 6),
			})
			return true
		}
		if (ownStyle === settingsStyles.page) {
			Object.assign(a, resolveStyle(ownStyle, { theme: THEME }), {
				"padding-left": String(frame.gutter),
				"padding-right": String(frame.gutter),
			})
			return true
		}
		if (ownStyle === settingsStyles.groupFoot()) {
			Object.assign(
				a,
				resolveStyle(settingsStyles.groupFoot({ split: n.children.length > 1 || undefined }), {
					theme: THEME,
				}),
			)
			return true
		}
		if (ownStyle === settingsStyles.cardRow()) {
			const subsequent = n.parent?.children[0] !== n
			Object.assign(
				a,
				resolveStyle(settingsStyles.cardRow({ subsequent: subsequent || undefined }), {
					theme: THEME,
				}),
			)
			return true
		}
		if (ownStyle === settingsStyles.cardSubSection()) {
			const subsequent = n.parent?.children[0] !== n
			Object.assign(
				a,
				resolveStyle(settingsStyles.cardSubSection({ subsequent: subsequent || undefined }), {
					theme: THEME,
				}),
			)
			return true
		}
		if (ownStyle === settingsStyles.fieldBar()) {
			const inCard = tag(n.parent?.parent) === "frame"
			Object.assign(
				a,
				resolveStyle(settingsStyles.fieldBar({ place: inCard ? "inCard" : "standalone" }), {
					theme: THEME,
				}),
			)
			return true
		}
		if (ownStyle === settingsStyles.cardBody()) {
			const density = option(n, "density") === "relaxed" ? "relaxed" : "regular"
			const align = option(n, "align") === "start" ? "start" : "stretch"
			Object.assign(a, resolveStyle(settingsStyles.cardBody({ density, align }), { theme: THEME }))
			return true
		}
		if (ownStyle === settingsStyles.intro()) {
			const inSection = partOf(n.parent, "content", "section")
			Object.assign(
				a,
				resolveStyle(settingsStyles.intro({ inSection: inSection || undefined }), { theme: THEME }),
			)
			return true
		}
		Object.assign(a, resolveStyle(ownStyle, { theme: THEME }))
		return true
	}

	// 3. Vertical tab bar for Settings navigation
	if (t === "tabBar") {
		Object.assign(a, resolveStyle(controlStyles.tabBar, { theme: THEME }))
		return true
	}
	if (partOf(n, "indicator", "tabBar")) {
		bindPlayer(a, "indicator", n.parent)
		const index = Number(n.attrs.get("data-at") ?? 0)
		Object.assign(a, resolveStyle(controlStyles.tabBarIndicator, { theme: THEME }), {
			// Where it is first drawn, before the host has measured the rows.
			shift: "0 " + index * (ROW_HEIGHT + ROW_GAP),
		})
		return true
	}
	if (partOf(n, "tab", "tabBar")) {
		const selected = option(n, "selected") !== undefined
		Object.assign(
			a,
			resolveStyle(controlStyles.tabBarTab, {
				theme: THEME,
				states: selected ? ["selected"] : undefined,
			}),
		)
		if (frame.compact) {
			delete a["padding-left"]
			delete a["padding-right"]
			a.justify = "center"
		}
		return true
	}
	if (p === "tile" && part(n.parent) === "tab") {
		bindPlayer(a, "tile", n.parent)
		Object.assign(a, resolveStyle(controlStyles.tabBarTile, { theme: THEME }))
		const pair = TILES.get(option(n, "tint") ?? "") ?? ["#9a9aa2", "#5c5c66"]
		a.linear = `160 ${pair[0]} 0 ${pair[1]} 1`
		return true
	}
	if (n.has("icon") && part(n.parent) === "tile") {
		a.color = "#ffffff"
		return true
	}
	if (p === "label" && part(n.parent) === "tab") {
		if (frame.compact) a.hidden = "1"
		else Object.assign(a, resolveStyle(controlStyles.tabBarLabel, { theme: THEME }))
		return true
	}

	// 4. Custom extensions (`bark.mark`, `bark.tile`, `bark.profileMark`, `bark.themeSwatch`, `bark.windowPreview`)
	if (p === "barkMark") {
		const markSurface = option(n, "surface") === "nav" ? "nav" : "about"
		Object.assign(a, resolveStyle(extensionStyles.mark({ surface: markSurface }), { theme: THEME }))
		return true
	}
	if (n.has("mark") && part(n.parent) === "barkMark") {
		const markSurface = option(n.parent, "surface") === "nav" ? "nav" : "about"
		Object.assign(a, resolveStyle(extensionStyles.markGlyph({ surface: markSurface }), { theme: THEME }))
		return true
	}
	if (p === "barkTile") {
		const inCatalog =
			option(n.parent, "ts-slot") === "leading" &&
			tag(n.parent?.parent?.parent?.parent) === "grid" &&
			option(n.parent?.parent?.parent?.parent, "density") === "tight"
		const tileSize = inCatalog ? "catalog" : option(n, "large") !== undefined ? "large" : "regular"
		const letter = option(n, "letter") !== undefined
		Object.assign(
			a,
			resolveStyle(extensionStyles.tile({ size: tileSize, letter: letter || undefined }), {
				theme: THEME,
			}),
		)
		const pair = TILES.get(option(n, "tint") ?? "")
		if (pair) a.linear = `160 ${pair[0]} 0 ${pair[1]} 1`
		return true
	}
	if (n.has("icon") && part(n.parent) === "barkTile") {
		const tile = n.parent
		const inCatalog =
			option(tile?.parent, "ts-slot") === "leading" &&
			tag(tile?.parent?.parent?.parent?.parent) === "grid" &&
			option(tile?.parent?.parent?.parent?.parent, "density") === "tight"
		const tileSize = inCatalog ? "catalog" : option(tile, "large") !== undefined ? "large" : "regular"
		Object.assign(a, resolveStyle(extensionStyles.tileIcon({ size: tileSize }), { theme: THEME }))
		return true
	}
	if (p === "profileMark") {
		const inNav = option(n.parent?.parent?.parent, "appearance") === "account"
		Object.assign(
			a,
			resolveStyle(extensionStyles.profileMark({ place: inNav ? "nav" : "row" }), { theme: THEME }),
		)
		if (inNav) {
			if (state) Object.assign(a, themed(shownTheme(state).backdrop))
		} else {
			const id = n.attrs.get("data-theme")
			const theme = id ? state?.themes.find((each) => each.id === id) : undefined
			if (theme && state) Object.assign(a, themed(backdropOf(theme, state.appearance)))
		}
		return true
	}
	if ((n.has("profile-glyph") || n.has("profile-emoji")) && part(n.parent) === "profileMark") {
		const inNav = option(n.parent?.parent?.parent?.parent, "appearance") === "account"
		if (inNav) {
			Object.assign(
				a,
				resolveStyle(
					n.has("profile-glyph")
						? extensionStyles.profileMarkGlyph({ place: "nav" })
						: extensionStyles.profileMarkEmoji({ place: "nav" }),
					{ theme: THEME },
				),
			)
		}
		return true
	}
	if (p === "themeSwatch") {
		const columns = themeColumns(frame.content)
		const selected = option(n.parent?.parent?.parent, "selected") !== undefined
		Object.assign(
			a,
			resolveStyle(extensionStyles.themeSwatch, {
				theme: THEME,
				states: selected ? ["selected"] : undefined,
			}),
			{ height: String(((frame.content - (columns - 1) * 14) / columns) * 0.625) },
		)
		const id = n.attrs.get("data-theme")
		const theme = id ? state?.themes.find((each) => each.id === id) : undefined
		if (theme && state) Object.assign(a, themed(backdropOf(theme, state.appearance)))
		if (!selected) {
			a.after = numberRow(
				"after",
				[0, 0, 0, 0, null, null, 9],
				"#00000000",
				"0.5",
				"#00000024|#ffffff2e",
			)
		}
		return true
	}
	if (p === "windowPreview" && part(n.parent) === "choice") {
		const tight = frame.content < 520
		const selected = option(n.parent, "selected") !== undefined
		Object.assign(
			a,
			resolveStyle(extensionStyles.windowPreview, {
				theme: THEME,
				states: selected ? ["selected"] : undefined,
			}),
			{ width: String(tight ? 74 : 86) },
		)
		if (!selected) {
			a.after = numberRow("after", [0, 0, 0, 0, null, null, 9], "#00000000", "1", DIVIDER)
			a.groupBox = numberRow("groupBox", [-2, -2, -2, -2, null, null, 11], "#00000000", "2", "ink-line")
		}
		if (state) Object.assign(a, themed(shownTheme(state).backdrop))
		return true
	}
	if (part(n.parent) === "windowPreview") {
		const tight = frame.content < 520
		const width = tight ? 74 : 86
		const layout = n.parent?.attrs.get("data-layout")
		const unified = layout === "Unified"
		const at = (left: number, top: number, wide: number, tall?: number) => {
			Object.assign(a, { absolute: "1", left: String(left), top: String(top), width: String(wide) })
			if (tall !== undefined) a.height = String(tall)
		}
		if (p === "windowPage") {
			Object.assign(a, resolveStyle(extensionStyles.windowPreviewPage, { theme: THEME }))
			at(26, unified ? 15 : 4, width - 30, unified ? 35 : 46)
		} else if (p === "windowTabs") {
			Object.assign(a, resolveStyle(extensionStyles.windowPreviewTabs, { theme: THEME }))
			at(5, 17, 16)
		} else if (p === "windowAddress") {
			Object.assign(a, resolveStyle(extensionStyles.windowPreviewAddress, { theme: THEME }))
			if (layout === "Sidebar") at(4, 8, 18)
			else if (unified) at(20, 5, width - 40)
			else at(32, 8, width - 42)
		}
		return true
	}

	// 5. Grids and account rows
	if (t === "grid") {
		const density = option(n, "density")
		if (density === "tight") {
			Object.assign(a, {
				columns: String(Math.max(1, Math.min(columnsOf(frame.content, 224), n.children.length))),
				gap: "8",
			})
		} else if (density === "relaxed") {
			Object.assign(a, { columns: String(columnsOf(frame.content, 230)), gap: "8" })
		} else {
			Object.assign(a, { columns: String(themeColumns(frame.content)), gap: "14" })
		}
		return true
	}
	if (t === "item") {
		if (option(n, "appearance") === "account") {
			const tabBarNode = n.parent?.children.find((child) => tag(child) === "tabBar")
			const rows = tabBarNode?.children.filter((child) => part(child) === "tab").length ?? 0
			const search = frame.compact ? 0 : NAV_SEARCH
			const above = frame.header + search + rows * ROW_HEIGHT + Math.max(0, rows - 1) * ROW_GAP + 12
			a["margin-top"] = String(Math.max(0, frame.height - above - 44 - 12))
			return true
		}
		if (tag(n.parent) === "grid") {
			const catalog = option(n.parent, "density") === "tight"
			Object.assign(
				a,
				resolveStyle(settingsStyles.item({ style: catalog ? "catalog" : "theme" }), { theme: THEME }),
			)
			const index = n.parent?.children.indexOf(n) ?? 0
			if (!catalog && index >= themeColumns(frame.content)) a["margin-top"] = "2"
			return true
		}
	}
	if (
		partOf(n, "control", "item") ||
		part(n.parent) === "control" ||
		part(n.parent) === "words" ||
		(t === "icon" && option(n.parent, "ts-slot") === "trailing")
	) {
		const owner = ownerOf(n.parent, "item", 4)
		if (owner !== undefined) {
			const itemStyle =
				option(owner, "appearance") === "account"
					? ("account" as const)
					: tag(owner.parent) === "grid" && option(owner.parent, "density") === "tight"
						? ("catalog" as const)
						: ("theme" as const)
			const states: ReadonlyArray<PrimitiveStateKey> | undefined =
				option(owner, "selected") !== undefined ? ["selected"] : undefined
			const itemPart = partOf(n, "control", "item")
				? ("control" as const)
				: p === "words"
					? ("words" as const)
					: p === "title"
						? ("title" as const)
						: p === "subtitle"
							? ("subtitle" as const)
							: option(n, "ts-slot") === "trailing"
								? ("trailing" as const)
								: t === "icon" && option(n.parent, "ts-slot") === "trailing"
									? ("trailingIcon" as const)
									: undefined
			if (itemPart !== undefined) {
				if (itemStyle === "account" && itemPart === "title" && frame.compact) {
					a.hidden = "1"
					return true
				}
				const partStyle =
					itemPart === "control"
						? settingsStyles.itemControl({ style: itemStyle })
						: itemPart === "words"
							? settingsStyles.itemWords({ style: itemStyle })
							: itemPart === "title"
								? settingsStyles.itemTitle({ style: itemStyle })
								: itemPart === "subtitle"
									? settingsStyles.itemSubtitle({ style: itemStyle })
									: itemPart === "trailing"
										? settingsStyles.itemTrailing({ style: itemStyle })
										: settingsStyles.itemTrailingIcon({ style: itemStyle })
				Object.assign(a, resolveStyle(partStyle, { theme: THEME, states }))
				if (itemStyle === "account" && itemPart === "control" && frame.compact) {
					delete a["padding-left"]
					delete a["padding-right"]
					a.justify = "center"
				}
				return true
			}
		}
	}
	if (n.has("icon") && tag(n.parent) === "button" && n.parent?.tsStyle === settingsStyles.themeDelete) {
		Object.assign(a, { width: "12", height: "12", color: "#ffffff" })
		return true
	}

	// 6. ChoiceGroup (segmented, app icons cards, layout window previews)
	if (
		t === "choiceGroup" ||
		partOf(n, "choices", "choiceGroup") ||
		(p === "choice" && part(n.parent) === "choices") ||
		(p === "picture" && part(n.parent) === "choice") ||
		(n.tag === "img" && part(n.parent) === "picture") ||
		(p === "check" && part(n.parent) === "picture") ||
		(n.has("icon") && part(n.parent) === "check") ||
		(p === "name" && part(n.parent) === "choice")
	) {
		const group = ownerOf(n, "choiceGroup", 5)
		const styleName =
			group?.tsStyle === settingsStyles.windowPreviewGroup
				? ("previews" as const)
				: option(group, "appearance") === "cards"
					? ("cards" as const)
					: ("segmented" as const)
		if (t === "choiceGroup") {
			Object.assign(a, resolveStyle(settingsStyles.choiceGroup({ style: styleName }), { theme: THEME }))
			return true
		}
		if (partOf(n, "choices", "choiceGroup")) {
			Object.assign(
				a,
				resolveStyle(settingsStyles.choiceGroupChoices({ style: styleName }), { theme: THEME }),
			)
			if (styleName === "cards") {
				a.columns = String(Math.max(1, Math.floor((frame.content - 16) / 74)))
			}
			return true
		}
		if (p === "choice") {
			const selected = option(n, "selected") !== undefined
			Object.assign(
				a,
				resolveStyle(settingsStyles.choiceGroupChoice({ style: styleName }), {
					theme: THEME,
					states: selected ? ["selected"] : undefined,
				}),
			)
			return true
		}
		if (p === "picture") {
			Object.assign(a, resolveStyle(settingsStyles.choiceGroupPicture, { theme: THEME }))
			if (option(n.parent, "selected") !== undefined) {
				Object.assign(a, {
					before: numberRow("before", [0, 0, 0, 0, null, null, 15], "#00000000", "2", "ink-text"),
					after: numberRow("after", [2, 2, 2, 2, null, null, 13], "#00000000", "2", "ink-palette"),
				})
			}
			return true
		}
		const choiceStyle =
			n.tag === "img"
				? settingsStyles.choiceGroupImg
				: p === "check"
					? settingsStyles.choiceGroupCheck
					: n.has("icon")
						? settingsStyles.choiceGroupCheckIcon
						: settingsStyles.choiceGroupName
		Object.assign(a, resolveStyle(choiceStyle, { theme: THEME }))
		return true
	}

	// 7. Section & Card Frame & Property rows
	if (t === "section") {
		Object.assign(a, resolveStyle(settingsStyles.section, { theme: THEME }))
		return true
	}
	if (partOf(n, "title", "section")) {
		if (n.children.every((c) => c.text === "")) a.hidden = "1"
		else Object.assign(a, resolveStyle(settingsStyles.sectionTitle, { theme: THEME }))
		return true
	}
	if (partOf(n, "content", "section")) {
		Object.assign(a, resolveStyle(settingsStyles.sectionContent, { theme: THEME }))
		return true
	}
	if (t === "frame" && (option(n, "surface") === undefined || option(n, "surface") === "card")) {
		const fullWidth = tag(n.parent) === "scroll" || tag(n.parent) === "stack"
		Object.assign(
			a,
			resolveStyle(settingsStyles.frame({ fullWidth: fullWidth || undefined }), { theme: THEME }),
		)
		return true
	}
	if (t === "property") {
		const subsequent = n.parent?.children[0] !== n
		Object.assign(
			a,
			resolveStyle(settingsStyles.property({ subsequent: subsequent || undefined }), { theme: THEME }),
		)
		return true
	}
	if (partOf(n, "text", "property")) {
		Object.assign(a, resolveStyle(settingsStyles.propertyText, { theme: THEME }))
		return true
	}
	if (partOf(n, "label", "property")) {
		Object.assign(a, resolveStyle(settingsStyles.propertyLabel, { theme: THEME }))
		return true
	}
	if (partOf(n, "description", "property")) {
		Object.assign(a, resolveStyle(settingsStyles.propertyDescription, { theme: THEME }))
		return true
	}
	if (partOf(n, "value", "property")) {
		Object.assign(a, resolveStyle(settingsStyles.propertyValue, { theme: THEME }))
		return true
	}

	// 8. Switch toggle
	if (t === "toggle" && option(n, "appearance") !== "checkbox") {
		bindPlayer(a, "switch")
		const checked = option(n, "checked") !== undefined
		const disabled = option(n, "disabled") !== undefined
		Object.assign(
			a,
			resolveStyle(settingsStyles.toggle({ checked: checked || undefined }), {
				theme: THEME,
				states: disabled ? ["disabled"] : undefined,
			}),
		)
		return true
	}
	if (partOf(n, "knob", "toggle")) {
		bindPlayer(a, "knob", n.parent)
		Object.assign(a, resolveStyle(settingsStyles.toggleKnob, { theme: THEME }))
		return true
	}

	// 9. Buttons & shortcut caps
	if (t === "button") {
		const rawVariant =
			option(n, "iconOnly") !== undefined ? "iconOnly" : (option(n, "variant") ?? "primary")
		const variant =
			rawVariant === "secondary" ||
			rawVariant === "danger" ||
			rawVariant === "ghost" ||
			rawVariant === "chip" ||
			rawVariant === "iconOnly"
				? rawVariant
				: "primary"
		const hasIcon = variant !== "iconOnly" && variant !== "chip" && n.children.some((c) => c.has("icon"))
		const destructive = option(n, "destructive") !== undefined
		const states: PrimitiveStateKey[] = []
		if (option(n, "selected") !== undefined) states.push("selected")
		if (option(n, "disabled") !== undefined || n.attrs.has("disabled")) states.push("disabled")
		Object.assign(
			a,
			resolveStyle(
				settingsStyles.button({
					variant,
					hasIcon: hasIcon || undefined,
					destructive: destructive || undefined,
				}),
				{ theme: THEME, states: states.length ? states : undefined },
			),
		)
		return true
	}
	if (n.has("icon") && tag(n.parent) === "button") {
		const rawVariant =
			option(n.parent, "iconOnly") !== undefined
				? "iconOnly"
				: (option(n.parent, "variant") ?? "primary")
		const variant =
			rawVariant === "secondary" ||
			rawVariant === "danger" ||
			rawVariant === "ghost" ||
			rawVariant === "chip" ||
			rawVariant === "iconOnly"
				? rawVariant
				: "primary"
		const selected = option(n.parent, "selected") !== undefined
		Object.assign(
			a,
			resolveStyle(settingsStyles.buttonIcon({ variant }), {
				theme: THEME,
				states: selected ? ["selected"] : undefined,
			}),
		)
		return true
	}
	if (p === "shortcut" && tag(n.parent) === "button") {
		Object.assign(a, resolveStyle(settingsStyles.buttonShortcut, { theme: THEME }))
		return true
	}
	if (n.tag === "kbd" && part(n.parent) === "shortcut") {
		Object.assign(a, resolveStyle(settingsStyles.buttonKbd, { theme: THEME }))
		return true
	}

	// 10. Select & options
	if (t === "select") {
		const { options, chosen } = choicesOf(n)
		const disabled = option(n, "disabled") !== undefined || n.attrs.has("disabled")
		Object.assign(
			a,
			resolveStyle(settingsStyles.select, {
				theme: THEME,
				states: disabled ? ["disabled"] : undefined,
			}),
			{
				select: numberRow("select", [...SELECT_FACE]),
				chosen: chosen?.children.map((c) => c.text).join("") ?? "",
				sizer: options.map((each) => each.children.map((c) => c.text).join("")).join("\n"),
			},
		)
		if (n.attrs.has("expanded")) a.expanded = "1"
		return true
	}
	if (n.tag === "option" && n.parent && tag(n.parent) === "select") {
		const selected = choicesOf(n.parent).chosen === n
		if (n.parent.attrs.has("expanded")) {
			Object.assign(a, resolveStyle(settingsStyles.selectOption, { theme: THEME }), {
				check: selected ? "1" : "0",
			})
		} else if (!selected) {
			a.hidden = "1"
		}
		Object.assign(a, { option: "1", label: n.label() })
		return true
	}

	// 11. Range slider
	if (t === "slider") {
		Object.assign(a, resolveStyle(settingsStyles.slider, { theme: THEME }))
		return true
	}
	if (partOf(n, "input", "slider")) {
		Object.assign(a, resolveStyle(settingsStyles.sliderInput, { theme: THEME }), {
			slider: numberRow("slider", [8, 16]),
			range: n.attrs.get("value") ?? "0",
			min: n.attrs.get("min") ?? "0",
			max: n.attrs.get("max") ?? "100",
			step: n.attrs.get("step") ?? "1",
		})
		if (n.attrs.has("disabled")) {
			Object.assign(a, {
				sliderFade: "0.4",
				sliderFill: "ink-text+ink-palette@0.22|ink-text+ink-palette@0.42",
				sliderTrack: "ink-text+ink-palette@0.02|ink-text+ink-palette@0.12",
				sliderEdge: "ink-text+ink-palette@0.18|ink-text+ink-palette@0.32",
			})
		} else {
			Object.assign(a, {
				sliderTrack: "ink-text+ink-palette@0.07|ink-text+ink-palette@0.14",
				sliderEdge: "ink-text+ink-palette@0.32|ink-text+ink-palette@0.48",
			})
		}
		return true
	}
	if (partOf(n, "value", "slider")) {
		Object.assign(a, resolveStyle(settingsStyles.sliderValue, { theme: THEME }))
		return true
	}

	// 12. Badge
	if (t === "badge") {
		Object.assign(a, resolveStyle(settingsStyles.badge, { theme: THEME }))
		return true
	}
	if (n.has("icon") && tag(n.parent) === "badge") {
		Object.assign(a, resolveStyle(settingsStyles.badgeIcon, { theme: THEME }))
		return true
	}

	// 13. TextField & TextArea
	if (t === "textField") {
		const parentStyle = n.parent?.tsStyle
		const inNav = parentStyle === settingsStyles.nav
		if (inNav && frame.compact) {
			a.hidden = "1"
			return true
		}
		const inBar =
			parentStyle === settingsStyles.fieldBar() ||
			parentStyle === settingsStyles.storeSearch ||
			(tag(n.parent) === "stack" &&
				option(n.parent, "axis") === "horizontal" &&
				n.parent?.children.some((c) => tag(c) === "icon" || c.attrs.has("data-ext")))
		Object.assign(
			a,
			resolveStyle(
				settingsStyles.textField({ place: inNav ? "nav" : inBar ? "inBar" : "standalone" }),
				{
					theme: THEME,
				},
			),
		)
		return true
	}
	if (t === "textArea") {
		Object.assign(a, resolveStyle(settingsStyles.textArea, { theme: THEME }))
		return true
	}
	if (partOf(n, "label", "textField") || partOf(n, "label", "textArea")) {
		Object.assign(
			a,
			resolveStyle(
				tag(n.parent) === "textArea" ? settingsStyles.textAreaLabel : settingsStyles.textFieldLabel,
				{ theme: THEME },
			),
		)
		return true
	}
	if (partOf(n, "input", "textField")) {
		Object.assign(a, resolveStyle(settingsStyles.textFieldInput, { theme: THEME }))
		return true
	}
	if (partOf(n, "input", "textArea")) {
		Object.assign(a, resolveStyle(settingsStyles.textAreaInput, { theme: THEME }))
		return true
	}

	// 14. Banner & EmptyState
	if (t === "banner") {
		const inFoot = n.parent?.tsStyle === settingsStyles.groupFoot()
		const rawTone = option(n, "tone")
		const tone = rawTone === "danger" || rawTone === "success" ? rawTone : "neutral"
		Object.assign(
			a,
			resolveStyle(settingsStyles.banner({ place: inFoot ? "inFoot" : "note", tone }), {
				theme: THEME,
			}),
		)
		return true
	}
	if (partOf(n, "description", "banner")) {
		if (n.parent?.parent?.tsStyle === settingsStyles.groupFoot()) {
			Object.assign(
				a,
				resolveStyle(settingsStyles.bannerDescription({ place: "inFoot" }), { theme: THEME }),
			)
		}
		return true
	}
	if (t === "emptyState") {
		Object.assign(a, resolveStyle(settingsStyles.emptyState, { theme: THEME }))
		return true
	}
	if (n.has("icon") && tag(n.parent) === "emptyState") {
		Object.assign(a, resolveStyle(settingsStyles.emptyStateIcon, { theme: THEME }))
		return true
	}

	// 15. Generic stacks, headings, text
	if (t === "stack") {
		const axis = option(n, "axis") === "horizontal" ? "horizontal" : "vertical"
		if (axis === "horizontal") {
			const density = option(n, "density")
			Object.assign(a, {
				axis: "row",
				gap: density === "relaxed" ? "14" : density === "tight" ? "4" : "8",
			})
			if (option(n, "align") === "center") a.align = "center"
			if (option(n, "wrap") !== undefined) a.flexWrap = "1"
		} else {
			if (n.parent?.tsStyle === settingsStyles.popularCard) {
				Object.assign(a, { axis: "column", gap: "2", grow: "1", shrink: "1" })
			} else {
				const inRow = tag(n.parent) === "stack" && option(n.parent, "axis") === "horizontal"
				Object.assign(a, {
					axis: "column",
					gap: option(n, "density") === "tight" ? "2" : "8",
				})
				if (inRow) Object.assign(a, { grow: "1", shrink: "1" })
				if (option(n, "align") === "start") a.align = "flex-start"
			}
		}
		return true
	}
	if (t === "heading") {
		Object.assign(a, resolveStyle(controlStyles.heading, { theme: THEME }))
		return true
	}
	if (t === "text") {
		const rawRole = option(n, "role")
		const textRole = rawRole === "caption" || rawRole === "kbd" ? rawRole : "body"
		const rawTone = option(n, "tone")
		const tone = rawTone === "muted" || rawTone === "danger" ? rawTone : "default"
		const strong = option(n, "strong") !== undefined
		Object.assign(
			a,
			resolveStyle(settingsStyles.text({ role: textRole, tone, strong: strong || undefined }), {
				theme: THEME,
			}),
		)
		return true
	}

	return false
}
