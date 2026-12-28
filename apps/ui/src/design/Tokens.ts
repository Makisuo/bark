import { LITTLE_ARC_TOOLBAR_HEIGHT, PEEK_HEADER_HEIGHT } from "@bark/protocol"
import { bindDesignSystem } from "@mapletechlabs/tessera"
import {
	alpha,
	createDesignSystem,
	defineTokens,
	mix,
	type BrandedTheme,
	type ShadowLayer,
} from "@mapletechlabs/tessera/style"
import { MENU_ROW_HEIGHT } from "../menu-nav.ts"

// ---------------------------------------------------------------------------
// Shared Measures (Arc & System Settings)
// ---------------------------------------------------------------------------

export const NAV_ROW = { height: 40, gap: 2 } as const
export const RAISED_TILE = { scale: 1.06, turn: -4 } as const

export const PALETTE_FIELD = 52
export const SWITCHER_MEASURES = {
	side: 16.5,
	top: 16,
	card: { width: 180, height: 158, pitch: 182 },
	thumb: { width: 158, height: 105, left: 11.5, top: 12 },
} as const
export const FIND_BAR_HEIGHT = 44
export const FIND_BAR_WIDTH = 340
export const PICKER_CHOICE_SIZE = (268 - 2 * 12 - 7 * 2) / 8

const sh = <C>(
	x: number,
	y: number,
	blur: number,
	color: C,
	spread?: number,
	inset?: boolean,
): ShadowLayer<C> => ({ x, y, blur, color, spread, inset })

export const BARK_SPACE_VALUES = {
	0: 0,
	1: 1,
	2: 2,
	3: 3,
	4: 4,
	5: 5,
	6: 6,
	7: 7,
	8: 8,
	9: 9,
	10: 10,
	11: 11,
	12: 12,
	13: 13,
	14: 14,
	16: 16,
	17: 17,
	18: 18,
	19: 19,
	20: 20,
	21: 21,
	24: 24,
	26: 26,
	28: 28,
	29: 29,
	32: 32,
	35: 35,
	xs: 4,
	sm: 8,
	md: 12,
	lg: 16,
	switcherGap: SWITCHER_MEASURES.card.pitch - SWITCHER_MEASURES.card.width,
	switcherSide: SWITCHER_MEASURES.side,
	switcherTop: SWITCHER_MEASURES.top,
	switcherThumbLeft: SWITCHER_MEASURES.thumb.left,
	switcherThumbTop: SWITCHER_MEASURES.thumb.top,
	switcherTrailingX: SWITCHER_MEASURES.thumb.left + 2,
	switcherTrailingY: SWITCHER_MEASURES.thumb.top + SWITCHER_MEASURES.thumb.height + 12.5,
	paletteInputPadY: (PALETTE_FIELD - 17 * 1.3) / 2,
	findBarInputPadY: (FIND_BAR_HEIGHT - 14 * 1.3) / 2,
	promptInputPadY: (32 - 13 * 1.3) / 2,
	profileInputPadY: (30 - 13 * 1.3) / 2,
	tePadButtonsY: 238,
	navRowGap: NAV_ROW.gap,
} as const

// ---------------------------------------------------------------------------
// Tokens & Host Channels (Unified Tessera v4 `defineTokens(...).extend(...)`)
// ---------------------------------------------------------------------------

export const barkTokens = defineTokens({
	palette: {
		white: "#ffffff",
		black: "#000000",
		danger: "#bf3029",
		dangerHover: "#a3211b",
		dangerTextLight: "#c4321f",
		dangerTextDark: "#ff7a66",
		destructiveLight: "#b32922",
		destructiveDark: "#ff9685",
		successLight: "#17803d",
		successDark: "#4fe07a",
		errorRed: "#ff3b30",
		previewFallback: "#1d1c1f",
		themeDeleteBg: "#00000094",
		whiteHighlight: "#ffffff59",
		whiteBevel: "#ffffff4d",
		blackShadeSoft: "#00000008",
		blackShadeLight: "#00000014",
		blackShadeMid: "#0000001f",
		blackShadeThumb: "#00000024",
		blackShadeTile: "#0000002e",
		blackShadeStrong: "#00000040",
		whiteRingSubtle: "#ffffff0f",
	},
	hostColor: {
		// Window ink channels (live theme palette)
		"ink-text": { light: "#18181b", dark: "#fafafa", cssVar: "--text" },
		"ink-muted": { light: "#52525b", dark: "#a1a1aa", cssVar: "--muted" },
		"ink-accent": { light: "#c2542d", dark: "#c2542d", cssVar: "--accent" },
		"ink-palette": { light: "#f6f4f0", dark: "#1e1d1c", cssVar: "--palette" },
		"ink-card": { light: "#ffffffd6", dark: "#ffffff1c", cssVar: "--card" },
		"ink-key": { light: "#00000012", dark: "#ffffff1a", cssVar: "--key" },
		"ink-field": { light: "#ffffff75", dark: "#ffffff1a", cssVar: "--field" },
		"ink-hover": { light: "#ffffff61", dark: "#ffffff0f", cssVar: "--hover" },
		"ink-pressed": { light: "#ffffff8a", dark: "#ffffff17", cssVar: "--pressed" },
		"ink-line": { light: "#0000001f", dark: "#ffffff1f", cssVar: "--line" },
		// TopBar adaptive contrast channels
		"bar-text": { light: "#000000e0", dark: "#ffffff", cssVar: "--bar-text" },
		"bar-muted": { light: "#000000cc", dark: "#ffffffcc", cssVar: "--bar-muted" },
		"bar-accent": { light: "#000000e0", dark: "#ffffff", cssVar: "--bar-accent" },
		"bar-palette": { light: "#f6f4f0", dark: "#1e1d1c", cssVar: "--bar-palette" },
		"bar-card": { light: "#00000024", dark: "#ffffff24", cssVar: "--bar-card" },
		"bar-key": { light: "#00000012", dark: "#ffffff1a", cssVar: "--bar-key" },
		"bar-field": { light: "#ffffff75", dark: "#ffffff1a", cssVar: "--bar-field" },
		"bar-hover": { light: "#00000014", dark: "#ffffff14", cssVar: "--bar-hover" },
		"bar-pressed": { light: "#00000024", dark: "#ffffff24", cssVar: "--bar-pressed" },
		"bar-line": { light: "#0000001f", dark: "#ffffff1f", cssVar: "--bar-line" },
		// Shell & Site Popover channels
		"new-menu": { light: "#1d1c1f", dark: "#1d1c1f" },
		scrim: { light: "#00000033", dark: "#00000080", cssVar: "--palette-dim" },
		sheet: { light: "#ffffff", dark: "#262626", cssVar: "--site-surface-start" },
		"sheet-end": { light: "#f7f7f7", dark: "#1f1f1f", cssVar: "--site-surface-end" },
		tile: { light: "#0000000a", dark: "#ffffff0f", cssVar: "--site-tile" },
		"tile-hover": { light: "#00000014", dark: "#ffffff1a", cssVar: "--site-tile-hover" },
		well: { light: "#00000010", dark: "#ffffff14", cssVar: "--site-well" },
		"well-hover": { light: "#0000001a", dark: "#ffffff20", cssVar: "--site-well-hover" },
		raised: { light: "#ffffff", dark: "#333333", cssVar: "--site-button" },
		"raised-hover": { light: "#f5f5f5", dark: "#3d3d3d", cssVar: "--site-button-hover" },
		on: { light: "#18181b", dark: "#fafafa", cssVar: "--site-on" },
		"on-glyph": { light: "#ffffff", dark: "#18181b", cssVar: "--site-on-glyph" },
		blocked: { light: "#d92d20", dark: "#ff6b6b", cssVar: "--site-blocked" },
		rule: { light: "#00000014", dark: "#ffffff14", cssVar: "--site-arrow-line" },
		focus: { light: "#c2542d", dark: "#c2542d", cssVar: "--focus" },
		surface: { light: "#ffffff", dark: "#1c1c1e", cssVar: "--surface" },
		// Bark marks
		cedar: { light: "#c2542d", dark: "#c2542d", cssVar: "--cedar" },
		amber: { light: "#f2a541", dark: "#f2a541", cssVar: "--amber" },
		"cedar-deep": { light: "#78280a", dark: "#78280a", cssVar: "--cedar-deep" },
	},
	hostScheme: {
		"bar-scheme": { fallback: "light", cssVar: "--bar-scheme" },
	},
	font: {
		sans: '-apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif',
		mono: '"SF Mono", ui-monospace, monospace',
	},
	weight: {
		regular: 400,
		book: 450,
		strong: 500,
		semibold: 600,
		mediumBold: 620,
		navTitle: 640,
		header: 650,
		bold: 700,
		heavy: 750,
	},
	text: {
		badgeMicro: { size: 9, lineHeight: 9 * 1.3, tracking: 0.36 },
		kbd: { size: 11, lineHeight: 11 * 1.3, numeric: true },
		chip: { size: 11, lineHeight: 11 * 1.3 },
		eyebrow: { size: 11, lineHeight: 11 * 1.3, tracking: 0.22 },
		macHeading: { size: 11, lineHeight: 15 },
		micro: { size: 11.5, lineHeight: 11.5 * 1.3 },
		caption: { size: 12, lineHeight: 12 * 1.3 },
		captionLeading: { size: 12, lineHeight: 16 },
		sectionHeading: { size: 12, lineHeight: 12 * 1.3, tracking: -0.18 },
		code: { size: 12, lineHeight: 12 * 1.45, font: "mono" },
		bodySm: { size: 12.5, lineHeight: 12.5 * 1.3 },
		bodySmRelaxed: { size: 12.5, lineHeight: 12.5 * 1.4 },
		bodyMd: { size: 13, lineHeight: 13 * 1.3 },
		bodyMdLeading: { size: 13, lineHeight: 17 },
		bodyMdCatalog: { size: 13, lineHeight: 18 },
		bodyMdArea: { size: 13, lineHeight: 13 * 1.4 },
		bodyMdRelaxed: { size: 13, lineHeight: 13 * 1.5 },
		body: { size: 13.5, lineHeight: 13.5 * 1.3 },
		bodyRow: { size: 13.5, lineHeight: 13.5 * 1.3, tracking: -0.135 },
		dlName: { size: 13.5, lineHeight: 13.5 * 1.3, tracking: -0.0675 },
		control: { size: 14, lineHeight: 14 * 1.3 },
		controlTight: { size: 14, lineHeight: 14 * 1.3, tracking: -0.14 },
		sectionTitle: { size: 14, lineHeight: 14 * 1.3, tracking: -0.21 },
		emojiSm: { size: 14, lineHeight: 14 },
		promptBody: { size: 14, lineHeight: 20 },
		siteFont: { size: 15, lineHeight: 15 * 1.3 },
		siteRowTitle: { size: 15, lineHeight: 19, tracking: -0.15 },
		siteHeading: { size: 15, lineHeight: 20, tracking: -0.225 },
		titleSm: { size: 16, lineHeight: 16 * 1.3 },
		navTitle: { size: 16, lineHeight: 16 * 1.3, tracking: -0.4 },
		emojiLg: { size: 17, lineHeight: 17 * 1.3 },
		searchInput: { size: 17, lineHeight: 17 * 1.3, tracking: -0.17 },
		dlHeading: { size: 17, lineHeight: 17 * 1.3, tracking: -0.255 },
		heading: { size: 22, lineHeight: 22 * 1.3, tracking: -0.55 },
	},
	space: BARK_SPACE_VALUES,
	radius: {
		hair: 1.5,
		bar: 2,
		pillXs: 2.5,
		xs: 4,
		kbd: 5,
		sm: 6,
		thumb: 6.5,
		control: 7,
		tile: 8,
		knob: 8.5,
		md: 9,
		sheet: 10,
		switchTrack: 10.5,
		action: 11,
		pillTrailing: 11.5,
		card: 12,
		roundSm: 13,
		lg: 14,
		circleSm: 15,
		roundMd: 16,
		xl: 18,
		roundLg: 20,
		settingsPanel: 22,
		switcherPanel: 26,
		dial: 30,
		full: 9999,
	},
	duration: { fast: 150, shift: 230 },
	easing: { out: [0.23, 1, 0.32, 1], glide: [0.32, 0.72, 0, 1] },
	shadow: {
		card: {
			light: [sh(0, 1, 3, "#00000014")],
			dark: [sh(0, 1, 3, "#00000040")],
		},
		palette: {
			light: [sh(0, 12, 32, "#00000024")],
			dark: [sh(0, 16, 40, "#00000066")],
		},
		site: {
			light: [sh(0, 10, 28, "#00000024")],
			dark: [sh(0, 14, 34, "#00000066")],
		},
		key: {
			light: [sh(0, 1, 2, "#00000012")],
			dark: [sh(0, 1, 2, "#00000038")],
		},
		button: {
			light: [sh(0, 1, 2, "#00000014")],
			dark: [sh(0, 1, 2, "#00000040")],
		},
		bar: {
			light: [sh(0, 6, 18, "#0000001e")],
			dark: [sh(0, 8, 22, "#00000054")],
		},
		field: {
			light: [sh(0, 0, 1, "#00000014")],
			dark: [sh(0, 0, 1, "#00000033")],
		},
		page: {
			light: [sh(0, 2, 10, "#00000018")],
			dark: [sh(0, 2, 12, "#0000004d")],
		},
		tile: [
			sh(0, 1, 0, "#ffffff4d", undefined, true),
			sh(0, -1, 0, "#0000001f", undefined, true),
			sh(0, 1, 2, "#0000002e"),
		],
		teThemeDelete: [sh(0, 1, 3, "#00000040")],
		dlThumb: [sh(0, 0, 0, "#00000024", 0.5), sh(0, 1, 3, "#00000024")],
		settingsCard: [sh(0, 1, 2, "#00000008")],
		toggleKnob: [sh(0, 1, 2, "#00000040")],
	},
	breakpoint: { regular: 700 },
	reducedMotion: "instant",
})
	.extend((t, p) => ({
		color: {
			fg: t.hostColor["ink-text"],
			muted: t.hostColor["ink-muted"],
			accent: t.hostColor["ink-accent"],
			bg: t.hostColor["ink-palette"],
			card: t.hostColor["ink-card"],
			key: t.hostColor["ink-key"],
			field: t.hostColor["ink-field"],
			hover: t.hostColor["ink-hover"],
			pressed: t.hostColor["ink-pressed"],
			line: t.hostColor["ink-line"],
			scrim: t.hostColor.scrim,
			sheet: t.hostColor.sheet,
			"sheet-end": t.hostColor["sheet-end"],
			tile: t.hostColor.tile,
			"tile-hover": t.hostColor["tile-hover"],
			well: t.hostColor.well,
			"well-hover": t.hostColor["well-hover"],
			raised: t.hostColor.raised,
			"raised-hover": t.hostColor["raised-hover"],
			on: t.hostColor.on,
			"on-glyph": t.hostColor["on-glyph"],
			blocked: t.hostColor.blocked,
			rule: t.hostColor.rule,
			focus: t.hostColor.focus,
			surface: t.hostColor.surface,
			cedar: t.hostColor.cedar,
			amber: t.hostColor.amber,
			"cedar-deep": t.hostColor["cedar-deep"],
			danger: p.danger,
			"danger-hover": p.dangerHover,
			"danger-text": { light: p.dangerTextLight, dark: p.dangerTextDark },
			"destructive-text": { light: p.destructiveLight, dark: p.destructiveDark },
			"success-text": { light: p.successLight, dark: p.successDark },
			"error-ring": p.errorRed,
			"theme-delete-bg": p.themeDeleteBg,
			"te-pad-ring": { light: p.blackShadeLight, dark: p.whiteRingSubtle },
			white: p.white,
			black: p.black,
		},
	}))
	.extend((t, p) => ({
		color: {
			// Derived tokens that transitively re-evaluate under any scoped theme (e.g. `topBarTheme`)
			"blocked-wash": alpha(t.color.blocked, 0.18),
			divider: alpha(t.color.fg, 0.09),
			"fg-4": alpha(t.color.fg, 0.04),
			"fg-5": alpha(t.color.fg, 0.05),
			"fg-7": alpha(t.color.fg, 0.07),
			"fg-11": alpha(t.color.fg, 0.11),
			"fg-20": alpha(t.color.fg, 0.2),
			"fg-90": alpha(t.color.fg, 0.9),
			"primary-hover": mix(t.color.fg, t.color.bg, 0.14, { space: "srgb" }),
			"accent-row": mix(t.color.accent, t.color.bg, 0.84, { space: "srgb" }),
			"accent-ring": alpha(t.color.accent, 0.15),
			"accent-wash": alpha(t.color.accent, 0.18),
			"accent-completion": alpha(t.color.accent, 0.3),
			"cedar-deep-30": alpha(t.color["cedar-deep"], 0.3),
			"settings-surface": {
				light: mix(t.color.bg, p.white, 0.6, { space: "srgb" }),
				dark: mix(t.color.bg, p.white, 0.05, { space: "srgb" }),
			},
			"settings-control": {
				light: mix(t.color.bg, p.white, 0.8, { space: "srgb" }),
				dark: "#ffffff1a",
			},
			"switch-track-off": { light: "#00000029", dark: "#ffffff2e" },
			"card-lit": { light: "#00000012", dark: "#ffffff1c" },
			"swatch-ring": { light: "#00000024", dark: "#ffffff2e" },
			"checkbox-ring": { light: alpha(t.color.fg, 0.25), dark: "#ffffff40" },
		},
		material: {
			floating: { kind: "glass", variant: "regular", fallback: t.color.sheet },
			elevated: { kind: "glass", variant: "regular", fallback: t.color.bg },
			menu: { kind: "glass", variant: "regular", fallback: t.hostColor["new-menu"] },
			preview: { kind: "glass", variant: "regular", fallback: p.previewFallback },
		},
	}))
	.extend((t, p) => ({
		shadow: {
			markNav: [sh(0, 1, 0, p.whiteHighlight, undefined, true), sh(0, 2, 6, t.color["cedar-deep-30"])],
			profileNav: [sh(0, 0, 0, t.color.divider, 1, true)],
			swatchSelected: [sh(0, 0, 0, t.color.bg, 2), sh(0, 0, 0, t.color.fg, 4)],
			windowPreviewSelected: [sh(0, 0, 0, t.color["settings-surface"], 2), sh(0, 0, 0, t.color.fg, 4)],
			windowPreviewPage: [sh(0, 1, 3, p.blackShadeMid), sh(0, 0, 0, t.color.divider, 1, true)],
			windowPreviewTabs: [
				sh(0, 7, 0, t.color.muted),
				sh(0, 14, 0, t.color.muted),
				sh(0, 21, 0, t.color.muted),
			],
			fieldInset: [sh(0, 0, 0, t.color.line, 1, true)],
			fieldFocus: [sh(0, 0, 0, t.color.accent, 1, true), sh(0, 0, 0, t.color["accent-wash"], 3)],
			profileFocus: [sh(0, 0, 0, t.color.focus, 2)],
			profileSelected: [sh(0, 0, 0, t.color.focus, 1.5, true)],
			settingsControl: [sh(0, 0, 0, t.color.line, 1), sh(0, 1, 3, p.blackShadeLight)],
			choiceCheck: [sh(0, 0, 0, t.color.bg, 2)],
			checkboxInset: [sh(0, 0, 0, t.color["checkbox-ring"], 1, true)],
		},
	}))

// ---------------------------------------------------------------------------
// Strict Token-Closed Bark Design System (`createDesignSystem` + `bindDesignSystem`)
// ---------------------------------------------------------------------------

const barkDesignSystem = createDesignSystem(barkTokens, {
	name: "bark",
	scales: {
		size: {
			zero: 0,
			hairline: 1,
			barThin: 3,
			barAddress: 5,
			iconXs: 10,
			iconCheck: 11,
			iconPin: 12,
			iconChoice: 13,
			iconSm: 14,
			iconMd: 15,
			iconBase: 16,
			knobSm: 16,
			knobMd: 17,
			iconLg: 18,
			toggleSmH: 20,
			iconXl: 20,
			toggleMdH: 21,
			kbd: 22,
			boostSwitchH: 22,
			chipMinH: 23,
			tokenH: 24,
			swatchSm: 24,
			swatchWide: 32,
			controlXs: 26,
			controlSm: 28,
			controlMd: 30,
			controlLg: 32,
			toggleSmW: 34,
			markNav: 34,
			controlRow: 36,
			toggleMdW: 36,
			rowOption: 40,
			sliderValMinW: 40.5,
			switcherTitleH: 41,
			findBarH: FIND_BAR_HEIGHT,
			tileLg: 44,
			headerH: 48,
			markAbout: 48,
			paletteField: PALETTE_FIELD,
			rowTall: 52,
			windowPreviewH: 54,
			dlRowH: 56,
			dial: 60,
			appIconHero: 64,
			inputCompactW: 96,
			areaMinH: 96,
			switcherThumbH: SWITCHER_MEASURES.thumb.height,
			boostCodeH: 132,
			sliderW: 140,
			switcherThumbW: SWITCHER_MEASURES.thumb.width,
			switcherCardH: SWITCHER_MEASURES.card.height,
			switcherCardW: SWITCHER_MEASURES.card.width,
			scrollMaxH: 185,
			textAreaH: 198,
			tePadH: 278,
			findBarW: FIND_BAR_WIDTH,
			pickerChoice: PICKER_CHOICE_SIZE,
			formInputH: 13 * 1.3 + 16,
			textAreaControlH: 5 * 13 * 1.4 + 16,
			littleArcToolbarH: LITTLE_ARC_TOOLBAR_HEIGHT,
			peekHeaderH: PEEK_HEADER_HEIGHT,
			menuRowH: MENU_ROW_HEIGHT,
			navRowH: NAV_ROW.height,
		},
		opacity: {
			hidden: 0,
			disabledLowest: 0.3,
			disabledLow: 0.35,
			disabled: 0.4,
			disabledMid: 0.45,
			disabledSettings: 0.46,
			subtle: 0.55,
			muted: 0.6,
			strong: 0.76,
			full: 1,
		},
		scale: {
			pressStrong: 0.9,
			pressChip: 0.94,
			pressTile: 0.95,
			press: 0.96,
			pressSoft: 0.97,
			normal: 1,
			hoverSwatch: 1.03,
			hoverSwatchLg: 1.12,
		},
		zIndex: {
			base: 0,
			raised: 1,
		},
		focusRing: {
			muted: { color: barkTokens.color.muted, width: 2, offset: 2 },
			mutedTight: { color: barkTokens.color.muted, width: 1, offset: 1 },
			focus: { color: barkTokens.color.focus, width: 2, offset: 2 },
			focusFlush: { color: barkTokens.color.focus, width: 2, offset: 0 },
			focusWide: { color: barkTokens.color.focus, width: 4, offset: 0 },
			accentTight: { color: barkTokens.color.accent, width: 2, offset: 1 },
			fgInset: { color: barkTokens.color.fg, width: 2, offset: -2 },
		},
	},
})

/**
 * Strict, token-closed Bark Design System handle (`"bark"`).
 * Use `barkDesign.tokens`, `barkDesign.size`, `barkDesign.opacity`, `barkDesign.scale`,
 * `barkDesign.zIndex`, `barkDesign.focusRing`, `barkDesign.createStyles`, `barkDesign.layout`,
 * `barkDesign.variants`, `barkDesign.screen`, `barkDesign.component`, and `barkDesign.mount`
 * to enforce token-only styling at compile time and runtime.
 */
export const barkDesign = Object.freeze({
	...barkDesignSystem,
	...bindDesignSystem(barkDesignSystem),
})

export type BarkTokenSchema = typeof barkTokens extends { readonly color: Record<infer _C, unknown> }
	? Parameters<typeof barkDesign.createTheme>[0] extends never
		? never
		: typeof barkDesign extends {
					readonly createTheme: (...args: any[]) => BrandedTheme<"bark", infer S>
			  }
			? S
			: never
	: never

export type BarkTheme = BrandedTheme<"bark", BarkTokenSchema>

// ---------------------------------------------------------------------------
// Scoped Bark Themes (`.theme(...)` — branded `"bark"` sparse delta themes)
// ---------------------------------------------------------------------------

const t = barkTokens

export const barkThemes = {
	/** TopBar adaptive contrast over a webpage's colour (`bar-*` + `bar-scheme`). */
	topBar: barkDesign.createTheme({
		name: "topBar",
		colorScheme: t.hostScheme["bar-scheme"],
		color: {
			fg: t.hostColor["bar-text"],
			muted: t.hostColor["bar-muted"],
			accent: t.hostColor["bar-accent"],
			bg: t.hostColor["bar-palette"],
			card: t.hostColor["bar-card"],
			key: t.hostColor["bar-key"],
			field: t.hostColor["bar-field"],
			hover: t.hostColor["bar-hover"],
			pressed: t.hostColor["bar-pressed"],
			line: t.hostColor["bar-line"],
		},
	}),
	palette: barkDesign.createTheme({ name: "palette" }),
	formSheet: barkDesign.createTheme({ name: "formSheet" }),
	settings: barkDesign.createTheme({ name: "settings" }),
	switcher: barkDesign.createTheme({ name: "switcher" }),
	findBar: barkDesign.createTheme({ name: "findBar" }),
	promptPopover: barkDesign.createTheme({ name: "promptPopover" }),
	profileEditor: barkDesign.createTheme({ name: "profileEditor" }),
	downloads: barkDesign.createTheme({ name: "downloads" }),
	peek: barkDesign.createTheme({ name: "peek" }),
	littleArc: barkDesign.createTheme({ name: "littleArc" }),
	popovers: barkDesign.createTheme({ name: "popovers" }),
	macPopovers: barkDesign.createTheme({ name: "macPopovers" }),
	macSettings: barkDesign.createTheme({ name: "macSettings" }),
	cards: barkDesign.createTheme({ name: "cards" }),
} as const

export type BarkThemeName = keyof typeof barkThemes

const themesByName = new Map<string, BarkTheme>(Object.entries(barkThemes))
export const barkThemeByName = (name: string | undefined): BarkTheme | undefined =>
	name !== undefined ? themesByName.get(name) : undefined
