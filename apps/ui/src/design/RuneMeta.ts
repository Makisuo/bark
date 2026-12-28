/**
 * Rune-only compositor & interaction behavior metadata (`panel`, `surfaceMotion`, `drag`,
 * `hoverGroup`, `anchor`, `autofocus`, etc.) kept outside strict token-closed `BrandedStyle`s
 * so every Bark style passes `bark.validateStyle(...)` with zero host escape hatches.
 */
import type { BrandedStyle, Style } from "@mapletechlabs/tessera/style"

export interface RuneBehaviorMeta {
	readonly panel?: true
	readonly surfaceMotion?: "palette" | "scrim" | "sheet"
	readonly fillEnd?: "sheet-end"
	readonly appearance?: "dark"
	readonly drag?: "drag"
	readonly givesWay?: true
	readonly autofocus?: true
	readonly anchor?: true
	readonly lip?: "ink-line"
	readonly hoverGroup?: true | "rest-only"
	readonly dash?: string
	readonly enter?: string
	readonly rich?: true
	readonly focusFill?: "well"
	readonly hot?: true
}

const runeMetaRegistry = new WeakMap<Style, RuneBehaviorMeta>()

/** Attaches Rune-only compositor behavior metadata to a strict Bark style without mutating it. */
export const registerRuneMeta = <S extends BrandedStyle<"bark">>(style: S, meta: RuneBehaviorMeta): S => {
	const existing = runeMetaRegistry.get(style)
	runeMetaRegistry.set(style, existing ? { ...existing, ...meta } : meta)
	return style
}

/** Attaches Rune-only compositor behavior metadata to multiple strict Bark styles. */
export const registerRuneMetaAll = (
	styles: ReadonlyArray<BrandedStyle<"bark">>,
	meta: RuneBehaviorMeta,
): void => {
	for (const s of styles) registerRuneMeta(s, meta)
}

/** Reads Rune-only compositor behavior metadata registered for a compiled style. */
export const getRuneMeta = (style: Style): RuneBehaviorMeta | undefined => runeMetaRegistry.get(style)
