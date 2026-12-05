/**
 * How far the app is in quitting, which the desktop's quit guard (`Desktop.guardQuit`) and the engine's
 * windows (`HostWindow.guardClose`) both read: a window that closes because the app is quitting is not
 * asked about again, and a quit on a signal is not asked about at all.
 */
import { app } from "electron"

let unasked = false
let underway = false

/** Quits without asking the guards: on a signal, which nobody is there to answer. */
export const quitWithoutAsking = () => {
	unasked = true
	app.quit()
}

/** Whether the guards are asked before the app quits. */
export const quitIsAsked = () => !unasked

/** Whether a quit got past the guards and is closing the windows. */
export const quitUnderway = () => underway

// After the guard, which is put before every other listener: a quit it stopped is not under way.
app.on("before-quit", (event) => {
	if (!event.defaultPrevented) underway = true
})
