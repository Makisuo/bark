/**
 * What the shell costs with many tabs, a full history and a long visit log, on an in-memory engine: it needs
 * no native host, so it runs anywhere. `bun run bench:shell [tabs] [visits]`.
 */
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
	applyBrowserUpdate,
	type BrowserSnapshot,
	BrowserUpdate,
	type History,
	type HistoryEntry,
	MAX_HISTORY,
	TabId,
	VISITS_PER_PAGE,
} from "@bark/protocol"
import type { Page } from "@bark/engine"
import { sidebar } from "@bark/ui/rune/fixture"
import { Effect, Schema } from "effect"
import { savedTabs } from "../src/saved.ts"
import { memoryBrowser, withBrowser } from "../src/engine/portable/test-browser.ts"
import { makeUiUpdates } from "../src/ui-updates.ts"
import { openVisitStore } from "../src/visit-store.ts"

const tabs = Number(process.argv[2] ?? 1000)
const visits = Number(process.argv[3] ?? 200_000)
const only = process.argv[4]
const wants = (name: string) => !only || name.includes(only)

const report = (name: string, values: number[]) => {
	const from = values.toSorted((a, b) => a - b)
	const at = (p: number) => (from[Math.ceil(p * from.length) - 1] ?? 0).toFixed(3).padStart(9)
	console.log(`${name.padEnd(44)} p50 ${at(0.5)}  p95 ${at(0.95)}  worst ${at(1)} ms`)
}
const time = (name: string, times: number, run: (i: number) => void) => {
	if (!wants(name)) return
	const values: number[] = []
	for (let i = 0; i < times + 5; i++) {
		const start = performance.now()
		run(i)
		if (i >= 5) values.push(performance.now() - start)
	}
	report(name, values)
}

const WORDS =
	"release notes effect stream docs garden recipe window metal render issue pull request music travel news design editor chart".split(
		" ",
	)
const word = (i: number) => WORDS[(i * 7919) % WORDS.length] ?? ""
const page = (i: number) => ({
	url: `https://${word(i)}${i % 211}.example.com/${word(i >> 3)}/${word(i >> 5)}-${i}`,
	title: `${word(i)} ${word(i >> 2)} ${word(i >> 4)} ${i}`,
})
const history: History = Array.from({ length: MAX_HISTORY }, (_, i): HistoryEntry => ({
	...page(i),
	favicon: null,
	lastVisit: 1.7e12 - i * 60_000,
	visits: 1 + (i % 9),
}))

if (wants("visit")) {
	const dir = mkdtempSync(join(tmpdir(), "bark-visits-"))
	const opening = performance.now()
	const store = openVisitStore(dir, [])
	store.importVisits(
		(function* () {
			for (let i = 0; i < visits; i++) {
				const { url, title } = page(i % 40_000)
				yield {
					key: `k${i}`,
					source: "Chrome",
					url,
					title,
					us: 1.7e15 - i * 30_000_000,
					hidden: false,
				}
			}
		})(),
	)
	console.log(`${visits} visits imported in ${(performance.now() - opening).toFixed(0)} ms`)
	const filter = { text: "", from: null, until: null, includeHidden: false, offset: 0 }
	time("visit log: first page", 20, () => store.page(filter))
	time("visit log: page 100", 20, () => store.page({ ...filter, offset: 100 * VISITS_PER_PAGE }))
	time("visit log: search, page by page", 20, (i) =>
		store.page({ ...filter, text: "garden 3", offset: (i % 9) * VISITS_PER_PAGE }),
	)
	// Each round after a visit is written, as nothing of the last search is then kept.
	const typed = ["g", "ga", "gar", "gard", "garde", "garden", "garden 3", "garden 39"]
	const values = typed.map((): number[] => [])
	for (let i = 0; i < 12; i++) {
		store.record("https://typed.example.com/" + i, "Typed", 1.75e12 + i)
		for (const [at, text] of typed.entries()) {
			const start = performance.now()
			store.page({ ...filter, text })
			if (i >= 2) values[at]?.push(performance.now() - start)
		}
	}
	for (const [at, text] of typed.entries()) report("visit log: typing " + text, values[at] ?? [])
	time("visit log: refill the palette", 10, () => store.recent(history))
	time("visit log: record", 200, (i) => store.record(`https://new.example.com/${i}`, "New", 1.8e12 + i))
	store.close()
	try {
		rmSync(dir, { recursive: true, force: true })
	} catch {
		// Windows keeps the file a moment after it is closed.
	}
}

if (wants("updates")) {
	const decode = Schema.decodeUnknownSync(BrowserUpdate)
	const updates = makeUiUpdates()
	const base = sidebar(tabs)
	let line = ""
	// SAFETY: the updates send to a page and do nothing else with it.
	const ui = { send: (_: string, payload: unknown) => void (line = JSON.stringify(payload)) } as Page
	let snapshot: BrowserSnapshot | undefined
	const received: number[] = []
	const sent: number[] = []
	for (let i = 0; i < 80; i++) {
		// As the shell does: every tab built again, one of them changed.
		const state = {
			...base,
			tabs: base.tabs.map((tab, at) => (at === 3 ? { ...tab, title: `Loading ${i}` } : { ...tab })),
		}
		const start = performance.now()
		updates.send([ui], state)
		const arrived = performance.now()
		snapshot = applyBrowserUpdate(snapshot, decode(JSON.parse(line)))
		if (snapshot === undefined) throw new Error("The update did not fit the state before it")
		if (i < 15) continue
		sent.push(arrived - start)
		received.push(performance.now() - arrived)
	}
	report("updates: a tab's title, sent", sent)
	report("updates: a tab's title, received", received)
}

if (wants("shell")) {
	const zones = ["Pinned", "Today"] as const
	const launching = performance.now()
	await withBrowser(
		(browser) =>
			Effect.gen(function* () {
				report("shell: launch", [performance.now() - launching])
				const first = yield* Effect.sync(() => browser.state().tabs)
				const pages = first.map((tab) => tab.id)
				yield* Effect.sleep(300)
				time("shell: state", 60, () => void browser.agentState())
				// A command and the publication it asks for: the processor time of many, as each is over before the
				// clock of it ticks.
				const settle = (name: string, times: number, run: (i: number) => void) =>
					Effect.gen(function* () {
						if (!wants(name)) return
						const idle = process.cpuUsage()
						for (let i = 0; i < times; i++) yield* Effect.sleep(20)
						const { user: idleUser, system: idleSystem } = process.cpuUsage(idle)
						const busy = process.cpuUsage()
						for (let i = 0; i < times; i++) {
							run(i)
							yield* Effect.sleep(20)
						}
						const { user, system } = process.cpuUsage(busy)
						report(name + " (CPU, mean)", [
							(user + system - idleUser - idleSystem) / 1000 / times,
						])
					})
				yield* settle("shell: select", 300, (i) =>
					browser.select(pages[(i % 2) + 1] ?? TabId.make("1")),
				)
				// Windows still holds the visit log as the profile is taken away.
				process.exit(0)
			}),
		{
			history,
			runtime: memoryBrowser(),
			timeout: "120 seconds",
			files: {
				[savedTabs.name]: savedTabs.write(
					Array.from({ length: tabs }, (_, i) => ({
						zone: zones[i % 2] ?? "Today",
						...page(i),
						favicon: null,
						lastShown: Date.now(),
					})),
				),
			},
		},
	)
}
process.exit(0)
