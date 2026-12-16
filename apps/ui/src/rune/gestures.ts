/** Exercise Rune's actual hit testing, capture, scrolling layout and event serialization offscreen. */
import { ProfileId, SplitId, TabId } from "@bark/protocol"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect, Queue, Schedule, Schema } from "effect"
import { TestShell, testShell } from "../test-shell.ts"
import { sidebar, selected } from "./fixture.ts"
import { offscreenInput } from "./offscreen.ts"
import { mountShell } from "./Shell.ts"
import { Input, type Patch } from "./Host.ts"

const binary = join(import.meta.dirname, "../../../shell/dist/rune/release/bark-rune")
const compact = Effect.gen(function* () {
	const shell = yield* TestShell
	const patches = yield* Queue.unbounded<Patch>()
	yield* mountShell((p) => Queue.offerUnsafe(patches, p))
	const initial = yield* Queue.take(patches)
	const base = sidebar(40)
	const state = selected(
		{
			...base,
			windowButtons: "FullScreen",
			tabs: base.tabs.map((tab, i) => ({ ...tab, zone: i < 32 ? "Favorite" : "Today" })),
		},
		"32",
	)
	const profile = state.profiles[0]
	assert.ok(profile)
	const others = Array.from({ length: 10 }, (_, i) => ({
		...profile,
		id: ProfileId.make("p" + i),
		name: "Profile " + i,
		activeTabId: null,
		tabs: [],
	}))
	yield* shell.state({ ...state, profiles: [...state.profiles, ...others] })
	const patch = yield* Queue.take(patches)
	const probe = offscreenInput(binary)
	probe.update(initial)
	probe.update(patch)
	for (const name of ["Document 32", "Close", "Downloads", "New"]) {
		const item = patch.put.find((item) => item.attrs.label === name)
		assert.ok(item, name)
		probe.click(item.id, { width: 540, height: 362 })
	}
}).pipe(Effect.scoped, Effect.provide(testShell()), Effect.timeout("10 seconds"))
await Effect.runPromise(compact)

// A pinned extension's button, pressed through Rune's own hit testing in each address bar, tells the shell
// where it is: the extension's popup hangs from that box, and one Rune had no box for hung from the
// window's corner.
const extensionAnchor = Effect.gen(function* () {
	const shell = yield* TestShell
	const patches = yield* Queue.unbounded<Patch>()
	const input = yield* mountShell((p) => Queue.offerUnsafe(patches, p))
	const probe = offscreenInput(binary)
	probe.update(yield* Queue.take(patches))
	const size = { width: 1000, height: 640 }
	const extension = { id: "popup-check", name: "Popup Check", version: "1", pinned: true }
	for (const addressBar of ["Sidebar", "TopBar"] as const) {
		yield* shell.state({ ...sidebar(3), addressBar, extensions: [extension] })
		const patch = yield* Queue.take(patches)
		probe.update(patch)
		const button = patch.put.find((item) => item.attrs.class?.split(" ").includes("extension-action"))
		assert.ok(button, `the extension's button in the ${addressBar} address bar`)
		const hit = probe.click(button.id, size)
		assert.ok(hit.rect, `Rune said where the ${addressBar} button is`)
		shell.sent.length = 0
		input(hit)
		const activate = yield* Effect.sync(() =>
			shell.sent.find((c) => c._tag === "ActivateExtension"),
		).pipe(Effect.repeat({ schedule: Schedule.spaced(5), until: (found) => found !== undefined }))
		assert.ok(activate?._tag === "ActivateExtension")
		const [x, y, width, height] = hit.rect
		assert.deepEqual(activate.anchor, { x, y, width, height }, addressBar)
		assert.ok(
			width > 0 && height > 0 && (x > 0 || y > 0),
			`${addressBar}: ${JSON.stringify(activate.anchor)}`,
		)
		assert.equal(activate.alignment, addressBar === "Sidebar" ? "bottom right" : "bottom left")
		console.log(`The ${addressBar} address bar's extension button hangs its popup from`, activate.anchor)
	}
}).pipe(Effect.scoped, Effect.provide(testShell()), Effect.timeout("10 seconds"))
await Effect.runPromise(extensionAnchor)

const sample = Effect.gen(function* () {
	const shell = yield* TestShell
	const patches = yield* Queue.unbounded<Patch>()
	yield* mountShell((p) => Queue.offerUnsafe(patches, p))
	const initial = yield* Queue.take(patches)
	const state = sidebar(100)
	const tabs = state.tabs.map((tab, i) => ({
		...tab,
		zone: i < 4 ? ("Favorite" as const) : i < 7 ? ("Pinned" as const) : tab.zone,
	}))
	yield* shell.state(
		selected(
			{
				...state,
				tabs,
				splits: [
					{
						id: SplitId.make("s"),
						tabs: [TabId.make("4"), TabId.make("5")],
						sizes: [0.5, 0.5],
						orientation: "Horizontal" as const,
					},
				],
			},
			"4",
		),
	)
	return [initial, yield* Queue.take(patches)]
}).pipe(Effect.scoped, Effect.provide(testShell()), Effect.timeout("3 seconds"))
const patches = await Effect.runPromise(sample)
const items = patches.flatMap((p) => p.put).reverse()
const key = (name: string) => {
	const item = items.find((n) => n.attrs.label === name || n.attrs.class === name)
	assert.ok(item, name)
	return String(item.id)
}
const tab = key("Document 8")
const script = [
	{ t: 0.01, type: "wheel", key: tab, dx: -45 },
	{ t: 0.1, type: "tap", key: tab, button: "middle" },
	{ t: 0.3, type: "tap", key: tab, button: "secondary" },
	{ t: 0.5, type: "drag", key: tab, dy: 48, dur: 0.25 },
	{ t: 0.9, type: "drag", key: key("sidebar-edge"), dx: 20, dur: 0.12 },
	{ t: 1.2, type: "tap", key: key("New") },
	{ t: 1.4, type: "tap", key: key("Document 2") },
	{ t: 1.6, type: "drag", key: key("split-divider"), dx: 14, dur: 0.12 },
	{ t: 1.9, type: "drag", key: tab, dx: 610, dur: 0.25 },
]
const dir = mkdtempSync(join(tmpdir(), "bark-rune-"))
try {
	const path = join(dir, "input.json")
	writeFileSync(path, JSON.stringify(script))
	const result = spawnSync(
		binary,
		[
			"--fixture",
			"--script",
			path,
			"--size",
			"820x650",
			"--scale",
			"1",
			"--tree",
			join(dir, "scene.json"),
		],
		{ input: patches.map((p) => JSON.stringify(p)).join("\n") + "\n", encoding: "utf8" },
	)
	assert.equal(result.status, 0, result.stderr)
	const decode = Schema.decodeUnknownSync(Schema.fromJsonString(Input))
	const events = result.stdout
		.split("\n")
		.filter((l) => l.startsWith("event "))
		.map((l) => decode(l.slice(6)))
	const heard = (kind: string) => events.find((e) => e.kind === kind)
	const row = (button: string) => Number(items.find((n) => String(n.id) === button)?.attrs.dragSource)
	for (const kind of ["mouseup", "contextmenu", "dragstart", "dragend"])
		assert.equal(heard(kind)?.id, row(tab), kind)
	assert.equal(heard("drop")?.id, row(key("Document 9")))
	const edge = events.find((e) => e.kind === "drop" && e.value === "split-panes")
	assert.equal(edge?.id, Number(key("split-panes")))
	assert.equal(edge?.rect?.[2], 552)
	assert.ok(edge?.x && edge.x > 0.7 * 552)
	assert.equal(heard("resizeEnd")?.x, 20)
	assert.equal(heard("splitEnd")?.x, 14)
	assert.equal(heard("splitEnd")?.width, 552)
	assert.equal(heard("swipe")?.x, 45)
	const clicks = events.filter((e) => e.kind === "click")
	assert.deepEqual(
		clicks.map((e) => e.id),
		[Number(key("New")), Number(key("Document 2"))],
	)
	assert.deepEqual(clicks[0]?.rect, [222, 610, 28, 28])
	console.log(
		"Rune hit testing passed for tab menus, middle clicks, reordering, sidebar resizing, menu anchors, crowded sidebars, fullscreen controls, swipes, split dividers and drag-to-split",
	)
} finally {
	rmSync(dir, { recursive: true, force: true })
}

// With the sidebar hidden, the pointer's path through Rune's own hover: into the window (the app itself),
// onto the strip at its edge, and while the sidebar floats, across the sidebar and the slack beside it.
// Each says where the pointer was as it came in or went (`floating-sidebar.ts`), and none takes a press.
const edges = Effect.gen(function* () {
	const shell = yield* TestShell
	const patches = yield* Queue.unbounded<Patch>()
	yield* mountShell((p) => Queue.offerUnsafe(patches, p))
	const initial = yield* Queue.take(patches)
	yield* shell.state({ ...sidebar(3), sidebarVisible: false, sidebarFloating: true })
	return [initial, yield* Queue.take(patches)]
}).pipe(Effect.scoped, Effect.provide(testShell()), Effect.timeout("3 seconds"))
const edgePatches = await Effect.runPromise(edges)
const part = (name: string) => {
	const item = edgePatches.flatMap((p) => p.put).findLast((n) => n.attrs.class?.split(" ").includes(name))
	assert.ok(item, name)
	return item.id
}
const edgeDir = mkdtempSync(join(tmpdir(), "bark-rune-"))
try {
	const path = join(edgeDir, "input.json")
	writeFileSync(
		path,
		JSON.stringify([
			{ t: 0.05, type: "move", x: 600, y: 300 },
			{ t: 0.2, type: "move", x: 2, y: 300 },
			{ t: 0.35, type: "move", x: 120, y: 300 },
			{ t: 0.5, type: "move", x: 300, y: 300 },
			{ t: 0.65, type: "move", x: 700, y: 300 },
			{ t: 0.8, type: "move", x: 3, y: 400 },
			{ t: 0.95, type: "move", x: -40, y: 400 },
		]),
	)
	const result = spawnSync(binary, ["--fixture", "--script", path, "--size", "1000x640", "--scale", "1"], {
		input: edgePatches.map((p) => JSON.stringify(p)).join("\n") + "\n",
		encoding: "utf8",
	})
	assert.equal(result.status, 0, result.stderr)
	const decode = Schema.decodeUnknownSync(Schema.fromJsonString(Input))
	const heard = result.stdout
		.split("\n")
		.filter((l) => l.startsWith("event "))
		.map((l) => decode(l.slice(6)))
		.filter((e) => e.kind === "mouseenter" || e.kind === "mouseleave")
		.map((e) => [e.kind, e.id, e.x, e.y])
	const [app, strip, floating, slack] = ["edge-window", "edge-strip", "floating", "edge-slack"].map(part)
	assert.deepEqual(heard, [
		["mouseenter", app, 600, 300],
		["mouseenter", strip, 2, 300],
		["mouseleave", strip, 120, 300],
		["mouseenter", floating, 120, 300],
		["mouseleave", floating, 300, 300],
		["mouseenter", slack, 300, 300],
		["mouseleave", slack, 700, 300],
		["mouseenter", strip, 3, 400],
		// Out of the window through its edge: Rune last saw the pointer on the strip.
		["mouseleave", app, 3, 400],
		["mouseleave", strip, 3, 400],
	])
	console.log(
		"Rune hover passed for the hidden sidebar's edge: the window, the strip, the floating sidebar and its slack",
	)
} finally {
	rmSync(edgeDir, { recursive: true, force: true })
}
