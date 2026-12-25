/**
 * Bark's updates on the Mac, as Arc's, without a framework: it reads the static feed every release
 * publishes (`updates.ts`), quietly a little after launch and every few hours, downloads the zip of the
 * app it names when that is newer, or a patch that makes the same app from this one (`update-patch.ts`) when
 * the feed has one for this version, and checks it as Squirrel.Mac did: the new app's code signature must
 * meet the running app's designated requirement (Bark's identifier, signed by the same team's Developer
 * ID), and say the version the feed promised. The new app runs once, unseen, so macOS checks it now and not
 * as Bark restarts. Then the sidebar offers Restart to Update; ignored, the update installs when Bark quits.
 *
 * Restart to Update keeps the window's last frame on screen until the new shell has drawn (`Handoff.swift`):
 * no window goes, and none jumps. The stand-in that shows it swaps the apps and opens the new one at once,
 * while this one saves and quits (`Restart`). Where it cannot (another volume, or a new app that does not
 * wait for the profile), and as Bark quits with an update ignored, a script waits for Bark to exit and puts
 * the new app where the old one was, or the old one back if that fails.
 *
 * Only an installed Bark updates (`Desktop.isPackaged`), and only from where it can replace itself.
 * `BARK_UPDATE_URL` reads a feed on this machine instead (to try an update) and `BARK_UPDATES=0` turns
 * updates off.
 */
import { resolveUpdateFeed, Updater } from "../updater.ts"
import { type ChildProcess as Child, spawn } from "node:child_process"
import { existsSync, rmSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import { createHash } from "node:crypto"
import { Desktop } from "@bark/engine/desktop"
import { updateBusy, type UpdateState } from "@bark/protocol"
import { Data, type Duration, Effect, FiberSet, FileSystem, Layer, Schedule, Stream } from "effect"
import { HttpClient, HttpClientResponse } from "effect/http"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { makeTimer } from "../timers.ts"
import { APPLY_PATCH, patchArguments } from "../update-patch.ts"
import {
	designatedRequirementOf,
	feedUrlOf,
	installProblem,
	type OfferedUpdate,
	offeredUpdate,
	type PatchOffer,
	stepUpdate,
	UpdateFeed,
	versionLabel,
	type UpdateEvent,
} from "../updates.ts"

/** How long after launch the first quiet check waits, so it does not slow the window opening. */
const FIRST_CHECK_AFTER = "30 seconds"
/** How often Bark looks again while it runs, as Arc does. */
const CHECK_EVERY = "4 hours"
/** How long a finished check's message stays at the sidebar's foot. */
const UP_TO_DATE_SHOWN = "6 seconds"
const FAILURE_SHOWN = "12 seconds"
/** The longest a feed may take to read; the download itself is not timed. */
const FEED_TIMEOUT = "30 seconds"
/** The longest a patch's download may go without a byte, and the longest it may take to apply. */
const PATCH_STALLED = "30 seconds"
const PATCH_TIMEOUT = "2 minutes"
/** Applying a patch takes about 0.8 GB for a second or two. With less than this to spare, the zip it is. */
const PATCH_MEMORY = 1_500_000_000
/** Where updates are downloaded and unpacked before they install. */
const UPDATES_DIR = join(homedir(), "Library", "Caches", "dev.bark.browser", "Updates")
/**
 * Where Restart to Update keeps the window's last frame (`Handoff.swift`), for the stand-in that shows it
 * as the apps swap and the new Bark that opens behind it (`RuneHandoff`).
 */
export const HANDOFF_DIR = join(homedir(), "Library", "Caches", "dev.bark.browser", "Handoff")
/** What the stand-in writes in `HANDOFF_DIR` once it is on screen, and goes once its file does. */
const HELD_FILE = "held"

/** How long, in tenths of a second, the installer waits for what Bark started once Bark has gone. */
const CHILDREN_WAIT = 100
/**
 * What the stand-in writes in `HANDOFF_DIR` as it swaps the apps, before it opens the new one: the new app is
 * where Bark is, and the old one where the update was.
 */
const OPENING_FILE = "opening"
/** The longest Restart to Update waits for the stand-in's window before it quits anyway: a busy Mac's. */
const STAND_IN_WAIT = "3 seconds"
/** The longest the quit waits for what is done once the window is covered (`Updater.restart`). */
const COVERED_WAIT = "150 millis"
/** The longest a restart waits for the stand-in of one called off, which puts the apps back as they were. */
const UNDO_WAIT = "5 seconds"

/** Both versions support the same staging check. Version 2 requires an app launch after the swap. */
export const supportsPreflight = (value: string) => ["1", "2"].includes(value.trim())

/** Why an update did not go through, in words for the user. */
class UpdateFailed extends Data.TaggedError("UpdateFailed")<{ readonly message: string }> {}

/**
 * Installs the update once Bark has gone: `$1` is Bark's process, `$2` the new app, or nothing when it is in
 * place already, `$3` the app to replace, `$4` `1` to open it after, and, for a restart that keeps the
 * window's last frame, `$5` the folder it is in and `$6` the stand-in's process: the old app's native
 * executable (`--hold`), which shows the frame until the new Bark takes its `held` file. Nothing waits for
 * it, and it is the one process of the old app that may still run as the apps swap. As it is an app of the
 * old bundle's still running, the new one is opened as a new instance (`open -n`), not taken for it.
 * On restart, the shell has already awaited Rune's exit. Wait for processes using the bundle, including
 * Chromium helpers and a reopened Bark, without waiting on unrelated tools the shell started. On a
 * normal quit we can also give every direct child time to finish. Move the verified bundle into place
 * on the same volume; only a different volume needs a staged copy. Keep the old bundle for rollback.
 * A restart that cannot install opens the app that is there: whoever asked for it gets a Bark back. The
 * frame's folder then goes, and the stand-in with it. All paths are positional arguments.
 */
export const INSTALL_SCRIPT = String.raw`
hold=0
if [ -n "$5" ] && [ -n "$6" ]; then hold="$6"; fi
stage="$(dirname "$3")/.Bark-update-$$"
left() {
  if [ "$4" = 1 ]; then open "$3"; fi
  if [ "$hold" != 0 ]; then rm -rf "$5"; fi
}
trap 'left "$@"' EXIT
children=""
if [ "$4" != 1 ]; then children="$(pgrep -P "$1" | grep -vx "$$" | grep -vx "$hold")"; fi
while kill -0 "$1" 2>/dev/null; do sleep 0.05; done
if [ -z "$2" ]; then exit 0; fi
waited=0
for child in $children; do
  while kill -0 "$child" 2>/dev/null && [ "$waited" -lt ${CHILDREN_WAIT} ]; do sleep 0.1; waited=$((waited + 1)); done
done
mkdir "$stage" || exit 1
next="$2"
volume="$(stat -f %d "$stage")"
if [ -z "$volume" ] || [ "$(stat -f %d "$2")" != "$volume" ]; then
  next="$stage/Bark.app"
  ditto "$2" "$next" || { rm -rf "$stage"; exit 1; }
fi
helpers=0
bundle="$(printf '%s\n' "$3/Contents/" | sed 's/[][\\.^$*+?{}()|]/\\&/g')"
while pgrep -f "$bundle" | grep -vx "$hold" | grep -q .; do
  if [ "$helpers" -ge 20 ]; then rm -rf "$stage"; exit 1; fi
  sleep 0.1
  helpers=$((helpers + 1))
done
if ! mv "$3" "$stage/old.app"; then rm -rf "$stage"; exit 1; fi
mv "$next" "$3" || mv "$stage/old.app" "$3" || exit 1
if [ "$4" = 1 ] && [ "$hold" != 0 ]; then
  touch "$5/${OPENING_FILE}"
  if open -n "$3"; then trap - EXIT; fi
fi
rm -rf "$stage" "$(dirname "$2")"
`

export const MacUpdater = Layer.effect(
	Updater,
	Effect.gen(function* () {
		const desktop = yield* Desktop
		const fs = yield* FileSystem.FileSystem
		const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
		const http = yield* HttpClient.HttpClient
		const dismissal = yield* makeTimer
		const runFork = yield* FiberSet.makeRuntime()
		let betaUpdates = false
		/** The downloaded update, checked and ready to install; empty once it is in Bark's place already. */
		let ready: string | undefined
		/** The installer has been started, by Restart to Update: quitting starts no other. */
		let installing = false
		/**
		 * Restart to Update was pressed: the quit, whenever it goes ahead (it may wait on a question, or be
		 * called off and come later, as the installer it started waited before), opens the update.
		 */
		let restartAsked = false
		/** Restart to Update is keeping the window's frame, and quits once it is on screen. */
		let keeping = false
		/**
		 * The stand-in, showing the window's frame from `HANDOFF_DIR` over it as Bark quits. One that `installs`
		 * has swapped the apps, or is about to, and does everything else a restart needs.
		 */
		let standIn: { readonly process: Child; readonly installs: boolean } | undefined
		/** A stand-in for the restart to come, started as the update was ready: it waits for `begin`. */
		let armed: ReturnType<typeof startStandIn> | undefined
		/** The stand-in of a restart called off, which puts the apps back before it ends. */
		let undoing: Child | undefined
		/** The new app ran once from where it was unpacked, so macOS has checked it. */
		let prepared = false
		/** The new app waits for the profile, so it may open before this one has quit (`ProfileLock`). */
		let overlaps = false
		/**
		 * Removes the kept frame, and with it the stand-in (`--hold`). Never throws: it runs as Bark quits and
		 * as it asks, and the stand-in may be writing in the folder as it goes, so it is tried again then.
		 */
		const removeFrame = () => {
			try {
				rmSync(HANDOFF_DIR, { recursive: true, force: true, maxRetries: 3 })
			} catch {
				// Left: the new Bark opens behind no frame without a stand-in holding it (`RuneHandoff`).
			}
		}
		/** Whether `child` started and has not ended, as far as this process has heard. */
		const running = (child: Child) =>
			child.pid !== undefined && child.exitCode === null && child.signalCode === null
		/** Ends the stand-in, so the window under it is seen again. */
		const dropStandIn = () => {
			if (standIn === undefined) return
			const { process: child, installs } = standIn
			standIn = undefined
			// An input that ends says the restart is off. One that swapped the apps swaps them back, ends the new
			// Bark and then removes the folder, which that Bark takes for its leave to wait for the profile.
			child.stdin?.end()
			if (installs && running(child)) {
				undoing = child
				return
			}
			// One that went after swapping the apps: the new one only has to open.
			if (installs && existsSync(join(HANDOFF_DIR, OPENING_FILE))) ready = ""
			// Not only its folder: one too slow to have seen it yet would come up over the new Bark.
			child.kill()
			removeFrame()
		}
		const listeners = new Set<() => void>()
		let state: UpdateState = {
			version: versionLabel(desktop.version, process.env.BARK_BETA === "true"),
			status: { _tag: "Idle" },
			manual: false,
		}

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

		/** The running app: `Bark.app`, two folders above its resources. */
		const app = dirname(dirname(desktop.resourcesPath))
		const feed = desktop.isPackaged ? feedUrlOf(process.env) : undefined
		const writable = yield* fs.access(dirname(app), { writable: true }).pipe(
			Effect.as(true),
			Effect.orElseSucceed(() => false),
		)
		/** Why this Bark cannot update, said when the user checks; quiet checks do not run at all. */
		const cannot = !desktop.isPackaged
			? "Updates only work in a released Bark, not one run from its source."
			: feed === undefined
				? "Updates are turned off (BARK_UPDATES=0)."
				: (installProblem(app) ??
					(writable ? undefined : `Bark cannot replace itself in ${dirname(app)}.`))

		/** Runs a tool and gives back what it printed, failing with `message` unless it exits with 0. */
		const run = (message: string, command: string, args: ReadonlyArray<string>) =>
			Effect.scoped(
				Effect.gen(function* () {
					const handle = yield* spawner.spawn(ChildProcess.make(command, [...args]))
					const [printed, code] = yield* Effect.all(
						[handle.all.pipe(Stream.decodeText(), Stream.mkString), handle.exitCode],
						{ concurrency: "unbounded" },
					)
					if (code !== 0)
						return yield* new UpdateFailed({ message: `${message}: ${printed.trim()}` })
					return printed
				}),
			).pipe(
				Effect.catchTag("PlatformError", (error) =>
					Effect.fail(new UpdateFailed({ message: `${message}: ${error.message}` })),
				),
			)

		/** Empties the folder updates are downloaded into, whatever was left there. */
		const clearUpdates = fs
			.remove(UPDATES_DIR, { recursive: true, force: true })
			.pipe(Effect.andThen(fs.makeDirectory(UPDATES_DIR, { recursive: true })))

		/** Downloads the update's zip and unpacks it: where the new app is. */
		const unzipped = ({ url, version }: OfferedUpdate) =>
			Effect.gen(function* () {
				yield* clearUpdates
				const zip = join(UPDATES_DIR, "Bark.zip")
				yield* HttpClientResponse.stream(
					http.get(url).pipe(Effect.flatMap(HttpClientResponse.filterStatusOk)),
				).pipe(Stream.run(fs.sink(zip)))
				const unpacked = join(UPDATES_DIR, `Bark-${version}`)
				yield* run("The update could not be unpacked", "/usr/bin/ditto", ["-x", "-k", zip, unpacked])
				yield* fs.remove(zip)
				return join(unpacked, "Bark.app")
			})

		/** Patches that did not work out: each is tried once, and the zip taken from then on. */
		const spent = new Set<string>()
		/** Downloads the patch and makes the new app of it and this one, which it only reads: where it is. */
		const patched = (patch: PatchOffer, version: string) =>
			Effect.gen(function* () {
				spent.add(patch.sha256)
				const available = desktop.memory?.()?.available
				if (available !== undefined && available < PATCH_MEMORY)
					return yield* new UpdateFailed({ message: "There is not enough memory to patch" })
				yield* clearUpdates
				const file = join(UPDATES_DIR, "Bark.patch")
				const hash = createHash("sha256")
				let size = 0
				const response = yield* http
					.get(patch.url)
					.pipe(Effect.flatMap(HttpClientResponse.filterStatusOk), Effect.timeout(PATCH_STALLED))
				yield* response.stream.pipe(
					// One that stalls ends here, and is then too short.
					Stream.timeout(PATCH_STALLED),
					Stream.tap((bytes) => {
						size += bytes.length
						hash.update(bytes)
						return size > patch.size
							? Effect.fail(
									new UpdateFailed({ message: "The patch is larger than it should be" }),
								)
							: Effect.void
					}),
					Stream.run(fs.sink(file)),
				)
				if (size !== patch.size || hash.digest("hex") !== patch.sha256)
					return yield* new UpdateFailed({ message: "The patch did not arrive whole" })
				const next = join(UPDATES_DIR, `Bark-${version}`, "Bark.app")
				yield* fs.makeDirectory(dirname(next))
				yield* run("The patch could not be applied", process.execPath, [
					APPLY_PATCH,
					...patchArguments({
						installed: app,
						patch: file,
						app: next,
						from: desktop.version,
						to: version,
					}),
				]).pipe(Effect.timeout(PATCH_TIMEOUT))
				yield* fs.remove(file)
				return next
			})

		/** Fails unless the app at `next` is Bark, from Bark's team (`requirement`), at `version`. */
		const verify = (next: string, requirement: string, version: string) =>
			Effect.gen(function* () {
				yield* run("The update is not signed by Bark's developer", "/usr/bin/codesign", [
					"--verify",
					"--deep",
					"--strict",
					"-R",
					`=${requirement}`,
					next,
				])
				const said = yield* run("The update has no version", "/usr/bin/plutil", [
					"-extract",
					"CFBundleShortVersionString",
					"raw",
					"-o",
					"-",
					join(next, "Contents", "Info.plist"),
				])
				if (said.trim() !== version)
					return yield* new UpdateFailed({
						message: `The update says it is ${said.trim()}, not ${version}.`,
					})
				return next
			})

		/** Downloads the update, as a patch or whole, and checks it is Bark, from Bark's team, at its version. */
		const download = (offered: OfferedUpdate) =>
			Effect.gen(function* () {
				const { patch, version } = offered
				const requirement = designatedRequirementOf(
					yield* run("Bark could not read its own signature", "/usr/bin/codesign", [
						"-d",
						"-r-",
						app,
					]),
				)
				if (requirement === undefined)
					return yield* new UpdateFailed({
						message: "This Bark is not signed, so it cannot update.",
					})
				const whole = unzipped(offered).pipe(
					Effect.flatMap((next) => verify(next, requirement, version)),
				)
				// Whatever is wrong with a patch, the zip is there: nobody is told, and nobody goes without.
				const next =
					patch === undefined || spent.has(patch.sha256)
						? yield* whole
						: yield* patched(patch, version).pipe(
								Effect.flatMap((made) => verify(made, requirement, version)),
								Effect.catch((error) =>
									Effect.logInfo("Downloading the whole update", error.message).pipe(
										Effect.andThen(whole),
									),
								),
							)
				// Only after checking both the signature and the version. Older releases do not
				// understand this flag. Their normal launch must never run from the staging folder.
				prepared = supportsPreflight(yield* capability(next, "BarkUpdatePreflight"))
					? yield* preflight(next)
					: false
				overlaps = (yield* capability(next, "BarkUpdateOverlap")).trim() === "1"
				return next
			})

		/** What the app at `next` says of itself in its Info.plist, or nothing when it does not know `key`. */
		const capability = (next: string, key: string) =>
			run("Checking update capabilities", "/usr/bin/plutil", [
				"-extract",
				key,
				"raw",
				"-o",
				"-",
				join(next, "Contents", "Info.plist"),
			]).pipe(Effect.orElseSucceed(() => ""))

		/** Runs the app at `next` once, unseen, for macOS to check it before the restart: whether it could. */
		const preflight = (next: string) =>
			run("Preparing the update", join(next, "Contents", "Resources", "app", "bark-shell"), [
				"--update-preflight",
			]).pipe(
				Effect.timeout("15 seconds"),
				Effect.as(true),
				Effect.orElseSucceed(() => false),
			)

		/** Reads the feed at `url` and downloads what it offers, saying how it goes. */
		const lookFor = (url: string, beta: boolean) =>
			Effect.gen(function* () {
				const read = yield* http.get(url).pipe(
					Effect.flatMap(HttpClientResponse.filterStatusOk),
					Effect.flatMap(HttpClientResponse.schemaBodyJson(UpdateFeed)),
					Effect.timeout(FEED_TIMEOUT),
					Effect.mapError(() => new UpdateFailed({ message: "Bark could not check for updates." })),
				)
				const offered = offeredUpdate(read, desktop.version, url)
				if (offered === undefined) return apply({ _tag: "NotAvailable" })
				apply({ _tag: "Available" })
				ready = yield* download(offered)
				arm()
				apply({ _tag: "Downloaded", version: versionLabel(offered.version, beta) })
			})

		/** Looks for an update now. The user's check says how it goes; a quiet one only shows a ready one. */
		const check = (manual: boolean) => {
			if (state.status._tag === "Ready") {
				// An update may wait for days. What macOS keeps of it in memory goes meanwhile: once more, then.
				if (!manual && prepared && ready && standIn === undefined && !installing)
					void runFork(preflight(ready))
				return
			}
			const busy = updateBusy(state.status)
			apply({ _tag: "CheckStarted", manual })
			if (busy) return
			if (cannot !== undefined || feed === undefined) {
				apply({ _tag: "Failed", message: cannot ?? "Bark cannot update itself." })
				return
			}
			void runFork(
				resolveUpdateFeed(feed, betaUpdates).pipe(
					Effect.provideService(HttpClient.HttpClient, http),
					Effect.catch((error) =>
						// A temporary GitHub API outage must not block stable updates in the background.
						state.manual ? Effect.fail(error) : Effect.succeed({ url: feed, beta: false }),
					),
					Effect.mapError(() => new UpdateFailed({ message: "Bark could not check for updates." })),
					Effect.flatMap((target) => lookFor(target.url, target.beta)),
					Effect.catch((error) =>
						Effect.logWarning("The update did not go through", error.message).pipe(
							Effect.andThen(
								Effect.sync(() =>
									apply({
										_tag: "Failed",
										message: error.message.endsWith(".")
											? error.message
											: `Bark could not update: ${error.message}`,
									}),
								),
							),
						),
					),
				),
			)
		}

		/**
		 * Starts the installer, which outlives Bark. Node's own spawn, not Effect's: a scoped Effect child
		 * process is killed when its scope closes, and this one must wait for Bark to exit.
		 */
		const install = (relaunch: boolean, held?: number) => {
			if (ready === undefined || installing) return
			installing = true
			spawn(
				"/bin/sh",
				[
					"-c",
					INSTALL_SCRIPT,
					"bark-update",
					String(process.pid),
					ready,
					app,
					relaunch ? "1" : "0",
					...(held === undefined ? [] : [HANDOFF_DIR, String(held)]),
				],
				{
					detached: true,
					stdio: "ignore",
				},
			).unref()
		}
		// Ignored, the update installs as Bark quits. A restart's opens it, behind the stand-in should it be on
		// screen; one not yet there by now is not waited for.
		desktop.willQuit(() => {
			armed?.stdin.end()
			if (!restartAsked) return install(false)
			if (standIn !== undefined && running(standIn.process)) {
				const { process: child, installs } = standIn
				const shown = existsSync(join(HANDOFF_DIR, HELD_FILE))
				if (installs || shown) child.stdin?.end("go\n")
				if (installs) {
					installing = true
					return
				}
				if (shown) return install(true, child.pid)
			}
			dropStandIn()
			removeFrame()
			install(true)
		})
		// A quit's question (downloads, "Leave site?") shows on the window, and may call the restart off.
		desktop.asking(dropStandIn)

		/** Starts a stand-in, which waits for its input: one that `installs` for `begin`, any for `show`. */
		const startStandIn = (installs: boolean) => {
			const child = spawn(
				join(app, "Contents", "MacOS", "Bark"),
				["--hold", HANDOFF_DIR, "--wait", ...(installs && ready ? ["--install", ready] : [])],
				{ detached: true, stdio: ["pipe", "ignore", "ignore"] },
			)
			child.unref()
			return child
		}
		/** Has a stand-in ready for the restart, which then need not wait for one to start. */
		const arm = () => {
			armed?.stdin.end()
			armed = undefined
			if (!desktop.holdFrame || !swapsInPlace()) return
			const child = startStandIn(true)
			// One that goes is replaced as the restart is asked for (`keepFrame`).
			child.on("error", () => {})
			child.stdin.on("error", () => {})
			armed = child
		}
		/** Whether the update can take Bark's place while Bark still runs. */
		const swapsInPlace = () => {
			if (!prepared || !overlaps || !ready) return false
			const here = statSync(app, { throwIfNoEntry: false })?.dev
			return here !== undefined && statSync(ready, { throwIfNoEntry: false })?.dev === here
		}

		// The stand-in starts while the old window captures its frame, and is told `show` once that is kept. One
		// that installs swaps the apps and opens the new Bark meanwhile. An input that ends calls it off.
		const keepFrame = Effect.fnUntraced(
			function* (covered: Effect.Effect<void>) {
				if (!desktop.holdFrame || desktop.isAsking() || ready === undefined) return
				const before = undoing
				if (before !== undefined && !(yield* until(() => !running(before), UNDO_WAIT))) return
				undoing = undefined
				yield* fs.remove(HANDOFF_DIR, { recursive: true, force: true })
				yield* fs.makeDirectory(HANDOFF_DIR, { recursive: true })
				const installs = swapsInPlace()
				const child =
					installs && armed !== undefined && running(armed) ? armed : startStandIn(installs)
				armed = undefined
				if (installs) child.stdin.write("begin\n")
				const current = { process: child, installs }
				// One that installs may have swapped the apps before it went: the quit sees to that.
				const failed = () => {
					if (standIn === current && !installs) dropStandIn()
				}
				child.on("error", failed)
				child.stdin.on("error", failed)
				standIn = current
				const kept = yield* desktop.holdFrame(HANDOFF_DIR)
				if (standIn !== current) return
				// A window with no frame to keep (it is minimized) restarts without one.
				if (!kept) return failed()
				child.stdin.write("show\n")
				yield* Effect.all(
					[
						until(
							() =>
								standIn !== current ||
								!running(child) ||
								existsSync(join(HANDOFF_DIR, HELD_FILE)),
							STAND_IN_WAIT,
						),
						// The picture is kept: the pages may be asked for another, which the new Bark shows as they load.
						covered.pipe(Effect.timeoutOption(COVERED_WAIT)),
					],
					{ concurrency: "unbounded" },
				)
			},
			(kept) => Effect.ignore(kept),
		)
		/** Done once `done` says so, or after `limit`: whether it did. */
		const until = (done: () => boolean, limit: Duration.Input) =>
			Effect.sync(done).pipe(
				Effect.repeat({ schedule: Schedule.spaced("10 millis"), until: (now) => now }),
				Effect.timeoutOrElse({ duration: limit, orElse: () => Effect.succeed(false) }),
			)
		if (cannot === undefined)
			yield* Effect.sync(() => check(false)).pipe(
				Effect.repeat(Schedule.spaced(CHECK_EVERY)),
				Effect.delay(FIRST_CHECK_AFTER),
				Effect.forkScoped,
			)

		return {
			state: () => state,
			setBetaUpdates: (enabled: boolean) => {
				betaUpdates = enabled
			},
			/** Looks for an update now, as Check for Updates… does. */
			check: () => check(true),
			/** Quits and opens the downloaded update, its last frame on screen until the new Bark has drawn. */
			restart: (covered = Effect.void) => {
				if (state.status._tag !== "Ready" || keeping) return
				restartAsked = true
				keeping = true
				void runFork(
					Effect.gen(function* () {
						dropStandIn()
						yield* keepFrame(covered)
						desktop.quit()
						// The quit waits on a question that was showing already (a tab closing asks "Leave
						// site?"), or was refused for it: none asks anew to take the stand-in down.
						if (!installing && desktop.isAsking()) dropStandIn()
					}).pipe(Effect.ignore, Effect.ensuring(Effect.sync(() => (keeping = false)))),
				)
			},
			/** Calls `listener` after every change to the state; gives back how to stop. */
			onChange: (listener: () => void) => {
				listeners.add(listener)
				return () => listeners.delete(listener)
			},
		}
	}),
)
