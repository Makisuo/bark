/**
 * The smoke run's checks of Bark on Rune (`bun run dev --smoke`): the first launch, the window's input,
 * a reader's view of it, the pages' engines and the windows they open, against the real native process.
 * Only the smoke run's entry point provides them (`macos/smoke.ts`); a run of the browser meets them
 * through `SmokeSeam`, and the shipped shell carries none of this.
 *
 * Every wait is for something the run says has happened: a patch of a tree, a line from the native
 * process, a change of the browser's state. Nothing sleeps for a while in the hope that it has. Only what
 * the native side or a page is asked for, which says nothing when it changes (whether a page is drawn, what
 * a reader meets, a page's script), is asked again until it answers.
 */
import { forEachEvent, type Page, UiHost } from "@bark/engine"
import { Channel, LinkReport, ModManifest, ShellCommand } from "@bark/protocol"
import type { Patch } from "@bark/ui/rune/Host"
import { offscreenInput } from "@bark/ui/rune/offscreen"
import { Done, Heard, nameOf, reading, type Reading } from "@bark/ui/rune/Reader"
import { replayInput } from "@bark/ui/rune/replay"
import { RuneLine } from "@bark/ui/rune/Lines"
import { Deferred, Effect, Layer, Option, Schedule, Schema } from "effect"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { appDirectory } from "../app-directory.ts"
import { Browser } from "../browser.ts"
import { checkAgent } from "../engine/trial/agent.ts"
import { checkDownloads } from "../engine/trial/downloads.ts"
import {
	checkFileUpload,
	checkLeavePage,
	checkPermissionPrompts,
	checkScreenSharing,
	checkPrint,
} from "../engine/trial/features.ts"
import { POPUP_CHECK_EXTENSION } from "../engine/trial/extension-fixture.ts"
import { checkFreezing } from "../engine/trial/freezing.ts"
import { fuzzHost } from "../engine/trial/fuzz.ts"
import { fuzzOptions } from "../engine/trial/fuzz-options.ts"
import { watchLateness, watchStalls } from "../engine/trial/invariants.ts"
import { SMOKE_CHECKS, type SmokeCheck, smokeOptions } from "../engine/trial/smoke-options.ts"
import {
	checkContentBlocking,
	checkCookieSync,
	checkDevices,
	checkEarlyPopup,
	checkElectronSignIns,
	checkExtensionPopup,
	checkExtensionSidePanel,
	checkPageKeptKeys,
	checkPageKeys,
	checkLinkMenu,
	checkPageMenu,
	checkPages,
	checkPasskeys,
	checkRendererGone,
	checkScrolledDraw,
	checkStopLoading,
	checkWidevine,
	checkWidevineHandoff,
	type KeptKeysUnchecked,
	type Menus,
	type PageClick,
	type PageKey,
	pickModItem,
} from "../engine/trial/pages.ts"
import { acceptPages, reportChecked, reportChecking } from "../engine/trial/window.ts"
import { SmokeSeam, type SmokeLaunch, type SmokeProbe } from "../rune/SmokeSeam.ts"
import { encodeLine } from "@bark/ui/rune/Wire"

/** How long anything a check waits for may take. */
const PATIENCE = "10 seconds"

/**
 * How the run's input reaches Rune (`BARK_RUNE_INPUT`, `trial/launcher.ts`): replayed against Rune's own
 * layout off screen (`offscreen`), or pressed through AppKit.
 */
const offscreen = process.env.BARK_RUNE_INPUT === "offscreen"

/**
 * How many times the intro and onboarding are played over (`BARK_RUNE_MOTION_RUNS`, 1 to 20), alternating
 * a skip and a whole playback.
 */
const motionRuns = Math.min(
	20,
	Math.max(1, Number.parseInt(process.env.BARK_RUNE_MOTION_RUNS ?? "1", 10) || 1),
)

/** Whether a shell part has the class `name`. */
const hasClass = (item: Patch["put"][number], name: string) => item.attrs.class?.split(" ").includes(name)

const decodeLinkReport = Schema.decodeUnknownOption(LinkReport)

/** The checks for one run of the browser. */
const attach = (launch: SmokeLaunch): SmokeProbe => {
	/** Settled each time something the checks look at changes, and made anew. */
	let changed = Deferred.makeUnsafe<void>()
	const notify = () => {
		const done = changed
		changed = Deferred.makeUnsafe<void>()
		Deferred.doneUnsafe(done, Effect.void)
	}
	/** Waits until `ready` holds, looking again as each thing it may look at changes. */
	const until = (ready: () => boolean, what: string = ready.toString()) =>
		Effect.gen(function* () {
			for (;;) {
				const next = changed
				if (ready()) return
				yield* Deferred.await(next)
			}
		}).pipe(
			Effect.timeout(PATIENCE),
			Effect.tapError(() => Effect.sync(() => console.error("Timed out", what, toast))),
		)

	// The shell's parts the checks press, as its patches put them.
	let logSession = 0
	let compact = 0
	let openFocus = 0
	let engineTab = 0
	/**
	 * Every row drawn now with the check site's title, oldest first: the check site's other tabs share it,
	 * and once the newest goes, the one left is the check site's own (`engineTab`).
	 */
	const engineRows: Array<number> = []
	let plus = 0
	let siteControls = 0
	let extensionButton = 0
	let newTab = 0
	let grain = ""
	let scheme = ""
	let rows = 0
	let receivedIcon = false
	/** What the toast is doing, as the native side says (`Toast.swift`'s probe). */
	let toast = ""
	/** What Rune's view heard of each pointer move (`testHover`). */
	const hovered: Array<string> = []
	/** What the native process read of a window for a reader, by the request's number (`Reader.swift`). */
	const axAnswers = new Map<number, string>()
	/** Frames of the sidebar's slide heard. */
	let sidebarFrames = 0
	/** The views each window last stacked, back to front. */
	const stacks = new Map<number, ReadonlyArray<number>>()
	let secondaryWindow: number | undefined
	/** The shell's tree laid out by Rune off screen, for where its parts are. */
	const layout = offscreenInput(launch.binary)
	/** Each document's presses replayed off screen, in an offscreen run. */
	const replays = new Map<number, ReturnType<typeof replayInput>>()
	const engineCheck = launch.browserEngine.name + " · Engine check"

	const shellPatch = (patch: Patch) => {
		layout.update(patch)
		for (const id of patch.drop) if (engineRows.includes(id)) engineRows.splice(engineRows.indexOf(id), 1)
		for (const item of patch.put) {
			if (hasClass(item, "new-button")) plus = item.id
			if (hasClass(item, "new-tab")) newTab = item.id
			if (hasClass(item, "site-controls-button")) siteControls = item.id
			// The popup's extension alone: the one with a side panel has a button too.
			if (hasClass(item, "extension-action") && item.attrs.label?.startsWith(POPUP_CHECK_EXTENSION))
				extensionButton = item.id
			// The example mod's own parts (`packages/mod-ui/examples/focus`), which name themselves.
			if (item.attrs.label === "Log focus session, 1 / 4") compact = item.id
			if (item.attrs.label === "Open Track focus sessions") openFocus = item.id
			if (item.attrs.label === "Log session") logSession = item.id
			// The check site's tab, by the title its page has (`check.html`).
			const at = engineRows.indexOf(item.id)
			if (at !== -1) engineRows.splice(at, 1)
			if (item.attrs.label === engineCheck) engineRows.push(item.id)
			if (item.attrs.grain) grain = item.attrs.grain
			if (item.attrs.scheme) scheme = item.attrs.scheme
			if (item.attrs.virtual) rows = item.children.length
		}
		engineTab = engineRows.at(-1) ?? 0
		notify()
	}

	const run = Effect.gen(function* () {
		const browser = yield* Browser
		yield* Effect.acquireRelease(
			Effect.sync(() => browser.onChange(notify)),
			(stop) => Effect.sync(stop),
		)
		const { write, ask } = launch
		/** The checks asked for alone (`--only`), or none when every check is made. */
		const some = smokeOptions(process.env)
		const windowId = launch.windowId()
		const document = (id: number | undefined) => (id === undefined ? undefined : launch.document(id))
		/** Presses a document's part as the run's input goes: replayed off screen, or through AppKit. */
		const pressIn = (id: number) => {
			const doc = launch.document(id)
			if (!doc) throw new Error("Missing Rune document " + id)
			const replay = replays.get(id)?.attach(doc)
			return {
				doc,
				click: (name: string) => (replay ? replay.click(name) : doc.click(name)),
				step: (name: string) => (replay ? replay.step(name) : doc.step(name)),
				check: (name: string) => (replay ? replay.check(name) : doc.check(name)),
			}
		}
		const welcomeId = launch.overlayId()
		if (welcomeId === undefined) return yield* Effect.die("Missing first-launch overlay")
		const welcome = pressIn(welcomeId)
		const intro = welcome.doc
		// The intro may be past Building by the time the shell is up: it is looked for among the phases it
		// has been in, not only the one it is in.
		yield* until(() => intro.introReached("Building"))
		// A run of some checks alone skips to onboarding, and plays nothing over, on its way to them.
		if (some !== undefined) intro.key("Escape")
		else {
			yield* until(() => intro.introPhase() === "Invitation")
			welcome.click("Continue to setup")
		}
		yield* until(() => intro.find("Get Started") !== undefined)
		welcome.click("Share anonymous usage")
		yield* until(() => intro.find("Share anonymous usage", false) !== undefined)
		welcome.click("Get Started")
		yield* until(() => !browser.state().usageSharing && intro.find("Dusk") !== undefined)
		welcome.click("Dusk")
		yield* until(() => {
			const state = browser.state()
			return state.themes.find((t) => t.id === state.themeId)?.name === "Dusk"
		})
		welcome.click("Continue")
		yield* until(() => intro.find("Not Now") !== undefined)
		welcome.click("Not Now")
		yield* until(() => intro.introPhase() === "Returning")
		yield* until(() => intro.introPhase() === "Opening")
		yield* until(() => intro.introPhase() === "")
		// Alternate keyboard skips and full playback, then interrupt each onboarding replay.
		for (let played = 0; played < (some === undefined ? motionRuns : 0); played++) {
			const mark = intro.introMark()
			browser.runUserAction("PlayIntro", "Ui")
			yield* until(() => intro.introReached("Building", mark))
			if (played % 2 === 0) intro.key("Escape")
			else yield* until(() => intro.introPhase() === "Opening")
			yield* until(() => intro.introPhase() === "")
			const shown = intro.introMark()
			browser.runUserAction("ShowOnboarding", "Ui")
			yield* until(() => intro.introReached("Building", shown))
			if (offscreen) intro.key("Escape")
			else welcome.click("intro")
			yield* until(() => intro.find("Get Started") !== undefined)
			intro.key("Enter")
			yield* until(() => intro.find("Dusk") !== undefined)
			browser.run(ShellCommand.cases.CloseOverlay.make({}))
			yield* until(() => intro.introPhase() === "")
		}
		if (some === undefined)
			console.log(
				"Native first launch, privacy, theme, Not Now, eye reveal, replay and onboarding skip passed",
			)
		yield* acceptPages()
		yield* until(() => engineTab !== 0, "the check site's tab")
		const id = browser.activeTabId()
		const page = id && browser.contentsOf(id)
		const pagesName = launch.browserEngine.name
		if (!page || (yield* page.run("document.querySelector('h1').textContent")) !== pagesName)
			return yield* Effect.die("Missing engine page in the Rune shell")
		yield* until(() => receivedIcon, "the profile's favicon")
		console.log("Native profile favicon delivered to Rune")
		/**
		 * A press goes to the engine of the page pressed, with its tag, as everything sent to its pages does.
		 * The page pressed is the tab in front, whose engine the trial names when there are two; any other is
		 * the browser's engine's.
		 */
		const pressedIn = (target: Page) => {
			const front = browser.activeTabId()
			const shown = front !== null && browser.contentsOf(front) === target
			const named = shown ? browser.state().engineTrial?.current : undefined
			return (launch.otherEngines.find((line) => line.name === named) ?? launch.browserEngine).stamp
		}
		/** A key typed in the window as a person types it, through AppKit (`testKey`). */
		const typeKey: PageKey = (key, code, modifiers = "", unmodified) =>
			write(JSON.stringify({ op: "testKey", id: windowId, key, code, modifiers, unmodified }))
		/** Moves the pointer over Rune's view through AppKit, and says whether the view heard it. */
		const hover = (to: Readonly<Record<string, unknown>>) =>
			Effect.gen(function* () {
				const heard = hovered.length
				write(JSON.stringify({ op: "testHover", id: windowId, ...to }))
				yield* until(() => hovered.length > heard, "a pointer move heard")
				return hovered[heard] === "heard"
			})
		// The fuzz mode (`--fuzz`): random steps on this host and engine, in place of the scripted checks.
		const fuzzing = fuzzOptions(process.env)
		if (fuzzing !== undefined) {
			const surface = document(launch.overlayId())
			const main = windowId
			if (surface === undefined || main === undefined)
				return yield* Effect.die("Missing the window or the overlay to fuzz")
			return yield* fuzzHost(
				page,
				{
					drawn: (target) => ask({ op: "testDrawn", id: main, page: target?.id }),
					keysHandled: Effect.suspend(() => ask({ op: "testKeysHandled", id: main })),
					hover,
					move: (target, x, y) =>
						write(JSON.stringify({ op: "testMove", id: target.id, x, y, ...pressedIn(target) })),
					shortcut: (key, code, modifiers) =>
						write(JSON.stringify({ op: "testShortcut", id: main, key, code, modifiers })),
					key: typeKey,
					overlayShows: (text) => surface.find(text) !== undefined,
					size: () => browser.window.contentSize(),
				},
				fuzzing,
			)
		}
		// From here every check runs against the scenario's invariants (`invariants.ts`): the launcher counts
		// Bark's helpers now, and both main threads are watched for stalls until the checks end.
		yield* reportChecking
		const shellStalls = yield* watchLateness()
		const nativeStalls = yield* watchStalls(
			ask({ op: "testDrawn", id: windowId, page: 0 }).pipe(Effect.ignore),
		)
		const made = new Set<SmokeCheck>()
		/** Makes a check, or, where some are asked for alone, passes it by or says how long it took. */
		const part = <E, R>(name: SmokeCheck, check: Effect.Effect<void, E, R>) =>
			Effect.gen(function* () {
				if (some === undefined) return yield* check
				if (!some.only.has(name)) return
				made.add(name)
				const began = performance.now()
				yield* check
				console.log(`${name} passed in ${Math.round(performance.now() - began)} ms`)
			})
		yield* part("checkDownloads", checkDownloads(page))
		/**
		 * Undo as a person presses it. In WebKit it runs last: once WebKit pages have come and gone quickly, macOS
		 * can start refusing Bark's frames on GitHub's virtual graphics chip, and each after that takes a second.
		 * Not in Chromium, whose other checks fill the list of closed tabs (`MAX_CLOSED_TABS`) these count on.
		 */
		const checkUndo = Effect.gen(function* () {
			// Use real key events. testShortcut bypasses the responder chain that has to
			// give Undo back when the previous website or a blank tab receives the key.
			const checkUndoClose = Effect.gen(function* () {
				const previous = browser.activeTabId()
				const closed = browser.state().closedTabs
				const before = new Set(browser.state().tabs.map((tab) => tab.id))
				const opened = browser.openTab(page.url(), true, "Today")
				yield* until(
					() =>
						browser.contentsOf(opened)?.url() === page.url() &&
						!browser.contentsOf(opened)?.isLoading(),
				)
				typeKey("w", 13, "⌘")
				yield* until(
					() => browser.state().closedTabs > closed && browser.activeTabId() === previous,
					"a closed website",
				)
				if (previous === id) {
					// A site can keep its first Undo, then leave the next press to Bark.
					yield* page.run(`(() => {
					window.barkUndo = false
					addEventListener("keydown", event => {
						if (event.metaKey && event.key === "z") {
							event.preventDefault()
							window.barkUndo = true
						}
					}, { once: true })
					return true
				})()`)
					typeKey("z", 6, "⌘")
					yield* page.run("window.barkUndo").pipe(
						Effect.repeat({
							schedule: Schedule.spaced(30),
							until: (heard) => heard === true,
						}),
						Effect.timeout(PATIENCE),
					)
					if (browser.state().closedTabs !== closed + 1)
						return yield* Effect.die("The site kept Undo but Bark reopened the tab")
					// WebKit can hand the press back while no page has the keyboard: it is not a second one.
					if (process.platform === "darwin") {
						write(JSON.stringify({ op: "testUndoAgain", id: windowId }))
						yield* ask({ op: "testKeysHandled", id: windowId })
						if (browser.state().closedTabs !== closed + 1)
							return yield* Effect.die("Bark ran a ⌘Z handed back to it a second time")
					}
				}
				typeKey("z", 6, "⌘")
				yield* until(
					() =>
						browser.state().closedTabs === closed &&
						browser.state().tabs.length === before.size + 1,
					"⌘Z to restore the closed website",
				)
				const restored = browser.state().tabs.find((tab) => !before.has(tab.id))
				if (!restored || restored.url !== page.url())
					return yield* Effect.die("Undo did not restore the closed website")
				yield* until(
					() =>
						browser.activeTabId() === restored.id &&
						browser.contentsOf(restored.id)?.url() === page.url() &&
						!browser.contentsOf(restored.id)?.isLoading(),
					"⌘Z to show the restored website",
				)
				browser.close(restored.id)
				if (previous !== null) browser.run(ShellCommand.cases.SelectTab.make({ id: previous }))
				yield* until(() => browser.activeTabId() === previous, "the previous tab back in front")
			})
			yield* checkUndoClose
			console.log("⌘Z restored a website with another website in front")
			const empty = browser.openTab("about:blank", true, "Today")
			yield* until(() => browser.contentsOf(empty)?.url() === "about:blank")
			yield* checkUndoClose
			console.log("⌘Z restored a website with a blank tab in front")
			browser.close(empty)
			// A person closes several websites, then presses ⌘Z once per tab without
			// waiting for each restored page to load: every press must restore one more.
			const checkUndoSeveral = (gaps?: readonly [number, number]) =>
				Effect.gen(function* () {
					const quick = gaps !== undefined
					const previous = browser.activeTabId()
					const closed = browser.state().closedTabs
					const before = new Set(browser.state().tabs.map((tab) => tab.id))
					const urls = [1, 2, 3].map(
						(n) => `${page.url().split("#")[0]}#undo-${quick ? "quick-" : ""}${n}`,
					)
					for (const url of urls) {
						const opened = browser.openTab(url, true, "Today")
						yield* until(
							() => browser.contentsOf(opened)?.isLoading() === false,
							`${url} to load`,
						)
					}
					for (const n of [1, 2, 3]) {
						typeKey("w", 13, "⌘")
						yield* until(
							() => browser.state().closedTabs === closed + n,
							`⌘W ${n} to close a website`,
						)
					}
					const restored = () => browser.state().tabs.filter((tab) => !before.has(tab.id))
					const shownUrl = () => restored().find((tab) => tab.id === browser.activeTabId())?.url
					if (gaps) {
						// Pressed before any restored page can answer: back to back, or as its page arrives.
						typeKey("z", 6, "⌘")
						for (const gap of gaps) {
							yield* Effect.sleep(gap)
							typeKey("z", 6, "⌘")
						}
						yield* until(
							() => restored().length === 3,
							"three quick ⌘Z to restore three websites",
						)
						yield* until(
							() => shownUrl() === urls[2],
							"the last ⌘Z to show the first closed website",
						)
					} else
						for (const n of [1, 2, 3]) {
							typeKey("z", 6, "⌘")
							yield* until(() => restored().length === n, `⌘Z ${n} to restore a website`)
							yield* until(
								() => shownUrl() === urls[n - 1],
								`⌘Z ${n} to show the website it restored`,
							)
						}
					yield* ask({ op: "testKeysHandled", id: windowId })
					if (restored().length !== 3)
						return yield* Effect.die("⌘Z restored more websites than were closed")
					for (const tab of restored()) {
						const contents = browser.contentsOf(tab.id)
						yield* until(() => contents?.isLoading() !== true, "a restored website to settle")
						browser.close(tab.id)
					}
					if (previous !== null) browser.run(ShellCommand.cases.SelectTab.make({ id: previous }))
					yield* until(() => browser.activeTabId() === previous, "the previous tab back in front")
				})
			yield* checkUndoSeveral()
			console.log("⌘Z restored three closed websites, one per press, each shown")
			// One round in WebKit, with both gaps, for the same reason.
			const rounds =
				pagesName === "WebKit"
					? ([[0, 100]] as const)
					: ([
							[0, 0],
							[40, 40],
							[100, 100],
						] as const)
			for (const gaps of rounds) yield* checkUndoSeveral(gaps)
			console.log("Three quick ⌘Z restored three closed websites")
			// Clear Today keeps the website in front, which still has the keyboard: ⌘Z
			// goes to that page first, then brings every cleared tab back in place.
			const checkUndoClear = Effect.gen(function* () {
				const before = new Set(browser.state().tabs.map((tab) => tab.id))
				const base = page.url().split("#")[0]
				for (const n of [1, 2, 3]) {
					const opened = browser.openTab(`${base}#clear-${n}`, true, "Today")
					yield* until(
						() => browser.contentsOf(opened)?.isLoading() === false,
						`clear-${n} to load`,
					)
				}
				const front = browser.activeTabId()
				// Chromium drops the keys a page is sent before it first draws, and a page can say it is not
				// loading before it begins to. A person sees the page they press ⌘Z on.
				const shownPage = front === null ? undefined : browser.contentsOf(front)
				if (shownPage === undefined) return yield* Effect.die("No website in front to clear behind")
				if (pagesName === "Chromium")
					yield* shownPage
						.run(
							`location.hash === "#clear-3" && performance.getEntriesByType("paint").length > 0`,
						)
						.pipe(
							Effect.repeat({
								schedule: Schedule.spaced(30),
								until: (painted) => painted === true,
							}),
							Effect.timeout(PATIENCE),
						)
				// The check page stays live for what comes after: pinned, Clear Today leaves it.
				const zoneOf = (tab: typeof id) => browser.state().tabs.find((each) => each.id === tab)?.zone
				const checkZone = zoneOf(id)
				if (checkZone === "Today") browser.move(id, "Pinned", 0)
				yield* until(() => zoneOf(id) !== "Today", "the check page pinned")
				const today = () => browser.state().tabs.filter((tab) => tab.zone === "Today").length
				const count = today()
				browser.runUserAction("ClearToday", "Ui")
				yield* until(() => today() === 1, "Clear Today")
				typeKey("z", 6, "⌘")
				yield* until(() => today() === count, "⌘Z to bring back the cleared tabs")
				if (browser.activeTabId() !== front)
					return yield* Effect.die("⌘Z after Clear Today moved focus")
				browser.run(ShellCommand.cases.SelectTab.make({ id }))
				yield* until(() => browser.activeTabId() === id, "the check page back in front")
				for (const tab of browser.state().tabs.filter((tab) => !before.has(tab.id)))
					browser.close(tab.id)
				if (checkZone === "Today") browser.move(id, "Today", 0)
				yield* until(() => zoneOf(id) === checkZone, "the check page back in Today")
			})
			yield* checkUndoClear
			console.log("⌘Z brought back Clear Today in place")
			// Sent straight to the renderer, ⌘Z still has to reach the engine's own Undo in a page's field.
			const checkUndoTyping = Effect.gen(function* () {
				const zone = () => browser.state().tabs.find((tab) => tab.id === id)?.zone
				const before = zone()
				browser.move(id, before === "Pinned" ? "Today" : "Pinned", 0)
				const moved = zone()
				/** What the page said of each ⌘Z: whether it kept it. */
				const answers: Array<boolean> = []
				const uiHost = yield* UiHost
				yield* forEachEvent(
					uiHost.messages(Channel.link),
					({ page: from, payload }) =>
						Effect.sync(() => {
							const report = decodeLinkReport(payload)
							if (from.id !== page.id || Option.isNone(report) || report.value._tag !== "Undo")
								return
							answers.push(report.value.kept)
							notify()
						}),
					"The page's answer to ⌘Z",
				).pipe(Effect.forkScoped)
				yield* page.run(`(() => {
				const field = document.createElement("input")
				field.id = "bark-undo"
				document.body.append(field)
				field.focus()
				return document.execCommand("insertText", false, "typed")
			})()`)
				const typed = page.run(`document.getElementById("bark-undo").value`)
				if ((yield* typed) !== "typed") return yield* Effect.die("The page's field took no text")
				typeKey("z", 6, "⌘")
				// WebKit hands the Edit menu's keys back through a key window, which a headless run's is not.
				if (pagesName === "Chromium")
					yield* typed.pipe(
						Effect.repeat({ schedule: Schedule.spaced(30), until: (value) => value === "" }),
						Effect.timeout(PATIENCE),
					)
				yield* until(() => answers.length === 1, "the page to answer ⌘Z in its field")
				if (answers[0] !== true) return yield* Effect.die("The page did not keep ⌘Z in its field")
				// The shell has the answer too, and any key the page handed back is behind it.
				yield* ask({ op: "testKeysHandled", id: windowId })
				if (zone() !== moved) return yield* Effect.die("⌘Z in a page's field moved a sidebar tab too")
				yield* page.run(`document.getElementById("bark-undo").remove(), true`)
				typeKey("z", 6, "⌘")
				yield* until(() => zone() === before, "⌘Z outside the field to undo the move")
			}).pipe(Effect.scoped)
			yield* checkUndoTyping
			console.log("⌘Z in a page's field left the sidebar alone, and outside it undid the move")
		})
		if (pagesName !== "WebKit") yield* part("checkUndo", checkUndo)
		yield* part("checkAgent", checkAgent(page))
		yield* part("checkContentBlocking", checkContentBlocking(page))
		const pageClick = (target: Page, x: number, y: number, keys?: Readonly<Record<string, unknown>>) =>
			write(JSON.stringify({ op: "testClick", id: target.id, x, y, ...keys, ...pressedIn(target) }))
		// A press on a page needs the window ordered in, which a headless one is, clear; a hidden one
		// (`BARK_WINDOW=hidden`) is not, whichever way the run's own input goes.
		yield* part(
			"checkPages",
			checkPages(
				page,
				process.env.BARK_WINDOW === "hidden" ? undefined : pageClick,
				// A move needs no window on screen.
				(target, x, y) =>
					write(JSON.stringify({ op: "testMove", id: target.id, x, y, ...pressedIn(target) })),
			),
		)
		/** What the run's menus have done, and whether Bark is the active app (`testMenus`). */
		const menus: Menus = (pick) =>
			ask({ op: "testMenus", id: windowId, ...(pick !== undefined && { pick }) }).pipe(
				Effect.map((said) => {
					const reply = typeof said === "object" && said !== null ? said : {}
					return {
						count: "count" in reply && typeof reply.count === "number" ? reply.count : 0,
						active: !("active" in reply) || reply.active !== false,
						items: "items" in reply && Array.isArray(reply.items) ? reply.items.map(String) : [],
					}
				}),
				Effect.orDie,
			)
		const menusOpened = menus()
		// A right-click opens the page's menu, a link's and a tab's; none needs the window key.
		yield* part("checkPageMenu", checkPageMenu(page, pageClick, menus, pagesName === "Chromium"))
		yield* part("checkLinkMenu", checkLinkMenu(page, pageClick, menus, pagesName === "Chromium"))
		// A site's shortcuts reach its page, and Bark's stay Bark's, typed as a person types them. The page is
		// clicked in a hidden window too: AppKit hands it a press however the window is shown.
		const clickPage: PageClick = (target, x, y) => pageClick(target, x, y)
		yield* part(
			"checkPageKeys",
			checkPageKeys(
				page,
				clickPage,
				typeKey,
				Effect.map(menusOpened, ({ active }) =>
					active
						? undefined
						: pagesName === "Chromium"
							? "Bark is not the active app, where Chromium takes them as typed"
							: "Bark is not the active app, and WebKit gives the Edit menu's keys to a key window",
				),
			),
		)
		// A page's use of Bark's keys wins, but for the keys that manage Bark.
		// A page's keeping a key and leaving it both need a key window, which a headless run's is not.
		const leftUnchecked =
			"Bark is not the active app, and a key the page left comes back through a key window"
		yield* part(
			"checkPageKeptKeys",
			checkPageKeptKeys(
				page,
				clickPage,
				typeKey,
				Effect.map(menusOpened, ({ active }): KeptKeysUnchecked => {
					if (active) return {}
					if (pagesName === "Chromium")
						return {
							kept: "Bark is not the active app, where Chromium takes them as typed",
							left: leftUnchecked,
						}
					return { left: leftUnchecked }
				}),
			),
		)
		// What a page asks of its browser beyond the checks above, after the keys, whose page has the
		// keyboard from its own click (`tests/page-features.tsv`).
		yield* part("checkFileUpload", checkFileUpload(page))
		// Chromium's print panel is CEF's own, which needs a person.
		if (pagesName === "WebKit")
			yield* part(
				"checkPrint",
				checkPrint(
					page,
					ask({ op: "testPrinted", id: windowId }).pipe(
						Effect.map((said) => (typeof said === "string" ? said : undefined)),
						Effect.orDie,
					),
				),
			)
		yield* part("checkPermissionPrompts", checkPermissionPrompts(page))
		yield* part("checkLeavePage", checkLeavePage(page))
		yield* part("checkScrolledDraw", checkScrolledDraw(page))
		yield* part("checkElectronSignIns", checkElectronSignIns(page))
		// With both engines in the window, the cookies they share through the profile's store.
		if (browser.state().engineTrial?.sameWindow === true)
			yield* part("checkCookieSync", checkCookieSync(page))
		if (pagesName === "Chromium") {
			const tabs = browser.state().tabs.length
			yield* part("checkWidevine", checkWidevine(page.url()))
			yield* until(() => browser.activeTabId() === id && browser.state().tabs.length === tabs)
			yield* part("checkPasskeys", checkPasskeys(page.url()))
			yield* until(() => browser.activeTabId() === id && browser.state().tabs.length === tabs)
			yield* part("checkDevices", checkDevices(page.url()))
			yield* until(() => browser.activeTabId() === id && browser.state().tabs.length === tabs)
			yield* part("checkScreenSharing", checkScreenSharing(page))
			if (browser.state().engineTrial?.sameWindow === true) {
				yield* part("checkWidevineHandoff", checkWidevineHandoff(page.url()))
				yield* until(() => browser.activeTabId() === id && browser.state().tabs.length === tabs)
			}
		}
		/** Asks the native side until it says yes: what it is asked about changes without a word. */
		const askedUntilYes = (request: Readonly<Record<string, unknown>>, failure: () => string) =>
			ask(request).pipe(
				Effect.repeat({ schedule: Schedule.spaced(50), until: (said) => said === true }),
				Effect.timeout(PATIENCE),
				Effect.tapError(() => Effect.sync(() => console.error(failure()))),
			)
		/**
		 * The tab in front is what the window draws, not whatever page is behind it: its page is in the
		 * window, and so is something of the engine's inside it that draws (`testDrawn`). A Chromium tab made
		 * in the background once kept its page hidden inside, and the window showed another.
		 */
		const drawn = (target: Page | undefined) =>
			askedUntilYes(
				{ op: "testDrawn", id: windowId, page: target?.id },
				() => "The window does not draw " + target?.url() + " in front",
			)
		/** Presses a part of the shell's own tree. */
		const click = (node: number) => {
			if (!offscreen) return write(encodeLine({ _tag: "Click", id: node }))
			if (!launch.input(layout.click(node, browser.window.contentSize())))
				throw new Error("Missing host handler " + node)
		}
		const finish = Effect.gen(function* () {
			// A check asked for alone that this run passed by, as one that needs both engines in the window, fails it.
			const engine = pagesName === "WebKit" ? "webkit" : "chromium"
			const missed = [...(some?.only ?? [])].filter(
				(name) =>
					name !== "window" &&
					!made.has(name) &&
					SMOKE_CHECKS[name].some((each) => each === engine),
			)
			if (missed.length > 0) return yield* Effect.die("This run could not make " + missed.join(", "))
			// The checks' tabs close, leaving the one the run started with, for the launcher to see Bark's
			// helpers go back to as many as then.
			const kept =
				browser.state().tabs.find((tab) => tab.id === id) ??
				browser.state().tabs.find((tab) => tab.url === page.url())
			for (const tab of browser.state().tabs)
				if (tab.id !== kept?.id) browser.run(ShellCommand.cases.CloseTab.make({ id: tab.id }))
			// A pinned tab stays listed once closed, asleep: its page is what goes.
			yield* until(() => browser.state().tabs.every((tab) => tab.id === kept?.id || tab.asleep))
			yield* shellStalls.stop
			yield* nativeStalls.stop
			yield* reportChecked({
				"shell's main thread": yield* shellStalls.read,
				"native main thread": yield* nativeStalls.read,
			})
		})
		if (some !== undefined && !some.only.has("window")) {
			if (pagesName === "WebKit") yield* part("checkUndo", checkUndo)
			else {
				if (some.only.has("checkExtensionPopup"))
					yield* until(() => extensionButton !== 0, "the extension's button")
				yield* part(
					"checkExtensionPopup",
					checkExtensionPopup(() => extensionButton, click, typeKey),
				)
				yield* part("checkExtensionSidePanel", checkExtensionSidePanel(page.url()))
				yield* part("checkRendererGone", checkRendererGone(page.url()))
				yield* part("checkEarlyPopup", checkEarlyPopup(page.url()))
			}
			yield* part("checkStopLoading", checkStopLoading(page.url()))
			return yield* finish
		}
		const second = browser.openTab("about:blank", true, "Today")
		yield* until(() => browser.activeTabId() === second && rows === 2)
		yield* drawn(browser.contentsOf(second))
		console.log("Testing", offscreen ? "offscreen Rune input" : "AppKit input")
		click(engineTab)
		yield* until(() => browser.activeTabId() === id)
		yield* drawn(page)
		console.log("The window drew the tab in front, a tab made behind and the one switched back to")
		/**
		 * The pointer moved through AppKit over a tab, over New Tab, into the page and out of the window,
		 * while Rune's view holds the keyboard of a window that is not key, as it is whenever a popup, a panel
		 * or another app is in front. AppKit gave Rune's view no move of its own then: a row stayed lit where
		 * the pointer had been, while AppKit's tooltip showed the row the pointer was on.
		 */
		const size = browser.window.contentSize()
		const middle = (node: number) => {
			const rect = layout.rect(node, size)
			return { x: rect[0] + rect[2] / 2, y: rect[1] + rect[3] / 2 }
		}
		for (const [step, to] of [
			["a tab", middle(engineTab)],
			["New Tab", middle(newTab)],
			["the page", { x: size.width - 40, y: size.height / 2 }],
			["out of the window", { x: -1, y: -1, out: true }],
		] as const)
			if (!(yield* hover(to)))
				return yield* Effect.die(`Rune's view did not hear the pointer move onto ${step}`)
		console.log("Rune's view heard the pointer over two rows, into the page and out of the window")
		const surface = launch.overlayId()
		if (surface === undefined || !newTab)
			return yield* Effect.die("Missing Rune overlay or New Tab button")
		const overlayIn = pressIn(surface)
		const overlay = overlayIn.doc
		// The window as a screen reader meets it, read back through AppKit's accessibility API.
		let asked = 0
		const ax = (request: Readonly<Record<string, unknown>>) =>
			Effect.gen(function* () {
				const serial = ++asked
				write(JSON.stringify({ id: windowId, ...request, serial }))
				yield* until(() => axAnswers.has(serial), "a reader's answer")
				const answer = axAnswers.get(serial) ?? ""
				axAnswers.delete(serial)
				return answer
			})
		/** Reads `window` until a reader meets what `check` asks: a tree follows its frame. */
		const meets = (check: (now: Reading) => void, window = windowId) =>
			ax({ op: "axRead", id: window }).pipe(
				Effect.flatMap(Schema.decodeEffect(Schema.fromJsonString(Heard))),
				Effect.map(reading),
				Effect.tap((now) =>
					Effect.try({
						try: () => check(now),
						catch: (cause) => (cause instanceof Error ? cause.message : String(cause)),
					}),
				),
				Effect.retry({ schedule: Schedule.spaced(50), times: 60 }),
				Effect.orDie,
			)
		/** Does to the overlay's part `key` what a reader does, through the element AppKit hands it. */
		const act = (key: number | undefined, action: string, value?: string) =>
			ax({ op: "axAct", surface, key: String(key), action, value }).pipe(
				Effect.flatMap(Schema.decodeEffect(Schema.fromJsonString(Done))),
				Effect.flatMap(({ done }) =>
					done ? Effect.void : Effect.die("A reader could not " + action + " node " + key),
				),
			)
		const check = (name: string) =>
			until(() => overlay.find(name) !== undefined, name).pipe(
				Effect.tap(() => Effect.sync(() => overlayIn.check(name))),
				Effect.tapError(() => Effect.sync(() => console.error("Missing native control", name))),
			)
		const dismiss = () =>
			Effect.gen(function* () {
				browser.run(ShellCommand.cases.CloseOverlay.make({}))
				yield* until(
					() =>
						browser.state().overlay === null &&
						overlay.find("ts-searchField-input") === undefined,
				)
			})
		const shortcut = (key: string, code: number, modifiers = "⌘") =>
			write(JSON.stringify({ op: "testShortcut", id: windowId, key, code, modifiers }))
		shortcut("tab", 48, "⌃")
		yield* until(() => browser.activeTabId() === second)
		const first = browser.state().tabs[0]?.id === id
		shortcut(first ? "1" : "9", first ? 18 : 25)
		yield* until(() => browser.activeTabId() === id && browser.state().tabs.length === 2)
		browser.move(second, "Pinned", 0)
		const secondZone = () => browser.state().tabs.find((tab) => tab.id === second)?.zone
		yield* until(() => secondZone() === "Pinned")
		shortcut("f", 3)
		yield* until(() => browser.state().overlay?._tag === "Find")
		// The find bar covers a corner of the page: a reader has its field, and still the rest.
		yield* meets((now) => {
			now.part(surface, overlay.find("Find in page"), { role: "AXTextField", focused: true })
			// The window's own tree comes a frame after a reader first asks for it: wait for its buttons.
			if (!now.shell.some((part) => part.role === "AXButton") || now.pages.length === 0)
				throw new Error("The find bar hid the window from a reader")
		})
		typeKey("z", 6, "⌘")
		yield* ask({ op: "testKeysHandled", id: windowId })
		if (secondZone() !== "Pinned") return yield* Effect.die("Undo in Find moved a sidebar tab")
		yield* dismiss()
		shortcut("z", 6)
		yield* until(() => secondZone() === "Today", "Undo to return the pinned tab to Today")
		shortcut("s", 1)
		yield* until(() => !browser.state().sidebarVisible)
		// Reversed while it slides: once a frame of the slide has drawn, or at once with reduced motion.
		const framesBefore = sidebarFrames
		yield* until(() => !launch.sliding() || sidebarFrames > framesBefore, "the sidebar's slide")
		shortcut("s", 1)
		yield* until(() => browser.state().sidebarVisible && !launch.sliding())
		console.log("Native tab cycling, numbered selection, Find and sidebar reversal passed")
		browser.runUserAction("ZoomIn", "Ui")
		yield* until(() => toast.includes("rise") || toast.includes("reduced"))
		const before = browser.state().toast
		browser.runUserAction("ZoomIn", "Ui")
		yield* until(
			() =>
				browser.state().toast?.zoom !== before?.zoom &&
				(toast.includes("transition") || toast.includes("reduced")),
		)
		if (browser.state().toast?.id !== before?.id) return yield* Effect.die("Zoom restarted its entrance")
		console.log("Native zoom", toast)
		// With nothing open a reader meets the shell, then the page, and the toast while it shows.
		yield* meets((now) => {
			now.closed(surface)
			if (!now.met.some((part) => part.role === "AXStaticText" && nameOf(part)?.startsWith("Zoom")))
				throw new Error("A reader does not meet the toast")
		})
		click(newTab)
		yield* check("Search or enter URL")
		yield* until(() => toast === "hidden")
		// The palette is a sheet: its field has the keyboard, its rows are read, nothing behind is.
		const field = overlay.find("Search or enter URL")
		yield* meets((now) => {
			now.modal(surface)
			now.part(surface, field, { role: "AXTextField", name: "Search or enter URL" })
			// The field keeps the keyboard. While it highlights a row it names that row as its active
			// descendant, and AccessKit then says the row is focused, as a browser does for a combobox, so
			// that a reader speaks each row the arrow keys reach.
			const focused = now.of(surface).find((each) => each.id === now.focused?.id)
			if (focused?.id !== String(field) && !(focused?.role === "AXStaticText" && focused.selected))
				throw new Error("Neither the palette's field nor its highlighted row is focused")
			now.part(surface, overlay.find("Results"), { role: "AXList", name: "Results" })
			if (!nameOf(now.part(surface, overlay.find("ts-item-control"), { role: "AXStaticText" })))
				throw new Error("A palette row has no name")
		})
		yield* act(field, "value", "ax.test")
		yield* until(() => overlay.find("ax.test") !== undefined)
		yield* act(field, "value", "")
		yield* until(() => overlay.find("ax.test") === undefined)
		console.log("A screen reader met the palette, alone, and typed in its field")
		overlay.key("rune.test")
		yield* until(() => overlay.find("rune.test") !== undefined)
		// The surface takes both in turn, as AppKit's text input gives them: marked text, then its commit.
		write(JSON.stringify({ op: "control", id: surface, action: "testCompose" }))
		yield* check("rune.test")
		write(JSON.stringify({ op: "control", id: surface, action: "testCommit" }))
		yield* until(() => overlay.find("rune.test仮名🌲") !== undefined)
		console.log("Native marked text and Unicode commit passed")
		overlay.key("Escape")
		yield* until(() => browser.state().overlay === null)
		yield* meets((now) => now.closed(surface))
		console.log("Palette interrupted the zoom toast")
		browser.runUserAction("ClearCache", "Ui")
		yield* until(
			() => toast.startsWith("Cleared Cache") && (toast.includes("check") || toast.includes("reduced")),
		)
		console.log("Native confirmation", toast)
		yield* until(() => toast.includes("exit") || toast === "hidden")
		if (!plus || !siteControls) return yield* Effect.die("Missing popover anchors")
		click(plus)
		yield* check("new-menu")
		yield* meets((now) => {
			now.modal(surface)
			now.part(surface, overlay.find("new-menu"), { role: "AXMenu", name: "New" })
			if (!nameOf(now.part(surface, overlay.find("new-menu-row"), { role: "AXMenuItem" })))
				throw new Error("A menu item has no name")
		})
		overlay.key("ArrowUp")
		yield* until(() => overlay.find("highlighted") !== undefined)
		overlay.key("Enter")
		yield* check("Search or enter URL")
		yield* dismiss()
		console.log("Rune keyboard selection opened the command bar")
		click(siteControls)
		yield* check("site-popover")
		overlayIn.click("More Site Controls")
		yield* check("bark-menu")
		if (!browser.state().menu?.x) return yield* Effect.die("Missing Rune menu anchor")
		overlay.key("Escape")
		yield* until(
			() => overlay.find("bark-menu") === undefined && overlay.find("site-popover") !== undefined,
		)
		overlayIn.click("site-backdrop")
		yield* until(() => browser.state().overlay === null)
		browser.runUserAction("ShowSettings", "Ui")
		yield* check("ts-scroll")
		yield* check("ts-select")
		// Settings is a sheet too. A reader finds its sections and a switch, and works the switch. The switch
		// is one near the top of General: a reader meets only what the sheet shows, and Chromium's General has
		// rows of its own that push the Layout group's below it.
		const toggle = overlay.find("Show search suggestions")
		yield* meets((now) => {
			now.modal(surface)
			now.part(surface, overlay.find("Appearance"), {
				role: "AXRadioButton",
				subrole: "AXTabButton",
				name: "Appearance",
			})
			now.part(surface, toggle, {
				role: "AXCheckBox",
				subrole: "AXSwitch",
				name: "Show search suggestions",
			})
		})
		const suggestions = browser.state().searchSuggestions
		yield* act(toggle, "press")
		yield* until(() => browser.state().searchSuggestions !== suggestions)
		const pressed = browser.state().searchSuggestions
		yield* act(toggle, "press")
		yield* until(() => browser.state().searchSuggestions !== pressed)
		browser.run(ShellCommand.cases.SetSearchSuggestions.make({ mode: suggestions }))
		yield* until(() => browser.state().searchSuggestions === suggestions)
		overlay.key("Escape")
		yield* until(() => browser.state().overlay === null)
		yield* meets((now) => now.closed(surface))
		console.log("Nested menu, site controls and Settings passed, for a screen reader too")
		yield* part(
			"checkExtensionPopup",
			checkExtensionPopup(() => extensionButton, click, typeKey),
		)
		yield* part("checkExtensionSidePanel", checkExtensionSidePanel(page.url()))
		browser.runUserAction("EditTheme", "Ui")
		yield* check("te-popover")
		const previous = grain
		overlayIn.check("te-dial")
		overlayIn.step("te-dial")
		yield* until(() => grain !== previous)
		const next = scheme === "dark" ? "Light" : "Dark"
		overlayIn.click(next)
		yield* until(() => scheme === next.toLowerCase())
		yield* dismiss()
		console.log("Theme switched to", scheme, "grain opacity", grain)
		const manifest = yield* Schema.decodeEffect(Schema.fromJsonString(ModManifest))(
			readFileSync(
				join(appDirectory, "../../../../packages/mod-ui/examples/focus/bark.focus.bark.json"),
				"utf8",
			),
		)
		const profile = browser.state().activeProfileId
		const focus = { profile, id: manifest.id }
		const completed = (n: number) =>
			until(() =>
				browser.state().mods.some((m) => m.manifest.id === manifest.id && m.shared === String(n)),
			)
		browser.run({ _tag: "SaveMod", profile, manifest })
		yield* until(() => logSession !== 0)
		click(logSession)
		yield* completed(1)
		yield* until(() => compact !== 0 && openFocus !== 0)
		click(compact)
		yield* completed(2)
		console.log("Native sidebar and toolbar mod updated shared state")
		click(openFocus)
		yield* check("Set completed sessions to 1")
		overlayIn.click("Set completed sessions to 1")
		yield* completed(1)
		yield* check("Actions")
		overlayIn.click("Actions")
		yield* check("Undo last session")
		overlay.key("ArrowDown")
		overlay.key("Enter")
		yield* completed(0)
		overlay.key("ModActions")
		yield* check("Undo last session")
		overlay.key("Escape")
		yield* until(() => overlay.find("Undo last session") === undefined)
		overlayIn.click("Set completed sessions to 2")
		yield* completed(2)
		overlay.key("Escape")
		// Both views say "Log session". Dismissing the command before Escape
		// reaches it can leave that key queued for the next overlay (Peek).
		yield* until(() => {
			const shown = browser.state().overlay
			return shown?._tag === "Palette" && !shown.mod
		}, "Escape to return from the mod command to the new tab widget")
		yield* check("Log session")
		yield* dismiss()
		console.log("Native mod command returned to the new tab widget")
		shortcut("n", 45, "⌃⌥⌘")
		yield* until(
			() =>
				launch.toolbarId() !== undefined &&
				browser.state().littleArcs.some((a) => a.title === engineCheck),
		)
		const little = launch.toolbarId()
		if (little === undefined) return yield* Effect.die("Missing popup toolbar")
		const toolbarIn = pressIn(little)
		const toolbar = toolbarIn.doc
		yield* until(() => toolbar.find("little-arc-open") !== undefined)
		// A Little Arc is a window of its own: its toolbar, then its page.
		yield* meets((now) => {
			now.part(little, toolbar.find("little-arc-open"), { role: "AXButton" })
			if (now.pages.length === 0) throw new Error("A reader does not reach the Little Arc's page")
		}, secondaryWindow)
		yield* until(() => toolbar.find("Log focus session, 2 / 4") !== undefined)
		toolbarIn.click("Log focus session, 2 / 4")
		yield* completed(3)
		console.log("Little Arc updated the shared mod state")
		toolbarIn.check("little-arc-open")
		toolbarIn.click("little-arc-open")
		yield* until(
			() =>
				browser.state().littleArcs.length === 0 &&
				browser.activeTabId() !== id &&
				browser.activeTabId() !== second,
		)
		const moved = browser.activeTabId()
		const opener = moved && browser.contentsOf(moved)
		if (
			!moved ||
			!opener ||
			(yield* opener.run("document.querySelector('h1').textContent")) !== pagesName
		)
			return yield* Effect.die("Popup lost its page")
		console.log("Little Arc moved its live", pagesName, "page into Rune")
		// A page's feature-sized window (a sign-in) is a window of its own beside the browser's, not a tab,
		// and keeps its opener, which it tells as a sign-in does (WebKit's `Popups.swift`, Chromium's
		// `popups.rs`). The page's script is asked until it says so: a page tells the shell nothing of it.
		const untilPage = (code: string) =>
			opener.run(code).pipe(
				Effect.repeat({ schedule: Schedule.spaced(40), until: (value) => value === true }),
				Effect.timeout("5 seconds"),
				Effect.tapError(() => Effect.sync(() => console.error("Timed out waiting for", code))),
			)
		const tabsBefore = browser.state().tabs.length
		const created = yield* opener.run(
			`(()=>{window.popupHeard=null;window.addEventListener("message",(e)=>{window.popupHeard=e.data});window.popupCheck=window.open(location.href,"check","popup,width=460,height=400");return !!window.popupCheck})()`,
			// Pressed as a person presses it: Chromium blocks a window a script opens on its own.
			true,
		)
		if (!created) return yield* Effect.die("Missing feature-sized popup")
		yield* untilPage(
			`window.popupCheck.opener===window && window.popupCheck.document.querySelector('h1')?.textContent===${JSON.stringify(pagesName)}`,
		)
		yield* opener.run(`window.popupCheck.eval('opener.postMessage("signed-in","*")');true`)
		yield* untilPage(`window.popupHeard==="signed-in"`)
		if (browser.state().tabs.length !== tabsBefore)
			return yield* Effect.die("A feature-sized popup opened as a tab")
		yield* opener.run("window.popupCheck.close()")
		yield* untilPage("window.popupCheck.closed")
		console.log("Popup was a window that kept its opener, told it, and closed from script")
		yield* part("checkStopLoading", checkStopLoading(opener.url()))
		if (pagesName === "Chromium") {
			yield* part("checkRendererGone", checkRendererGone(opener.url()))
			yield* part("checkEarlyPopup", checkEarlyPopup(opener.url()))
			// Only with waits short enough for a check, which nobody would browse with (`app.rs`).
			if (process.env.BARK_TAB_FREEZING === "quick") yield* checkFreezing(opener.url())
		}
		browser.run({ _tag: "MoveTab", id: moved, zone: "Pinned", index: 0 })
		// A pinned tab's link to another site floats in Peek: the move lands before the click does.
		yield* until(() => {
			const state = browser.state()
			return (
				state.activeTabId === moved &&
				state.tabs.some((tab) => tab.id === moved && tab.zone === "Pinned")
			)
		})
		const elsewhere = opener.url().replace("//127.0.0.1:", "//localhost:")
		yield* opener.run(
			`(()=>{const a=document.createElement("a");a.href=${JSON.stringify(elsewhere)};a.target="_blank";document.body.appendChild(a);a.click();return true})()`,
			// Pressed as a person presses it: Chromium blocks a window a script opens on its own.
			true,
		)
		yield* until(() => browser.state().peek?.title === engineCheck)
		yield* check("peek-card")
		// Peek frames a page over the window: a reader has the frame's buttons and that page alone.
		yield* meets((now) => {
			now.modal(surface)
			now.part(surface, overlay.find("peek-open"), { role: "AXButton" })
			if (now.pages.length !== 1)
				throw new Error("A reader meets " + now.pages.length + " pages in Peek")
		})
		const peek = browser.window.views().find((v) => v.page.url().startsWith(elsewhere))?.page
		if (!peek) return yield* Effect.die("Missing Peek page")
		overlayIn.click("peek-open")
		yield* until(
			() =>
				browser.state().peek === null &&
				browser
					.state()
					.tabs.some((t) => t.id === browser.activeTabId() && browser.contentsOf(t.id) === peek),
		)
		// Interrupt the fading Peek immediately. The next overlay must own input.
		click(newTab)
		yield* check("Search or enter URL")
		overlay.key("Escape")
		yield* until(() => browser.state().overlay === null)
		console.log("Peek promoted the same live page and released input to the palette")
		const source = browser.activeTabId()
		const previousToolbar = launch.toolbarId()
		shortcut("n", 45, "⌃⌥⌘")
		yield* until(
			() =>
				launch.toolbarId() !== previousToolbar &&
				browser.state().littleArcs.some((a) => a.title === engineCheck),
		)
		const anotherId = launch.toolbarId()
		if (secondaryWindow === undefined || anotherId === undefined)
			return yield* Effect.die("Missing secondary window")
		const another = launch.document(anotherId)
		yield* until(() => another?.find("little-arc-open") !== undefined)
		launch.send({ op: "maximize", id: secondaryWindow })
		yield* until(() => browser.state().littleArcs.length === 0 && browser.activeTabId() !== source)
		console.log("Little Arc zoom promoted its page")
		const active = browser.activeTabId()
		const promoted = active && browser.contentsOf(active)
		if (!promoted) return yield* Effect.die("Missing promoted page")
		const thumb = yield* promoted.snapshot(320)
		const capture = yield* promoted.capture
		if (
			Option.isNone(thumb) ||
			thumb.value[0] !== 0xff ||
			thumb.value[1] !== 0xd8 ||
			Option.isNone(capture) ||
			capture.value[0] !== 0x89 ||
			capture.value[1] !== 0x50
		)
			return yield* Effect.die("Expected a JPEG tab snapshot and PNG page capture")
		console.log("Native JPEG snapshot and PNG page capture passed")
		// A link another app opens while Bark is the default browser: the Apple event macOS sends, met by
		// whatever handles it in the native process (`testOpenUrl`). It opens in a Little Arc that draws its
		// toolbar with the page in front of it, and Open in Bark makes that page the front tab.
		const linked = promoted.url().split("#")[0] + "#from-another-app"
		const toolbarBefore = launch.toolbarId()
		write(JSON.stringify({ op: "testOpenUrl", id: windowId, url: linked }))
		yield* until(
			() =>
				launch.toolbarId() !== toolbarBefore &&
				browser.state().littleArcs.some((a) => a.url === linked && !a.loading),
		)
		const linkedWindow = secondaryWindow
		const linkedToolbar = launch.toolbarId()
		if (linkedWindow === undefined || linkedToolbar === undefined || !launch.document(linkedToolbar))
			return yield* Effect.die("A link from another app opened no Little Arc")
		const linkedBar = pressIn(linkedToolbar)
		yield* until(() => linkedBar.doc.find("little-arc-open") !== undefined)
		const linkedPage = stacks.get(linkedWindow)?.find((view) => view !== linkedToolbar)
		if (linkedPage === undefined) return yield* Effect.die("The Little Arc stacked no page")
		yield* askedUntilYes(
			{ op: "testWindowDrawn", id: linkedWindow, surface: linkedToolbar, page: linkedPage },
			() => "The Little Arc does not draw its toolbar and page",
		)
		console.log("A link from another app opened in a Little Arc that drew its toolbar and page")
		linkedBar.click("little-arc-open")
		const front = () => {
			const tab = browser.activeTabId()
			return tab === null ? undefined : browser.contentsOf(tab)
		}
		yield* until(
			() =>
				browser.state().littleArcs.length === 0 &&
				front()?.id === linkedPage &&
				front()?.url() === linked,
		)
		yield* drawn(front())
		console.log("Open in Bark made the linked Little Arc's page the front tab")
		const detached = () =>
			[...launch.documents()].find(
				([, doc]) => doc !== overlay && doc.find("Set completed sessions to 4") !== undefined,
			)?.[0]
		// The page's menu opens the mod's window, and the command goes to the window it opened.
		const menuPage = front()
		if (menuPage === undefined) return yield* Effect.die("No page is in front to open a menu on")
		yield* pickModItem(
			menuPage,
			pageClick,
			menus,
			pagesName === "Chromium",
			"Focus tracker · Track focus sessions",
		)
		yield* until(() => detached() !== undefined, "the mod's window, from the page's menu")
		browser.run({ _tag: "OpenModCommand", ...focus, command: "sessions", detach: true })
		const mod = detached()
		if (mod !== undefined) pressIn(mod).click("Set completed sessions to 4")
		yield* completed(4)
		browser.run({ _tag: "RemoveMod", ...focus })
		console.log("Detached native mod window updated shared state")
		if (pagesName === "WebKit") {
			// With the check page alone, as it is at the start; closed this way, a tab is not one ⌘Z brings back.
			browser.run(ShellCommand.cases.SelectTab.make({ id }))
			yield* until(() => browser.activeTabId() === id, "the check page in front")
			for (const tab of browser.state().tabs) if (tab.id !== id) browser.close(tab.id)
			yield* until(() => browser.state().tabs.every((tab) => tab.id === id), "the check page alone")
			yield* part("checkUndo", checkUndo)
		}
		yield* finish
	})

	return {
		shellPatch,
		picturePatch: (patch) => {
			if (
				patch.put.some(
					(item) =>
						item.attrs.imageData?.startsWith("data:image/png;") &&
						item.attrs.src?.startsWith("bark-icon:"),
				)
			)
				receivedIcon = true
			notify()
		},
		heard: (line) => {
			RuneLine.match(line, {
				Toast: ({ said }) => {
					toast = said
				},
				Hovered: ({ said }) => {
					hovered.push(said)
				},
				Ax: ({ serial, answer }) => {
					axAnswers.set(serial, answer)
				},
				SidebarFrame: () => {
					sidebarFrames++
				},
				PatchLost: () => {},
				SurfaceLost: () => {},
				CoverDrawn: () => {},
				OverlayBlur: () => {},
				SelectAt: () => {},
				MenuAction: () => {},
				ExtensionButton: () => {},
				Link: () => {},
				Motion: () => {},
				Appearance: () => {},
				QuitAsked: () => {},
				Quit: () => {},
				Event: () => {},
			})
			notify()
		},
		sent: (cmd) => {
			if (cmd.op === "window" && cmd.role !== "main") secondaryWindow = cmd.id
			if (cmd.op === "stack") stacks.set(cmd.id, cmd.pages)
			notify()
		},
		observeDocument: (id) => {
			const replay = offscreen ? replayInput(launch.binary) : undefined
			if (replay) replays.set(id, replay)
			return (patch) => {
				replay?.observe(patch)
				notify()
			}
		},
		run,
	}
}

/** The smoke run's checks, for its entry point to provide (`macos/smoke.ts`). */
export const runeSmoke = Layer.effect(
	SmokeSeam,
	Effect.sync(() => SmokeSeam.of({ attach })),
)
