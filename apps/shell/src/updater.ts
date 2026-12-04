/**
 * Bark's updates, as Arc's, with Electron's `autoUpdater` (Squirrel.Mac) reading the static feed each
 * release publishes (`updates.ts`). It checks quietly a little after launch and every few hours, downloads
 * what it finds, and then the sidebar offers Restart to Update; ignored, the update installs when Bark
 * quits. Check for Updates… checks at once and says how it went.
 *
 * Only a packaged Bark updates: run as `electron .` there is no signed app to replace. `BARK_UPDATE_URL`
 * reads another feed (a local one, to try an update) and `BARK_UPDATES=0` turns updates off.
 */
import type { UpdateState } from "@bark/protocol"
import { Context, Effect, Layer, Schedule } from "effect"
import { app, autoUpdater } from "electron"
import { makeTimer } from "./timers.ts"
import { feedUrlOf, installProblem, isReadOnlyError, stepUpdate, type UpdateEvent } from "./updates.ts"

/** How long after launch the first quiet check waits, so it does not slow the window opening. */
const FIRST_CHECK_AFTER = "30 seconds"
/** How often Bark looks again while it runs, as Arc does. */
const CHECK_EVERY = "4 hours"
/** How long a finished check's message stays at the sidebar's foot. */
const UP_TO_DATE_SHOWN = "6 seconds"
const FAILURE_SHOWN = "12 seconds"

/** What a failure says to the user: Squirrel's message, which is about the update, made a sentence. */
const failureMessage = (message: string) => {
	if (isReadOnlyError(message))
		return "Updates need Bark in Applications. Drag it there from the disk image and open it again."
	const first = message.split("\n")[0]?.trim() ?? ""
	return first === "" ? "Bark could not check for updates." : `Bark could not update: ${first}`
}

export class Updater extends Context.Service<Updater>()("bark/Updater", {
	make: Effect.gen(function* () {
		yield* Effect.promise(() => app.whenReady())
		const dismissal = yield* makeTimer
		const runFork = Effect.runForkWith(yield* Effect.context<never>())
		const listeners = new Set<() => void>()
		let state: UpdateState = { version: app.getVersion(), status: { _tag: "Idle" }, manual: false }

		const apply = (event: UpdateEvent) => {
			const next = stepUpdate(state, event)
			if (next === state) return
			state = next
			const tag = state.status._tag
			if (tag === "UpToDate" || tag === "Failed")
				dismissal.restart(
					tag === "UpToDate" ? UP_TO_DATE_SHOWN : FAILURE_SHOWN,
					Effect.sync(() => apply({ _tag: "Dismissed" })),
				)
			else dismissal.cancel()
			for (const listener of listeners) listener()
		}

		/** Squirrel.Mac reads the feed; on Windows and Linux a new version is downloaded from the releases. */
		const updatesHere = process.platform === "darwin"
		const feed = app.isPackaged && updatesHere ? feedUrlOf(process.env) : undefined
		/** Why this Bark cannot update, said when the user checks; quiet checks do not run at all. */
		const cannot =
			feed === undefined
				? !updatesHere
					? "Bark updates itself only on macOS. Download the new version from its releases."
					: app.isPackaged
						? "Updates are turned off (BARK_UPDATES=0)."
						: "Updates only work in a released Bark, not one run from its source."
				: installProblem(app.getAppPath())

		const onAvailable = () => apply({ _tag: "Available" })
		const onNotAvailable = () => apply({ _tag: "NotAvailable" })
		const onDownloaded = (_event: Electron.Event, _notes: string, name: string) =>
			apply({ _tag: "Downloaded", version: name === "" ? "a new version" : name })
		const onError = (error: Error) => {
			void runFork(Effect.logWarning("The update did not go through", error.message))
			apply({ _tag: "Failed", message: failureMessage(error.message) })
		}

		/**
		 * Points Squirrel at the feed. An app it cannot read the signature of refuses it, which Electron
		 * reports as an `error` event during `setFeedURL` rather than by throwing, so that is listened for
		 * first.
		 */
		const listen = (url: string) =>
			Effect.acquireRelease(
				Effect.sync(() => {
					autoUpdater.on("update-available", onAvailable)
					autoUpdater.on("update-not-available", onNotAvailable)
					autoUpdater.on("update-downloaded", onDownloaded)
				}),
				() =>
					Effect.sync(() => {
						autoUpdater.off("update-available", onAvailable)
						autoUpdater.off("update-not-available", onNotAvailable)
						autoUpdater.off("update-downloaded", onDownloaded)
						autoUpdater.off("error", onError)
					}),
			).pipe(
				Effect.andThen(
					Effect.try(() => {
						let refused: string | undefined
						const onRefused = (error: Error) => {
							refused = error.message
						}
						autoUpdater.on("error", onRefused)
						try {
							autoUpdater.setFeedURL({ url, serverType: "json" })
						} finally {
							autoUpdater.off("error", onRefused)
						}
						if (refused !== undefined) throw new Error(refused)
						autoUpdater.on("error", onError)
					}),
				),
				Effect.as(true),
				Effect.catchCause((cause) =>
					Effect.logWarning("Updates are off: the feed was refused", cause).pipe(Effect.as(false)),
				),
			)
		const ready = cannot === undefined && feed !== undefined ? yield* listen(feed) : false

		/** Looks for an update now. The user's check says how it goes; a quiet one only shows a ready one. */
		const check = (manual: boolean) => {
			if (state.status._tag === "Ready") return
			const running = state.status._tag === "Checking" || state.status._tag === "Downloading"
			apply({ _tag: "CheckStarted", manual })
			if (running) return
			if (!ready) {
				apply({ _tag: "Failed", message: cannot ?? "Bark cannot update itself." })
				return
			}
			try {
				autoUpdater.checkForUpdates()
			} catch (error) {
				apply({ _tag: "Failed", message: failureMessage(String(error)) })
			}
		}

		if (ready)
			yield* Effect.sync(() => check(false)).pipe(
				Effect.repeat(Schedule.spaced(CHECK_EVERY)),
				Effect.delay(FIRST_CHECK_AFTER),
				Effect.forkScoped,
			)

		return {
			state: () => state,
			/** Looks for an update now, as Check for Updates… does. */
			check: () => check(true),
			/** Quits and relaunches into the downloaded update. */
			restart: () => {
				if (state.status._tag === "Ready") autoUpdater.quitAndInstall()
			},
			/** Calls `listener` after every change to the state; gives back how to stop. */
			onChange: (listener: () => void) => {
				listeners.add(listener)
				return () => listeners.delete(listener)
			},
		}
	}),
}) {
	static readonly layer = Layer.effect(this, this.make)
}
