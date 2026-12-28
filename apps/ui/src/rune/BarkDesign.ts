/**
 * Bark's strict, token-closed Tessera Design System engine (`@mapletechlabs/tessera/style` + `@mapletechlabs/tessera/rune`).
 *
 * - Symbolic `StyleEngine` over `barkTokens` bound via `bindRune(barkEngine, ...)` with O(1) live theme dragging via `DerivedRunePalette`.
 * - Enforces `BrandedStyle<"bark">` and `BarkTheme` at both compile time and runtime.
 * - Encodes resolved `Style` values directly into Bark's canonical Rune wire attributes.
 * - Re-exports `barkDesign`, all Bark tokens, scoped themes (`barkThemes`), and co-located strict style sheets.
 */
import {
	createEngine,
	isTokenRef,
	parseColor,
	type AnyTheme,
	type BrandedStyle,
	type ResolveContext,
	type ResolvedInteractive,
	type ResolvedShadowLayer,
	type ResolvedStyle,
	type Rgba,
	type Style,
	type StyleEngine,
	type SymbolicColor,
	type TokenSchema,
} from "@mapletechlabs/tessera/style"
import {
	bindRune,
	type DerivedRunePalette,
	type RuneBinding,
	type RuneCapabilities,
} from "@mapletechlabs/tessera/rune"
import { getRuneMeta, type RuneBehaviorMeta } from "../design/RuneMeta.ts"
import {
	BARK_SPACE_VALUES,
	barkDesign,
	barkTokens,
	barkThemes,
	barkThemeByName,
	type BarkTheme,
	type BarkThemeName,
	type BarkTokenSchema,
} from "../design/Tokens.ts"
import { panelStyles } from "../design/Materials.ts"
import { paletteStyles } from "../design/Palette.ts"
import { controlStyles } from "./sheets/Controls.ts"
import { extensionStyles } from "../design/Extensions.ts"
import { formSheetStyles, switcherStyles, findBarStyles } from "../design/Chrome.ts"
import { peekStyles } from "../design/Peek.ts"
import {
	popoverStyles,
	macPopoverStyles,
	macSettingsStyles,
	promptPopoverStyles,
} from "../design/Popovers.ts"
import { cardStyles, profileEditorStyles, downloadsStyles } from "../design/Cards.ts"
import { settingsStyles } from "../design/Settings.ts"
import { numberRow } from "./Wire.ts"

export {
	barkDesign,
	barkTokens,
	barkThemes,
	barkThemeByName,
	type BarkTheme,
	type BarkThemeName,
	type BarkTokenSchema,
	PALETTE_FIELD,
	SWITCHER_MEASURES,
	FIND_BAR_HEIGHT,
	FIND_BAR_WIDTH,
	PICKER_CHOICE_SIZE,
} from "../design/Tokens.ts"
export {
	panelStyles,
	paletteStyles,
	controlStyles,
	extensionStyles,
	formSheetStyles,
	switcherStyles,
	findBarStyles,
	peekStyles,
	popoverStyles,
	macPopoverStyles,
	macSettingsStyles,
	promptPopoverStyles,
	cardStyles,
	profileEditorStyles,
	downloadsStyles,
	settingsStyles,
}

/** Symbolic Tessera style engine for Bark's Rune renderer. */
export const barkEngine = createEngine(barkTokens, { colorMode: "symbolic" })

// Bark understands the material operation on every platform. The native host
// picks its fallback at paint time, including on live accessibility changes.
const DEFAULT_CAPABILITIES: RuneCapabilities = { glass: true }

/** Upstream Tessera Rune binding (`bindRune(createEngine(barkTokens, { colorMode: "symbolic" }))`). */
export const barkRuneBinding: RuneBinding = bindRune(barkEngine, DEFAULT_CAPABILITIES)

/** Shared derived palette table for complex/Oklab symbolic colours across Bark and widgets. */
export const derivedRunePalette: DerivedRunePalette = barkRuneBinding.palette

/** Number of derived palette entries currently interned (checked by `Host.ts` to sync root palette). */
export const derivedPaletteSize = () => derivedRunePalette.size

/** Built-in named shadows natively known to Bark's Rust Rune renderer (`apps/ui/native/rune/src/paint.rs`). */
const NATIVE_RUNE_SHADOWS = new Set([
	"card",
	"field",
	"page",
	"palette",
	"site",
	"key",
	"button",
	"bar",
	"tip",
	"knob",
	"new-menu",
])

const OPAQUE_HEX = /#([0-9a-f]{6})ff\b/gi
const COLOR_ATTRS = new Set([
	"fill",
	"color",
	"border",
	"ruleTop",
	"ruleBottom",
	"ring",
	"shadows",
	"focusShadows",
	"focusRing",
	"hover",
	"hoverFill",
	"hoverColor",
	"press",
	"pressFill",
	"groupFill",
	"linear",
	"caret",
	"placeholderInk",
	"selection",
	"selectionInk",
	"materialFallback",
	"materialTint",
])

/** Normalizes 8-digit opaque hex `#rrggbbff` to 6-digit `#rrggbb` to match Rune's canonical wire format. */
export const normalizeRuneColor = (value: string): string => value.replace(OPAQUE_HEX, "#$1")

const formatNum = (n: number): string => String(Math.round(n * 10000) / 10000)

const isAtom = (c: SymbolicColor): boolean =>
	c.kind === "host" || c.kind === "rgba" || c.kind === "transparent"

const serializeAtom = (c: SymbolicColor): string => {
	if (c.kind === "host") return c.token
	if (c.kind === "transparent") return "#00000000"
	if (c.kind === "rgba") return normalizeRuneColor(c.hex)
	throw new Error(`Expected Rune colour atom, got "${c.kind}"`)
}

/**
 * Serializes a `SymbolicColor` into Bark's native Rune `Tree::tint` grammar:
 * `token`, `#rrggbb[aa]`, `a@share` (0..1), `a+b@share` (sRGB, `share` weight of `a`),
 * `light|dark`, or an interned `ts-derived-*` key for nested / Oklab expressions.
 */
export const serializeBarkRuneColor = (
	color: SymbolicColor,
	derived: DerivedRunePalette = derivedRunePalette,
): string => {
	if (isAtom(color)) return serializeAtom(color)
	if (color.kind === "themed") {
		const l = serializeBarkRuneColor(color.light, derived)
		const d = serializeBarkRuneColor(color.dark, derived)
		return l === d ? l : `${l}|${d}`
	}
	if (color.kind === "alpha" && isAtom(color.of)) {
		return `${serializeAtom(color.of)}@${formatNum(color.alpha)}`
	}
	if (color.kind === "mix" && color.space === "srgb" && isAtom(color.a) && isAtom(color.b)) {
		// Bark's Rune `a+b@share` gives `share` weight to `a` and `1 - share` to `b`;
		// Tessera v4 `mix(a, b, t)` gives `1 - t` to `a` and `t` to `b`.
		return `${serializeAtom(color.a)}+${serializeAtom(color.b)}@${formatNum(1 - color.t)}`
	}
	return normalizeRuneColor(derived.intern(color))
}

const formatShadowLayers = (
	layers: ReadonlyArray<ResolvedShadowLayer<"symbolic">>,
	col: (c: SymbolicColor) => string,
): string =>
	layers
		.map(
			(l) =>
				`${formatNum(l.x)} ${formatNum(l.y)} ${formatNum(l.blur)} ${formatNum(l.spread)} ${col(l.color)}${l.inset ? " inset" : ""}`,
		)
		.join(";")

const setSizeAttr = (attrs: Record<string, string>, attr: string, v: ResolvedStyle<"symbolic">["width"]) => {
	if (v === undefined || v === "auto" || v === "none") return
	if (v === "full") attrs[attr] = "100%"
	else if (typeof v === "number") attrs[attr] = formatNum(v)
	else attrs[attr] = v
}

const resolvePinLength = (v: unknown): number | undefined => {
	if (typeof v === "number") return v
	if (isTokenRef(v, "space")) {
		const raw = (BARK_SPACE_VALUES as Readonly<Record<string, number>>)[v.name]
		return raw
	}
	if (typeof v === "object" && v !== null && "$op" in v) {
		const op = v as { readonly $op: string; readonly token?: unknown; readonly px?: number }
		if (op.$op === "neg") {
			const base = resolvePinLength(op.token)
			return base !== undefined ? -base : undefined
		}
		if (op.$op === "offset" && typeof op.px === "number") {
			const base = resolvePinLength(op.token)
			return base !== undefined ? base + op.px : undefined
		}
	}
	return undefined
}

/**
 * Encodes a `ResolvedInteractive<"symbolic">` plus its inspected token metadata into Bark's
 * canonical Rune wire attribute map.
 */
export const encodeBarkRuneAttrs = (
	resolved: ResolvedInteractive<"symbolic">,
	meta?: {
		readonly shadowToken?: string | undefined
		readonly shadowScheme?: string | undefined
		readonly monoFont?: boolean | undefined
		readonly hairlineRing?: boolean | undefined
		readonly selected?: boolean | undefined
		readonly runeMeta?: RuneBehaviorMeta | undefined
	},
	derived: DerivedRunePalette = derivedRunePalette,
	capabilities: RuneCapabilities = DEFAULT_CAPABILITIES,
): Record<string, string> => {
	const col = (c: SymbolicColor) => serializeBarkRuneColor(c, derived)
	const s = resolved.rest
	const a: Record<string, string> = {}

	if (s.hidden) a.hidden = "1"
	if (s.layout === "row" || s.layout === "inline-row") a.axis = "row"
	else if (s.layout === "column") a.axis = "column"
	if (typeof s.columns === "number") a.columns = String(s.columns)
	if (s.wrap) a.flexWrap = "1"
	if (s.align !== undefined) a.align = s.align === "start" ? "flex-start" : s.align
	if (s.justify !== undefined) a.justify = s.justify
	if (s.layout === "column" && s.rowGap !== undefined) a.gap = formatNum(s.rowGap)
	else if (s.columnGap !== undefined) a.gap = formatNum(s.columnGap)
	else if (s.rowGap !== undefined) a.gap = formatNum(s.rowGap)
	if (s.grow) a.grow = "1"
	if (s.shrink) a.shrink = "1"

	setSizeAttr(a, "width", s.width)
	setSizeAttr(a, "height", s.height)
	setSizeAttr(a, "minWidth", s.minWidth)
	setSizeAttr(a, "minHeight", s.minHeight)
	setSizeAttr(a, "maxWidth", s.maxWidth)
	setSizeAttr(a, "maxHeight", s.maxHeight)

	if (s.paddingTop !== undefined) a["padding-top"] = formatNum(s.paddingTop)
	if (s.paddingEnd !== undefined) a["padding-right"] = formatNum(s.paddingEnd)
	if (s.paddingBottom !== undefined) a["padding-bottom"] = formatNum(s.paddingBottom)
	if (s.paddingStart !== undefined) a["padding-left"] = formatNum(s.paddingStart)
	if (s.marginTop !== undefined) a["margin-top"] = formatNum(s.marginTop)
	if (s.marginEnd !== undefined) a["margin-right"] = formatNum(s.marginEnd)
	if (s.marginBottom !== undefined) a["margin-bottom"] = formatNum(s.marginBottom)
	if (s.marginStart !== undefined) a["margin-left"] = formatNum(s.marginStart)

	if (s.overflow === "clip") a.clip = "1"
	else if (s.overflow === "scrollX" || s.overflow === "scrollY" || s.overflow === "scroll") a.scroll = "1"
	if (s.scrollPadding !== undefined) a.scrollMargin = formatNum(s.scrollPadding)
	if (s.scrollbar === "auto") a.scrollBar = "1"
	if (s.zIndex !== undefined) a.order = String(s.zIndex)
	if (s.pointerEvents === "none") a.inert = "1"

	if (s.pin !== undefined) {
		const pin = s.pin
		if (pin === "fill") {
			a.pin = numberRow("pin", [0, 0, 0, 0])
		} else if ("anchor" in pin) {
			const ox = resolvePinLength(pin.offsetX) ?? 0
			const oy = resolvePinLength(pin.offsetY) ?? 0
			if (pin.anchor === "topStart") {
				a.absolute = "1"
				a.left = formatNum(ox)
				a.top = formatNum(oy)
			} else if (pin.anchor === "topEnd") {
				a.pin = numberRow("pin", [null, oy, ox, null])
			} else if (pin.anchor === "bottomStart") {
				a.pin = numberRow("pin", [ox, null, null, oy])
			} else if (pin.anchor === "bottomEnd") {
				a.pin = numberRow("pin", [null, null, ox, oy])
			}
		} else {
			const edge = (v: unknown) => resolvePinLength(v) ?? null
			a.pin = numberRow("pin", [edge(pin.start), edge(pin.top), edge(pin.end), edge(pin.bottom)])
		}
	}

	if (s.material) {
		a.materialToken = s.material.token
		a.materialVariant = s.material.variant
		a.materialFallback = col(s.material.fallback)
		if (capabilities.glass && !capabilities.reduceTransparency) a.material = s.material.kind
		else a.fill = a.materialFallback
	} else if (s.background !== undefined && s.background.kind !== "transparent") {
		a.fill = col(s.background)
	}
	if (s.backgroundOverlay !== undefined) a.overlay = col(s.backgroundOverlay)
	const gradient = s.backgroundGradient
	if (gradient !== undefined) {
		const count = gradient.stops.length
		const stops = gradient.stops
			.map((st, idx) => {
				const at = st.at ?? (count > 1 ? idx / (count - 1) : 0)
				return `${col(st.color)} ${formatNum(at)}`
			})
			.join(" ")
		a.linear = `${formatNum(gradient.angle)} ${stops}`
	}
	if (s.color !== undefined) a.color = col(s.color)
	if (s.borderColor !== undefined && (s.borderWidth ?? 0) > 0) a.border = col(s.borderColor)
	if (s.borderTop !== undefined) a.ruleTop = col(s.borderTop.color)
	if (s.borderBottom !== undefined) a.ruleBottom = col(s.borderBottom.color)

	const r0 = s.radiusTopStart
	const r1 = s.radiusTopEnd
	const r2 = s.radiusBottomEnd
	const r3 = s.radiusBottomStart
	if (r0 !== undefined && r0 === r1 && r0 === r2 && r0 === r3) {
		a.radius = formatNum(r0)
	} else if (r0 !== undefined || r1 !== undefined || r2 !== undefined || r3 !== undefined) {
		a.radii = `${formatNum(r0 ?? 0)} ${formatNum(r1 ?? 0)} ${formatNum(r2 ?? 0)} ${formatNum(r3 ?? 0)}`
	}
	if (s.cornerShape === "round") a.corners = "round"

	if (s.ring !== undefined) {
		a.ring = col(s.ring.color)
		a.ringWidth = meta?.hairlineRing ? "0.5" : formatNum(s.ring.width)
	}
	if (meta?.shadowToken !== undefined) {
		a.shadow = meta.shadowToken
		if (meta.shadowScheme !== undefined) a.shadowScheme = meta.shadowScheme
	} else if (s.shadow !== undefined && s.shadow.length > 0) {
		a.shadows = formatShadowLayers(s.shadow, col)
	}
	if (s.opacity !== undefined && s.opacity !== 1) a.opacity = formatNum(s.opacity)
	if (s.scale !== undefined) a.scale = formatNum(s.scale)
	if (s.rotate !== undefined) a.turn = formatNum(s.rotate)

	if (s.fontSize !== undefined) a.size = formatNum(s.fontSize)
	if (s.lineHeight !== undefined) {
		if (typeof s.lineHeight === "number") {
			if (s.fontSize !== undefined && s.fontSize > 0) {
				const ratio = s.lineHeight / s.fontSize
				if (Math.abs(ratio - 1.3) > 1e-6) a.leading = formatNum(ratio)
			}
		} else {
			if (Math.abs(s.lineHeight.multiple - 1.3) > 1e-6) a.leading = formatNum(s.lineHeight.multiple)
		}
	}
	if (typeof s.letterSpacing === "number" && s.letterSpacing !== 0) a.tracking = formatNum(s.letterSpacing)
	if (s.fontWeight !== undefined) a.weight = String(s.fontWeight)
	if (meta?.monoFont) a.family = "mono"
	if (s.uppercase) a.upper = "1"
	if (s.numeric) a.numeric = "tabular"
	if (s.textAlign === "center") a.centerText = "1"
	if (s.whiteSpace === "pre") a.pre = "1"
	if (s.overflowWrap === "anywhere") a.anywhere = "1"
	if (s.lineClamp !== undefined && s.lineClamp > 1) a.lines = String(s.lineClamp)
	if (s.selectable) a.selectable = "1"
	if (s.caretColor !== undefined) a.caret = col(s.caretColor)
	if (s.placeholderColor !== undefined) a.placeholderInk = col(s.placeholderColor)
	if (s.selectionBackground !== undefined) a.selection = col(s.selectionBackground)
	if (s.selectionColor !== undefined) a.selectionInk = col(s.selectionColor)
	if (s.objectFit !== undefined) a.fit = s.objectFit
	if (s.objectPosition !== undefined && s.objectPosition !== "center") a.fitAt = s.objectPosition

	// Interaction patches
	if (resolved.hover !== undefined) {
		const h = resolved.hover.set
		if (h.backgroundOverlay !== undefined) a.hover = col(h.backgroundOverlay)
		if (h.background !== undefined) {
			if (
				h.backgroundOverlay === undefined &&
				(s.background === undefined || s.background.kind === "transparent")
			)
				a.hover = col(h.background)
			else a.hoverFill = col(h.background)
		}
		if (h.color !== undefined) a.hoverColor = col(h.color)
		if (h.scale !== undefined) a.hoverScale = formatNum(h.scale)
		if (h.rotate !== undefined) a.hoverTurn = formatNum(h.rotate)
	}
	if (resolved.press !== undefined) {
		const p = resolved.press.set
		if (p.backgroundOverlay !== undefined) a.press = col(p.backgroundOverlay)
		if (p.background !== undefined) {
			if (
				p.backgroundOverlay === undefined &&
				(s.background === undefined || s.background.kind === "transparent")
			)
				a.press = col(p.background)
			else a.pressFill = col(p.background)
		}
		if (p.scale !== undefined) a.pressScale = formatNum(p.scale)
	}
	const focusRing =
		resolved.focusVisible?.set.focusRing ?? resolved.focusWithin?.set.focusRing ?? s.focusRing
	if (focusRing !== undefined) {
		a.focusRing = `${formatNum(focusRing.width)} ${formatNum(focusRing.offset)} ${col(focusRing.color)}`
	}
	const focusShadow =
		resolved.focusVisible?.set.shadow ?? resolved.focusWithin?.set.shadow ?? resolved.focus?.set.shadow
	if (focusShadow !== undefined && focusShadow.length > 0) {
		a.focusShadows = formatShadowLayers(focusShadow, col)
	}
	if (resolved.groupHover !== undefined) {
		const g = resolved.groupHover.set
		if (s.opacity === 0 && g.opacity === 1) a.reveal = "1"
		if (g.background !== undefined) a.groupFill = col(g.background)
		if (g.color !== undefined) a.hoverColor = col(g.color)
		if (g.scale !== undefined || g.rotate !== undefined) {
			a.hotPose = `${formatNum(g.scale ?? s.scale ?? 1)} ${formatNum(g.rotate ?? s.rotate ?? 0)}`
		}
	}

	// Rune-only compositor & behavior metadata (kept out of strict token-closed `BrandedStyle`s)
	const rm = meta?.runeMeta
	if (rm !== undefined) {
		if (rm.panel) a.panel = "1"
		if (rm.surfaceMotion !== undefined) a.surfaceMotion = rm.surfaceMotion
		if (rm.fillEnd !== undefined) a.fillEnd = rm.fillEnd
		if (rm.appearance !== undefined) a.appearance = rm.appearance
		if (rm.drag !== undefined) a.drag = rm.drag
		if (rm.givesWay) a.givesWay = "1"
		if (rm.autofocus) a.autofocus = "1"
		if (rm.anchor) a.anchor = "1"
		if (rm.lip !== undefined) a.lip = rm.lip
		if (rm.hoverGroup === true || (rm.hoverGroup === "rest-only" && !meta?.selected)) a.hoverGroup = "1"
		if (rm.dash !== undefined) a.dash = rm.dash
		if (rm.enter !== undefined) a.enter = rm.enter
		if (rm.rich) a.rich = "1"
		if (rm.focusFill !== undefined) a.focusFill = rm.focusFill
		if (rm.hot) a.hot = "1"
		if (rm.hotPose !== undefined) a.hotPose = rm.hotPose
		if (rm.selectedTurn !== undefined && meta?.selected) a.turn = rm.selectedTurn
	}

	// Normalize opaque `#rrggbbff` -> `#rrggbb` in color-bearing attributes
	for (const key of Object.keys(a)) {
		if (COLOR_ATTRS.has(key) && a[key] !== undefined) {
			a[key] = normalizeRuneColor(a[key])
		}
	}
	return a
}

export interface BarkRuneBinder {
	readonly palette: DerivedRunePalette
	readonly resolve: (style: Style, ctx?: ResolveContext) => Readonly<Record<string, string>>
}

const MAX_BINDER_CACHE = 4096

/** Creates a memoized Rune attribute binder over any symbolic Tessera `StyleEngine`. */
export const bindBarkRune = <S extends TokenSchema>(
	engine: StyleEngine<S, "symbolic">,
	capabilities: RuneCapabilities = DEFAULT_CAPABILITIES,
	palette: DerivedRunePalette = derivedRunePalette,
): BarkRuneBinder => {
	const cache = new Map<string, Readonly<Record<string, string>>>()
	const resolve = (style: Style, ctx?: ResolveContext): Readonly<Record<string, string>> => {
		const themeId = ctx?.theme?.id ?? ""
		const scheme = ctx?.colorScheme ?? ""
		const sizeClass = ctx?.sizeClass ?? "compact"
		const rm = ctx?.reducedMotion ? "1" : "0"
		const states = ctx?.states?.length ? [...ctx.states].sort().join(",") : ""
		const cacheKey = `${style.hash}|${themeId}|${scheme}|${sizeClass}|${rm}|${states}`
		const hit = cache.get(cacheKey)
		if (hit !== undefined) return hit

		const interactive = engine.resolveInteractive(style, ctx)
		const baseStates = ctx?.states?.filter((st) => st === "selected" || st === "disabled")
		const selected = baseStates?.includes("selected") ?? false
		const inspected = engine.inspect(style, { ...ctx, states: baseStates })
		const shadowToken =
			isTokenRef(inspected.writes.shadow, "shadow") &&
			NATIVE_RUNE_SHADOWS.has(inspected.writes.shadow.name)
				? inspected.writes.shadow.name
				: undefined
		const shadowScheme =
			ctx?.theme?.colorScheme !== undefined && isTokenRef(ctx.theme.colorScheme, "hostScheme")
				? ctx.theme.colorScheme.name
				: undefined
		const monoFont =
			inspected.writes.font === "mono" ||
			(isTokenRef(inspected.writes.font, "font") && inspected.writes.font.name === "mono")
		const hairlineRing = inspected.writes.ring != null && inspected.writes.ring.width === undefined
		const runeMeta = getRuneMeta(style)

		const encoded = encodeBarkRuneAttrs(
			interactive,
			{ shadowToken, shadowScheme, monoFont, hairlineRing, selected, runeMeta },
			palette,
			capabilities,
		)
		if (cache.size >= MAX_BINDER_CACHE) {
			const oldest = cache.keys().next().value
			if (oldest !== undefined) cache.delete(oldest)
		}
		cache.set(cacheKey, encoded)
		return encoded
	}
	return { palette, resolve }
}

const defaultBarkRune = bindBarkRune(barkEngine, DEFAULT_CAPABILITIES, derivedRunePalette)

/** Resolves any strict `BrandedStyle<"bark">` into memoized Bark Rune wire attributes. */
export const resolveStyle = (
	style: BrandedStyle<"bark">,
	ctx?: ResolveContext,
): Readonly<Record<string, string>> => {
	barkDesign.assertStyle(style, "resolveStyle")
	if (ctx?.theme !== undefined) barkDesign.assertTheme(ctx.theme, "resolveStyle.theme")
	return defaultBarkRune.resolve(style, ctx)
}

/** Resolves a strict `BrandedStyle<"bark">` scoped to a named Bark theme (`BarkThemeName` or `BarkTheme`). */
export const resolveForTheme = (
	style: BrandedStyle<"bark">,
	theme?: BarkTheme | BarkThemeName,
	states?: ResolveContext["states"],
): Readonly<Record<string, string>> =>
	resolveStyle(style, {
		theme: typeof theme === "string" ? barkThemes[theme] : theme,
		states,
	})

// AppKit draws these two extensions above the page, outside the embedded Rune document.
export const capsuleMaterial = (name: "bark.linkCapsule" | "bark.toastPill"): "glass" | undefined => {
	const style = name === "bark.linkCapsule" ? extensionStyles.linkCapsule : extensionStyles.toastPill
	return resolveStyle(style).material === "glass" ? "glass" : undefined
}

/**
 * Evaluates every interned `ts-derived-*` colour against the current root palette table in one O(derived)
 * pass so theme drags update complex/oklab expressions without re-resolving any UI node.
 */
export const evaluateDerivedPalette = (
	paint: Readonly<Record<string, string>>,
): Readonly<Record<string, string>> => {
	if (derivedRunePalette.size === 0) return {}
	const hostRgba: Record<string, Rgba> = {}
	for (const [key, value] of Object.entries(paint)) {
		if (!value.startsWith("#")) continue
		try {
			hostRgba[key] = parseColor(value)
		} catch {
			// Ignore non-colour attributes
		}
	}
	const scheme = paint.scheme === "dark" ? "dark" : "light"
	const evaluated = derivedRunePalette.evaluateAll(hostRgba, scheme)
	const out: Record<string, string> = {}
	for (const [key, hex] of Object.entries(evaluated)) {
		out[key] = normalizeRuneColor(hex)
	}
	return out
}
