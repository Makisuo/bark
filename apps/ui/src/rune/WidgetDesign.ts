/**
 * How a mod's widget controls look: Bark's own tokens with the few steps only a widget uses, and one style for
 * each control and part. `widgetBarTheme` moves the seven window inks to the toolbar's, and every colour made
 * from them follows.
 */
import {
	alpha,
	createDesignSystem,
	createEngine,
	mix,
	type ResolveContext,
	type ShadowLayer,
	type Style,
} from "@mapletechlabs/tessera/style"
import { barkTokens, bindBarkRune, derivedRunePalette, serializeBarkRuneColor } from "./BarkDesign.ts"

const layer = (y: number, blur: number, color: `#${string}`, inset = false): ShadowLayer<`#${string}`> => ({
	x: 0,
	y,
	blur,
	color,
	inset,
})

const tokens = barkTokens
	.extend(() => ({
		palette: {
			widgetSuccess: "#10b981",
			widgetWarning: "#f59e0b",
			widgetDanger: "#ef4444",
			widgetInfo: "#0ea5e9",
		},
		text: {
			"widget-body": { size: 16, lineHeight: 24, tracking: -0.176 },
			"widget-label": { size: 14, lineHeight: 20, tracking: -0.084 },
			"widget-caption": { size: 12, lineHeight: 16 },
			"widget-display": { size: 24, lineHeight: 32, tracking: -0.48 },
			"widget-code": { size: 13, lineHeight: 20, font: "mono" },
			"widget-overline": { size: 12, lineHeight: 16, tracking: 0.6, uppercase: true },
			"widget-kbd": { size: 11, lineHeight: 16, numeric: true },
			"widget-micro": { size: 10, lineHeight: 16 },
		},
		shadow: {
			"widget-raised": [
				layer(1, 0, "#ffffff29", true),
				layer(-1, 0, "#0000001f", true),
				layer(1, 2, "#00000014"),
			],
			"widget-thumb": [layer(1, 2, "#0000000a")],
		},
	}))
	.extend((t, p) => ({
		color: {
			"fg-3": mix(t.color.fg, t.color.bg, 0.28, { space: "srgb" }),
			"key-hover": alpha(t.color.fg, 0.17),
			"box-ring": alpha(t.color.fg, 0.25),
			"accent-hover": mix(t.color.accent, p.black, 0.1),
			"accent-tint": alpha(t.color.accent, 0.15),
			"accent-chip": alpha(t.color.accent, 0.08),
			"accent-edge": alpha(t.color.accent, 0.5),
			track: { light: "#f4f4f5", dark: "#1b1b1b" },
			wash: { light: "#00000009", dark: "#ffffff0b" },
			"wash-strong": { light: "#0000000f", dark: "#ffffff14" },
			"danger-fill": "#e7000b",
			"danger-fill-hover": "#c90008",
			"warning-fill": "#ffb900",
			"warning-fill-fg": "#461901",
			"success-tint": alpha(p.widgetSuccess, 0.16),
			"success-ink": mix(p.widgetSuccess, t.color.fg, 0.4, { space: "srgb" }),
			"warning-tint": alpha(p.widgetWarning, 0.16),
			"warning-ink": mix(p.widgetWarning, t.color.fg, 0.4, { space: "srgb" }),
			"danger-tint": alpha(p.widgetDanger, 0.16),
			"danger-ink": mix(p.widgetDanger, t.color.fg, 0.4, { space: "srgb" }),
			"info-tint": alpha(p.widgetInfo, 0.16),
			"info-ink": mix(p.widgetInfo, t.color.fg, 0.4, { space: "srgb" }),
		},
	}))

export const barkWidgetDesign = createDesignSystem(tokens, {
	name: "bark-widget",
	scales: {
		size: {
			hairline: 1,
			progressTrack: 6,
			iconXs: 14,
			iconSm: 16,
			iconMd: 18,
			iconLg: 20,
			switchHeight: 22,
			controlXs: 24,
			controlToolbar: 28,
			controlSm: 32,
			controlMd: 36,
			switchWidth: 40,
			controlLg: 44,
		},
		opacity: { disabled: 0.5, detail: 0.75 },
		scale: { press: 0.98 },
		focusRing: { control: { color: tokens.color.focus, width: 2, offset: 2 } },
	},
})

export const widgetBarTheme = barkWidgetDesign.createTheme({
	name: "widgetBar",
	colorScheme: tokens.hostScheme["bar-scheme"],
	color: {
		fg: tokens.hostColor["bar-text"],
		muted: tokens.hostColor["bar-muted"],
		accent: tokens.hostColor["bar-accent"],
		bg: tokens.hostColor["bar-palette"],
		key: tokens.hostColor["bar-key"],
		line: tokens.hostColor["bar-line"],
		pressed: tokens.hostColor["bar-pressed"],
	},
})

const engine = createEngine(tokens, { colorMode: "symbolic" })
const rune = bindBarkRune(engine, { glass: true }, derivedRunePalette)

const t = barkWidgetDesign.tokens
const { size, opacity, scale, focusRing } = barkWidgetDesign
const caption = { text: t.text["widget-caption"], color: t.color.muted } as const

export const widgetStyles = barkWidgetDesign.createStyles({
	none: {},
	stack: barkWidgetDesign.variants({
		base: { layout: "column" },
		variants: {
			// A widget is never as wide as the regular size class, so `reflow` stays a column.
			axis: { vertical: {}, reflow: {}, horizontal: { layout: "row", align: "center" } },
			density: {
				none: { gap: t.space[0] },
				tight: { gap: t.space[2] },
				snug: { gap: t.space[6] },
				compact: { gap: t.space[8] },
				cozy: { gap: t.space[12] },
				regular: { gap: t.space[16] },
				loose: { gap: t.space[20] },
				relaxed: { gap: t.space[24] },
			},
			align: {
				start: { align: "start" },
				center: { align: "center" },
				end: { align: "end" },
				stretch: { align: "stretch" },
			},
			inset: { none: {}, page: { padding: t.space[16] }, bar: { padding: t.space[12] } },
		},
		defaultVariants: { density: "regular" },
	}),
	spacer: { grow: true },
	text: barkWidgetDesign.variants({
		base: {},
		variants: {
			role: {
				body: { text: t.text["widget-body"] },
				label: { text: t.text["widget-label"] },
				caption: { text: t.text["widget-caption"] },
				title: { text: t.text["widget-body"], fontWeight: t.weight.semibold },
				display: { text: t.text["widget-display"], fontWeight: t.weight.semibold },
				code: { text: t.text["widget-code"] },
				kbd: { text: t.text["widget-kbd"], fontWeight: t.weight.strong },
				overline: { text: t.text["widget-overline"], fontWeight: t.weight.semibold },
			},
			tone: {
				default: { color: t.color.fg },
				muted: { color: t.color.muted },
				subtle: { color: t.color.muted },
				accent: { color: t.color.accent },
				success: { color: t.color["success-ink"] },
				warning: { color: t.color["warning-ink"] },
				danger: { color: t.color["danger-ink"] },
				info: { color: t.color["info-ink"] },
			},
			strong: { true: { fontWeight: t.weight.semibold } },
			numeric: { true: { numeric: true } },
			truncate: { true: { truncate: true } },
		},
		defaultVariants: { role: "body", tone: "default" },
	}),
	divider: { layout: "row", align: "center", gap: t.space[12], width: "full" },
	dividerLine: { width: "full", height: size.hairline, background: t.color.line },
	badge: barkWidgetDesign.variants({
		base: {
			layout: "inline-row",
			align: "center",
			gap: t.space[4],
			paddingY: t.space[2],
			radius: t.radius.xs,
			fontWeight: t.weight.strong,
			borderWidth: "hairline",
			borderColor: "transparent",
		},
		variants: {
			tone: {
				neutral: { background: t.color.key, color: t.color.fg },
				accent: { background: t.color["accent-tint"], color: t.color.accent },
				success: { background: t.color["success-tint"], color: t.color["success-ink"] },
				warning: { background: t.color["warning-tint"], color: t.color["warning-ink"] },
				danger: { background: t.color["danger-tint"], color: t.color["danger-ink"] },
				info: { background: t.color["info-tint"], color: t.color["info-ink"] },
			},
			size: {
				small: { paddingX: t.space[6], text: t.text["widget-micro"] },
				regular: { paddingX: t.space[8], text: t.text["widget-caption"] },
				large: { paddingX: t.space[10], paddingY: t.space[4], text: t.text["widget-label"] },
			},
			appearance: {
				solid: {},
				outline: { background: "transparent", borderColor: t.color.line },
				quiet: { background: t.color.wash },
				quietOutline: { background: t.color.wash, borderColor: t.color.line },
				plain: { background: "transparent", paddingX: t.space[0] },
			},
			pill: { true: { radius: t.radius.full } },
		},
		defaultVariants: { tone: "neutral", appearance: "solid", size: "regular" },
	}),
	badgeDetail: caption,
	progress: { layout: "column", gap: t.space[4], grow: true },
	progressLabel: caption,
	progressTrack: {
		width: "full",
		height: size.progressTrack,
		radius: t.radius.full,
		background: t.color.track,
		overflow: "clip",
	},
	button: barkWidgetDesign.variants({
		base: {
			layout: "inline-row",
			align: "center",
			justify: "center",
			gap: t.space[8],
			borderWidth: "hairline",
			borderColor: "transparent",
			radius: t.radius.tile,
			fontWeight: t.weight.strong,
			press: { scale: scale.press },
			focusVisible: { focusRing: focusRing.control },
			disabled: { opacity: opacity.disabled },
		},
		variants: {
			variant: {
				primary: {
					background: t.color.accent,
					color: t.color.bg,
					shadow: t.shadow["widget-raised"],
					hover: { background: t.color["accent-hover"] },
					press: { background: t.color["accent-hover"] },
				},
				secondary: {
					background: t.color.key,
					color: t.color.fg,
					hover: { background: t.color["key-hover"] },
					press: { background: t.color["key-hover"] },
				},
				outline: {
					color: t.color.fg,
					borderColor: t.color.line,
					shadow: t.shadow["widget-thumb"],
					hover: { background: t.color.key },
					press: { background: t.color.key },
				},
				ghost: {
					color: t.color.fg,
					hover: { background: t.color.key },
					press: { background: t.color.key },
				},
				quiet: {
					color: t.color.muted,
					hover: { background: t.color.wash, color: t.color.fg },
					press: { background: t.color["wash-strong"] },
				},
				dashed: {
					color: t.color.muted,
					borderColor: t.color.line,
					hover: { background: t.color.wash, color: t.color.fg },
				},
				warning: { background: t.color["warning-fill"], color: t.color["warning-fill-fg"] },
				danger: {
					background: t.color["danger-fill"],
					color: t.color.white,
					hover: { background: t.color["danger-fill-hover"] },
					press: { background: t.color["danger-fill-hover"] },
				},
				chip: {
					color: t.color.muted,
					borderColor: t.color.line,
					radius: t.radius.full,
					hover: { background: t.color.key, color: t.color.fg },
					selected: {
						background: t.color["accent-chip"],
						borderColor: t.color["accent-edge"],
						color: t.color.fg,
					},
				},
				filter: {
					background: t.color.wash,
					color: t.color.muted,
					radius: t.radius.sm,
					hover: { background: t.color["wash-strong"], color: t.color.fg },
					selected: { background: t.color["accent-tint"], color: t.color.accent },
				},
				tag: {
					background: t.color.track,
					color: t.color.fg,
					radius: t.radius.full,
					hover: { background: t.color.key },
				},
			},
			size: {
				xsmall: { height: size.controlXs, paddingX: t.space[8], text: t.text["widget-caption"] },
				small: { height: size.controlSm, paddingX: t.space[10], text: t.text["widget-label"] },
				toolbar: {
					height: size.controlToolbar,
					paddingX: t.space[8],
					text: t.text["widget-caption"],
				},
				regular: { height: size.controlMd, paddingX: t.space[12], text: t.text["widget-label"] },
				large: { height: size.controlLg, paddingX: t.space[16], text: t.text["widget-body"] },
			},
			iconOnly: { true: { paddingX: t.space[0] } },
			circle: { true: { radius: t.radius.full } },
		},
		defaultVariants: { variant: "primary", size: "regular" },
		compoundVariants: [
			{ when: { size: "xsmall", iconOnly: true }, style: { width: size.controlXs } },
			{ when: { size: "toolbar", iconOnly: true }, style: { width: size.controlToolbar } },
			{ when: { size: "small", iconOnly: true }, style: { width: size.controlSm } },
			{ when: { size: "regular", iconOnly: true }, style: { width: size.controlMd } },
			{ when: { size: "large", iconOnly: true }, style: { width: size.controlLg } },
		],
	}),
	buttonDetail: { text: t.text["widget-caption"], opacity: opacity.detail },
	buttonIcon: barkWidgetDesign.variants({
		base: {},
		variants: {
			size: {
				xsmall: { size: size.iconXs },
				toolbar: { size: size.iconSm },
				small: { size: size.iconSm },
				regular: { size: size.iconMd },
				large: { size: size.iconLg },
			},
		},
		defaultVariants: { size: "regular" },
	}),
	toggle: {
		layout: "row",
		align: "center",
		justify: "between",
		gap: t.space[12],
		paddingY: t.space[4],
		color: t.color.fg,
		text: t.text["widget-label"],
		focusVisible: { focusRing: focusRing.control },
		disabled: { opacity: opacity.disabled },
	},
	toggleText: { layout: "column", gap: t.space[2], shrink: true },
	toggleLabel: { text: t.text["widget-label"], color: t.color.fg },
	toggleDescription: caption,
	switchTrack: {
		layout: "row",
		align: "center",
		justify: "start",
		shrink: 0,
		width: size.switchWidth,
		height: size.switchHeight,
		padding: t.space[2],
		radius: t.radius.full,
		background: t.color["wash-strong"],
		borderWidth: "hairline",
		borderColor: t.color.line,
		selected: { justify: "end", background: t.color.accent, borderColor: t.color.accent },
	},
	switchThumb: {
		shrink: 0,
		size: size.iconSm,
		radius: t.radius.full,
		background: t.color.white,
		shadow: t.shadow["widget-thumb"],
	},
	checkbox: { layout: "row", align: "center", justify: "center", minHeight: size.controlXs },
	checkboxBox: {
		layout: "row",
		align: "center",
		justify: "center",
		size: size.iconSm,
		radius: t.radius.xs,
		ring: { color: t.color["box-ring"], width: 1 },
		selected: { background: t.color.accent, color: t.color.bg, ring: null },
	},
})

type Options = Readonly<Record<string, string | undefined>>
interface WidgetQuery {
	readonly part?: string
	readonly options?: Options
	readonly flags?: ReadonlyArray<string>
	readonly states?: ReadonlyArray<"selected" | "disabled" | "loading">
}

const styleOf = (control: string, { part, options = {}, flags = [] }: WidgetQuery): Style => {
	const s = widgetStyles
	// SAFETY: a widget's options were checked by the vocabulary that built them (`@bark/mod-ui/vocabulary`), and
	// a style ignores a choice it has no variant for.
	const chosen = <T>(name: string) => options[name] as T | undefined
	const on = (name: string) => flags.includes(name) || undefined
	switch (control) {
		case "stack":
			return part
				? s.none
				: s.stack({
						axis: chosen("axis"),
						density: chosen("density"),
						align: chosen("align"),
						inset: chosen("inset"),
					})
		case "spacer":
			return s.spacer
		case "text":
			return s.text({
				role: chosen("role"),
				tone: chosen("tone"),
				strong: on("strong"),
				numeric: on("numeric"),
				truncate: on("truncate"),
			})
		case "divider":
			return part?.startsWith("line") ? s.dividerLine : s.divider
		case "badge":
			if (part) return part === "detail" ? s.badgeDetail : s.none
			return s.badge({
				tone: chosen("tone"),
				appearance: chosen("appearance"),
				size: chosen("size"),
				pill: on("pill"),
			})
		case "progress":
			return part === "track" ? s.progressTrack : part === "label" ? s.progressLabel : s.progress
		case "button":
			if (part === "icon" || part === "trailingIcon") return s.buttonIcon({ size: chosen("size") })
			if (part) return part === "detail" ? s.buttonDetail : s.none
			return s.button({
				variant: chosen("variant"),
				size: chosen("size"),
				iconOnly: on("iconOnly"),
				circle: on("circle"),
			})
		case "toggle":
			if (part === "text") return s.toggleText
			if (part === "label") return s.toggleLabel
			if (part === "description") return s.toggleDescription
			if (part === "box") return s.checkboxBox
			if (part === "thumb") return s.switchThumb
			if (part === "control") return options.appearance === "checkbox" ? s.checkbox : s.switchTrack
			return s.toggle
		default:
			return s.none
	}
}

const themeOf = (bar: boolean) => (bar ? widgetBarTheme : undefined)

/** What Rune draws for a control, or for one part of it, in the window's inks or the toolbar's. */
export const resolveWidgetStyle = (
	control: string,
	bar: boolean,
	query: WidgetQuery = {},
): Readonly<Record<string, string>> => {
	const states = query.states?.filter((state) => state !== "loading")
	const context: ResolveContext = {
		theme: themeOf(bar),
		sizeClass: "compact",
		states: states?.length ? states : undefined,
	}
	return rune.resolve(styleOf(control, query), context)
}

export type WidgetColorToken = Parameters<typeof engine.resolveColor>[0]

/** One of the widget's colours as a Rune tint. */
export const resolveWidgetColor = (token: WidgetColorToken, bar: boolean): string =>
	serializeBarkRuneColor(engine.resolveColor(token, { theme: themeOf(bar) }), derivedRunePalette)
