/**
 * Photographs Bark for the landing page, so what the page shows is the browser itself and not a drawing of
 * it:
 *
 *   bun run shots        (in apps/web, after building apps/ui and apps/shell; needs `cwebp` and `swift`)
 *
 * It starts this workspace's Bark in a profile of its own, on made-up sites served from here
 * (`sites.ts`), with Favorites and Pinned tabs already in the sidebar. It opens the notes as a person
 * does, through the UI's own bridge, then connects as an agent over the control socket, opens three tabs
 * in a group and stays connected, so the sidebar marks them and shows Stop. Then it takes the window's
 * picture with macOS's `screencapture` in each theme the page offers, light and dark, and cuts the two
 * pieces of the sidebar the page shows close up out of two of them. Last, it has the agent type into a
 * password field and takes the picture of the question Bark asks.
 *
 * The window comes forward for the few seconds this takes, as it has to be on screen to be photographed.
 * The pictures are written to `public/shots` as WebP at two image pixels a point, and the sizes of the
 * ones that are not the whole window to `src/shots.json`, for the page to lay them out with.
 */
import { ShellCommand, ThemeId } from "@bark/protocol"
import * as NodeHttpClient from "@effect/platform-node/NodeHttpClient"
import * as NodeRuntime from "@effect/platform-node/NodeRuntime"
import * as NodeServices from "@effect/platform-node/NodeServices"
import { Console, Data, Deferred, Effect, FileSystem, Layer, Schedule, Schema, Stream } from "effect"
import { HttpClient, HttpClientResponse } from "effect/http"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import * as Socket from "effect/socket/Socket"
import { createRequire } from "node:module"
import { join } from "node:path"
import { type Cdp, connect, evaluate } from "../../../bench/src/cdp.ts"
import { type BarkClient, discover, makeClient, protocolLayer } from "../../../cli/src/client.ts"
import { savedIntro, savedTabs } from "../../../shell/src/saved.ts"
import { type SiteHost, siteIconUrl, Sites, siteTitle, siteUrl } from "./sites.ts"

const WEB_DIR = join(import.meta.dirname, "../..")
const SHELL_DIR = join(WEB_DIR, "../shell")
const OUT_DIR = join(WEB_DIR, "public/shots")
const SIZES_FILE = join(WEB_DIR, "src/shots.json")

/** The window as photographed, in points: the width the page shows it at, so a point of it is a point there. */
const WINDOW = { x: 96, y: 72, width: 1120, height: 700 }
/** The presets the page lets the window wear (`src/BrowserWindow.ts`), by their ids. */
const THEMES = ["bark", "sky", "moss", "rose", "ocean", "sunset"] as const
const SCHEMES = ["light", "dark"] as const
/** The themes the close-ups are cut from, to go on the cards of those colours. */
const TABS_THEME = "sky"
const STOP_THEME = "rose"
/** Room left around a close-up, in points. */
const MARGIN = 10
/**
 * How far inside its own edge the question Bark asks is cut, in points, so none of the window behind it
 * shows along the sides. The page rounds the corners (`.piece.ask` in `styles.css`).
 */
const ASK_INSET = 1

class ShotsError extends Data.TaggedError("ShotsError")<{ readonly message: string }> {}

const encodeCommand = Schema.encodeSync(ShellCommand)

/** Electron's module, from Node's inspector: the main process is an ES module, so there is no require. */
const ELECTRON = `process.getBuiltinModule("node:module").createRequire(process.cwd() + "/")("electron")`

const saved = (host: SiteHost, zone: "Favorite" | "Pinned") => ({
	url: siteUrl(host),
	zone,
	title: siteTitle(host),
	favicon: siteIconUrl(host),
})

/** A profile that has seen the intro and has its Favorites and Pinned tabs, which come back asleep. */
const seed = Effect.fn("Shots.seed")(function* (profile: string) {
	const fs = yield* FileSystem.FileSystem
	yield* fs.writeFileString(join(profile, savedIntro.name), savedIntro.write({ played: true }))
	yield* fs.writeFileString(
		join(profile, savedTabs.name),
		savedTabs.write([
			saved("mail.example", "Favorite"),
			saved("calendar.example", "Favorite"),
			saved("files.example", "Favorite"),
			saved("songs.example", "Favorite"),
			saved("journal.example", "Pinned"),
			{ kind: "Folder", id: "work", name: "Work", collapsed: false },
			{ ...saved("roadmap.example", "Pinned"), folder: "work" },
			{ ...saved("code.example", "Pinned"), folder: "work" },
		]),
	)
})

/** The first group of the first line of `stream` that matches `pattern`. */
const firstMatch = Effect.fn("Shots.firstMatch")(function* <E>(
	stream: Stream.Stream<Uint8Array, E>,
	pattern: RegExp,
) {
	const found = yield* Deferred.make<string>()
	yield* stream.pipe(
		Stream.decodeText(),
		Stream.splitLines,
		Stream.runForEach((line) => {
			const match = pattern.exec(line)?.[1]
			return match === undefined ? Effect.void : Deferred.succeed(found, match)
		}),
		Effect.ignore,
		Effect.forkScoped,
	)
	return yield* Deferred.await(found).pipe(
		Effect.timeoutOrElse({
			duration: "30 seconds",
			orElse: () => Effect.fail(new ShotsError({ message: `Bark never printed ${pattern}` })),
		}),
	)
})

const Target = Schema.Struct({ type: Schema.String, url: Schema.String, webSocketDebuggerUrl: Schema.String })

/** The DevTools address of the UI's view, once Bark has opened it. */
const findUi = Effect.fn("Shots.findUi")(function* (profile: string) {
	const fs = yield* FileSystem.FileSystem
	const http = yield* HttpClient.HttpClient
	return yield* Effect.gen(function* () {
		const [port] = (yield* fs.readFileString(join(profile, "DevToolsActivePort"))).split("\n")
		if (port === undefined) return yield* new ShotsError({ message: "no DevTools port yet" })
		const targets = yield* http
			.get(`http://127.0.0.1:${port}/json/list`)
			.pipe(Effect.flatMap(HttpClientResponse.schemaBodyJson(Schema.Array(Target))))
		const ui = targets.find((target) => target.type === "page" && target.url.endsWith("/index.html"))
		if (ui === undefined) return yield* new ShotsError({ message: "the UI has not loaded yet" })
		return ui.webSocketDebuggerUrl
	}).pipe(
		Effect.retry({ schedule: Schedule.spaced("100 millis") }),
		Effect.timeoutOrElse({
			duration: "30 seconds",
			orElse: () => Effect.fail(new ShotsError({ message: "Bark's UI did not come up" })),
		}),
	)
})

/** Starts Bark in `profile`, for the length of the scope, and connects to its UI and its main process. */
const launch = Effect.fn("Shots.launch")(function* (profile: string) {
	const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
	const sites = yield* Sites
	// BOUNDARY: `electron`'s main export is the path to its binary.
	const electron = String(createRequire(join(SHELL_DIR, "package.json"))("electron"))
	const child = yield* spawner.spawn(
		ChildProcess.make(
			electron,
			[
				SHELL_DIR,
				"--remote-debugging-port=0",
				"--inspect=0",
				"--disable-backgrounding-occluded-windows",
				sites.resolverRules,
			],
			{
				cwd: SHELL_DIR,
				env: { BARK_PROFILE_DIR: profile, BARK_WINDOW: "", BARK_UPDATES: "0" },
				extendEnv: true,
				stdout: "ignore",
			},
		),
	)
	const inspector = yield* firstMatch(child.stderr, /Debugger listening on (ws:\/\/\S+)/)
	const ui = yield* connect(yield* findUi(profile))
	const main = yield* connect(inspector)
	return { ui, main, pid: Number(child.pid) }
})

/** A box on screen, in points from the window's top left. */
const Box = Schema.Struct({
	top: Schema.Finite,
	bottom: Schema.Finite,
	left: Schema.Finite,
	right: Schema.Finite,
})

/** Where the sidebar's pieces are, and how many image pixels a point is. */
const Layout = Schema.Struct({ ratio: Schema.Finite, sidebar: Box, active: Box, group: Box, bar: Box })

const LAYOUT = `(() => {
	const box = (selector) => {
		const { top, bottom, left, right } = document.querySelector(selector).getBoundingClientRect()
		return { top, bottom, left, right }
	}
	return { ratio: devicePixelRatio, sidebar: box(".sidebar"), active: box(".tab.active"), group: box(".tab-group"), bar: box(".agent-bar") }
})()`

/** The sidebar as the pictures want it: the notes on screen, three tabs marked as the agent's, every icon drawn. */
const READY = `document.querySelectorAll(".tab-agent").length === 3
	&& document.querySelector(".agent-bar") !== null
	&& document.querySelector(".tab.active")?.textContent?.includes("Lisbon in April") === true
	&& [...document.querySelectorAll(".sidebar img")].every((image) => image.complete && image.naturalWidth > 0)`

/** What `windows.swift` prints for a process: each of its windows on screen, as `id x y width height`. */
const WINDOWS_SWIFT = `import CoreGraphics
import Foundation
let pid = Int32(CommandLine.arguments[1])!
let all = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as! [[String: Any]]
for window in all where (window[kCGWindowOwnerPID as String] as? Int32) == pid {
	let bounds = window[kCGWindowBounds as String] as! [String: Double]
	print(window[kCGWindowNumber as String] as! Int, Int(bounds["X"]!), Int(bounds["Y"]!), Int(bounds["Width"]!), Int(bounds["Height"]!))
}
`

/** A region of a picture to keep, in image pixels. */
interface Crop {
	readonly x: number
	readonly y: number
	readonly width: number
	readonly height: number
}

const shots = Effect.gen(function* () {
	const fs = yield* FileSystem.FileSystem
	const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
	const work = yield* fs.makeTempDirectoryScoped({ prefix: "bark-shots-" })
	const profile = join(work, "profile")
	yield* fs.makeDirectory(profile, { recursive: true })
	yield* seed(profile)
	const { ui, main, pid } = yield* launch(profile)

	const inMain = <A>(body: string, value: Schema.Decoder<A>) =>
		evaluate(
			main,
			`(() => { const { app, BaseWindow, nativeTheme } = ${ELECTRON}; const window = BaseWindow.getAllWindows()[0]; ${body} })()`,
			value,
		)
	const send = (command: ShellCommand) =>
		evaluate(ui, `window.bark.send(${JSON.stringify(encodeCommand(command))})`, Schema.Unknown)
	const shown = (cdp: Cdp, expression: string, what: string) =>
		evaluate(cdp, expression, Schema.Boolean).pipe(
			Effect.filterOrFail(
				(yes) => yes,
				() => new ShotsError({ message: what }),
			),
			Effect.retry({ schedule: Schedule.spaced("100 millis"), times: 150 }),
		)
	const run = (command: string, args: ReadonlyArray<string>) =>
		spawner.exitCode(ChildProcess.make(command, [...args], { stdout: "ignore" })).pipe(
			Effect.filterOrFail(
				(exit) => Number(exit) === 0,
				() => new ShotsError({ message: `${command} ${args.join(" ")} failed` }),
			),
		)

	/** Takes the picture of the window macOS numbers `windowId`, all of it or the part in `crop`. */
	const photograph = (windowId: number, name: string, crop?: Crop) =>
		Effect.gen(function* () {
			const png = join(work, `${name}.png`)
			// -o leaves the window's shadow out, which the page draws itself; -x keeps the shutter quiet.
			yield* run("screencapture", ["-x", "-o", `-l${windowId}`, png])
			const region =
				crop === undefined
					? []
					: [
							"-crop",
							...[crop.x, crop.y, crop.width, crop.height].map((n) => String(Math.round(n))),
						]
			yield* run("cwebp", [
				"-quiet",
				"-q",
				"92",
				"-alpha_q",
				"100",
				...region,
				png,
				"-o",
				join(OUT_DIR, `${name}.webp`),
			])
			yield* Console.log(`  ${name}.webp`)
		})

	// The window, where and as big as the pictures want it, and in front.
	const sourceId = yield* inMain(
		`window.setBounds(${JSON.stringify(WINDOW)}); app.focus({ steal: true }); window.focus(); return window.getMediaSourceId()`,
		Schema.String,
	)
	const windowId = Number(/^window:(\d+):/.exec(sourceId)?.[1])
	if (!Number.isInteger(windowId)) return yield* new ShotsError({ message: `no window id in ${sourceId}` })

	yield* fs.remove(OUT_DIR, { recursive: true, force: true })
	yield* fs.makeDirectory(OUT_DIR, { recursive: true })
	// The pointer is wherever it was left, which may be over the window: nothing in the sidebar is to
	// light up under it.
	yield* evaluate(ui, `document.documentElement.style.pointerEvents = "none"`, Schema.String)
	yield* send(ShellCommand.cases.OpenTab.make({ input: siteUrl("notes.example") }))

	const asAgent = (agent: BarkClient) =>
		Effect.gen(function* () {
			const opened = yield* Effect.forEach(
				["flights.example", "stays.example", "weather.example"] as const,
				(host) => agent("tab_open", { url: siteUrl(host), background: true }),
			)
			yield* agent("group_create", {
				name: "Lisbon research",
				color: "Purple",
				tabs: opened.map((page) => page.tab),
			})
			yield* shown(ui, READY, "the sidebar never showed the agent's three tabs")

			const sizes: Record<string, { readonly width: number; readonly height: number }> = {}
			for (const scheme of SCHEMES) {
				yield* inMain(
					`nativeTheme.themeSource = ${JSON.stringify(scheme)}; return true`,
					Schema.Boolean,
				)
				for (const theme of THEMES) {
					yield* send(ShellCommand.cases.SelectTheme.make({ id: ThemeId.make(theme) }))
					// The backdrop fades to the theme, and the page to the scheme.
					yield* Effect.sleep("700 millis")
					yield* photograph(windowId, `window-${theme}-${scheme}`)
					if (theme !== TABS_THEME && theme !== STOP_THEME) continue
					const { ratio, sidebar, active, group: block, bar } = yield* evaluate(ui, LAYOUT, Layout)
					if (ratio !== 2)
						return yield* new ShotsError({
							message: `the screen draws ${ratio} pixels a point; the pictures want a screen that draws 2`,
						})
					// The agent's group and the tab on screen, whichever way round the sidebar has them.
					const [name, top, bottom] =
						theme === TABS_THEME
							? ([
									"tabs",
									Math.min(active.top, block.top),
									Math.max(active.bottom, block.bottom),
								] as const)
							: (["stop", bar.top, bar.bottom] as const)
					const width = sidebar.right
					const height = bottom - top + 2 * MARGIN
					yield* photograph(windowId, `${name}-${scheme}`, {
						x: 0,
						y: (top - MARGIN) * ratio,
						width: width * ratio,
						height: height * ratio,
					})
					sizes[name] = { width: Math.round(width), height: Math.round(height) }
				}
			}

			// The question Bark asks before an agent types into a password field. macOS hangs it on the
			// window as a window of its own, which is how it is found, and pictures it with the window it
			// hangs on, dimmed, so it is cut out of that.
			const windowsScript = join(work, "windows.swift")
			yield* fs.writeFileString(windowsScript, WINDOWS_SWIFT)
			const windows = spawner.string(ChildProcess.make("swift", [windowsScript, String(pid)])).pipe(
				Effect.map((listing) =>
					listing
						.trim()
						.split("\n")
						.flatMap((line) => {
							const [id, x, y, width, height] = line.split(" ").map(Number)
							return id === undefined ||
								x === undefined ||
								y === undefined ||
								width === undefined ||
								height === undefined
								? []
								: [{ id, x, y, width, height }]
						}),
				),
			)
			const before = new Set((yield* windows).map((each) => each.id))
			const signIn = yield* agent("tab_open", { url: siteUrl("accounts.example"), background: true })
			const snapshot = yield* agent("snapshot", { tab: signIn.tab, interactive: true })
			const password = /"Password" \[ref=(e\d+)\]/.exec(snapshot.snapshot)?.[1]
			if (password === undefined)
				return yield* new ShotsError({ message: `no password field in:\n${snapshot.snapshot}` })
			// The agent waits on the answer, which nobody gives: it is let go when the pictures are taken.
			yield* agent("fill", { tab: signIn.tab, ref: password, text: "correct horse" }).pipe(
				Effect.ignore,
				Effect.forkScoped,
			)
			const question = yield* windows.pipe(
				Effect.flatMap((all) => {
					const asked = all.find((each) => !before.has(each.id))
					return asked === undefined
						? Effect.fail(
								new ShotsError({ message: "Bark never asked about the password field" }),
							)
						: Effect.succeed(asked)
				}),
				Effect.retry({ schedule: Schedule.spaced("300 millis"), times: 30 }),
			)
			const frame = (yield* windows).find((each) => each.id === windowId)
			if (frame === undefined)
				return yield* new ShotsError({ message: "Bark's window is not on screen" })
			const asked = {
				width: question.width - 2 * ASK_INSET,
				height: question.height - 2 * ASK_INSET,
			}
			for (const scheme of SCHEMES) {
				yield* inMain(
					`nativeTheme.themeSource = ${JSON.stringify(scheme)}; return true`,
					Schema.Boolean,
				)
				yield* Effect.sleep("700 millis")
				yield* photograph(windowId, `ask-${scheme}`, {
					x: (question.x - frame.x + ASK_INSET) * 2,
					y: (question.y - frame.y + ASK_INSET) * 2,
					width: asked.width * 2,
					height: asked.height * 2,
				})
			}
			sizes.ask = asked
			yield* fs.writeFileString(SIZES_FILE, `${JSON.stringify(sizes, null, "\t")}\n`)
		})

	const socket = yield* discover(profile).pipe(
		Effect.retry({ schedule: Schedule.spaced("200 millis"), times: 50 }),
	)
	yield* makeClient.pipe(Effect.flatMap(asAgent), Effect.provide(protocolLayer(socket)))
	yield* inMain(`setTimeout(() => app.quit(), 50); return true`, Schema.Boolean)
	yield* Console.log(`Bark's pictures are in ${OUT_DIR}`)
})

shots.pipe(
	Effect.scoped,
	Effect.provide(
		Sites.layer.pipe(
			Layer.provideMerge(
				Layer.mergeAll(
					NodeServices.layer,
					NodeHttpClient.layerFetch,
					Socket.layerWebSocketConstructorGlobal,
				),
			),
		),
	),
	NodeRuntime.runMain,
)
