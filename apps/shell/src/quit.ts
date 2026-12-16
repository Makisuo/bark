/**
 * Quitting: ⌘Q asks first unless Settings says not to, and any quit that would cancel downloads still
 * arriving asks about them, however it came. Then each page runs its `beforeunload` and `unload`, as in
 * Chrome, and one that asks to stay ("Leave site?") can call the quit off.
 */
import { Effect } from "effect"
import { Desktop } from "@bark/engine/desktop"
import type { HostWindow } from "@bark/engine"

export interface QuitOptions {
	/** The window the questions are asked over. */
	readonly window: HostWindow
	/** How many downloads are still arriving. */
	readonly arriving: () => number
	/** Whether the window is closing or gone, when there is nothing left to ask over. */
	readonly tearingDown: () => boolean
	/** Whether ⌘Q asks before quitting (Settings ▸ General). */
	readonly confirmQuit: () => boolean
	/** The user ticked Don't ask again. */
	readonly stopConfirmingQuit: () => void
	/** Whether the Private profile is open, whose tabs close for good. */
	readonly hasPrivateProfile: () => boolean
	/**
	 * Lets each live page run its `beforeunload` and `unload`, asking where one asks to stay: `true` once
	 * every page went, `false` when the person chose to stay on one.
	 */
	readonly letPagesGo: Effect.Effect<boolean>
	/** Whether any page is live, with a `beforeunload` and `unload` to run (`letPagesGo`). */
	readonly hasLivePages: () => boolean
	/** Whether a page's "Leave this site?" is showing, which may take longer than a held quit waits. */
	readonly askingToLeave: () => boolean
}

export const makeQuit = Effect.fnUntraced(function* ({
	window,
	arriving,
	tearingDown,
	confirmQuit,
	stopConfirmingQuit,
	hasPrivateProfile,
	letPagesGo,
	hasLivePages,
	askingToLeave,
}: QuitOptions) {
	const desktop = yield* Desktop
	const runFork = Effect.runForkWith(yield* Effect.context<never>())

	/** Whether every page went (`letPagesGo`), so the quit goes on without letting them go again. */
	let pagesWent = false

	/** Whether a quit question is showing, so a second ⌘Q does not ask again over it. */
	let askingToQuit = false
	/** Whether the user said to quit with downloads still arriving, so the quit goes on without asking. */
	let quitWithDownloads = false
	/**
	 * Whether to quit with downloads still arriving, which quitting cancels, as Chrome asks however the
	 * quit came (⌘Q, the Dock, closing the window, logging out, Restart to Update), and even when
	 * Settings says not to ask: `true` to go on.
	 */
	const askAboutDownloads = Effect.gen(function* () {
		const count = arriving()
		if (count === 0 || quitWithDownloads || tearingDown()) return true
		if (askingToQuit) return false
		askingToQuit = true
		window.show()
		const button = yield* desktop
			.ask(window, {
				kind: "Warning",
				message:
					count === 1
						? "1 download is in progress. Quit anyway?"
						: `${count} downloads are in progress. Quit anyway?`,
				detail:
					count === 1
						? "Quitting cancels it. You can retry it from Downloads."
						: "Quitting cancels them. You can retry them from Downloads.",
				buttons: ["Quit", "Cancel"],
				defaultButton: 1,
				cancelButton: 1,
			})
			.pipe(Effect.ensuring(Effect.sync(() => (askingToQuit = false))))
		if (button !== 0) {
			// The quit is off: the pages, which may have woken since, are let go again by the next one.
			pagesWent = false
			return false
		}
		quitWithDownloads = true
		return true
	}).pipe(Effect.withSpan("Browser.askAboutDownloads"))

	/** Does `then` once the user says to quit with downloads arriving, or at once with none. */
	const afterAskingAboutDownloads = (then: () => void) =>
		void runFork(Effect.map(askAboutDownloads, (go) => (go ? then() : undefined)))

	/**
	 * A quit, or the window closing, that would cancel downloads stops to ask first (`askAboutDownloads`),
	 * then quits again.
	 */
	const guardDownloads = () => {
		if (quitWithDownloads || tearingDown() || arriving() === 0) return true
		afterAskingAboutDownloads(desktop.quit)
		return false
	}

	/** Whether the pages are being let go, so another quit meanwhile waits for that. */
	let lettingPagesGo = false

	/**
	 * A quit, or the window closing, first lets each page run its `beforeunload` and `unload` (`letPagesGo`),
	 * then quits again. Meanwhile the quit is held (`"Later"`), not refused: a logout or restart waits for
	 * pages that go without asking, within the host's five seconds. A page that asks "Leave site?" lets the
	 * host's quit go first (`releaseQuit`), so the person has all the time they need. Stay calls the quit off:
	 * Bark stays as it was, and a later quit asks about downloads and pages again.
	 */
	const guardPages = (): boolean | "Later" => {
		if (pagesWent || tearingDown() || !hasLivePages()) return true
		// Another quit while the pages go waits for them, but not under a question: the host is told no now,
		// as it was for the first, and the pages, once gone, quit Bark.
		if (lettingPagesGo) return askingToLeave() ? false : "Later"
		lettingPagesGo = true
		// Pages that all went at once (none had anything to run) let this quit go on: a quit from within the
		// guard would be a second one inside the first.
		let within = true
		let wentNow = false
		void runFork(
			letPagesGo.pipe(
				Effect.map((went) => {
					if (!went) {
						// Stay: the quit is off, and a host that still held it is told so.
						quitWithDownloads = false
						desktop.releaseQuit()
						return
					}
					pagesWent = true
					if (within) wentNow = true
					else desktop.quit()
				}),
				Effect.ensuring(Effect.sync(() => (lettingPagesGo = false))),
				Effect.withSpan("Browser.guardPages"),
			),
		)
		within = false
		return wentNow || "Later"
	}

	/**
	 * ⌘Q: as in Arc and Dia, asks first unless told not to, so a slip of the finger beside ⌘W does not
	 * close every window. Quitting from the Dock, on logout or for an update does not ask, unless downloads
	 * are in progress (`guardDownloads`), which ⌘Q asks about instead.
	 */
	const requestQuit = Effect.gen(function* () {
		if (!confirmQuit() || tearingDown() || arriving() > 0) return desktop.quit()
		// A quit already letting the pages go is under way: it is not asked about again.
		if (askingToQuit || lettingPagesGo) return
		askingToQuit = true
		window.show()
		const { button, checked } = yield* desktop
			.askWithCheckbox(
				window,
				{
					kind: "Question",
					message: "Quit Bark?",
					// The Private profile's are not.
					detail: hasPrivateProfile()
						? "Your tabs will be here when you open it again, but for the Private profile's, which close for good."
						: "Your tabs will be here when you open it again.",
					buttons: ["Quit", "Cancel"],
					defaultButton: 0,
					cancelButton: 1,
				},
				"Don't ask again",
			)
			.pipe(Effect.ensuring(Effect.sync(() => (askingToQuit = false))))
		if (button !== 0) return
		if (checked) stopConfirmingQuit()
		desktop.quit()
	}).pipe(Effect.withSpan("Browser.requestQuit"))

	return { afterAskingAboutDownloads, guardDownloads, guardPages, requestQuit }
})
