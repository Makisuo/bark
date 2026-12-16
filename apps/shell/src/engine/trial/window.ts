import { DEFAULT_PROFILE_ID } from "@bark/protocol"
import { Effect } from "effect"
import { Browser } from "../../browser.ts"
import { headless } from "../../env.ts"
import { webAddress } from "../../web-address.ts"
import type { Stalls } from "./invariants.ts"

export const smoke = process.env.BARK_TRIAL_SMOKE === "1"

export const acceptPages = (initialUrl?: string) =>
	Effect.gen(function* () {
		const browser = yield* Browser
		let first = true
		// BOUNDARY: the launcher forwards only HTTP(S) addresses, never arbitrary shell commands.
		const receive = (value: unknown) => {
			if (typeof value !== "string") return
			const url = webAddress(value)
			if (!url || browser.window.isDestroyed()) return
			browser.run({ _tag: "SelectProfile", id: DEFAULT_PROFILE_ID })
			if (browser.state().activeProfileId !== DEFAULT_PROFILE_ID) return
			browser.run({ _tag: "CloseOverlay" })
			const id = browser.activeTabId()
			const initial = first && id ? browser.contentsOf(id) : undefined
			if (initial && (!initial.url() || initial.url() === "about:blank")) initial.load(url.href)
			else browser.openTab(url.href, true, "Today")
			first = false
			if (!smoke && !headless) browser.window.activate()
		}
		if (initialUrl) return receive(initialUrl)
		yield* Effect.acquireRelease(
			Effect.sync(() => process.on("message", receive)),
			() => Effect.sync(() => process.off("message", receive)),
		)
		process.send?.("ready")
	})

/** What a smoke run tells its launcher of its stalls once its checks end (`invariants.ts`). */
export interface Checked {
	readonly checked: Readonly<Record<string, Stalls>>
}

/**
 * Tells the launcher the checks start, and waits while it counts Bark's helper processes as they are now,
 * so none a check starts is counted with them.
 */
export const reportChecking: Effect.Effect<void> = Effect.callback<void>((resume) => {
	// BOUNDARY: the launcher says only "counted" here.
	const counted = (value: unknown) => {
		if (value === "counted") resume(Effect.void)
	}
	process.on("message", counted)
	process.send?.("checking")
	// Run without a launcher: nothing will count.
	if (!process.send) resume(Effect.void)
	return Effect.sync(() => process.off("message", counted))
})

/**
 * Tells the launcher the checks ended, with their tabs closed, and how the run's threads stalled; then
 * waits for it to count Bark's helpers and say to quit (`launcher.ts`).
 */
export const reportChecked = (stalls: Checked["checked"]): Effect.Effect<void> =>
	Effect.callback<void>((resume) => {
		// BOUNDARY: the launcher says only "quit" here.
		const quit = (value: unknown) => {
			if (value === "quit") resume(Effect.void)
		}
		process.on("message", quit)
		const checked: Checked = { checked: stalls }
		process.send?.(checked)
		// Run without a launcher: nothing will say to quit.
		if (!process.send) resume(Effect.void)
		return Effect.sync(() => process.off("message", quit))
	})
