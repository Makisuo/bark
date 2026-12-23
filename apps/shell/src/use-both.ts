/**
 * Use Both's memory between presses (Arc's `promptAfterConsumedByWebView`): the first press of a Use Both
 * shortcut goes to the page. If the page leaves it, the key comes back and Bark runs the shortcut. If the page
 * keeps it (nothing came back `USE_BOTH_ANSWER_MS` after the press), a toast says "Press ⌘W again to Close
 * Tab", and the next press while it shows is Bark's, taken before the page sees it.
 *
 * Neither engine says when a page used a key: one it did not use comes back right after the page answers, so a
 * press that has not come back by then counts as kept. A second press before then goes to the page as well:
 * only once the toast shows is the next one Bark's. Pure, with the time handed in.
 */

/** How long a page has to hand a press back before it counts as the page's: Chromium's and WebKit's take far less. */
export const USE_BOTH_ANSWER_MS = 500

/**
 * How long a page has to answer a ⌘Z, from when it hears the key (`link-page.ts`), when the site stopped the press
 * on its way: the answer then waits for a timer, which an engine may run only once a second in a hidden page. Any
 * other press is answered as it ends.
 */
export const UNDO_ANSWER_MS = 2_000

/**
 * How long the shell waits to hear that answer. The key and the answer both pass through the host, whose main
 * thread can stop for a second at a time on a busy machine: answers have taken over four seconds to arrive.
 */
export const UNDO_HEARD_MS = 6_000

interface Press {
	readonly keys: string
	readonly at: number
}

export interface UseBothPresses {
	/** The press the page has and has not handed back yet. */
	readonly waiting: Press | null
}

export const NO_PRESSES: UseBothPresses = { waiting: null }

/** A press of a Use Both shortcut went to the page at `now`. */
export const pressedToPage = (_presses: UseBothPresses, keys: string, now: number): UseBothPresses => ({
	waiting: { keys, at: now },
})

/** The page left the press of `keys` alone, and Bark runs its shortcut: there is nothing to offer. */
export const pageLeft = (presses: UseBothPresses, keys: string): UseBothPresses =>
	presses.waiting?.keys === keys ? NO_PRESSES : presses

/**
 * `USE_BOTH_ANSWER_MS` after the press of `keys` at `pressedAt`: whether the page kept it, so the next press is
 * to be offered to Bark. A press handed back since, or one another press has followed, was not kept.
 */
export const pageKept = (
	presses: UseBothPresses,
	keys: string,
	pressedAt: number,
): { readonly presses: UseBothPresses; readonly kept: boolean } => {
	const { waiting } = presses
	if (waiting === null || waiting.keys !== keys || waiting.at !== pressedAt) return { presses, kept: false }
	return { presses: NO_PRESSES, kept: true }
}
