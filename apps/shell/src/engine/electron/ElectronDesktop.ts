/** macOS (and the other desktops Electron runs on) as the browser's `Desktop`. */
import type { AppMenu, DefaultBrowserRoute } from "@bark/protocol"
import * as NodeServices from "@effect/platform-node/NodeServices"
import { Effect, FileSystem, Layer, Match, Option, Queue, Stream } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import {
	app,
	clipboard,
	ClipboardItem,
	dialog,
	Menu,
	type MenuItemConstructorOptions,
	nativeImage,
	nativeTheme,
	ShareMenu,
	shell,
	systemPreferences,
} from "electron"
import {
	Desktop,
	DesktopFailed,
	MenuItem as MenuItemEnum,
	type MenuItem,
	type MessageBox,
} from "@bark/engine/desktop"
import type { HostWindow } from "@bark/engine"
import { nativeWindow } from "./natives.ts"
import { join } from "node:path"
import {
	DEFAULT_APPS_URI,
	desktopFileOf,
	isBarkChoice,
	registryBytesOf,
	registryFileOf,
	USER_CHOICE_QUERY,
} from "../../default-browser.ts"
import { quitIsAsked } from "./quitting.ts"

/** The menu closes before its item's click arrives, so a dismissal is only known a moment later. */
const DISMISS_DELAY_MS = 100

const templateOf = (item: MenuItem): MenuItemConstructorOptions =>
	MenuItemEnum.$match(item, {
		Action: ({ label, run, enabled, checked, icon }) => {
			const action: MenuItemConstructorOptions = { label, enabled: enabled ?? true, click: run }
			const marked: MenuItemConstructorOptions =
				checked === undefined ? action : { ...action, type: "checkbox", checked }
			return icon === undefined
				? marked
				: { ...marked, icon: nativeImage.createFromBuffer(Buffer.from(icon)) }
		},
		Header: ({ label }) => ({ label, enabled: false }),
		Submenu: ({ label, items, enabled, icon }) => {
			const submenu: MenuItemConstructorOptions = {
				label,
				enabled: enabled ?? true,
				submenu: items.map(templateOf),
			}
			return icon === undefined
				? submenu
				: { ...submenu, icon: nativeImage.createFromBuffer(Buffer.from(icon)) }
		},
		Edit: ({ role }) => ({
			role: Match.value(role).pipe(
				Match.when("Cut", () => "cut" as const),
				Match.when("Copy", () => "copy" as const),
				Match.when("Paste", () => "paste" as const),
				Match.exhaustive,
			),
		}),
		Separator: () => ({ type: "separator" as const }),
	})

const boxOf = (box: MessageBox): Electron.MessageBoxOptions => ({
	type: Match.value(box.kind).pipe(
		Match.when("Info", () => "info" as const),
		Match.when("Warning", () => "warning" as const),
		Match.when("Question", () => "question" as const),
		Match.exhaustive,
	),
	message: box.message,
	detail: box.detail ?? "",
	buttons: [...(box.buttons ?? ["OK"])],
	defaultId: box.defaultButton ?? 0,
	cancelId: box.cancelButton ?? 0,
})

/** Events of an Electron emitter, until the stream's scope closes. */
const signal = (on: (listener: () => void) => void, off: (listener: () => void) => void) =>
	Stream.callback<void>((queue) =>
		Effect.acquireRelease(
			Effect.sync(() => {
				const listener = () => void Queue.offerUnsafe(queue, undefined)
				on(listener)
				return listener
			}),
			(listener) => Effect.sync(() => off(listener)),
		),
	)

const popup = (items: ReadonlyArray<MenuItem>, window?: HostWindow, x?: number, y?: number) => {
	const menu = Menu.buildFromTemplate(items.map(templateOf))
	if (window === undefined) return menu.popup()
	if (x === undefined || y === undefined) return menu.popup({ window: nativeWindow(window) })
	menu.popup({ window: nativeWindow(window), x, y })
}

/** The app menu (`menu.ts`) or one of its menus, found by its label, at `x`, `y` in `window`. */
const popupAppMenu = (menu: AppMenu | null, window: HostWindow, x: number, y: number) => {
	const appMenu = Menu.getApplicationMenu()
	const shown = menu === null ? appMenu : appMenu?.items.find(({ label }) => label === menu)?.submenu
	shown?.popup({ window: nativeWindow(window), x, y })
}

/** The longest a quit waits for what it was asked to hold for (`holdQuit`). */
const QUIT_HOLD = "2 seconds"

/** How Bark becomes the default browser on this system (`default-browser.ts`). */
const defaultBrowserRoute: DefaultBrowserRoute = process.platform === "win32" ? "Settings" : "Direct"

export const ElectronDesktop = Layer.effect(
	Desktop,
	Effect.gen(function* () {
		yield* Effect.promise(() => app.whenReady())
		const fs = yield* FileSystem.FileSystem
		const spawner = yield* ChildProcessSpawner.ChildProcessSpawner

		/** Runs a command to its end: what it wrote, and whether it says it succeeded. */
		const run = (command: string, args: ReadonlyArray<string>) =>
			Effect.gen(function* () {
				const child = yield* spawner.spawn(ChildProcess.make(command, args))
				const [output, exitCode] = yield* Effect.all(
					[Stream.mkString(Stream.decodeText(child.stdout)), child.exitCode],
					{ concurrency: "unbounded" },
				)
				return { output, ok: Number(exitCode) === 0 }
			}).pipe(Effect.scoped)

		/**
		 * Registers Bark as a browser for this user, pointing at the app as it runs now, from a `.reg` file
		 * written for `reg import`. Run from the workspace, Electron needs the app's folder before the link.
		 */
		const registerOnWindows = Effect.gen(function* () {
			const directory = yield* fs.makeTempDirectoryScoped({ prefix: "bark-default-" })
			const file = join(directory, "bark.reg")
			const args = app.isPackaged ? [] : [app.getAppPath()]
			yield* fs.writeFile(file, registryBytesOf(registryFileOf(process.execPath, args)))
			yield* run("reg", ["import", file])
		}).pipe(
			Effect.scoped,
			Effect.ignore({ log: "Error", message: "Bark could not register as a browser" }),
			Effect.withSpan("Desktop.registerOnWindows"),
		)

		const isDefaultBrowser: Effect.Effect<boolean> = Match.value(process.platform).pipe(
			Match.when("win32", () =>
				run("reg", USER_CHOICE_QUERY).pipe(
					Effect.map(({ output, ok }) => ok && isBarkChoice(output)),
					Effect.orElseSucceed(() => false),
				),
			),
			Match.orElse(() => Effect.sync(() => app.isDefaultProtocolClient("https"))),
		)

		const makeDefaultBrowser: Effect.Effect<void> = Match.value(process.platform).pipe(
			Match.when("win32", () =>
				registerOnWindows.pipe(
					Effect.andThen(Effect.tryPromise(() => shell.openExternal(DEFAULT_APPS_URI))),
					Effect.ignore({ log: "Error", message: "Could not open the default apps settings" }),
				),
			),
			// The schemes alone leave the desktop's "web browser" as it was, which is what most apps open.
			Match.when("linux", () =>
				Effect.sync(() => {
					app.setAsDefaultProtocolClient("http")
					app.setAsDefaultProtocolClient("https")
				}).pipe(
					Effect.andThen(
						run("xdg-settings", ["set", "default-web-browser", desktopFileOf(process.env)]),
					),
					Effect.ignore({ log: "Error", message: "Could not make Bark the default web browser" }),
				),
			),
			Match.orElse(() =>
				Effect.sync(() => {
					app.setAsDefaultProtocolClient("http")
					app.setAsDefaultProtocolClient("https")
				}),
			),
		)

		/** What the quit waits for (`holdQuit`): the first `will-quit` is held while it runs, then quits again. */
		const runPromise = Effect.runPromiseWith(yield* Effect.context<never>())
		const held: Array<Effect.Effect<void>> = []
		let released = false
		app.on("will-quit", (event) => {
			if (released || held.length === 0) return
			released = true
			event.preventDefault()
			void runPromise(
				Effect.all(held, { concurrency: "unbounded", discard: true }).pipe(
					Effect.timeoutOption(QUIT_HOLD),
					Effect.ensuring(Effect.sync(() => app.quit())),
				),
			)
		})
		const guards: Array<() => boolean> = []
		// Before every other listener, so a quit the guards stop is heard of by nothing else.
		app.prependListener("before-quit", (event) => {
			if (quitIsAsked() && !guards.every((guard) => guard())) event.preventDefault()
		})
		return Desktop.of({
			popup,
			popupAppMenu,
			choose: (window, sections) =>
				Effect.callback<Option.Option<string>>((resume) => {
					let settled = false
					const answer = (id: string | null) => {
						if (settled) return
						settled = true
						resume(Effect.succeed(Option.fromNullishOr(id)))
					}
					const template = sections.flatMap(
						({ title, choices }, index): ReadonlyArray<MenuItemConstructorOptions> => [
							...(index === 0 ? [] : [{ type: "separator" as const }]),
							{ label: title, enabled: false },
							...(choices.length === 0
								? [{ label: "None Found", enabled: false }]
								: choices.map(({ id, label }) => ({
										label: label === "" ? "Untitled" : label,
										click: () => answer(id),
									}))),
						],
					)
					Menu.buildFromTemplate([...template]).popup({
						window: nativeWindow(window),
						callback: () => setTimeout(() => answer(null), DISMISS_DELAY_MS),
					})
				}),
			// The message closes when its signal aborts: when the ask is interrupted.
			ask: (window, box) =>
				Effect.tryPromise((signal) =>
					dialog.showMessageBox(nativeWindow(window), { ...boxOf(box), signal }),
				).pipe(
					Effect.map(({ response }) => response),
					Effect.orElseSucceed(() => box.cancelButton ?? 0),
				),
			askWithCheckbox: (window, box, checkbox) =>
				Effect.tryPromise((signal) =>
					dialog.showMessageBox(nativeWindow(window), {
						...boxOf(box),
						checkboxLabel: checkbox,
						signal,
					}),
				).pipe(
					Effect.map(({ response, checkboxChecked }) => ({
						button: response,
						checked: checkboxChecked,
					})),
					Effect.orElseSucceed(() => ({ button: box.cancelButton ?? 0, checked: false })),
				),
			askNow: (window, box) => dialog.showMessageBoxSync(nativeWindow(window), boxOf(box)),
			pickFile: (window, picker) =>
				Effect.promise(() =>
					dialog.showOpenDialog(nativeWindow(window), {
						title: picker.title,
						message: picker.message,
						buttonLabel: picker.button,
						properties: ["openFile"],
						filters: [{ name: picker.filter.name, extensions: [...picker.filter.extensions] }],
					}),
				).pipe(
					Effect.map((picked) =>
						picked.canceled ? Option.none() : Option.fromNullishOr(picked.filePaths[0]),
					),
				),
			share: (window, url, x, y) =>
				new ShareMenu({ urls: [url] }).popup({ window: nativeWindow(window), x, y }),
			writeText: (text) => clipboard.writeText(text),
			writePng: (png) =>
				Effect.tryPromise({
					try: () =>
						clipboard.write([
							new ClipboardItem({
								"image/png": new Blob([new Uint8Array(png)], { type: "image/png" }),
							}),
						]),
					catch: (cause) => new DesktopFailed({ cause }),
				}),
			openPath: (path) => void shell.openPath(path),
			reveal: (path) => shell.showItemInFolder(path),
			trash: (path) =>
				Effect.tryPromise({
					try: () => shell.trashItem(path),
					catch: (cause) => new DesktopFailed({ cause }),
				}),
			downloadFinished: (path) => app.dock?.downloadFinished(path),
			setDockIcon: (path) => {
				const image = nativeImage.createFromPath(path)
				if (app.dock === undefined || image.isEmpty()) return false
				app.dock.setIcon(image)
				return true
			},
			thumbnail: (path, size) =>
				Effect.tryPromise(() =>
					nativeImage.createThumbnailFromPath(path, { width: size, height: size }),
				).pipe(
					Effect.filterOrFail((thumbnail) => !thumbnail.isEmpty()),
					// Not every file has a thumbnail; its icon stands in.
					Effect.catch(() => Effect.promise(() => app.getFileIcon(path, { size: "large" }))),
					Effect.map((picture) =>
						picture.isEmpty() ? Option.none() : Option.some(new Uint8Array(picture.toPNG())),
					),
					Effect.orElseSucceed(() => Option.none()),
				),
			pixels: (image, size) => {
				const decoded = nativeImage.createFromBuffer(Buffer.from(image))
				return decoded.isEmpty()
					? Option.none()
					: Option.some(
							new Uint8Array(
								decoded.resize({ width: size, height: size, quality: "good" }).toBitmap(),
							),
						)
			},
			path: (name) => app.getPath(name),
			isPackaged: app.isPackaged,
			version: app.getVersion(),
			resourcesPath: process.resourcesPath,
			appearance: () => (nativeTheme.shouldUseDarkColors ? "Dark" : "Light"),
			prefersReducedMotion: () => systemPreferences.getAnimationSettings().prefersReducedMotion,
			appearanceChanges: signal(
				(listener) => nativeTheme.on("updated", listener),
				(listener) => nativeTheme.off("updated", listener),
			),
			resigned: signal(
				(listener) => app.on("did-resign-active", listener),
				(listener) => app.off("did-resign-active", listener),
			),
			guardQuit: (guard) => void guards.push(guard),
			beforeQuit: (listener) => void app.on("before-quit", listener),
			willQuit: (listener) => void app.on("will-quit", listener),
			holdQuit: (work) => {
				held.push(work)
			},
			quit: () => app.quit(),
			isDefaultBrowser,
			makeDefaultBrowser,
			defaultBrowserRoute,
		})
	}),
).pipe(Layer.provide(NodeServices.layer))
