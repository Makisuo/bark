/**
 * The desktop the browser runs on: its menus, dialogs, clipboard, share sheet and files, and the app's
 * own place in it (its paths, the system's appearance, being the default browser). Like `Engine`, the
 * browser reaches it only through this service.
 */
import type { Backdrop, DefaultBrowserRoute, HostFeature, Scheme, ShaderProblem } from "@bark/protocol"
import { Context, Data, type Effect, type Option, type Stream } from "effect"
import type { HostWindow } from "./Engine.ts"

export type MenuItem = Data.TaggedEnum<{
	Action: {
		readonly label: string
		readonly run: () => void
		readonly enabled?: boolean
		/** Drawn with a check mark, as a choice among several. */
		readonly checked?: boolean
		/** A PNG drawn beside the label. */
		readonly icon?: Uint8Array
	}
	/** A label that cannot be chosen, naming what follows. */
	Header: { readonly label: string }
	Submenu: {
		readonly label: string
		readonly items: ReadonlyArray<MenuItem>
		readonly enabled?: boolean
		/** A PNG drawn beside the label. */
		readonly icon?: Uint8Array
	}
	/** The system's own editing items, acting on the focused page's selection. */
	Edit: { readonly role: "Cut" | "Copy" | "Paste" }
	Separator: {}
}>
export const MenuItem = Data.taggedEnum<MenuItem>()

/** A section of a chooser: a header, then its choices, or "None Found". */
interface ChooserSection {
	readonly title: string
	readonly choices: ReadonlyArray<{ readonly id: string; readonly label: string }>
}

export interface MessageBox {
	readonly kind: "Info" | "Warning" | "Question"
	readonly message: string
	readonly detail?: string
	/** "OK" alone when none are given. */
	readonly buttons?: ReadonlyArray<string>
	readonly defaultButton?: number
	/** The button Escape presses. */
	readonly cancelButton?: number
}

interface FilePicker {
	readonly title: string
	readonly message: string
	readonly button: string
	readonly filter: { readonly name: string; readonly extensions: ReadonlyArray<string> }
}

export class DesktopFailed extends Data.TaggedError("DesktopFailed")<{ readonly cause: unknown }> {}

/** Physical RAM and the host's estimate of memory available without swapping, both in bytes. */
export interface SystemMemory {
	readonly total: number
	readonly available?: number
}

/** What the host made of a theme's backdrop (`Desktop.texture`). */
export interface TextureAnswer {
	/** Why its shader cannot be drawn, if it has one that cannot. */
	readonly problem: ShaderProblem | null
	/** A PNG of a window in it, when one was asked for and the host can draw one. */
	readonly picture: Option.Option<Uint8Array>
}

export interface DesktopDefinition {
	/** Window controls, focus reporting and file manager terminology come from the desktop. */
	readonly drawsWindowButtons: boolean
	/**
	 * Whether the system draws them over the window's top right instead, on what the UI draws there: Windows,
	 * whose host gives the main window no title bar (`Titlebar` in `native/rune/src/main.rs`).
	 */
	readonly drawsCaption: boolean
	readonly reportsAppResignation: boolean
	/**
	 * Whether the hidden sidebar can come out over the page (`floating-sidebar.ts`): the host cuts the pages
	 * where it floats and lets presses there through, as macOS's does (`FloatingCover`). Elsewhere the native
	 * pages would cover it.
	 */
	readonly floatsSidebar: boolean
	readonly revealLabel: string
	readonly platform: string
	/** A fresh sample when this host can measure memory. */
	readonly memory?: () => SystemMemory | undefined
	/** The memory each of the host's processes holds now, in bytes, by process id, when it can measure it. */
	readonly processMemory?: () => ReadonlyMap<number, number>
	/**
	 * Keeps the main window's last frame, where it is on screen and where the pointer is in it, in `dir`, for
	 * an update's restart to show until the new app has drawn (`Handoff.swift`). False where the host cannot,
	 * or there is no frame to keep (the window is hidden, or full screen).
	 */
	readonly holdFrame?: (dir: string) => Effect.Effect<boolean>
	/**
	 * Gives the focus back to `app`, the app in front as a link of its came in (`LinkInbox`), as the window
	 * the link opened is about to close; Bark's other windows stay where they are. The host does it only
	 * while Bark is the active app, `app` still runs and the person went to no other app since. Only macOS's
	 * host can.
	 */
	readonly giveFocusBack?: (app: string) => void
	/** Shows the menu at the pointer, or at `x`, `y` in `window`. */
	readonly popup: (items: ReadonlyArray<MenuItem>, window?: HostWindow, x?: number, y?: number) => void
	/**
	 * A host with no menu of the system's to pop up: the browser draws a profile's and a download's menus
	 * itself, as it does a tab's, rather than ask `popup` for one that never shows.
	 */
	readonly drawsMenus?: boolean
	/** What the UI offers of the app and its desktop that this host cannot do; the browser leaves it out. */
	readonly unsupported?: ReadonlyArray<HostFeature>
	/** Asks which one with a menu at the pointer: the chosen one's id, or none when it is dismissed. */
	readonly choose: (
		window: HostWindow,
		sections: ReadonlyArray<ChooserSection>,
	) => Effect.Effect<Option.Option<string>>
	/**
	 * Shows the message over `window` and gives the index of the button pressed; interrupted, the message
	 * goes, and a message that fails gives the cancel button.
	 */
	readonly ask: (window: HostWindow, box: MessageBox) => Effect.Effect<number>
	/**
	 * `ask`, with a check box under the message labelled `checkbox`: the button pressed, and whether the box
	 * was ticked.
	 */
	readonly askWithCheckbox: (
		window: HostWindow,
		box: MessageBox,
		checkbox: string,
	) => Effect.Effect<{ readonly button: number; readonly checked: boolean }>
	/** `ask`, blocking until it is answered, for an engine that needs the answer at once. */
	readonly askNow: (window: HostWindow, box: MessageBox) => number
	/** The file the person picks, or none when they cancel. */
	readonly pickFile: (window: HostWindow, picker: FilePicker) => Effect.Effect<Option.Option<string>>
	readonly share: (window: HostWindow, url: string, x: number, y: number) => void

	readonly writeText: (text: string) => void
	/** The clipboard's text, or none when it holds none or the host cannot read it (Paste and Go, ⌥⌘V). */
	readonly readText: Effect.Effect<Option.Option<string>>
	readonly writePng: (png: Uint8Array) => Effect.Effect<void, DesktopFailed>

	readonly openPath: (path: string) => void
	/** Shows the file in the Finder. */
	readonly reveal: (path: string) => void
	readonly trash: (path: string) => Effect.Effect<void, DesktopFailed>
	/** Bounces the Downloads stack in the Dock, as it does for Safari's. */
	readonly downloadFinished: (path: string) => void
	/**
	 * Shows the PNG at `path` as the app's icon in the Dock until Bark quits or another replaces it. Whether
	 * it did: not off macOS, nor when the file is missing or not a picture.
	 */
	readonly setDockIcon: (path: string) => boolean
	/** A PNG of the file, `size` wide: its Quick Look thumbnail, or its icon when it has none. */
	readonly thumbnail: (path: string, size: number) => Effect.Effect<Option.Option<Uint8Array>>
	/**
	 * The image (PNG, JPEG, whatever the system decodes) as `size` by `size` BGRA pixels, or none when the
	 * system cannot decode it.
	 */
	readonly pixels: (image: Uint8Array, size: number) => Effect.Effect<Option.Option<Uint8Array>>
	/**
	 * Checks the backdrop's shader, if it has one, and with `picture` draws a window in it: the sidebar and
	 * a page, away from any window on screen.
	 */
	readonly texture: (backdrop: Backdrop, picture: boolean) => Effect.Effect<TextureAnswer, DesktopFailed>

	/** The app's directories. */
	readonly path: (name: "userData" | "appData" | "downloads") => string
	/** Whether this is the installed app rather than a run from the workspace. */
	readonly isPackaged: boolean
	/** The app's version, from its `package.json`. */
	readonly version: string
	/** Where the installed app keeps its resources (the `bark` it links). */
	readonly resourcesPath: string
	/** The host paints toast state above the page and lets pointer events pass through. */
	readonly nativeToasts?: boolean
	/**
	 * Drive the sidebar and page together on the display's clock, or a timer where the host has none. The
	 * callback returns the page's left edge in points; the result cancels the slide.
	 */
	readonly animateSidebar: (durationMs: number, move: (progress: number) => number) => () => void
	/**
	 * Drive the floating sidebar (`floating-sidebar.ts`) on the same clock. The callback returns its left
	 * edge in points.
	 */
	readonly animateFloatingSidebar?: (durationMs: number, move: (progress: number) => number) => () => void
	readonly appearance: () => Scheme
	readonly appearanceChanges: Stream.Stream<void>
	/**
	 * Done once `appearance` is what the system says rather than a guess (the window's first report), so
	 * the browser can wait for it before it loads the tabs it restores: a site drawn dark in Dark
	 * appearance would otherwise start light.
	 */
	readonly appearanceKnown: Effect.Effect<void>
	/** Whether the system asks for less motion (Reduce Motion in macOS's Accessibility settings). */
	readonly prefersReducedMotion: () => boolean
	/** The app stopped being the active one (another app, or hidden). */
	readonly resigned: Stream.Stream<void>
	/**
	 * Asked first as the app starts to quit, however it was asked to (⌘Q, the Dock, logging out): `false`
	 * stops the quit before anything else hears of it. `"Later"` holds it, as the host holds a logout's
	 * (for five seconds at most), while the guard finishes on its own: it quits again (`quit`), or lets the
	 * host's quit go (`releaseQuit`) once it needs longer or the quit is off. A quit on a signal does not ask.
	 */
	readonly guardQuit: (guard: () => boolean | "Later") => void
	/**
	 * Tells a host holding the quit a guard answered `"Later"` no, now: before a question the person may take
	 * longer over than the host waits (a logout is called off, as any question about quitting calls it off),
	 * or because the quit is off. A guard that goes on quits again itself (`quit`). With no quit held, it does
	 * nothing.
	 */
	readonly releaseQuit: () => void
	/**
	 * Called as the app is about to ask the person something (`ask`, `askNow`, `askWithCheckbox`), before
	 * the question shows: what covers the window then goes, so it is seen.
	 */
	readonly asking: (listener: () => void) => void
	/** Whether a question (`ask`, `askWithCheckbox`) is showing now. */
	readonly isAsking: () => boolean
	/** Called as the app starts to quit, before its windows close. */
	readonly beforeQuit: (listener: () => void) => void
	/** Called once the app's windows are closed and it is about to quit. */
	readonly willQuit: (listener: () => void) => void
	/**
	 * Holds the quit, once its windows are closed, until `work` is done or a couple of seconds have passed:
	 * for what has to be sent before the app goes.
	 */
	readonly holdQuit: (work: Effect.Effect<void>) => void
	readonly quit: () => void
	/**
	 * Done once a quit has gone ahead: what it was held for is done (`holdQuit`), or the couple of seconds
	 * passed. What ends the app after a quit waits for it, so nothing held for is cut off.
	 */
	readonly quitGone: Effect.Effect<void>
	/** Whether the system opens http and https links in this app; Windows and Linux are asked by a command. */
	readonly isDefaultBrowser: Effect.Effect<boolean>
	/**
	 * Asks the system to open http and https links in this app. macOS asks the person to confirm, Linux
	 * switches, and Windows, which lets no app switch itself, has Bark registered as a browser and opens
	 * Settings ▸ Default apps at its page, where the person picks it.
	 */
	readonly makeDefaultBrowser: Effect.Effect<void>
	/** How `makeDefaultBrowser` goes here, which the UI says before it is pressed. */
	readonly defaultBrowserRoute: DefaultBrowserRoute
}

export class Desktop extends Context.Service<Desktop, DesktopDefinition>()("bark/Desktop") {}
