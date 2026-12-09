/**
 * Bark's updates, as Arc's: on the Mac with Electron's `autoUpdater` (Squirrel.Mac), on Windows and Linux
 * with electron-updater, each reading the static feed every release publishes (`updates.ts`). It checks
 * quietly a little after launch and every few hours, downloads what it finds, and then the sidebar offers
 * Restart to Update; ignored, the update installs when Bark quits. Check for Updates… checks at once and
 * says how it went.
 *
 * Only a packaged Bark updates: run as `electron .` there is no app to replace. Nor do the copies that were
 * not installed (the portable Windows zip, the Linux tarball; `routeOf`). `BARK_UPDATE_URL` reads another
 * feed (a local one, to try an update) and `BARK_UPDATES=0` turns updates off.
 */
import { existsSync, readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import type { UpdateState } from "@bark/protocol"
import { Context, Effect, Layer, Match, Schedule, type Scope } from "effect"
import { app, autoUpdater } from "electron"
import { type AppUpdater, AppImageUpdater, DebUpdater, NsisUpdater } from "electron-updater"
import { makeTimer } from "./timers.ts"
import {
	feedFolderOf,
	feedUrlOf,
	installProblem,
	isReadOnlyError,
	routeOf,
	stepUpdate,
	type UpdateEvent,
	type UpdateRoute,
} from "./updates.ts"

/** How long after launch the first quiet check waits, so it does not slow the window opening. */
const FIRST_CHECK_AFTER = "30 seconds"
/** How often Bark looks again while it runs, as Arc does. */
const CHECK_EVERY = "4 hours"
/** How long a finished check's message stays at the sidebar's foot. */
const UP_TO_DATE_SHOWN = "6 seconds"
const FAILURE_SHOWN = "12 seconds"

/** What a failure says to the user: the updater's message, which is about the update, made a sentence. */
const failureMessage = (message: string) => {
	if (isReadOnlyError(message))
		return "Updates need Bark in Applications. Drag it there from the disk image and open it again."
	const first = message.split("\n")[0]?.trim() ?? ""
	return first === "" ? "Bark could not check for updates." : `Bark could not update: ${first}`
}

/** What `resources/package-type` says, which electron-builder leaves in a .deb's Bark. */
const packageType = (): string | undefined => {
	const file = join(process.resourcesPath, "package-type")
	try {
		return readFileSync(file, "utf8").trim()
	} catch {
		// Missing, as it is everywhere but a .deb, or unreadable.
		return undefined
	}
}

/** How this Bark updates: by where it runs (`routeOf`). */
const routeHere = (): UpdateRoute =>
	routeOf({
		platform: process.platform,
		appImage: process.env.APPIMAGE,
		packageType: process.platform === "linux" ? packageType() : undefined,
		installed:
			process.platform === "win32" &&
			existsSync(join(dirname(process.execPath), `Uninstall ${app.getName()}.exe`)),
	})

/** What the updater reports, handed to the state. */
type Report = (event: UpdateEvent) => void

/** An updater pointed at its feed: looks now, and quits into what it downloaded. */
interface Engine {
	readonly check: () => void
	readonly install: () => void
}

/**
 * Squirrel.Mac, pointed at the feed. An app it cannot read the signature of refuses it, which Electron
 * reports as an `error` event during `setFeedURL` rather than by throwing, so that is listened for first.
 */
const squirrel = (url: string, report: Report, onError: (error: Error) => void) => {
	const onAvailable = () => report({ _tag: "Available" })
	const onNotAvailable = () => report({ _tag: "NotAvailable" })
	const onDownloaded = (_event: Electron.Event, _notes: string, name: string) =>
		report({ _tag: "Downloaded", version: name === "" ? "a new version" : name })
	return Effect.acquireRelease(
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
		Effect.as<Engine>({
			check: () => autoUpdater.checkForUpdates(),
			install: () => autoUpdater.quitAndInstall(),
		}),
	)
}

/**
 * electron-updater, reading `latest*.yml` from the feed's folder. It downloads the whole build, not the
 * difference: the old version's blockmap is on its own release, not the latest one it reads.
 */
const builder = (
	make: (folder: string) => AppUpdater,
	folder: string,
	report: Report,
	onError: (error: Error) => void,
) => {
	const onAvailable = () => report({ _tag: "Available" })
	const onNotAvailable = () => report({ _tag: "NotAvailable" })
	const onDownloaded = (info: { readonly version: string }) =>
		report({ _tag: "Downloaded", version: info.version === "" ? "a new version" : info.version })
	return Effect.acquireRelease(
		Effect.sync(() => {
			const updater = make(folder)
			// What goes wrong reaches the user as an `error` event; the rest is noise.
			updater.logger = null
			updater.autoDownload = true
			updater.autoInstallOnAppQuit = true
			updater.disableDifferentialDownload = true
			updater.on("update-available", onAvailable)
			updater.on("update-not-available", onNotAvailable)
			updater.on("update-downloaded", onDownloaded)
			updater.on("error", onError)
			return updater
		}),
		(updater) =>
			Effect.sync(() => {
				updater.off("update-available", onAvailable)
				updater.off("update-not-available", onNotAvailable)
				updater.off("update-downloaded", onDownloaded)
				updater.off("error", onError)
			}),
	).pipe(
		Effect.map((updater): Engine => ({
			// A failure is also its `error` event, which is what reports it.
			check: () => void updater.checkForUpdates().catch(() => undefined),
			// The installer runs silently and opens Bark again after it.
			install: () => updater.quitAndInstall(true, true),
		})),
	)
}

/** The updater for `route`, pointed at `feed`, or `undefined` where Bark cannot update. */
const engineFor = (
	route: UpdateRoute,
	feed: string,
	report: Report,
	onError: (error: Error) => void,
): Effect.Effect<Engine | undefined, unknown, Scope.Scope> =>
	Match.value(route).pipe(
		Match.tagsExhaustive({
			Squirrel: () => squirrel(feed, report, onError),
			Nsis: () =>
				builder(
					(url) => new NsisUpdater({ provider: "generic", url }),
					feedFolderOf(feed),
					report,
					onError,
				),
			AppImage: () =>
				builder(
					(url) => new AppImageUpdater({ provider: "generic", url }),
					feedFolderOf(feed),
					report,
					onError,
				),
			Deb: () =>
				builder(
					(url) => new DebUpdater({ provider: "generic", url }),
					feedFolderOf(feed),
					report,
					onError,
				),
			Cannot: () => Effect.undefined,
		}),
	)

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

		const route = app.isPackaged ? routeHere() : undefined
		const feed = route === undefined ? undefined : feedUrlOf(process.env, process.arch)
		/** Why this Bark cannot update, said when the user checks; quiet checks do not run at all. */
		const cannot =
			route === undefined
				? "Updates only work in a released Bark, not one run from its source."
				: route._tag === "Cannot"
					? route.message
					: feed === undefined
						? "Updates are turned off (BARK_UPDATES=0)."
						: route._tag === "Squirrel"
							? installProblem(app.getAppPath())
							: undefined

		const onError = (error: Error) => {
			void runFork(Effect.logWarning("The update did not go through", error.message))
			apply({ _tag: "Failed", message: failureMessage(error.message) })
		}

		const engine =
			cannot === undefined && route !== undefined && feed !== undefined
				? yield* engineFor(route, feed, apply, onError).pipe(
						Effect.catchCause((cause) =>
							Effect.logWarning("Updates are off: the feed was refused", cause).pipe(
								Effect.as(undefined),
							),
						),
					)
				: undefined

		/** Looks for an update now. The user's check says how it goes; a quiet one only shows a ready one. */
		const check = (manual: boolean) => {
			if (state.status._tag === "Ready") return
			const running = state.status._tag === "Checking" || state.status._tag === "Downloading"
			apply({ _tag: "CheckStarted", manual })
			if (running) return
			if (engine === undefined) {
				apply({ _tag: "Failed", message: cannot ?? "Bark cannot update itself." })
				return
			}
			try {
				engine.check()
			} catch (error) {
				apply({ _tag: "Failed", message: failureMessage(String(error)) })
			}
		}

		if (engine !== undefined)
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
				if (state.status._tag === "Ready") engine?.install()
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
