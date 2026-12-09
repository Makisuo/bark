/**
 * Quitting: ⌘Q asks first unless Settings says not to, and any quit that would cancel downloads still
 * arriving asks about them, however it came.
 */
import { Effect } from "effect"
import { Desktop } from "./engine/Desktop.ts"
import type { HostWindow } from "./engine/Engine.ts"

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
}

export const makeQuit = Effect.fnUntraced(function* ({
	window,
	arriving,
	tearingDown,
	confirmQuit,
	stopConfirmingQuit,
	hasPrivateProfile,
}: QuitOptions) {
	const desktop = yield* Desktop
	const runFork = Effect.runForkWith(yield* Effect.context<never>())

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
		if (button !== 0) return false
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

	/**
	 * ⌘Q: as in Arc and Dia, asks first unless told not to, so a slip of the finger beside ⌘W does not
	 * close every window. Quitting from the Dock, on logout or for an update does not ask, unless downloads
	 * are in progress (`guardDownloads`), which ⌘Q asks about instead.
	 */
	const requestQuit = Effect.gen(function* () {
		if (!confirmQuit() || tearingDown() || arriving() > 0) return desktop.quit()
		if (askingToQuit) return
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

	return { afterAskingAboutDownloads, guardDownloads, requestQuit }
})
