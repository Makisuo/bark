/**
 * The keyboard as the browser has it: the user's shortcuts (Settings ▸ Shortcuts), each window's keys made
 * from them, who gets a key first while a page has the keyboard (Use Both, `use-both.ts`), and listening
 * for an action's new keys. The shortcuts and the action listened for are in cells, so changing them sends
 * the UI the state.
 */
import type { HostWindow, Page, WindowOptions, WindowShortcut } from "@bark/engine"
import {
	type ActionId,
	type BrowserState,
	actionOf,
	actionOnKeys,
	actionSupported,
	boundShortcuts,
	extensionShortcuts,
	type HostFeature,
	type KeyBindings,
	MAX_SPLIT_TABS,
	NO_KEY_BINDINGS,
	resetShortcut,
	runnableExtensions,
	unbindableReason,
	withPriority,
	withShortcut,
} from "@bark/protocol"
import { Effect, type Fiber } from "effect"
import {
	NO_PRESSES,
	pageKept,
	pageLeft,
	pressedToPage,
	UNDO_HEARD_MS,
	USE_BOTH_ANSWER_MS,
} from "../use-both.ts"
import type { Cell } from "./cell.ts"
import type { CommandHandlers } from "./commands.ts"

// Menu actions may target a Little Arc even when its page keeps the corresponding keystroke.
const littleArcShortcuts: ReadonlySet<ActionId> = new Set([
	"OpenInTab",
	"OpenLittleArcIn",
	"CloseTab",
	"Reload",
	"StopLoading",
	"CopyUrl",
	"GoBack",
	"GoForward",
	"ZoomIn",
	"ZoomOut",
	"ActualSize",
])

/** What only a split can do, whose keys are the page's while none is on screen. */
const splitShortcuts: ReadonlySet<ActionId> = new Set<ActionId>([
	"CloseSplitPane",
	"FlipSplit",
	"SeparateSplit",
	"ExpandSplitPane",
])

export interface ShortcutsOptions {
	readonly cell: <A>(initial: A) => Cell<A>
	readonly initial: KeyBindings
	/** Writes the user's shortcuts, as they changed. */
	readonly save: (next: KeyBindings) => void
	/** What the window host cannot do, whose actions take no keys. */
	readonly unsupported: ReadonlyArray<HostFeature>
	readonly now: () => number
	readonly runFork: <A, E>(effect: Effect.Effect<A, E>) => Fiber.Fiber<A, E>
	/** The main window. */
	readonly window: () => HostWindow
	readonly undoTarget: () =>
		| {
				readonly page: Page
				/** A closed tab that came back a moment ago: nothing in it is the person's to undo yet. */
				readonly broughtBack: boolean
				readonly current: () => boolean
		  }
		| undefined
	/** The Little Arcs' and the mods' windows. */
	readonly littleWindows: () => Iterable<HostWindow>
	readonly modWindows: () => Iterable<HostWindow>
	/** ⌘1 to ⌘9: the tab at that place, the last for ⌘9. */
	readonly selectTabAt: (index: number) => void
	/** ⌃1 to ⌃9: the profile at that place. */
	readonly selectProfileAt: (index: number) => void
	/** ⌃⇧1 to ⌃⇧4: the split's pane at that place. */
	readonly focusPaneAt: (index: number) => void
	/** Whether a split is on screen. */
	readonly splitShown: () => boolean
	/** ⌃⌥⌘N: the page on screen in a Little Arc. */
	readonly openInLittleArc: () => void
	readonly runAction: (id: ActionId) => void
	/** Clicks the extension's button. */
	readonly openExtension: (id: string) => void
	/** Whether the tab switcher is open, which takes ⌃` while it is. */
	readonly switcherOpen: () => boolean
	/** The toast now asks for `keys` to be pressed again. */
	readonly askingAgain: (keys: string) => boolean
	readonly hideToast: () => void
	/** Offers the press again: "Press ⌘W again to Close Tab". */
	readonly offerAgain: (keys: string, title: string) => void
}

export const makeShortcuts = (options: ShortcutsOptions) => {
	/** The user's shortcuts (Settings ▸ Shortcuts): what they changed of Bark's. */
	const bindings = options.cell(options.initial)
	/** The action whose new keys Settings ▸ Shortcuts listens for (`RecordShortcut`), or `null`. */
	const recording = options.cell<ActionId | null>(null)
	// Window hosts only match keys. Bark decides what each window can do and handles the action.
	let ready = false
	/**
	 * Whether a split is on screen, so the window takes the keys that act on its panes (⌃⇧1 to ⌃⇧4, Close
	 * Split View Pane's ⌃⇧−). With none they reach the page, whose own they may be (a spreadsheet's number
	 * formats, an editor's Go Forward).
	 */
	let splitKeysBound = false
	/** The keys that click an extension's button, and whose: only one the page in front can run has any. */
	let extensionKeys: ReadonlyArray<readonly [keys: string, id: string]> = []
	/** The keys of the shortcut running now, while it runs: the tab switcher stays only while ⌃ is held. */
	let pressing: string | null = null
	/** What Use Both remembers between presses (`use-both.ts`). */
	let presses = NO_PRESSES

	// Only a native press can trigger Undo. Match reports in order per page, even
	// if a previous press has already brought a different tab to the front.
	interface PendingUndo {
		readonly page: Page["id"]
		/** Pressed before the tab had a page that hears keys, or anything of the person's to undo. */
		readonly early: boolean
		/** Whether it may still undo: the same profile, and nothing new to undo since. */
		readonly current: () => boolean
		readonly run: () => void
	}
	const pendingUndos: Array<PendingUndo> = []
	const settle = (press: PendingUndo, undo: boolean) => {
		const index = pendingUndos.indexOf(press)
		if (index < 0) return
		pendingUndos.splice(index, 1)
		if (undo) press.run()
	}
	const pageAnsweredUndo = (page: Page, kept: boolean) => {
		// A page that has just arrived may not have heard the presses made before it, so its answer is for
		// one made since, when there is one. A press that can no longer undo takes no answer from one that can.
		const all = pendingUndos.filter((each) => each.page === page.id)
		const current = all.filter((each) => each.current())
		const presses = current.length > 0 ? current : all
		const press = presses.find((each) => !each.early) ?? presses[0]
		if (press) settle(press, !kept)
	}
	const offerUndo = (run: () => void) => {
		const target = options.undoTarget()
		if (!target) return
		// Only a tab with no document of its own yet, or one brought back a moment ago, gets a fallback:
		// Chromium drops the keys a page is sent before it first draws. On any other page, loading or not,
		// silence can mean the key was kept: by a busy editor, or in a frame without Bark's script.
		const url = target.page.url()
		const early = !url || url === "about:blank" || target.broughtBack
		const press = {
			page: target.page.id,
			early,
			current: target.current,
			run: () => {
				if (target.current()) run()
			},
		}
		pendingUndos.push(press)
		// A loaded page's answer may be a while on its way: the host can hold up the key, the answer or both.
		options.runFork(
			Effect.sleep(early ? USE_BOTH_ANSWER_MS : UNDO_HEARD_MS).pipe(
				Effect.andThen(Effect.sync(() => settle(press, early))),
			),
		)
	}

	/**
	 * A Use Both press went to the page in `target`. If it has not come back by `USE_BOTH_ANSWER_MS`, the page
	 * kept it: the next press while the toast shows is Bark's ("Press ⌘W again to Close Tab").
	 */
	const pressedForPage = (target: HostWindow, keys: string) => {
		const at = options.now()
		presses = pressedToPage(presses, keys, at)
		options.runFork(
			Effect.sleep(USE_BOTH_ANSWER_MS).pipe(
				Effect.andThen(
					Effect.sync(() => {
						const answer = pageKept(presses, keys, at)
						presses = answer.presses
						const id = actionOnKeys(keys, bindings.get())
						if (!answer.kept || id === undefined || target.isDestroyed()) return
						// A press reaches the page only while it has the keyboard, so an overlay that left it there
						// (a site's prompt, Peek, the find bar after a click into the page) still has the next
						// press offered. The toast says so with nothing over the page; under an overlay, which
						// takes the toast's view, the offer stands without it. A press kept in a Little Arc stays
						// the page's.
						if (target !== options.window()) return
						options.offerAgain(keys, actionOf(id).title.replace(/…$/, ""))
					}),
				),
			),
		)
	}

	/**
	 * The window's shortcuts, by their keys: the user's (`bindings`), each with who gets it first while a
	 * page has the keyboard, and in the main window the numbered keys, which are always Bark's.
	 */
	const shortcutsFor = (role: WindowOptions["role"]) => {
		const keys = new Map<string, WindowShortcut>()
		const bind = (key: string, priority: WindowShortcut["priority"], run: () => void) =>
			keys.set(key, {
				priority,
				toPage: (target) => {
					if (key === "⌘Z" && role === "main") offerUndo(() => keys.get(key)?.run())
					if (priority === "UseBoth") pressedForPage(target, key)
				},
				run: () => {
					// A Use Both press the page handed back, or the one offered after it kept the last.
					presses = pageLeft(presses, key)
					if (!ready) return
					pressing = key
					try {
						run()
					} finally {
						pressing = null
					}
					// The press the toast asked for is done: it no longer says to press again.
					if (options.askingAgain(key)) options.hideToast()
				},
			})
		if (role === "main") {
			for (let n = 1; n <= 9; n++) {
				bind("⌘" + n, "Always", () => options.selectTabAt(n === 9 ? -1 : n - 1))
				bind("⌃" + n, "Always", () => options.selectProfileAt(n - 1))
			}
			// A split's panes, only while one is on screen: otherwise the keys are the page's.
			if (splitKeysBound)
				for (let n = 1; n <= MAX_SPLIT_TABS; n++)
					bind("⌃⇧" + n, "PreferBark", () => options.focusPaneAt(n - 1))
			bind("⌃⌥⌘N", "PreferBark", options.openInLittleArc)
		}
		for (const { id, keys: key, priority } of boundShortcuts(bindings.get())) {
			if (!actionSupported(id, { unsupported: options.unsupported })) continue
			if (role === "mod" && id !== "CloseTab") continue
			if (role === "little" && !littleArcShortcuts.has(id)) continue
			if (splitShortcuts.has(id) && !splitKeysBound) continue
			bind(key, priority, () => options.runAction(id))
		}
		// As in Chrome, an extension hears its keys before the page does.
		if (role === "main")
			for (const [key, id] of extensionKeys)
				if (!keys.has(key)) bind(key, "PreferBark", () => options.openExtension(id))
		// While the switcher is open, the key above Tab steps it back, as in macOS's ⌘⇥ switcher and Arc's.
		// Otherwise it stays the page's: ⌃` opens VS Code for the Web's terminal.
		if (role === "main" && options.switcherOpen())
			bind("⌃`", "Always", () => options.runAction("RecentTabBackward"))
		return keys
	}

	/** The main window's keys again: ⌃` is Bark's only while the switcher is open. */
	const mainKeys = () => options.window().setShortcuts(shortcutsFor("main"))

	/** Every window of Bark's takes the user's shortcuts from now on. */
	const refresh = () => {
		mainKeys()
		for (const window of options.littleWindows()) window.setShortcuts(shortcutsFor("little"))
		for (const window of options.modWindows()) window.setShortcuts(shortcutsFor("mod"))
	}

	/** Keeps and applies the user's shortcuts. */
	const change = (next: KeyBindings) => {
		pendingUndos.length = 0
		bindings.set(next)
		options.save(next)
		refresh()
	}

	const record = (id: ActionId | null) => {
		if (recording.get() === id) return
		recording.set(id)
		options.window().recordKeys(id !== null)
	}
	const stopRecording = () => record(null)

	/**
	 * Keys pressed while listening: Escape stops, Delete leaves the action without keys, and keys that can be
	 * a shortcut become the action's.
	 */
	const recorded = (keys: string) => {
		const id = recording.get()
		if (id === null) return
		if (keys === "⎋") return stopRecording()
		if (keys !== "⌫" && unbindableReason(keys, id) !== null) return
		stopRecording()
		change(withShortcut(bindings.get(), id, keys === "⌫" ? null : keys))
	}

	/** The main window takes the split's keys as a split comes on screen, and gives them back as it goes. */
	const bindSplitKeys = () => {
		const bound = options.splitShown()
		if (bound === splitKeysBound) return
		splitKeysBound = bound
		mainKeys()
	}

	/** The main window takes the keys of the extensions the state shows, and gives back those that went. */
	const bindExtensionKeys = (state: BrowserState) => {
		const next = [...extensionShortcuts(runnableExtensions(state), state.keyBindings)].map(
			([keys, { id }]) => [keys, id] as const,
		)
		if (next.join() === extensionKeys.join()) return
		extensionKeys = next
		mainKeys()
	}

	const commands: CommandHandlers<
		"SetShortcut" | "SetShortcutPriority" | "ResetShortcut" | "RecordShortcut"
	> = {
		SetShortcut: ({ id, keys }) => {
			if (keys === null || unbindableReason(keys, id) === null)
				change(withShortcut(bindings.get(), id, keys))
		},
		SetShortcutPriority: ({ id, priority }) => change(withPriority(bindings.get(), id, priority)),
		ResetShortcut: ({ id }) => {
			// Reset while listening for the keys being reset: they are Bark's again, and nothing listens.
			if (id === null || id === recording.get()) stopRecording()
			change(id === null ? NO_KEY_BINDINGS : resetShortcut(bindings.get(), id))
		},
		RecordShortcut: ({ id }) => record(id),
	}

	return {
		/** The user's shortcuts, as the state shows them. */
		current: bindings.get,
		/** Bark's page script answered the ⌘Z offered to the page in front (`offerUndo`). */
		pageAnsweredUndo,
		/** The action listened for, as the state shows it. */
		recording: recording.get,
		/** The keys of the shortcut running now. */
		pressing: () => pressing,
		/** From now on the windows' shortcuts run: the browser is ready for them. */
		ready: () => {
			ready = true
		},
		shortcutsFor,
		mainKeys,
		refresh,
		stopRecording,
		recorded,
		bindSplitKeys,
		bindExtensionKeys,
		commands,
	}
}
