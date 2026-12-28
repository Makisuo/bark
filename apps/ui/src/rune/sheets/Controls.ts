import { registerRuneMeta, registerRuneMetaAll } from "../../design/RuneMeta.ts"
import { barkDesign } from "../../design/Tokens.ts"

const t = barkDesign.tokens
const sz = barkDesign.size
const op = barkDesign.opacity
const sc = barkDesign.scale
const fr = barkDesign.focusRing

export const controlStyles = barkDesign.createStyles({
	choiceGroup: { layout: "row", align: "center", gap: t.space[6] },
	choiceGroupChoices: {
		layout: "row",
		align: "center",
		gap: t.space[2],
		padding: t.space[3],
		radius: t.radius.sheet,
		background: t.color.key,
	},
	choiceGroupChoice: {
		layout: "row",
		align: "center",
		justify: "center",
		gap: t.space[5],
		height: sz.controlXs,
		paddingX: t.space[10],
		radius: t.radius.control,
		color: t.color.muted,
		focusVisible: { focusRing: fr.muted },
		selected: {
			background: t.color.card,
			shadow: t.shadow.card,
			color: t.color.fg,
		},
	},
	choiceGroupIcon: { size: sz.iconChoice },

	textField: {
		layout: "row",
		align: "center",
		gap: t.space[6],
		text: t.text.caption,
		color: t.color.muted,
	},
	textFieldLabel: {},
	textFieldInput: barkDesign.variants({
		base: {
			height: sz.controlXs,
			width: sz.inputCompactW,
			paddingX: t.space[8],
			radius: t.radius.control,
			background: t.color.key,
			color: t.color.fg,
			text: t.text.caption,
			numeric: true,
			caretColor: t.color.accent,
			selectionBackground: t.color.accent,
			selectionColor: t.color.bg,
			placeholderColor: t.color.muted,
			focusVisible: { focusRing: fr.muted },
		},
		variants: {
			invalid: { true: { ring: { color: t.color["error-ring"], width: 1 } } },
		},
	}),

	textArea: { layout: "column", gap: t.space[0] },
	textAreaLabel: { hidden: true },
	textAreaInput: {
		height: sz.textAreaControlH,
		minHeight: sz.areaMinH,
		paddingX: t.space[10],
		paddingY: t.space[8],
		radius: t.radius.tile,
		background: t.color.card,
		color: t.color.fg,
		text: t.text.bodyMdArea,
		shrink: true,
		caretColor: t.color.accent,
		selectionBackground: t.color.accent,
		selectionColor: t.color.bg,
		placeholderColor: t.color.muted,
		shadow: t.shadow.fieldInset,
		focusVisible: {
			shadow: t.shadow.fieldFocus,
		},
		disabled: { opacity: op.muted },
	},

	toggle: barkDesign.variants({
		base: {},
		variants: {
			style: {
				switch: {
					layout: "row",
					align: "center",
					justify: "start",
					width: sz.toggleSmW,
					height: sz.toggleSmH,
					radius: t.radius.sheet,
					padding: t.space[2],
					background: t.color.line,
					focusVisible: { focusRing: fr.muted },
				},
				checkbox: {
					layout: "row",
					align: "center",
					gap: t.space[8],
					paddingX: t.space[2],
					paddingY: t.space[4],
					radius: t.radius.sm,
					text: t.text.caption,
					color: t.color.muted,
					shrink: true,
					focusVisible: { focusRing: fr.accentTight },
				},
			},
			checked: { true: {} },
		},
		compoundVariants: [
			{
				when: { style: "switch", checked: true },
				style: { background: t.color.accent, justify: "end" },
			},
		],
		defaultVariants: { style: "switch" },
	}),
	toggleBox: barkDesign.variants({
		base: {
			layout: "row",
			align: "center",
			justify: "center",
			size: sz.iconSm,
			radius: t.radius.xs,
			background: t.color.card,
			color: t.color.bg,
			shadow: t.shadow.checkboxInset,
		},
		variants: {
			checked: {
				true: { background: t.color.accent, shadow: null },
			},
		},
	}),
	toggleCheck: { size: sz.iconXs },
	toggleLabel: { layout: "row", align: "center", gap: t.space[0], shrink: true },
	toggleDescription: { color: t.color.fg, fontWeight: t.weight.strong },
	toggleKnob: { size: sz.knobSm, radius: t.radius.tile, background: t.color.card },

	button: barkDesign.variants({
		base: {
			layout: "row",
			align: "center",
			justify: "center",
			gap: t.space[5],
			height: sz.controlXs,
			paddingX: t.space[10],
			radius: t.radius.control,
			background: t.color.key,
			color: t.color.muted,
			text: t.text.caption,
			hover: { backgroundOverlay: t.color["fg-5"] },
			focusVisible: { focusRing: fr.muted },
			selected: { background: t.color.card, shadow: t.shadow.card, color: t.color.fg },
			disabled: { opacity: op.disabledMid },
		},
		variants: {
			iconOnly: { true: { size: sz.controlSm, paddingX: t.space[0] } },
			circle: {
				true: {
					size: sz.controlMd,
					paddingX: t.space[0],
					radius: t.radius.circleSm,
					background: t.color.key,
					color: t.color.muted,
					hover: { backgroundOverlay: t.color["fg-5"] },
					press: { scale: sc.press },
					focusVisible: { focusRing: fr.muted },
				},
			},
		},
	}),
	buttonIcon: barkDesign.variants({
		base: {},
		variants: {
			circle: {
				true: { size: sz.iconLg, color: t.color.muted, groupHover: { color: t.color.fg } },
			},
		},
	}),

	banner: barkDesign.variants({
		base: {},
		variants: {
			style: {
				callout: {
					paddingTop: t.space[29],
					paddingEnd: t.space[24],
					paddingBottom: t.space[32],
					paddingStart: t.space[24],
					gap: t.space[10],
					align: "center",
					color: t.color.muted,
					text: t.text.bodyMd,
					borderTop: t.color.line,
				},
				bar: {
					grow: true,
					shrink: true,
					text: t.text.micro,
					color: t.color.muted,
				},
			},
			tone: {
				neutral: {},
				danger: {},
			},
		},
		compoundVariants: [
			{ when: { style: "bar", tone: "danger" }, style: { color: t.color["danger-text"] } },
		],
		defaultVariants: { style: "callout", tone: "neutral" },
	}),
	emptyState: {
		paddingTop: t.space[29],
		paddingEnd: t.space[24],
		paddingBottom: t.space[32],
		paddingStart: t.space[24],
		gap: t.space[10],
		align: "center",
		color: t.color.muted,
		text: t.text.bodyMd,
		borderTop: t.color.line,
	},
	scroll: {
		paddingTop: t.space[1],
		paddingEnd: t.space[12],
		paddingBottom: t.space[6],
		paddingStart: t.space[12],
		borderTop: t.color.line,
		maxHeight: sz.scrollMaxH,
		overflow: "scrollY",
		shrink: true,
	},
	stack: barkDesign.variants({
		base: { layout: "column", gap: t.space[0] },
		variants: {
			axis: {
				vertical: { layout: "column", gap: t.space[0] },
				horizontal: { layout: "row", align: "center", gap: t.space[6] },
			},
			align: {
				stretch: {},
				center: { align: "center" },
				start: { align: "start" },
				end: { align: "end" },
			},
			density: {
				regular: {},
				tight: { gap: t.space[2] },
				relaxed: { gap: t.space[14] },
			},
		},
		defaultVariants: { axis: "vertical", align: "stretch", density: "regular" },
	}),
	text: barkDesign.variants({
		base: {},
		variants: {
			tone: {
				default: {},
				muted: { color: t.color.muted },
				danger: { color: t.color["danger-text"] },
			},
			role: {
				body: {},
				caption: { color: t.color.muted, text: t.text.bodySm, numeric: true },
				kbd: {
					layout: "row",
					align: "center",
					justify: "center",
					height: sz.toggleSmH,
					minWidth: sz.iconLg,
					paddingX: t.space[4],
					radius: t.radius.kbd,
					background: t.color.key,
					color: t.color.muted,
					text: t.text.kbd,
					fontWeight: t.weight.strong,
					numeric: true,
				},
			},
			strong: { true: { color: t.color.fg, fontWeight: t.weight.bold } },
			truncate: { true: { shrink: true, overflow: "clip" } },
		},
		defaultVariants: { tone: "default", role: "body" },
	}),
	spacer: { grow: true },
	heading: { text: t.text.titleSm, fontWeight: t.weight.header },

	tabBar: { layout: "column", rowGap: t.space.navRowGap, paddingBottom: t.space[12] },
	tabBarIndicator: {
		pin: { anchor: "topStart", offsetX: t.space[0], offsetY: t.space[0] },
		width: "full",
		height: sz.navRowH,
		radius: t.radius.action,
		background: t.color.card,
		shadow: t.shadow.card,
		pointerEvents: "none",
	},
	tabBarTab: {
		layout: "row",
		align: "center",
		gap: t.space[10],
		height: sz.navRowH,
		paddingX: t.space[8],
		radius: t.radius.action,
		text: t.text.body,
		hover: { backgroundOverlay: t.color.hover },
		focusVisible: { focusRing: fr.mutedTight },
	},
	tabBarTile: {
		size: sz.controlSm,
		radius: t.radius.tile,
		align: "center",
		justify: "center",
		color: t.color.white,
		shadow: t.shadow.tile,
	},
	tabBarLabel: { shrink: true },
	popoverBackdrop: {
		pin: { anchor: "topStart", offsetX: t.space[0], offsetY: t.space[0] },
		width: "full",
		height: "full",
	},
})

registerRuneMeta(controlStyles.choiceGroupChoice, { hoverGroup: "rest-only" })
registerRuneMetaAll(
	[controlStyles.button({ circle: true }), controlStyles.button({ iconOnly: true, circle: true })],
	{ hoverGroup: true },
)
registerRuneMeta(controlStyles.tabBarTab, { hot: true, hoverGroup: true })
