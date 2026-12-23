/**
 * Development only: the smoke run's fuzz mode (`bun run dev --fuzz --seed N --minutes M`). After the
 * first launch, the real Rune host and the engine of this run take random but valid steps for M minutes,
 * chosen by a generator seeded with N, through the smoke run's in-process test ops only (no system events,
 * no window on screen): shortcuts, pointer moves over pages and Rune's view, keys typed as a person types
 * them, tabs made in front and behind, the palette, scrolled pictures, engine switches and sign-in popups. After every step the host's
 * side of the model fuzzer's invariants (`apps/ui/src/fuzz`) must hold:
 *
 * - the window draws the tab in front (`testDrawn`), whatever else was made, shown or left;
 * - Rune's view hears every pointer move and exit over it (`testHover`), with another window key;
 * - a key goes to the page that has the keyboard, in either engine (`testKey`);
 * - a page scrolled after two pictures at once is drawn scrolled (`scrolledDrawWrong`);
 * - a popup is a window of its own that closes from script, not a tab;
 * - the palette ⌘T opens draws its field and Escape closes it, and nothing covers the page at rest.
 *
 * A key reaches only a window that is key, a person's as this run's: a run behind other apps, whose window
 * is not, takes the steps that type into the page or the palette without checking where the key went.
 *
 * The native process staying up, and no crash report, is the launcher's (`launcher.ts`). A broken
 * invariant stops the run with the seed, the step and the steps before it. The same seed takes the same
 * steps (the host's timing is its own), and `--steps` stops after as many.
 */
import { Effect, Schedule } from "effect"
import { type Page, WindowHost } from "@bark/engine"
import { ShellCommand } from "@bark/protocol"
import { Browser } from "../../browser.ts"
import { CHECK_COOKIES, CHECK_LINK } from "./check.ts"
import { scrolledDrawWrong, type PageKey } from "./pages.ts"

/** What the fuzz mode does to the host, as the smoke run in `Rune.ts` does it. */
export interface HostOps {
	/** Whether the window draws `page` in front now (`testDrawn`). */
	readonly drawn: (page: Page | undefined) => Effect.Effect<unknown, unknown>
	/** The pointer over Rune's view at `x` `y`, or out of the window: whether the view heard it. */
	readonly hover: (to: {
		readonly x: number
		readonly y: number
		readonly out?: boolean
	}) => Effect.Effect<boolean, unknown>
	/** The pointer over a page, from its top left, as AppKit hands it (`testMove`). */
	readonly move: (page: Page, x: number, y: number) => void
	/** A window shortcut, as AppKit hands the key to the window (`testShortcut`). */
	readonly shortcut: (key: string, code: number, modifiers: string) => void
	/**
	 * A key typed in the window as a person types it (`testKey`): Bark's shortcuts and the menu meet it
	 * first, then whatever has the keyboard.
	 */
	readonly key: PageKey
	/** Done once every key typed so far was handed on, and what Bark's shortcuts did with it heard. */
	readonly keysHandled: Effect.Effect<unknown, unknown>
	/** Whether the overlay's document shows `text` now. */
	readonly overlayShows: (text: string) => boolean
	/** The window's content size. */
	readonly size: () => { readonly width: number; readonly height: number }
}

/** A small, fast generator whose steps are the same for the same seed (mulberry32). */
const generator = (seed: number) => {
	let state = seed >>> 0
	return () => {
		state = (state + 0x6d2b79f5) >>> 0
		let t = state
		t = Math.imul(t ^ (t >>> 15), t | 1)
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296
	}
}

/** Waits for `ready`, up to `limit`: whether it came. */
const until = (
	ready: () => boolean | Effect.Effect<boolean, unknown>,
	limit: `${number} seconds` = "5 seconds",
) =>
	Effect.suspend(() => {
		const value = ready()
		return typeof value === "boolean"
			? Effect.succeed(value)
			: value.pipe(Effect.orElseSucceed(() => false))
	}).pipe(
		Effect.repeat({ schedule: Schedule.spaced(40), until: Boolean }),
		Effect.timeout(limit),
		Effect.orElseSucceed(() => false),
	)

/** Each step, and how much more often it is taken than the rarest: the slow ones are rarer. */
const WEIGHTS = {
	OpenInFront: 3,
	OpenBehind: 3,
	SelectByShortcut: 4,
	NextTab: 3,
	CloseTab: 3,
	MoveOverPage: 4,
	HoverShell: 4,
	KeyToPage: 3,
	ScrollAndCapture: 1,
	Palette: 2,
	SwitchEngine: 1,
	Popup: 1,
	Wait: 2,
} as const
type Step = keyof typeof WEIGHTS
// SAFETY: `WEIGHTS` is a literal with no other keys, so `Object.keys` gives exactly its steps.
const STEPS = Object.keys(WEIGHTS) as ReadonlyArray<Step>

/** What a step said of itself; `broken` when an invariant did not hold. */
interface Said {
	readonly said: string
	readonly broken?: string
}

export const fuzzHost = Effect.fn("Trial.fuzzHost")(function* (
	home: Page,
	ops: HostOps,
	options: { readonly seed: number; readonly minutes: number; readonly steps?: number | undefined },
) {
	const browser = yield* Browser
	const windows = yield* WindowHost
	/** Whether the browser's window is key (`Key`), so a key typed goes to what in it has the keyboard. */
	const keyWindow = () => windows.focusedWindow() === browser.window
	const random = generator(options.seed)
	const pick = <A>(all: readonly [A, ...Array<A>]): A => all[Math.floor(random() * all.length)] ?? all[0]
	/** `BARK_FUZZ_ONLY=KeyToPage,OpenInFront` takes those steps alone, to narrow down a failure. */
	const only = process.env.BARK_FUZZ_ONLY?.split(",").map((each) => each.trim())
	const weightOf = (step: Step) => (only === undefined || only.includes(step) ? WEIGHTS[step] : 0)
	const total = STEPS.reduce((sum, step) => sum + weightOf(step), 0)
	const nextStep = (): Step => {
		let at = random() * total
		for (const step of STEPS) {
			at -= weightOf(step)
			if (at < 0) return step
		}
		return "Wait"
	}
	const site = new URL(home.url())
	const hosts = [`http://127.0.0.1:${site.port}`, `http://localhost:${site.port}`] as const
	const paths = ["/", CHECK_LINK.path, CHECK_COOKIES.show] as const
	const deadline = Date.now() + options.minutes * 60_000
	const log: Array<string> = []
	const front = () => {
		const id = browser.activeTabId()
		return id === null ? undefined : browser.contentsOf(id)
	}
	const ok = (said: string): Said => ({ said })
	/** Stops the run: the seed and the steps that led here, to take again. */
	const broken = (message: string) =>
		Effect.die(
			[
				`Host fuzz failed (seed ${options.seed}, step ${log.length}): ${message}`,
				"The last steps:",
				...log.slice(-15).map((each, at) => `  ${Math.max(0, log.length - 15) + at + 1}. ${each}`),
				`Again: bun run dev --fuzz --seed ${options.seed} --steps ${log.length}`,
			].join("\n"),
		)

	const steps = {
		OpenInFront: () =>
			Effect.sync(() => {
				const url = pick(hosts) + pick(paths)
				browser.openTab(url, true, "Today")
				return ok(url)
			}),
		OpenBehind: () =>
			Effect.sync(() => {
				const url = pick(hosts) + pick(paths)
				browser.openTab(url, false, "Today")
				return ok(url)
			}),
		SelectByShortcut: () =>
			Effect.sync(() => {
				const [key, code] = pick<readonly [string, number]>([
					["1", 18],
					["2", 19],
					["9", 25],
				])
				// Typed as a person types it (`testKey`): the shortcut lands once AppKit hands the key on.
				ops.key(key, code, "⌘")
				return ok("⌘" + key)
			}),
		NextTab: () =>
			Effect.sync(() => {
				const modifiers = random() < 0.5 ? "⌃" : "⌃⇧"
				ops.key("\t", 48, modifiers)
				return ok(modifiers + "⇥")
			}),
		CloseTab: () =>
			Effect.sync(() => {
				const [first, ...rest] = browser.state().tabs
				if (first === undefined || rest.length === 0) return ok("none to close")
				const tab = pick([first, ...rest])
				browser.run(ShellCommand.cases.CloseTab.make({ id: tab.id }))
				return ok(tab.url)
			}),
		MoveOverPage: () =>
			Effect.sync(() => {
				const page = front()
				if (!page) return ok("no page")
				const { width, height } = ops.size()
				for (let n = 0; n < 6; n++) ops.move(page, random() * width * 0.8, random() * height * 0.8)
				return ok("6 moves")
			}),
		HoverShell: () =>
			Effect.gen(function* () {
				const { height } = ops.size()
				const to =
					random() < 0.2 ? { x: -1, y: -1, out: true } : { x: random() * 240, y: random() * height }
				const heard = yield* ops.hover(to)
				return heard
					? ok(JSON.stringify(to))
					: { said: JSON.stringify(to), broken: "Rune's view did not hear the pointer" }
			}),
		KeyToPage: () =>
			Effect.gen(function* () {
				const page = front()
				if (!page || browser.state().overlay !== null) return ok("no page")
				if (!keyWindow()) return ok("window not key")
				// A page still loading would put a new document, without the listener, in place of this one.
				yield* until(() => !page.isLoading(), "10 seconds")
				// Given the keyboard as Bark gives a tab it switches to (`Page.focus`): Chromium's page itself,
				// not CEF's view around it, in a hidden window too.
				page.focus()
				yield* Effect.sleep("100 millis")
				const ready = yield* page
					.run(
						`(()=>{window.__barkKeys=[];addEventListener("keydown",(e)=>__barkKeys.push(e.key),true);return true})()`,
					)
					.pipe(Effect.orElseSucceed(() => false))
				if (ready !== true) return ok("page not ready")
				const [key, code] = pick<readonly [string, number]>([
					["k", 40],
					["j", 38],
					["x", 7],
				])
				ops.key(key, code)
				const heard = yield* until(() =>
					page
						.run(`(window.__barkKeys||[]).includes(${JSON.stringify(key)})`)
						.pipe(Effect.map((value) => value === true)),
				)
				return heard
					? ok(key)
					: { said: key, broken: "The page with the keyboard did not get " + key }
			}),
		ScrollAndCapture: () =>
			Effect.gen(function* () {
				const page = front()
				if (!page) return ok("no page")
				// A page still loading would put its own document back over the banded one.
				yield* until(() => !page.isLoading(), "10 seconds")
				const wrong = yield* scrolledDrawWrong(page, true)
				return wrong === undefined ? ok("drawn scrolled") : { said: "scrolled", broken: wrong }
			}),
		Palette: () =>
			Effect.gen(function* () {
				// ⌘T, as a person opens it: the window's shortcut gives the palette the keyboard.
				ops.shortcut("t", 17, "⌘")
				if (!(yield* until(() => browser.state().overlay?._tag === "Palette")))
					return ok("not opened")
				if (!(yield* until(() => ops.overlayShows("Search or enter URL"))))
					return { said: "opened", broken: "The palette never drew its field" }
				if (!keyWindow()) {
					browser.run(ShellCommand.cases.CloseOverlay.make({}))
					const closed = yield* until(() => browser.state().overlay === null)
					return closed
						? ok("opened, and closed by the browser: window not key")
						: { said: "opened", broken: "The palette did not close" }
				}
				// Escape, typed as a person types it, goes to the palette, which has the keyboard.
				ops.key("\u{1b}", 53)
				const closed = yield* until(
					() => browser.state().overlay === null && !ops.overlayShows("Search or enter URL"),
				)
				return closed
					? ok("opened and closed")
					: { said: "opened", broken: "The " + browser.state().overlay?._tag + " did not close" }
			}),
		SwitchEngine: () =>
			Effect.gen(function* () {
				browser.runUserAction("ToggleSiteEngine", "Ui")
				// The site's rule changes at once, but the tab's page only once its storage was read and its
				// `unload` ran. Until then the old page is in front, and would go in the middle of the next step.
				const trial = () => browser.state().engineTrial
				// A page of no site's (`siteEngine` is null) has no rule to change, and stays.
				const landed = () => (trial()?.siteEngine ?? trial()?.current) === trial()?.current
				const switched = yield* until(landed, "10 seconds")
				const said = String(trial()?.current)
				return switched
					? ok(said)
					: { said, broken: "The tab in front did not go to " + trial()?.siteEngine }
			}),
		Popup: () =>
			Effect.gen(function* () {
				const page = front()
				if (!page) return ok("no page")
				const before = browser.state().tabs.length
				const opened = yield* page
					.run(
						`(()=>{window.fuzzPopup=window.open(location.href,"fuzz","popup,width=420,height=360");return !!window.fuzzPopup})()`,
						// Pressed as a person presses it: Chromium blocks a window a script opens on its own.
						true,
					)
					.pipe(Effect.orElseSucceed(() => false))
				if (opened !== true) return ok("not opened")
				yield* until(() =>
					page
						.run("!!window.fuzzPopup && window.fuzzPopup.document.readyState === 'complete'")
						.pipe(Effect.map((value) => value === true)),
				)
				yield* page.run("window.fuzzPopup.close();true").pipe(Effect.ignore)
				yield* until(() =>
					page.run("window.fuzzPopup.closed").pipe(Effect.map((value) => value === true)),
				)
				return browser.state().tabs.length === before
					? ok("a window")
					: { said: "opened", broken: "A popup opened as a tab" }
			}),
		Wait: () =>
			Effect.gen(function* () {
				const ms = Math.floor(random() * 600)
				yield* Effect.sleep(ms)
				return ok(ms + "ms")
			}),
	} satisfies Record<Step, () => Effect.Effect<Said, unknown>>

	console.log(`Host fuzz: seed ${options.seed}, ${options.minutes} minutes`)
	while (Date.now() < deadline && (options.steps === undefined || log.length < options.steps)) {
		const step = nextStep()
		const { said, broken: wrong } = yield* steps[step]().pipe(
			Effect.catchCause((cause) =>
				Effect.succeed<Said>({ said: "threw", broken: String(cause).split("\n")[0] ?? "" }),
			),
		)
		log.push(step + " " + said)
		// Each step as it is taken, so a crash that takes the process with it still says what led to it.
		console.log(`fuzz ${log.length}. ${step} ${said}`)
		if (wrong !== undefined) return yield* broken(wrong)
		// At rest: nothing covers the page, and the window draws the tab in front. What a step asks of the
		// host (a key, a pointer move) the browser hears of later, and a tab may close only once its page
		// lets it: one question to the host first, answered after the lines before it, and the tab in front
		// read again at each look, so the check is of the tab the browser has in front, not the one it had
		// before the step landed.
		yield* ops.keysHandled.pipe(Effect.timeout("5 seconds"), Effect.ignore)
		yield* until(() => browser.state().overlay === null, "3 seconds")
		const inFront = () => {
			const tab = browser.state().tabs.find((each) => each.id === browser.activeTabId())
			return tab && tab.problem === null && !tab.asleep ? tab : undefined
		}
		if (inFront()) {
			const drawn = yield* until(() =>
				inFront() === undefined
					? true
					: ops.drawn(front()).pipe(Effect.map((value) => value === true)),
			)
			if (!drawn)
				return yield* broken(
					"The window does not draw the tab in front: " + (inFront()?.url ?? "none"),
				)
		}
	}
	console.log(`Host fuzz passed ${log.length} steps (seed ${options.seed})`)
})
