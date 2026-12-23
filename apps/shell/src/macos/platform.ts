/** Bark for the Mac: what the Rune host has of macOS, for Bark (`main.ts`) and its smoke run (`smoke.ts`). */
import { alertOf, nativeDesktop, nativeSync, webPicture } from "../rune/Desktop.ts"
import { installAppMenu } from "../app-menu.ts"
import { spawnSync } from "node:child_process"
import { HANDOFF_DIR, MacUpdater } from "./Updater.ts"
import { revealLabel } from "../download-files.ts"
import { macProfile, checkProfile } from "./profile.ts"
import { RunePlatform } from "../rune/Platform.ts"
import { encodeHostCommand } from "../rune/HostCommands.ts"
import { keychainCookieKey } from "../engine/cookie-key.ts"
import { Effect, Layer, Option, Ref } from "effect"
import { existsSync, realpathSync } from "node:fs"
import { join } from "node:path"

import { followLaunchLinks, linkFromOtherApp, linkInbox } from "../links.ts"
import { appBundle, nativeBinary as binary } from "./bundle.ts"

const packaged =
	appBundle === undefined
		? undefined
		: {
				version: process.env.BARK_VERSION ?? "dev",
				resourcesPath: join(appBundle, "Contents", "Resources"),
			}
/**
 * Whether the native process runs from an app bundle, which the system can make the default browser and
 * which may name the camera and the location. Run from the workspace it is a bare executable.
 */
const bundled = existsSync(binary) && realpathSync(binary).includes(".app/Contents/")
/**
 * How long the person may take over macOS's question whether Bark is to be the default browser: past it
 * the native side is taken to be stuck, and Bark is not the default.
 */
const DEFAULT_BROWSER_ANSWER = "2 minutes"

/** The native process's alert for `askNow`, which blocks until it is answered: what it printed. */
function askAtOnce(alert: string) {
	const asked = spawnSync(binary, ["--ask", alert], { encoding: "utf8" })
	return asked.status === 0 ? asked.stdout : undefined
}

export const macPlatform = Layer.effect(
	RunePlatform,
	Effect.gen(function* () {
		const incoming = linkInbox()
		// The links that launched the app, which its launcher heard before the native process was up
		// (`native/launcher.swift`), one `open-url` or `open-file` line each.
		for (const line of (process.env.BARK_LAUNCH_LINKS ?? "").split("\n")) {
			const link = linkFromOtherApp(line)
			if (link !== undefined) incoming.deliver(link.url, link.from)
		}
		delete process.env.BARK_LAUNCH_LINKS
		// And those it heard once the shell had started, down the shell's standard input.
		if (process.env.BARK_LAUNCH_LINKS_STDIN === "1")
			yield* Effect.acquireRelease(
				Effect.sync(() => followLaunchLinks(process.stdin, incoming.deliver)),
				(reader) => Effect.sync(() => reader.close()),
			)
		delete process.env.BARK_LAUNCH_LINKS_STDIN
		const defaultBrowser = yield* Ref.make(false)
		return RunePlatform.of({
			binary,
			incoming,
			capabilities: {
				holdsQuit: true,
				sidebarClock: true,
				nativeChrome: true,
				translucency: "Live",
				supportsSight: true,
			},
			packaged,
			profile: {
				directory: macProfile(packaged !== undefined),
				check: checkProfile,
			},
			// Only the installed app updates, so only it opens behind an update's last frame.
			...(packaged && { handoff: HANDOFF_DIR }),
			updater: MacUpdater,
			alert: (box) => askAtOnce(JSON.stringify(alertOf(box, null))),
			security: {
				sync: nativeSync,
				cookieKey: () => keychainCookieKey,
			},
			picture: webPicture,
			menu: installAppMenu,
			desktop: ({ write, ask }, attached, smoke) => {
				/** Whether the native process answered yes; no when it could not say (`Desktop.swift`). */
				const askedYes = (request: Readonly<Record<string, unknown>>) =>
					ask(request).pipe(
						Effect.map((answer) => answer === true),
						Effect.orElseSucceed(() => false),
					)
				return {
					// A smoke run asks no one anything: it keeps the stand-ins.
					...(!smoke && nativeDesktop((command) => write(JSON.stringify(command)), ask, askAtOnce)),
					platform: "darwin",
					drawsWindowButtons: !packaged && process.env.BARK_DRAWN_BUTTONS === "1",
					reportsAppResignation: true,
					floatsSidebar: true,
					revealLabel: revealLabel("darwin"),
					nativeToasts: true,
					// A bundle asks the system, which asks the person; a bare executable cannot be a browser, and
					// opens the settings where one is chosen.
					defaultBrowserRoute: bundled ? "Direct" : "Settings",
					// The native process reads nothing until its window is up, and the browser asks as it starts:
					// until then the last answer stands, and the browser asks again as its window takes the focus.
					isDefaultBrowser: Effect.suspend(() =>
						attached()
							? askedYes({ op: "isDefaultBrowser", id: 0 }).pipe(
									Effect.timeoutOrElse({
										duration: "3 seconds",
										orElse: () => Effect.succeed(false),
									}),
									Effect.tap((yes) => Ref.set(defaultBrowser, yes)),
								)
							: Ref.get(defaultBrowser),
					),
					// macOS asks the person, who takes their time; one that never answers is no default browser.
					makeDefaultBrowser: askedYes({ op: "makeDefaultBrowser", id: 0 }).pipe(
						Effect.timeoutOption(DEFAULT_BROWSER_ANSWER),
						Effect.asVoid,
					),
					readText: ask({ op: "readClipboard", id: 0 }).pipe(
						Effect.map((text) => (typeof text === "string" ? Option.some(text) : Option.none())),
						Effect.orElseSucceed(() => Option.none<string>()),
					),
					// The window's last frame for Restart to Update (`Handoff.swift`); a window that does not answer
					// soon has none, and the update restarts as it did before.
					holdFrame: (dir) =>
						askedYes({ op: "holdFrame", id: 0, value: dir }).pipe(
							Effect.timeoutOrElse({
								duration: "2 seconds",
								orElse: () => Effect.succeed(false),
							}),
						),
					// Said for a headless run too, whose native process gives nothing the focus (`SourceApp.swift`).
					giveFocusBack: (app) => {
						const line = encodeHostCommand({ op: "giveFocusBack", id: 0, value: app })
						if (line !== undefined) write(line)
					},
					setDockIcon: (path) => {
						if (!existsSync(path)) return false
						const line = encodeHostCommand({ op: "dockIcon", id: 0, value: path })
						if (line !== undefined) write(line)
						return true
					},
				}
			},
		})
	}),
)
