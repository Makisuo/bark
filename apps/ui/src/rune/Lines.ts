/**
 * What the native process says to the shell on stdout beside the page engine's events: one line each,
 * a word and what follows it (`Window.swift`, `Surface.swift`, `Reader.swift`). A line is split into its
 * fields here and decoded with Schema; a line no word here starts is the page engine's, and one that
 * starts with a word here but does not decode is reported, not taken for something else.
 */
import { Option, Schema } from "effect"
import { ActionId } from "@bark/protocol"
import { Input } from "./Host.ts"

const Count = Schema.FiniteFromString
export const RuneLine = Schema.TaggedUnion({
	/** The native side could not read a patch of the shell's tree. */
	PatchLost: {},
	/** It could not read a patch of a document's (`surface`). */
	SurfaceLost: { id: Count },
	/** A document's intro cover is on screen. */
	CoverDrawn: { id: Count },
	/** The overlay's window lost the keyboard. */
	OverlayBlur: {},
	/** A frame of the sidebar's slide, `time` along it, for the slide numbered `generation`. */
	SidebarFrame: { generation: Count, time: Count },
	/** ⌘ and a number: the profile or the tab at `index`. */
	SelectAt: { target: Schema.Literals(["profile", "tab"]), index: Count },
	MenuAction: { id: ActionId },
	/** An extension chosen in the menu bar's Extensions menu, which clicks its toolbar button. */
	ExtensionButton: { id: Schema.NonEmptyString },
	/**
	 * A link chosen in a page's menu for a split or a Little Arc, or the page itself for its source
	 * (`LinkMenu` in `PageEngine.swift`, `PageMenus` in `bark-chromium`'s `macos.rs`).
	 */
	Link: { place: Schema.Literals(["split", "little", "source"]), page: Count, address: Schema.String },
	/** Whether the system asks for less motion. */
	Motion: { reduce: Schema.Boolean },
	/** What the toast is doing, for the smoke run. */
	Toast: { said: Schema.String },
	/** Whether Rune's view heard the smoke run's pointer move, `heard` or `missed` (`Window.swift`). */
	Hovered: { said: Schema.String },
	/** What a reader met of a window, answering the smoke run's request `serial` (`Reader.swift`). */
	Ax: { serial: Count, answer: Schema.String },
	/** The system's appearance, as the window attaches and at each change. */
	Appearance: { scheme: Schema.Literals(["Light", "Dark"]) },
	/** ⌘Q or the menu's Quit, which the browser may ask about (`Leaving` in `AppHost.swift`). */
	QuitAsked: {},
	/** Every other quit: the Dock's, the system's. */
	Quit: {},
	/** Input to the shell's tree or a document's. */
	Event: { input: Schema.fromJsonString(Input) },
})
export type RuneLine = typeof RuneLine.Type

const decodeLine = Schema.decodeUnknownExit(RuneLine)

/** Splits `rest` at its first `count - 1` spaces: the last field keeps its own. */
const fields = (rest: string, count: number) => {
	const parts = rest.split(" ")
	return [...parts.slice(0, count - 1), parts.slice(count - 1).join(" ")]
}

/** The fields of a line by its first word, before they are decoded. */
const WORDS = {
	"patch-lost": () => ({ _tag: "PatchLost" }),
	"surface-lost": (id) => ({ _tag: "SurfaceLost", id }),
	"cover-drawn": (id) => ({ _tag: "CoverDrawn", id }),
	"overlay-blur": () => ({ _tag: "OverlayBlur" }),
	"sidebar-frame": (rest) => {
		const [generation, time] = fields(rest, 2)
		return { _tag: "SidebarFrame", generation, time }
	},
	"select-at": (rest) => {
		const [target, index] = fields(rest, 2)
		return { _tag: "SelectAt", target, index }
	},
	"app-action": (id) => ({ _tag: "MenuAction", id }),
	"extension-button": (id) => ({ _tag: "ExtensionButton", id }),
	link: (rest) => {
		const [place, page, address] = fields(rest, 3)
		return { _tag: "Link", place, page, address }
	},
	motion: (rest) => ({ _tag: "Motion", reduce: rest === "reduce" }),
	toast: (said) => ({ _tag: "Toast", said }),
	hovered: (said) => ({ _tag: "Hovered", said }),
	ax: (rest) => {
		const [serial, answer] = fields(rest, 2)
		return { _tag: "Ax", serial, answer }
	},
	appearance: (scheme) => ({ _tag: "Appearance", scheme }),
	quit: (rest) => ({ _tag: rest === "asked" ? "QuitAsked" : "Quit" }),
	event: (input) => ({ _tag: "Event", input }),
} satisfies Readonly<Record<string, (rest: string) => Readonly<Record<string, unknown>>>>

const isWord = (word: string): word is keyof typeof WORDS => Object.hasOwn(WORDS, word)

/**
 * A line of the native process's that is the shell's: `Some` of what it says, decoded, or of the reason
 * it could not be; `None` for a line that is not the shell's (the page engine's events).
 */
export const parseLine = (line: string) => {
	const space = line.indexOf(" ")
	const word = space < 0 ? line : line.slice(0, space)
	if (!isWord(word)) return Option.none()
	return Option.some(decodeLine(WORDS[word](space < 0 ? "" : line.slice(space + 1))))
}
