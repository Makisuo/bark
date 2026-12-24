/**
 * How long the shell and the UI take between an input and the patch that shows it, without the native host:
 * the whole browser on the memory engine and both Rune documents, as the flows run them (`flow.ts`), with
 * a profile that has been used for a while. `bun run bench:flow`, or `bun run bench:flow 1000` for as many tabs.
 *
 * It runs in Bun, whose engine runs the shell in the app, and on any platform. `bench.ts` measures the rest of
 * the way, through the pipe to a drawn frame.
 */
import { MAX_HISTORY, ShellCommand } from "@bark/protocol"
import { Effect } from "effect"
import { runeFlow } from "./flow.ts"

const TABS = Number(process.argv[2] ?? 300)
const ROUNDS = 24
const FIELD = "Search or enter URL"
const WORDS =
	"effect browser rune metal swift docs issue pull request music video news weather garden recipe github notion figma linear design system release notes performance chromium webkit engine sidebar theme profile".split(
		" ",
	)
const QUERIES = ["performance", "github iss", "rune met", "notion", "zq"]

const now = Date.now()
const history = Array.from({ length: MAX_HISTORY }, (_, i) => {
	const word = (n: number) => WORDS[(i * 7 + n * 13 + ((i * n) % 11)) % WORDS.length] ?? ""
	const site = `https://${word(1)}${i % 400}.example.com`
	return {
		url: `${site}/${word(2)}/${word(3)}-${i}?q=${word(4)}`,
		title: `${word(1)} ${word(2)} ${word(3)} ${word(5)} ${i}`,
		favicon: `${site}/favicon.ico`,
		lastVisit: now - i * 60_000,
		visits: 1 + (i % 9),
	}
})

const report = (name: string, durations: ReadonlyArray<number>) => {
	const sorted = durations.toSorted((a, b) => a - b)
	const at = (p: number) => (sorted[Math.ceil(p * sorted.length) - 1] ?? 0).toFixed(2)
	console.log(`${name} (ms) p50 ${at(0.5)}, p95 ${at(0.95)}, worst ${at(1)}, of ${sorted.length}`)
}

await runeFlow(
	({ browser, memory, shell, overlay, action }) =>
		Effect.gen(function* () {
			/** Runs `input` and says how long it was until `shown`, giving way to the UI's fibers meanwhile. */
			const timed = (input: () => void, shown: () => boolean) =>
				Effect.gen(function* () {
					const start = performance.now()
					input()
					while (!shown()) {
						if (performance.now() - start > 5000)
							return yield* Effect.die(new Error("Never shown"))
						yield* Effect.yieldNow
						yield* Effect.promise(() => new Promise((next) => setImmediate(next)))
					}
					return performance.now() - start
				})
			const settle = Effect.sleep("40 millis")
			const part = (name: string) =>
				[...overlay.nodes.values()].find(
					(node) => node.attrs.part === name && node.attrs.hidden === undefined,
				)
			const isOpen = () => part("ts-sheet")?.attrs.states?.split(" ").includes("open") === true
			const type = (value: string) => {
				const id = overlay.doc.find(FIELD)
				if (id === undefined) throw new Error("No field")
				overlay.doc.input({ id, kind: "input", value })
			}
			const escape = () => {
				const id = overlay.doc.find(FIELD)
				if (id !== undefined) overlay.doc.input({ id, kind: "keydown", value: "Escape" })
			}
			const typed = () =>
				[...overlay.nodes.values()].find((node) => node.tag === "input")?.attrs.value ?? ""
			yield* settle

			const opened: number[] = []
			const visited: number[] = []
			const keys: number[] = []
			const active = browser.activeTabId()
			const page = active === null ? undefined : browser.contentsOf(active)
			for (let round = 0; round < ROUNDS; round++) {
				// Half the rounds open it as it was left, and half after a page was visited.
				const visits = round % 2 === 1
				if (visits && page !== undefined)
					memory.emit({ _tag: "Commit", id: page.id, url: `https://visited.example/${round}` })
				yield* settle
				const took = yield* timed(() => action("NewTab"), isOpen)
				if (round > 1) (visits ? visited : opened).push(took)
				yield* settle
				const query = QUERIES[round % QUERIES.length] ?? ""
				for (let length = 1; length <= query.length; length++) {
					const text = query.slice(0, length)
					keys.push(
						yield* timed(
							() => type(text),
							() => typed().startsWith(text),
						),
					)
				}
				yield* timed(escape, () => browser.state().overlay === null)
			}
			console.log(`${TABS} tabs, ${MAX_HISTORY} pages of history`)
			report("Palette opened again", opened)
			report("Palette opened after a visit", visited)
			report("Key typed in the palette", keys)

			yield* settle
			const switches: number[] = []
			for (const { id } of browser.state().tabs.slice(1, 61)) {
				switches.push(
					yield* timed(
						() => browser.run(ShellCommand.cases.SelectTab.make({ id })),
						() => [...shell.nodes.values()].some((node) => node.attrs.follow === id),
					),
				)
				// Past the publish interval, so the next switch is published at once rather than when it ends.
				yield* settle
			}
			report("Tab switched", switches)
			const states: number[] = []
			for (let i = 0; i < 200; i++) {
				const start = performance.now()
				browser.state()
				states.push(performance.now() - start)
			}
			report("State projected", states)
			// The profile goes with the process: nothing below is measured.
			process.exit(0)
		}),
	{ pins: TABS, history, timeout: "2 minutes" },
)
