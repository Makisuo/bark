/**
 * What the main process does with a failure nothing else handles. One that stops Bark from starting is
 * said in a dialog, with where its details were written, and Bark exits instead of running with no window.
 * One that escapes later (an exception no one caught, a promise no one awaited) is logged, which reports it
 * as any other error when the user shares usage (`telemetry.ts`), and Bark carries on. Pure, so it is
 * tested without Electron; `main.ts` wires it up.
 */

/** How many escaped failures are logged; past it they are let go, so one that repeats does not flood. */
export const MAX_STRAYS = 20

/** The name of the file, in the app's logs folder, that a failure to start is written to. */
export const STARTUP_LOG = "startup-error.log"

/** What the dialog says when Bark cannot start, with where the details are when they could be written. */
export const startupFailureMessage = (log: string | undefined) =>
	log === undefined
		? "Something went wrong as Bark was starting, so it has to close."
		: `Something went wrong as Bark was starting, so it has to close. What happened is written to ${log}.`

/** Says yes the first `limit` times it is asked, and no after. */
export const makeGate = (limit: number) => {
	let left = limit
	return () => {
		if (left <= 0) return false
		left--
		return true
	}
}
