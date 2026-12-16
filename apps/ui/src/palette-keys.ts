/**
 * The keys that move the palette's highlight: ↓ and ↑, and, as in Arc's command bar, ⌃J and ⌃N down a
 * row and ⌃K and ⌃P up (Cra's `CommandBarSelectionKeys`). In a text field ⌃K would delete to the end of
 * the line, so the palette takes them first. Those are macOS's text keys (Emacs's); on Windows and Linux
 * Ctrl+N and Ctrl+P are the app's own shortcuts, so only the arrows move it there. Pure, so it is tested
 * without a browser.
 */

const ARROWS = new Map([
	["ArrowDown", 1],
	["ArrowUp", -1],
])

const WITH_CONTROL = new Map([
	["j", 1],
	["n", 1],
	["k", -1],
	["p", -1],
])

export interface Modifiers {
	readonly ctrl: boolean
	readonly alt: boolean
	readonly meta: boolean
	readonly shift: boolean
}

/**
 * The rows the key moves the highlight by, or `undefined` for a key that does not move it. `mac`: whether
 * Control's letters move it too.
 */
export const selectionStep = (key: string, modifiers: Modifiers, mac: boolean): number | undefined => {
	if (modifiers.alt || modifiers.meta || modifiers.shift) return undefined
	if (!modifiers.ctrl) return ARROWS.get(key)
	return mac ? WITH_CONTROL.get(key.toLowerCase()) : undefined
}
