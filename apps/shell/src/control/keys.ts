/**
 * Turns a key or chord an agent asks for (`Enter`, `Shift+Tab`, `Meta+a`) into the DevTools protocol's
 * `Input.dispatchKeyEvent` parameters.
 */
import { Result } from "effect"

/** `Input.dispatchKeyEvent`'s modifier bits. */
const MODIFIERS = { Alt: 1, Control: 2, Meta: 4, Shift: 8 } as const
type Modifier = keyof typeof MODIFIERS

const MODIFIER_NAMES = new Map<string, Modifier>([
	["alt", "Alt"],
	["option", "Alt"],
	["ctrl", "Control"],
	["control", "Control"],
	["meta", "Meta"],
	["cmd", "Meta"],
	["command", "Meta"],
	["shift", "Shift"],
])

interface NamedKey {
	readonly key: string
	readonly code: string
	readonly keyCode: number
	readonly text?: string
}

const NAMED: ReadonlyArray<NamedKey> = [
	{ key: "Enter", code: "Enter", keyCode: 13, text: "\r" },
	{ key: "Tab", code: "Tab", keyCode: 9 },
	{ key: "Escape", code: "Escape", keyCode: 27 },
	{ key: "Backspace", code: "Backspace", keyCode: 8 },
	{ key: "Delete", code: "Delete", keyCode: 46 },
	{ key: " ", code: "Space", keyCode: 32, text: " " },
	{ key: "ArrowUp", code: "ArrowUp", keyCode: 38 },
	{ key: "ArrowDown", code: "ArrowDown", keyCode: 40 },
	{ key: "ArrowLeft", code: "ArrowLeft", keyCode: 37 },
	{ key: "ArrowRight", code: "ArrowRight", keyCode: 39 },
	{ key: "Home", code: "Home", keyCode: 36 },
	{ key: "End", code: "End", keyCode: 35 },
	{ key: "PageUp", code: "PageUp", keyCode: 33 },
	{ key: "PageDown", code: "PageDown", keyCode: 34 },
	...Array.from({ length: 12 }, (_, index) => ({
		key: `F${index + 1}`,
		code: `F${index + 1}`,
		keyCode: 112 + index,
	})),
]

const ALIASES = new Map<string, string>([
	["return", "Enter"],
	["esc", "Escape"],
	["space", " "],
	["up", "ArrowUp"],
	["down", "ArrowDown"],
	["left", "ArrowLeft"],
	["right", "ArrowRight"],
	["del", "Delete"],
])

/**
 * The editing commands macOS gives Meta chords. Chromium does not run them for synthetic key events, so
 * they are passed along as `commands`, as Playwright does.
 */
const MAC_COMMANDS = new Map<string, string>([
	["Meta+a", "selectAll"],
	["Meta+c", "copy"],
	["Meta+x", "cut"],
	["Meta+v", "paste"],
	["Meta+z", "undo"],
	["Meta+Shift+z", "redo"],
])

export interface KeyPress {
	readonly key: string
	readonly code: string
	readonly windowsVirtualKeyCode: number
	readonly modifiers: number
	readonly text: string | undefined
	readonly commands: ReadonlyArray<string>
}

/** The key named, or `undefined` for a name that is no key. */
const keyOf = (name: string, shifted: boolean): NamedKey | undefined => {
	const named = NAMED.find(
		(each) => each.key.toLowerCase() === (ALIASES.get(name.toLowerCase()) ?? name).toLowerCase(),
	)
	if (named !== undefined) return named
	if ([...name].length !== 1) return undefined
	const upper = name.toUpperCase()
	if (/[a-z]/i.test(name))
		return {
			key: shifted ? upper : name.toLowerCase(),
			code: `Key${upper}`,
			keyCode: upper.charCodeAt(0),
			text: shifted ? upper : name.toLowerCase(),
		}
	if (/[0-9]/.test(name))
		return { key: name, code: `Digit${name}`, keyCode: name.charCodeAt(0), text: name }
	return { key: name, code: "", keyCode: 0, text: name }
}

/**
 * Parses `Meta+Shift+z`; the key is the last part, so `+` alone or `Shift++` is the plus key. Fails with
 * what is wrong for a modifier or key it does not know.
 */
export const parseChord = (
	chord: string,
	platform: NodeJS.Platform = process.platform,
): Result.Result<KeyPress, string> => {
	const parts =
		chord === "+"
			? ["+"]
			: chord.endsWith("++")
				? [...chord.slice(0, -2).split("+"), "+"]
				: chord.split("+")
	const keyName = parts.at(-1) ?? ""
	const modifiers: Array<Modifier> = []
	for (const part of parts.slice(0, -1)) {
		const modifier = MODIFIER_NAMES.get(part.toLowerCase())
		if (modifier === undefined) return Result.fail(`Unknown modifier: ${part}`)
		modifiers.push(modifier)
	}
	const bits = modifiers.reduce((sum, modifier) => sum | MODIFIERS[modifier], 0)
	const key = keyOf(keyName, modifiers.includes("Shift"))
	if (key === undefined) return Result.fail(`Unknown key: ${keyName}`)
	// A chord with Control, Alt or Meta is a command, not text.
	const typesText = modifiers.every((modifier) => modifier === "Shift")
	const normalized = [
		...modifiers.toSorted((a, b) => (a === "Meta" ? -1 : b === "Meta" ? 1 : 0)),
		key.key.length === 1 ? key.key.toLowerCase() : key.key,
	].join("+")
	const command = platform === "darwin" ? MAC_COMMANDS.get(normalized) : undefined
	return Result.succeed({
		key: key.key,
		code: key.code,
		windowsVirtualKeyCode: key.keyCode,
		modifiers: bits,
		text: typesText ? key.text : undefined,
		commands: command === undefined ? [] : [command],
	})
}
