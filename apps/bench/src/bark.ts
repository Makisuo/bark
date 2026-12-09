/**
 * Bark under test: this workspace's build, started in a fresh profile with its DevTools ports open, and
 * driven the way a person drives it. Commands go in through the UI's own bridge (`window.bark.send`, what
 * a click in the sidebar sends) or as real mouse events on the UI's view, never over the agent control
 * socket: a tab an agent drives stays in the window and keeps rendering, which is not what a person's tabs
 * do.
 */
import {
	BrowserState,
	DEFAULT_PROFILE_ID,
	PRESET_THEMES,
	ProfileIcon,
	ProfileId,
	ShellCommand,
} from "@bark/protocol"
import { Data, Deferred, Effect, FileSystem, Option, PubSub, Schedule, Schema, Scope, Stream } from "effect"
import { HttpClient, HttpClientResponse } from "effect/http"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { createRequire } from "node:module"
import { join } from "node:path"
import { encodeSavedProfiles, profileDir } from "../../shell/src/profiles.ts"
import { savedIntro, savedTabs } from "../../shell/src/saved.ts"
import { type Cdp, CdpError, type CdpEvent, type CdpParams, connect, evaluate } from "./cdp.ts"
import { MAIN_PROBE, PAGE_BINDING, PAGE_PROBE, UI_BINDING, UI_PROBE } from "./probes.ts"

export const SHELL_DIR = join(import.meta.dirname, "../../shell")
const STARTUP_TIMEOUT = "30 seconds"
/** How long a step may take to show before it counts as missed. */
const STEP_TIMEOUT_MS = 3000
const STEP_TIMEOUT = `${STEP_TIMEOUT_MS} millis` as const

export class BenchError extends Data.TaggedError("BenchError")<{ readonly message: string }> {}

/** A profile as a run starts with it: its name, and its Favorites and Pinned tabs, which come back asleep. */
export interface SeedProfile {
	readonly name: string
	readonly favorites: ReadonlyArray<string>
	readonly pinned: ReadonlyArray<string>
}

export type PageEvent = "visible" | "shown" | "paint"

/** When something showed, on the bench's clock (`performance.now()`), or `null` when it never did. */
export type Arrival = Effect.Effect<number | null>

export interface Bark {
	readonly send: (command: ShellCommand) => Effect.Effect<void, CdpError>
	readonly state: Effect.Effect<BrowserState, BenchError | CdpError>
	/** Waits until the state the UI has passes `ready`. */
	readonly until: (
		label: string,
		ready: (state: BrowserState) => boolean,
	) => Effect.Effect<BrowserState, BenchError | CdpError>
	/**
	 * Waits until every one of the URLs is open in a tab that has loaded. It asks the UI for that alone,
	 * not for the whole state, so the asking costs the UI's frames next to nothing.
	 */
	readonly loaded: (urls: ReadonlyArray<string>) => Effect.Effect<void, BenchError | CdpError>
	/** Clicks the middle of the UI's element `selector`, scrolling it into view first. */
	readonly click: (selector: string) => Effect.Effect<void, BenchError | CdpError>
	/** Scrolls the wheel over the UI's element `selector` by `deltaY` CSS pixels. */
	readonly wheel: (selector: string, deltaY: number) => Effect.Effect<void, BenchError | CdpError>
	/** Starts waiting for the UI's frame that first has `selector` in it. */
	readonly painted: (selector: string) => Effect.Effect<Arrival, CdpError>
	/**
	 * Starts waiting for the page at `url` to learn it is on screen (`visible`), draw its next frame after
	 * that (`shown`), or first paint (`paint`).
	 */
	readonly shown: (url: string, kind: PageEvent) => Effect.Effect<Arrival>
	/**
	 * Runs `run` while recording the UI's frames and the main process's stalls, under Chromium's tracing:
	 * the frames its compositor presented or dropped alone, or with `detailed` everything a look at where
	 * the time went needs (and much slower). The trace comes back as JSON, which Perfetto opens.
	 */
	readonly record: <A, E, R>(
		run: Effect.Effect<A, E, R>,
		detailed: boolean,
	) => Effect.Effect<
		{
			readonly result: A
			readonly frames: ReadonlyArray<number>
			/** How many states the shell sent the UI, and how big the last one is as JSON, in bytes. */
			readonly states: { readonly sent: number; readonly bytes: number }
			readonly stalls: ReadonlyArray<number>
			readonly trace: string
		},
		E | CdpError,
		R
	>
	/** The process the UI's view renders in, to find its frames in a trace. */
	readonly uiPid: number
	/** When Bark was started, on the bench's clock (`performance.now()`). */
	readonly startedAt: number
	/**
	 * Runs `run` under the CPU profilers of the UI's renderer and the main process, and gives back their
	 * profiles as `.cpuprofile` JSON, which Chrome's DevTools and speedscope open.
	 */
	readonly profile: <A, E, R>(
		run: Effect.Effect<A, E, R>,
	) => Effect.Effect<{ readonly result: A; readonly ui: string; readonly main: string }, E | CdpError, R>
	/** The time of 120 frames of the UI while nothing happens, to tell the display's refresh rate. */
	readonly idleFrames: Effect.Effect<ReadonlyArray<number>, BenchError | CdpError>
	/** The renderer processes and the memory of every Bark process, in MB. */
	readonly processes: Effect.Effect<{ readonly renderers: number; readonly memoryMb: number }, BenchError>
}

const Numbers = Schema.Array(Schema.Finite)
/** BOUNDARY: what the UI's probe gives back when it stops recording. */
const Stopped = Schema.Struct({ frames: Numbers, states: Schema.Finite, bytes: Schema.Finite })
const Point = Schema.NullOr(Schema.Tuple([Schema.Finite, Schema.Finite]))
const encodeCommand = Schema.encodeSync(ShellCommand)
const decodeState = Schema.decodeUnknownEffect(BrowserState)

/** What a detailed trace records: enough for Perfetto to show where each frame's time went. */
const DETAILED_CATEGORIES = [
	"devtools.timeline",
	"disabled-by-default-devtools.timeline",
	"disabled-by-default-devtools.timeline.frame",
	"toplevel",
	"blink",
	"cc",
	"viz",
	"gpu",
	"benchmark",
	"input",
	"v8.execute",
]

/** BOUNDARY: `Runtime.bindingCalled`'s params, and what the page probe sends through it. */
const BindingCalled = Schema.Struct({ name: Schema.String, payload: Schema.String })
const decodeBinding = Schema.decodeUnknownOption(BindingCalled)
const PageReport = Schema.fromJsonString(Schema.Struct({ kind: Schema.String, url: Schema.String }))
const decodePageReport = Schema.decodeUnknownOption(PageReport)

/** BOUNDARY: `Target.attachedToTarget`'s params. */
const AttachedToTarget = Schema.Struct({
	sessionId: Schema.String,
	targetInfo: Schema.Struct({ type: Schema.String, url: Schema.String }),
	waitingForDebugger: Schema.Boolean,
})
const decodeAttached = Schema.decodeUnknownOption(AttachedToTarget)

/** BOUNDARY: one of Chromium's `/json/list` targets. */
const Target = Schema.Struct({ type: Schema.String, url: Schema.String, webSocketDebuggerUrl: Schema.String })

/**
 * Bark's renderers and the memory of all its processes, from `ps -A -o pid=,ppid=,rss=,command=`: the
 * process `root` and every process under it.
 */
export const processTree = (listing: string, root: number) => {
	const rows = listing.split("\n").flatMap((line) => {
		const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/.exec(line)
		return match === null
			? []
			: [
					{
						pid: Number(match[1]),
						ppid: Number(match[2]),
						rss: Number(match[3]),
						command: match[4] ?? "",
					},
				]
	})
	const inTree = new Set([root])
	// Parents come before children in pid order only by chance, so this goes round until nothing joins.
	for (let grew = true; grew;) {
		grew = false
		for (const row of rows)
			if (!inTree.has(row.pid) && inTree.has(row.ppid)) {
				inTree.add(row.pid)
				grew = true
			}
	}
	const mine = rows.filter((row) => inTree.has(row.pid))
	return {
		renderers: mine.filter((row) => row.command.includes("--type=renderer")).length,
		memoryMb: Math.round(mine.reduce((sum, row) => sum + row.rss, 0) / 1024),
	}
}

/** Writes the profiles a run starts with: `profiles.json`, and each one's `sidebar.json`. */
const seed = Effect.fn("Bark.seed")(function* (dir: string, profiles: ReadonlyArray<SeedProfile>) {
	const fs = yield* FileSystem.FileSystem
	yield* fs.writeFileString(join(dir, savedIntro.name), savedIntro.write({ played: true }))
	const metas = profiles.map((profile, index) => ({
		id: index === 0 ? DEFAULT_PROFILE_ID : ProfileId.make(`bench-${index}`),
		name: profile.name,
		themeId: (PRESET_THEMES[index % PRESET_THEMES.length] ?? PRESET_THEMES[0])?.id,
		icon: ProfileIcon.cases.Glyph.make({ name: "home" }),
		profile,
	}))
	const listed = metas.flatMap(({ id, name, themeId, icon }) =>
		themeId === undefined ? [] : [{ id, name, themeId, icon }],
	)
	if (listed[0] !== undefined)
		yield* fs.writeFileString(
			join(dir, "profiles.json"),
			encodeSavedProfiles({ profiles: listed, active: listed[0].id }),
		)
	for (const { id, profile } of metas) {
		const own = profileDir(dir, id)
		yield* fs.makeDirectory(own, { recursive: true })
		yield* fs.writeFileString(
			join(own, savedTabs.name),
			savedTabs.write([
				...profile.favorites.map((url) => ({ url, zone: "Favorite" as const })),
				...profile.pinned.map((url) => ({ url, zone: "Pinned" as const })),
			]),
		)
	}
})

/**
 * The first group of the first line on `stream` that matches `pattern`. The stream is read to its end
 * in the scope, so the process writing it never blocks on a full pipe.
 */
const firstMatch = Effect.fn("Bark.firstMatch")(function* <E>(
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
			duration: STARTUP_TIMEOUT,
			orElse: () =>
				Effect.fail(
					new BenchError({ message: `Nothing on the process's output matched ${pattern}` }),
				),
		}),
	)
})

/** The UI's view, and Chromium's endpoint for the browser, once Bark has opened them. */
const findTargets = Effect.fn("Bark.findTargets")(function* (profile: string) {
	const fs = yield* FileSystem.FileSystem
	const http = yield* HttpClient.HttpClient
	return yield* Effect.gen(function* () {
		// Chromium writes the port it took, and the browser's path, once its DevTools server is up.
		const [port, browserPath] = (yield* fs.readFileString(join(profile, "DevToolsActivePort"))).split(
			"\n",
		)
		if (port === undefined || browserPath === undefined)
			return yield* new BenchError({ message: "no port yet" })
		const targets = yield* http
			.get(`http://127.0.0.1:${port}/json/list`)
			.pipe(Effect.flatMap(HttpClientResponse.schemaBodyJson(Schema.Array(Target))))
		const ui = targets.find((target) => target.type === "page" && target.url.endsWith("/index.html"))
		if (ui === undefined) return yield* new BenchError({ message: "the UI has not loaded yet" })
		return { ui: ui.webSocketDebuggerUrl, browser: `ws://127.0.0.1:${port}${browserPath.trim()}` }
	}).pipe(
		Effect.retry({ schedule: Schedule.spaced("100 millis") }),
		Effect.timeoutOrElse({
			duration: STARTUP_TIMEOUT,
			orElse: () => Effect.fail(new BenchError({ message: "Bark's UI did not come up" })),
		}),
	)
})

/** Starts Bark in a fresh profile seeded with `profiles`, for the length of the scope. */
export const launch = Effect.fn("Bark.launch")(function* (profiles: ReadonlyArray<SeedProfile>) {
	const fs = yield* FileSystem.FileSystem
	const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
	const dir = yield* fs.makeTempDirectoryScoped({ prefix: "bark-bench-" })
	yield* seed(dir, profiles)

	// BOUNDARY: `electron`'s main export is the path to its binary.
	const electron = String(createRequire(join(SHELL_DIR, "package.json"))("electron"))
	const startedAt = performance.now()
	const child = yield* spawner.spawn(
		ChildProcess.make(
			electron,
			[
				SHELL_DIR,
				"--remote-debugging-port=0",
				"--inspect=0",
				"--disable-backgrounding-occluded-windows",
			],
			{
				env: { BARK_PROFILE_DIR: dir, BARK_CONTROL: "0", BARK_WINDOW: "" },
				extendEnv: true,
				stdout: "ignore",
			},
		),
	)
	const inspector = yield* firstMatch(child.stderr, /Debugger listening on (ws:\/\/\S+)/)
	const targets = yield* findTargets(dir)
	const ui = yield* connect(targets.ui)
	const browser = yield* connect(targets.browser)
	const main = yield* connect(inspector)

	// The UI: its probe, and the binding it calls back on.
	yield* ui.send("Runtime.enable", {})
	yield* ui.send("Runtime.addBinding", { name: UI_BINDING })
	yield* evaluate(ui, UI_PROBE, Schema.Boolean)
	yield* evaluate(main, MAIN_PROBE, Schema.Boolean)
	yield* evaluate(main, "globalThis.__bench.front()", Schema.Boolean)
	const uiPid = yield* evaluate(main, "globalThis.__bench.uiPid()", Schema.Finite).pipe(
		Effect.filterOrFail(
			(pid) => pid > 0,
			() => new BenchError({ message: "No renderer process for the UI's view" }),
		),
	)

	const scope = yield* Scope.Scope
	const paints = new Map<string, Deferred.Deferred<number>>()
	const pageWaiters = new Set<{ url: string; kind: string; arrived: Deferred.Deferred<number> }>()

	const onUiEvent = (event: CdpEvent) =>
		Effect.gen(function* () {
			if (event.method !== "Runtime.bindingCalled") return
			const call = decodeBinding(event.params)
			if (Option.isNone(call) || call.value.name !== UI_BINDING) return
			const waiting = paints.get(call.value.payload)
			paints.delete(call.value.payload)
			if (waiting !== undefined) yield* Deferred.succeed(waiting, performance.now())
		})

	/** A page attached as it opens: it runs its probe before anything else, then goes on. */
	const onAttached = (params: unknown) =>
		Effect.gen(function* () {
			const attached = decodeAttached(params)
			if (Option.isNone(attached)) return
			const { sessionId, targetInfo, waitingForDebugger } = attached.value
			const probed = targetInfo.type === "page" && !targetInfo.url.startsWith("file:")
			// A page held at its start answers nothing until it goes on, so these are sent together, in
			// order: the binding and the probe are in place before its first document runs. A page already
			// running gets the probe now as well.
			yield* Effect.all(
				[
					...(probed
						? [
								// The binding's calls come as `Runtime.bindingCalled`, which needs the domain on.
								browser.send("Runtime.enable", {}, sessionId),
								// Without the Page domain on, scripts for new documents are kept but never run.
								browser.send("Page.enable", {}, sessionId),
								browser.send("Runtime.addBinding", { name: PAGE_BINDING }, sessionId),
								browser.send(
									"Page.addScriptToEvaluateOnNewDocument",
									{ source: PAGE_PROBE },
									sessionId,
								),
							]
						: []),
					waitingForDebugger
						? browser.send("Runtime.runIfWaitingForDebugger", {}, sessionId)
						: probed
							? browser.send("Runtime.evaluate", { expression: PAGE_PROBE }, sessionId)
							: Effect.void,
				],
				{ concurrency: "unbounded", discard: true },
			)
		}).pipe(Effect.ignore)

	const onBrowserEvent = (event: CdpEvent) =>
		Effect.gen(function* () {
			if (event.method === "Target.attachedToTarget")
				return yield* Effect.forkIn(onAttached(event.params), scope)
			if (event.method !== "Runtime.bindingCalled") return
			const call = decodeBinding(event.params)
			if (Option.isNone(call) || call.value.name !== PAGE_BINDING) return
			const report = decodePageReport(call.value.payload)
			if (Option.isNone(report)) return
			const now = performance.now()
			for (const waiter of pageWaiters)
				if (waiter.url === report.value.url && waiter.kind === report.value.kind) {
					pageWaiters.delete(waiter)
					yield* Deferred.succeed(waiter.arrived, now)
				}
		})

	// Subscribed before anything is asked, so no event an answer sets off can come before the listener.
	const listen = (cdp: Cdp, on: (event: CdpEvent) => Effect.Effect<unknown>) =>
		PubSub.subscribe(cdp.events).pipe(
			Effect.flatMap((events) =>
				Stream.fromSubscription(events).pipe(Stream.runForEach(on), Effect.forkScoped),
			),
		)
	yield* listen(ui, onUiEvent)
	yield* listen(browser, onBrowserEvent)
	yield* browser.send("Target.setAutoAttach", {
		autoAttach: true,
		waitForDebuggerOnStart: true,
		flatten: true,
		filter: [{ type: "page", exclude: false }],
	})

	/** When `arrived` came; `null` past the step's time, when `forget` stops waiting for it. */
	const arrival = (arrived: Deferred.Deferred<number>, forget: () => void): Arrival =>
		Deferred.await(arrived).pipe(
			Effect.timeoutOrElse({ duration: STEP_TIMEOUT, orElse: () => Effect.succeed(null) }),
			Effect.ensuring(Effect.sync(forget)),
		)

	let tokens = 0
	const painted = (selector: string) =>
		Effect.gen(function* () {
			const token = `t${++tokens}`
			const arrived = yield* Deferred.make<number>()
			paints.set(token, arrived)
			yield* evaluate(
				ui,
				`window.__bench.when(${JSON.stringify(selector)}, ${JSON.stringify(token)}, ${STEP_TIMEOUT_MS})`,
				Schema.Unknown,
			)
			// @effect-diagnostics-next-line returnEffectInGen:off -- an `Arrival` is awaited after the step it waits on.
			return arrival(arrived, () => paints.delete(token))
		})

	const shown = (url: string, kind: PageEvent) =>
		Effect.gen(function* () {
			const arrived = yield* Deferred.make<number>()
			const waiter = { url, kind, arrived }
			pageWaiters.add(waiter)
			// @effect-diagnostics-next-line returnEffectInGen:off -- an `Arrival` is awaited after the step it waits on.
			return arrival(arrived, () => pageWaiters.delete(waiter))
		})

	const state = evaluate(ui, "window.__bench.state", Schema.Unknown).pipe(
		Effect.flatMap((encoded) =>
			decodeState(encoded).pipe(
				Effect.mapError(
					(cause) => new BenchError({ message: `The UI's state did not decode: ${cause.message}` }),
				),
			),
		),
	)

	/** What the tabs were the last time `until` looked, to say what it was still waiting on. */
	const summary = (seen: BrowserState | undefined) =>
		seen === undefined
			? "no state"
			: seen.tabs.map((tab) => `${tab.zone} ${tab.url}${tab.loading ? " (loading)" : ""}`).join(", ")

	const until = (label: string, ready: (state: BrowserState) => boolean) => {
		let seen: BrowserState | undefined
		return state.pipe(
			Effect.tap((latest) => Effect.sync(() => (seen = latest))),
			Effect.filterOrFail(ready, () => new BenchError({ message: `Timed out waiting for ${label}` })),
			Effect.retry({
				schedule: Schedule.spaced("50 millis"),
				while: (error) => error._tag === "BenchError",
			}),
			Effect.timeoutOrElse({
				duration: "60 seconds",
				orElse: () =>
					Effect.fail(
						new BenchError({
							message: `Timed out waiting for ${label}; the tabs: ${summary(seen)}`,
						}),
					),
			}),
		)
	}

	const loaded = (urls: ReadonlyArray<string>) =>
		evaluate(ui, `window.__bench.loaded(${JSON.stringify(urls)})`, Schema.Boolean).pipe(
			Effect.filterOrFail(
				(done) => done,
				() => new BenchError({ message: `Timed out waiting for ${urls.length} tabs to load` }),
			),
			Effect.retry({
				schedule: Schedule.spaced("100 millis"),
				while: (error) => error._tag === "BenchError",
			}),
			Effect.timeoutOrElse({
				duration: "60 seconds",
				orElse: () => until(`${urls.length} tabs to load`, () => false),
			}),
			Effect.asVoid,
		)

	const center = (selector: string) =>
		evaluate(ui, `window.__bench.center(${JSON.stringify(selector)})`, Point).pipe(
			Effect.filterOrFail(
				(point) => point !== null,
				() => new BenchError({ message: `Nothing in the UI matches ${selector}` }),
			),
		)

	const mouse = (type: string, [x, y]: readonly [number, number], extra: CdpParams = {}) =>
		ui.send("Input.dispatchMouseEvent", { type, x, y, ...extra })

	const click = (selector: string) =>
		Effect.gen(function* () {
			const point = yield* center(selector)
			yield* mouse("mouseMoved", point)
			yield* mouse("mousePressed", point, { button: "left", buttons: 1, clickCount: 1 })
			yield* mouse("mouseReleased", point, { button: "left", buttons: 0, clickCount: 1 })
		})

	const wheel = (selector: string, deltaY: number) =>
		Effect.gen(function* () {
			const point = yield* center(selector)
			yield* mouse("mouseWheel", point, { deltaX: 0, deltaY })
		})

	/** BOUNDARY: a CPU profile is written to a file as it came, for DevTools to read. */
	const Profile = Schema.Struct({ profile: Schema.Unknown })
	const profile = <A, E, R>(run: Effect.Effect<A, E, R>) =>
		Effect.gen(function* () {
			for (const cdp of [ui, main]) {
				yield* cdp.send("Profiler.enable", {})
				yield* cdp.send("Profiler.setSamplingInterval", { interval: 100 })
				yield* cdp.send("Profiler.start", {})
			}
			const result = yield* run
			const [uiProfile, mainProfile] = yield* Effect.forEach([ui, main], (cdp) =>
				cdp.call("Profiler.stop", {}, Profile),
			)
			return {
				result,
				ui: JSON.stringify(uiProfile?.profile),
				main: JSON.stringify(mainProfile?.profile),
			}
		})

	/** BOUNDARY: `Tracing.tracingComplete` and `IO.read`, as Chromium sends them. */
	const TracingComplete = Schema.Struct({ stream: Schema.String })
	const decodeComplete = Schema.decodeUnknownOption(TracingComplete)
	const Chunk = Schema.Struct({
		data: Schema.String,
		eof: Schema.Boolean,
		base64Encoded: Schema.optionalKey(Schema.Boolean),
	})
	const trace = <A, E, R>(run: Effect.Effect<A, E, R>, detailed: boolean) =>
		Effect.scoped(
			Effect.gen(function* () {
				const done = yield* Deferred.make<string>()
				const events = yield* PubSub.subscribe(browser.events)
				yield* Stream.fromSubscription(events).pipe(
					Stream.runForEach((event) => {
						const complete =
							event.method === "Tracing.tracingComplete"
								? decodeComplete(event.params)
								: Option.none()
						return Option.isSome(complete)
							? Deferred.succeed(done, complete.value.stream)
							: Effect.void
					}),
					Effect.forkScoped,
				)
				yield* browser.send("Tracing.start", {
					transferMode: "ReturnAsStream",
					traceConfig: {
						// `PipelineReporter`, each frame of each compositor and what became of it, is in `benchmark`.
						includedCategories: detailed ? DETAILED_CATEGORIES : ["benchmark"],
					},
				})
				const result = yield* run.pipe(
					Effect.onError(() => browser.send("Tracing.end", {}).pipe(Effect.ignore)),
				)
				yield* browser.send("Tracing.end", {})
				const stream = yield* Deferred.await(done).pipe(
					Effect.timeoutOrElse({
						duration: "60 seconds",
						orElse: () => Effect.fail(new CdpError({ message: "The trace never came" })),
					}),
				)
				const parts: Array<string> = []
				for (let eof = false; !eof;) {
					const chunk = yield* browser.call("IO.read", { handle: stream, size: 1 << 20 }, Chunk)
					parts.push(
						chunk.base64Encoded === true
							? Buffer.from(chunk.data, "base64").toString()
							: chunk.data,
					)
					eof = chunk.eof
				}
				yield* browser.send("IO.close", { handle: stream })
				return { result, trace: parts.join("") }
			}),
		)

	const record = <A, E, R>(run: Effect.Effect<A, E, R>, detailed: boolean) =>
		Effect.gen(function* () {
			yield* evaluate(ui, "window.__bench.start()", Schema.Unknown)
			yield* evaluate(main, "globalThis.__bench.start()", Schema.Unknown)
			const { result, trace: traced } = yield* trace(run, detailed)
			const { frames, states, bytes } = yield* evaluate(ui, "window.__bench.stop()", Stopped)
			const stalls = yield* evaluate(main, "globalThis.__bench.stop()", Numbers)
			return { result, frames, states: { sent: states, bytes }, stalls, trace: traced }
		})

	const processes = spawner.string(ChildProcess.make("ps", ["-A", "-o", "pid=,ppid=,rss=,command="])).pipe(
		Effect.map((listing) => processTree(listing, child.pid)),
		Effect.mapError((cause) => new BenchError({ message: `ps failed: ${cause.message}` })),
	)

	const bark: Bark = {
		send: (command) =>
			evaluate(ui, `window.bark.send(${JSON.stringify(encodeCommand(command))})`, Schema.Unknown).pipe(
				Effect.asVoid,
			),
		state,
		until,
		loaded,
		click,
		wheel,
		painted,
		shown,
		record,
		profile,
		uiPid,
		startedAt,
		idleFrames: evaluate(ui, "window.__bench.refresh()", Numbers).pipe(
			Effect.filterOrFail(
				(times) => times.length > 60,
				() =>
					new BenchError({
						message:
							"The UI draws no frames: its window is hidden or covered (is the screen locked?)",
					}),
			),
		),
		processes,
	}
	yield* until("the shell's first state", () => true)
	return bark
})
