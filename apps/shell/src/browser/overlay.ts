/**
 * The overlay: what the UI draws over the window in the overlay's view (the palette, Settings, a menu, the
 * find bar, a prompt…), and the view itself while it animates one away or is fitted around the toast or the
 * link preview. Its state is in cells, so opening, closing and fitting it sends the UI the state; what an
 * overlay ends as another takes its place (the find bar's search, Peek, the switcher…) the browser says.
 */
import { Overlay } from "@bark/protocol"
import { Effect, Match } from "effect"
import { constVoid } from "effect/Function"
import type { Timer } from "../timers.ts"
import type { Cell } from "./cell.ts"

/**
 * Whether the overlay's view covers the window, or only the find bar at the tab's top right (`findBounds`),
 * the toast, or the link preview, so the page keeps the pointer.
 */
export type OverlayFits = "Window" | "FindBar" | "Toast" | "LinkPreview"

/**
 * How long a closed overlay's view may stay over the page waiting for the UI to say its exit is over
 * (`FinishedOverlayExit`, some 150ms in). Past it the view goes anyway, so a UI that never answers
 * cannot keep the page from being clicked.
 */
const OVERLAY_EXIT_DEADLINE_MS = 500
/**
 * The intro's opening is longer than the other overlays' exits (`INTRO_BEATS` in the UI's
 * `introBeats.ts`), so its view may stay that much longer before it goes unasked.
 */
const INTRO_EXIT_DEADLINE_MS = 1500

/** The prompts never take the keyboard: one must not take it mid-typing. */
export const takesNoKeyboard = Overlay.isAnyOf(["PermissionPrompt", "EnginePrompt"])

/** What an extension's keys close to click its button. */
const givesWayToExtension = Overlay.isAnyOf([
	"Palette",
	"SiteControls",
	"NewMenu",
	"Menu",
	"Downloads",
	"FolderPreview",
	"Archive",
	"History",
	"Shortcuts",
	"TabSwitcher",
	"Find",
])

/**
 * What an extension's keys do over an overlay: close it and click the button, click with it left open (a
 * prompt, while the person types in the page beside it), or nothing, where it holds something of the person's
 * (the first launch's steps, an import's choices, words typed, a page in Peek).
 */
export const extensionKeysOver = (shown: Overlay | null): "Close" | "Leave" | "Nothing" => {
	if (shown === null || takesNoKeyboard(shown)) return "Leave"
	return givesWayToExtension(shown) ? "Close" : "Nothing"
}

/** What an overlay ends as it goes, or as another takes its place. */
export interface OverlayEnds {
	readonly find: () => void
	readonly peek: () => void
	readonly suggestions: () => void
	readonly switcher: () => void
	/** Settings ▸ Shortcuts listening for keys. */
	readonly recording: () => void
	/** The open menu; says whether it had taken the keyboard. */
	readonly menu: () => boolean
	/** The toast, whose view the overlay takes. */
	readonly toast: () => void
}

export interface OverlayOptions {
	readonly cell: <A>(initial: A) => Cell<A>
	/** Takes a closed overlay's view off the page when the UI has not said its exit is over in time. */
	readonly deadline: Timer
	readonly initial: Overlay | null
	readonly ends: OverlayEnds
	/** Gives the overlay's view the keyboard. */
	readonly focus: () => void
	/** Gives the keyboard to the page on screen. */
	readonly focusPage: () => void
	/** The keyboard goes back to where an overlay that did not take it left it: Peek's page, or the tab. */
	readonly giveBackKeyboard: () => void
	/** What the view is fitted around while no overlay is open: the toast, the link preview, or neither. */
	readonly idleFits: () => OverlayFits
	/** Whether the toast is animating away in the view, which stays fitted around it until it has gone. */
	readonly toastExiting: () => boolean
	/** An overlay's exit is over: what waited for it (an import's sheet) is forgotten. */
	readonly exited: () => void
	/** Brings back a prompt the overlay was opened over. */
	readonly syncPrompt: () => void
	readonly layout: () => void
	/** Sends the UI the state when what changed is not in a cell (the link preview's words). */
	readonly publish: () => void
	readonly tearingDown: () => boolean
}

export const makeOverlay = ({
	cell,
	deadline,
	initial,
	ends,
	focus,
	focusPage,
	giveBackKeyboard,
	idleFits,
	toastExiting,
	exited,
	syncPrompt,
	layout,
	publish,
	tearingDown,
}: OverlayOptions) => {
	const overlay = cell<Overlay | null>(initial)
	/** Set from an overlay's close until its view is off the page: the UI is animating it away. */
	const exiting = cell(false)
	/** It stays fitted to the find bar while the bar animates away, and covers the window again once over. */
	const fits = cell<OverlayFits>("Window")
	/** Whether the overlay's view took the keyboard as it opened: a peek, or the prompt, leaves it. */
	const keyboard = cell(false)

	/**
	 * Lays the overlay's view over the window and gives it the keyboard, unless it is only peeking (the
	 * downloads on hover), when the page keeps it.
	 */
	const open = (next: Overlay, takeKeyboard = true) => {
		// Opened while the last one animates away: the view stays, and the UI turns the exit around.
		deadline.cancel()
		exiting.set(false)
		// Another overlay in the find bar's place ends its search.
		const find = Overlay.guards.Find(next)
		if (!find && Overlay.guards.Find(overlay.get())) ends.find()
		if (!Overlay.guards.Peek(next)) ends.peek()
		if (!Overlay.guards.Palette(next)) ends.suggestions()
		if (!Overlay.guards.TabSwitcher(next)) ends.switcher()
		// Settings opened at another section (Clear Browsing Data…) leaves Shortcuts, and its listening, too.
		if (!Overlay.guards.Settings(next) || (next.section !== null && next.section !== "Shortcuts"))
			ends.recording()
		// Another overlay takes the menu's place, or the place of the popover it was opened from; one that
		// leaves the keyboard where it is leaves it where it was before the menu.
		if (!Overlay.guards.Menu(next) && ends.menu() && !takeKeyboard) giveBackKeyboard()
		overlay.set(next)
		keyboard.set(takeKeyboard)
		fits.set(find ? "FindBar" : "Window")
		// A toast showing gives the view up to the overlay, and goes.
		ends.toast()

		layout()
		if (takeKeyboard) focus()
	}

	/**
	 * Fits the overlay's view around the toast while there is one and nothing else is over the page, and
	 * lowers it again once there is not. An overlay that opens takes the view, and with it the toast. On a
	 * host that draws neither itself, the link preview has the view while there is no toast.
	 */
	const fitIdle = () => {
		if (tearingDown() || overlay.get() !== null || exiting.get() || toastExiting()) return
		const next = idleFits()
		// The preview's view follows its words from one link to the next.
		if (next === fits.get() && next !== "LinkPreview") return publish()
		fits.set(next)

		layout()
		publish()
	}

	/** Lowers the overlay's view under the UI's once its exit is over; the page gets the pointer back. */
	const finishExit = () => {
		if (overlay.get() !== null || !exiting.get() || tearingDown()) return
		deadline.cancel()
		exiting.set(false)
		exited()
		// Lowered under the UI's view, it covers the window again, ready for the next overlay.
		if (fits.get() === "FindBar") fits.set("Window")
		layout()
		// A toast, or the link preview, that waited for the overlay shows now.
		fitIdle()
	}

	/**
	 * Closes the overlay. The page has the keyboard at once, and the overlay's view stays over it until the
	 * UI has animated the overlay away and says so, or the deadline passes.
	 */
	const close = () => {
		const shown = overlay.get()
		if (shown === null) return
		// Settings ▸ Shortcuts stops listening for keys as it goes.
		if (Overlay.guards.Settings(shown)) ends.recording()
		// A menu opened from the popover goes with it, and gives back the keyboard if it took it.
		const menuTook = ends.menu()
		const wait = Overlay.guards.Intro(shown) ? INTRO_EXIT_DEADLINE_MS : OVERLAY_EXIT_DEADLINE_MS
		// Peek's page goes at once, while its frame fades in the overlay's view.
		Overlay.matchOrElse(
			shown,
			{ Find: ends.find, Peek: ends.peek, Palette: ends.suggestions, TabSwitcher: ends.switcher },
			constVoid,
		)
		// The prompts never had the keyboard, so they leave it wherever it is (the page, or the sidebar), as
		// does a folder preview that never took it.
		const hadKeyboard =
			menuTook || (Overlay.guards.FolderPreview(shown) ? keyboard.get() : !takesNoKeyboard(shown))
		overlay.set(null)
		exiting.set(true)
		deadline.restart(wait, Effect.sync(finishExit))
		if (hadKeyboard) focusPage()
		// The palette or a popover opened over a prompt; closed, it gives the prompt back.
		syncPrompt()
	}

	return {
		current: overlay.get,
		exiting: exiting.get,
		fits: fits.get,
		/** Whether the overlay's view took the keyboard. */
		keyboard: keyboard.get,
		open,
		close,
		/** Closes `next`'s kind of overlay when it shows, and opens `next` otherwise. */
		toggle: (next: Overlay) =>
			Match.value(overlay.get()).pipe(
				Match.tag(next._tag, close),
				Match.orElse(() => open(next)),
			),
		/** Closes the overlay when it is one of these. */
		closeIfShowing: (tag: Overlay["_tag"], ...others: Overlay["_tag"][]) =>
			Match.value(overlay.get()).pipe(Match.tag(tag, ...others, close), Match.orElse(constVoid)),
		/** Puts `next` in the shown overlay's place, as it is: no exit, no keyboard. */
		replace: overlay.set,
		fitIdle,
		finishExit,
		/** The overlay takes the keyboard after all (a folder preview's card, pointed at). */
		takeKeyboard: () => {
			if (keyboard.get()) return
			keyboard.set(true)
			focus()
		},
		/** The overlay goes at once, with no exit to play (a tab drag's drop targets). */
		drop: () => {
			deadline.cancel()
			overlay.set(null)
			exiting.set(false)
			layout()
		},
		/** The window is closing: nothing waits to lower the view. */
		stop: deadline.cancel,
	}
}
