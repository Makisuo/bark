import { helperProcess } from "./HelperProcess.ts"
import { waitFor } from "./wait-for.ts"
import { chmodSync, copyFileSync, linkSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
	BrowserUpdate,
	MOD_STATE_LIMIT,
	ProfileId,
	type BrowserState,
	type ModView,
	type ShellCommand,
} from "@bark/protocol"
import { Channel } from "@bark/protocol/channels"
import { Effect, Queue, Schema } from "effect"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { testBrowser, TestShell, testShell } from "../test-shell.ts"
import { runeDocument } from "./Document.ts"
import { sidebar } from "./fixture.ts"
import { Node, type Patch } from "./Host.ts"
import { mountShell } from "./Shell.ts"
import { attachWidget, WIDGET_LIMITS, type Launch } from "./Widgets.ts"

const profile = testBrowser.activeProfileId
const view = (id = "test.mod"): ModView => ({
	manifest: {
		manifestVersion: 1,
		id,
		name: "Test",
		ui: {
			source: "void 0",
			sidebar: { height: 80 },
			commands: [{ id: "run", title: "Run", height: 120 }],
		},
	},
	enabled: true,
	instance: id + "-1",
	rows: [],
	status: "Ready",
})

interface Part {
	id: number
	parent?: number
	tag?: string
	text?: string
	attrs?: Record<string, string>
	events?: string[]
}
const part = ({ id, parent = 0, tag = "div", text, attrs = {}, events = [] }: Part) => ({
	id,
	parent,
	tag,
	text,
	attrs,
	events,
})
const tree = (...parts: Part[]) => JSON.stringify({ type: "tree", parts: parts.map(part) })
const button = (id: number, label: string, more: Partial<Part> = {}): Part[] => [
	{ id, tag: "button", attrs: { class: "bk-button" }, events: ["click"], ...more },
	{ id: id + 1, parent: id, tag: "#text", text: label },
]

/** One scripted helper per launch: what the host wrote to it, and the two things it can do. */
function helpers() {
	const all: {
		sent: string[]
		killed: boolean
		reads: boolean
		say: (line: string) => void
		exit: () => void
	}[] = []
	const launch: Launch = (on) => {
		const helper = { sent: [] as string[], killed: false, reads: true, say: on.line, exit: on.gone }
		all.push(helper)
		return {
			write: (line) => {
				if (helper.reads) helper.sent.push(line)
				return helper.reads
			},
			kill: () => {
				helper.killed = true
			},
		}
	}
	return { all, launch, last: () => all.at(-1)! }
}

function mount(surface = "sidebar", mod = view(), state: BrowserState = { ...testBrowser, mods: [mod] }) {
	let serial = 1
	const owner = new Node(serial++, "div")
	for (const [name, value] of Object.entries({
		"data-mod": mod.manifest.id,
		"data-surface": surface,
		"data-command": surface === "command" ? "run" : "",
		"data-profile": profile,
		"data-height": "120",
	}))
		owner.attrs.set(name, value)
	const removed: Node[] = []
	const commands: ShellCommand[] = []
	const controls: string[] = []
	const { all, launch, last } = helpers()
	const session = attachWidget(launch, owner, state, {
		create: (tag) => new Node(serial++, tag),
		remove: (node) => removed.push(node),
		mark: () => {},
		commit: () => {},
		control: (action, id) => controls.push(action + " " + id),
		send: (command) => commands.push(command),
	})
	const walk = (node: Node): Node[] => [node, ...node.children.flatMap(walk)]
	const nodes = () => walk(owner).slice(1)
	/** The drawn element with this accessible name, or the run of text that reads so. */
	const find = (name: string) => nodes().find((n) => n.widget?.attrs.label === name || n.text === name)
	const press = (name: string) => {
		const node = find(name)
		return node?.widget?.input({ id: node.id, kind: "click" }) ?? false
	}
	const events = () => last().sent.filter((line) => line.includes('"event"'))
	return { owner, session, all, last, nodes, find, press, events, removed, commands, controls }
}

beforeEach(() => {
	vi.useFakeTimers()
})
afterEach(() => {
	vi.useRealTimers()
})

it("starts the helper with its route, source and data, and sends data again only when it changes", () => {
	const mod = view()
	const { session, last } = mount("command", mod)
	expect(last().sent.map((line) => JSON.parse(line))).toEqual([
		{
			_tag: "start",
			route: { surface: "command", command: "run" },
			source: "void 0",
			data: { rows: [], status: "Ready", shared: null },
		},
	])
	session?.update({ ...mod })
	expect(last().sent).toHaveLength(1)
	session?.update({ ...mod, rows: [{ text: "18", url: null }], shared: "3" })
	expect(JSON.parse(last().sent[1] ?? "")).toEqual({
		_tag: "update",
		data: { rows: [{ text: "18", url: null }], status: "Ready", shared: "3" },
	})
})

it("does not start a helper for a disabled mod, another profile or a mod with no view", () => {
	const disabled = { ...view(), enabled: false }
	expect(mount("sidebar", disabled).session).toBeUndefined()
	const elsewhere = { ...testBrowser, mods: [view()], activeProfileId: ProfileId.make("other") }
	expect(mount("sidebar", view(), elsewhere).session).toBeUndefined()
	const plain: ModView = { ...view(), manifest: { manifestVersion: 1, id: "test.mod", name: "Test" } }
	expect(mount("sidebar", plain).all).toHaveLength(0)
})

it("sends a press to the part that was drawn and keeps each part's native element across trees", () => {
	const { last, find, press, events, removed } = mount()
	last().say(tree(...button(1, "Log"), ...button(3, "Reset")))
	const log = find("Log")
	const reset = find("Reset")
	expect(press("Reset")).toBe(true)
	expect(JSON.parse(events()[0] ?? "")).toEqual({ _tag: "event", id: 3, kind: "click" })
	// The same parts in a new order: each keeps its element, so a press in flight still lands.
	last().say(tree(...button(3, "Reset"), ...button(1, "Log again")))
	expect(find("Log again")).toBe(log)
	expect(find("Reset")).toBe(reset)
	expect(removed).toEqual([])
})

it("drops a press aimed at a part that the next tree removed or replaced", () => {
	const { last, find, events, removed } = mount()
	last().say(tree(...button(1, "Log"), ...button(3, "Reset")))
	const reset = find("Reset")!
	last().say(tree(...button(1, "Log"), { id: 3, tag: "input", attrs: { value: "typed" } }))
	expect(removed).toContain(reset)
	expect(reset.widget?.input({ id: reset.id, kind: "click" })).toBe(false)
	last().say(tree(...button(1, "Log")))
	expect(reset.widget?.input({ id: reset.id, kind: "click" })).toBe(false)
	expect(events()).toEqual([])
})

it("keeps a toggle's state and element when the feed updates under it", () => {
	const mod = view()
	const toggle = (checked: boolean): Part => ({
		id: 1,
		tag: "ts:pressable",
		attrs: { recipe: "toggle", label: "Fahrenheit", ...(checked && { checked: "true" }) },
		events: ["press"],
	})
	const { session, last, find, press, events } = mount("sidebar", mod)
	last().say(tree(toggle(false)))
	const drawn = find("Fahrenheit")
	expect(drawn?.widget?.attrs.switch).toBe("off")
	expect(press("Fahrenheit")).toBe(true)
	// The helper translates the press into a change with the next checked value.
	expect(JSON.parse(events()[0] ?? "")).toMatchObject({ id: 1, kind: "click" })
	last().say(tree(toggle(true)))
	session?.update({ ...mod, rows: [{ text: "19", url: null }] })
	last().say(tree(toggle(true)))
	expect(find("Fahrenheit")).toBe(drawn)
	expect(drawn?.widget?.attrs.switch).toBe("on")
})

it("swallows presses on disabled and loading controls", () => {
	const { last, press, events } = mount()
	last().say(
		tree(...button(1, "Off", { attrs: { class: "bk-button", disabled: "" } }), {
			id: 3,
			tag: "ts:pressable",
			attrs: { recipe: "button", label: "Busy", loading: "true" },
			events: ["press"],
		}),
	)
	expect(press("Off")).toBe(false)
	expect(press("Busy")).toBe(false)
	expect(events()).toEqual([])
})

it("raises remove from a removable button's mark and from Delete, and press from the rest of it", () => {
	const { last, find, press, events } = mount()
	last().say(
		tree(
			{
				id: 1,
				tag: "ts:pressable",
				attrs: { recipe: "button", label: "Urgent", variant: "tag", removable: "true" },
				events: ["press", "remove"],
			},
			{ id: 2, parent: 1, tag: "ts:image", attrs: { part: "remove", glyph: "close" } },
		),
	)
	const control = find("Urgent")
	expect(press("Remove")).toBe(true)
	control?.widget?.input({ id: control.id, kind: "keydown", value: "Delete" })
	control?.widget?.input({ id: control.id, kind: "click" })
	expect(events().map((line) => JSON.parse(line).kind)).toEqual(["remove", "remove", "click"])
})

const unavailable = "Widget unavailable"
// What a widget whose own code threw says.
const broken = "Widget could not start. Check its code in Settings."
it.each([
	["a part listed twice", tree({ id: 1 }, { id: 1 })],
	["a part under a parent that is not in the tree", tree({ id: 1, parent: 7 })],
	["a part before its parent", tree({ id: 2, parent: 1 }, { id: 1 })],
	["an id that is not a positive whole number", tree({ id: 0 })],
	["text that is not a string", '{"type":"tree","parts":[{"id":1,"parent":0,"tag":"#text","text":4}]}'],
	["a line that is not JSON", "{"],
	["a message of no known type", '{"type":"navigate","url":"https://example.org"}'],
	[
		"nesting past the limit",
		tree(...Array.from({ length: WIDGET_LIMITS.depth + 1 }, (_, i) => ({ id: i + 1, parent: i }))),
	],
	[
		"more parts than the limit",
		tree(...Array.from({ length: WIDGET_LIMITS.parts + 1 }, (_, i) => ({ id: i + 1 }))),
	],
	["a line past the size limit", tree({ id: 1, tag: "#text", text: "a".repeat(WIDGET_LIMITS.line) })],
	["state past the size limit", JSON.stringify({ type: "state", value: "a".repeat(MOD_STATE_LIMIT + 1) })],
])("replaces one widget with a notice after %s and leaves the next one running", (_, line) => {
	const bad = mount()
	const good = mount()
	good.last().say(tree(...button(1, "Log")))
	bad.last().say(tree(...button(1, "Log")))
	bad.last().say(line)
	expect(bad.find(unavailable)).toBeDefined()
	expect(bad.find("Log")).toBeUndefined()
	expect(bad.last().killed).toBe(true)
	expect(good.find("Log")).toBeDefined()
	expect(good.press("Log")).toBe(true)
	expect(good.last().killed).toBe(false)
})

type Scripted = ReturnType<typeof helpers>["all"][number]
it.each([
	["its helper says its code failed", (helper: Scripted) => helper.say('{"type":"failed"}')],
	["an error it did not catch ends its helper", (helper: Scripted) => helper.exit()],
])("says in a widget's box that its code is at fault when %s, and leaves the next one running", (_, end) => {
	const bad = mount()
	const good = mount()
	good.last().say(tree(...button(1, "Log")))
	bad.last().say(tree(...button(1, "Log")))
	end(bad.last())
	const notice = bad.find(broken)
	expect(notice?.widget?.attrs).toMatchObject({ size: "13", wrap: "1" })
	expect(bad.find(unavailable)).toBeUndefined()
	expect(bad.find("Log")).toBeUndefined()
	expect(good.press("Log")).toBe(true)
})

it("accepts a tree at the nesting and size limits", () => {
	const { last, find, nodes } = mount()
	const chain = Array.from({ length: WIDGET_LIMITS.depth }, (_, i) => ({ id: i + 1, parent: i }))
	last().say(tree(...chain))
	expect(find(unavailable)).toBeUndefined()
	last().say(tree(...Array.from({ length: WIDGET_LIMITS.parts }, (_, i) => ({ id: i + 1 }))))
	expect(find(unavailable)).toBeUndefined()
	// The widget's own frame and one element per part.
	expect(nodes()).toHaveLength(WIDGET_LIMITS.parts + 1)
})

it("cuts text, names and tooltips that are longer than the limit", () => {
	const { last, nodes } = mount()
	const long = "a".repeat(WIDGET_LIMITS.text + 500)
	last().say(
		tree(
			{ id: 1, tag: "#text", text: long },
			{ id: 2, tag: "button", attrs: { "aria-label": long, title: long } },
			{ id: 3, tag: "input", attrs: { value: long, placeholder: long } },
			{ id: 4, tag: "ts:box", attrs: { recipe: "badge", label: long } },
		),
	)
	const longest = Math.max(
		...nodes().flatMap((n) =>
			[n.text ?? "", ...Object.values(n.widget?.attrs ?? {})].map((v) => v.length),
		),
	)
	expect(longest).toBe(WIDGET_LIMITS.text + 1)
})

it("ignores a style that is too long or asks for an absurd size", () => {
	const { last, nodes } = mount()
	last().say(
		tree(
			{ id: 1, attrs: { "bark-style": '{"width":100000}' } },
			{ id: 2, attrs: { "bark-style": '{"width":120}' } },
			{ id: 3, attrs: { "bark-style": '{"width":120' + " ".repeat(2000) + "}" } },
		),
	)
	expect(
		nodes()
			.slice(1)
			.map((n) => n.widget?.attrs.width),
	).toEqual([undefined, "120", undefined])
})

it("stops a helper that sends more messages in a second than the limit, and counts each second afresh", () => {
	const steady = mount()
	for (let second = 0; second < 3; second++) {
		for (let i = 0; i < WIDGET_LIMITS.messages; i++) steady.last().say(tree(...button(1, "Log")))
		vi.advanceTimersByTime(1001)
	}
	expect(steady.find("Log")).toBeDefined()
	const flood = mount()
	for (let i = 0; i <= WIDGET_LIMITS.messages; i++) flood.last().say(tree(...button(1, "Log")))
	expect(flood.find(unavailable)).toBeDefined()
	expect(flood.last().killed).toBe(true)
})

it("gives a helper a bounded time to draw and stops one that has stopped reading", () => {
	const slow = mount()
	vi.advanceTimersByTime(WIDGET_LIMITS.startup - 1)
	expect(slow.find(unavailable)).toBeUndefined()
	vi.advanceTimersByTime(1)
	expect(slow.find(unavailable)).toBeDefined()
	expect(slow.last().killed).toBe(true)

	const prompt = mount()
	prompt.last().say(tree(...button(1, "Log")))
	vi.advanceTimersByTime(WIDGET_LIMITS.startup * 2)
	expect(prompt.find("Log")).toBeDefined()
	// Its input queue is full: the press cannot be delivered, so the widget is stopped.
	prompt.last().reads = false
	prompt.press("Log")
	expect(prompt.find(unavailable)).toBeDefined()
	expect(prompt.last().killed).toBe(true)
})

it("restarts a crashed helper with the latest data, then gives up after the last wait", () => {
	const mod = view()
	const { session, all, last, find } = mount("sidebar", mod)
	last().say(tree(...button(1, "Log")))
	session?.update({ ...mod, shared: "2" })
	last().exit()
	expect(find(broken)).toBeDefined()
	expect(all).toHaveLength(1)
	const [first, ...later] = WIDGET_LIMITS.restarts
	vi.advanceTimersByTime(first)
	expect(all).toHaveLength(2)
	expect(JSON.parse(last().sent[0] ?? "")).toMatchObject({ _tag: "start", data: { shared: "2" } })
	last().say(tree(...button(1, "Log")))
	expect(find(broken)).toBeUndefined()
	expect(find("Log")).toBeDefined()
	for (const wait of later) {
		last().exit()
		vi.advanceTimersByTime(wait)
	}
	expect(all).toHaveLength(WIDGET_LIMITS.restarts.length + 1)
	last().exit()
	vi.advanceTimersByTime(60 * 60 * 1000)
	expect(all).toHaveLength(WIDGET_LIMITS.restarts.length + 1)
	expect(find(broken)).toBeDefined()
})

it("starts the waits over after a helper has run for a healthy while", () => {
	const { all, last } = mount()
	for (let crash = 0; crash < WIDGET_LIMITS.restarts.length + 2; crash++) {
		last().say(tree(...button(1, "Log")))
		vi.advanceTimersByTime(WIDGET_LIMITS.healthy + 1)
		last().exit()
		vi.advanceTimersByTime(WIDGET_LIMITS.restarts[0])
		expect(all).toHaveLength(crash + 2)
	}
})

it("ignores the last words and the exit of a helper it has already replaced", () => {
	const { all, last, find } = mount()
	const first = last()
	first.exit()
	vi.advanceTimersByTime(WIDGET_LIMITS.restarts[0])
	last().say(tree(...button(1, "Log")))
	first.say(tree(...button(1, "Stale")))
	first.exit()
	expect(find("Log")).toBeDefined()
	expect(find("Stale")).toBeUndefined()
	expect(all).toHaveLength(2)
	expect(last().killed).toBe(false)
})

it("closes for good: the helper is stopped, a waiting restart is dropped and nothing more is drawn", () => {
	const running = mount()
	running.last().say(tree(...button(1, "Log")))
	const log = running.find("Log")!
	running.session?.close()
	expect(running.last().killed).toBe(true)
	running.last().say(tree(...button(1, "Later")))
	expect(running.find("Later")).toBeUndefined()
	expect(log.widget?.input({ id: log.id, kind: "click" })).toBe(false)

	const crashed = mount()
	crashed.last().exit()
	crashed.session?.close()
	vi.advanceTimersByTime(60 * 60 * 1000)
	expect(crashed.all).toHaveLength(1)
})

it("writes shared state at once, then at most once every 50 ms with the latest value", () => {
	const { session, last, commands } = mount()
	const state = (value: string) => last().say(JSON.stringify({ type: "state", value }))
	const values = () => commands.map((c) => (c._tag === "SetModState" ? c.value : c._tag))
	state("1")
	expect(commands).toEqual([
		{ _tag: "SetModState", profile, id: "test.mod", instance: "test.mod-1", value: "1" },
	])
	state("2")
	state("3")
	expect(values()).toEqual(["1"])
	vi.advanceTimersByTime(50)
	expect(values()).toEqual(["1", "3"])
	// A value still waiting when the view closes is written, not lost.
	state("4")
	state("5")
	session?.close()
	expect(values()).toEqual(["1", "3", "4", "5"])
})

it("never writes state for a mod that has no instance to write to", () => {
	const { instance: _, ...loose } = view()
	const { last, commands } = mount("sidebar", loose)
	last().say(JSON.stringify({ type: "state", value: "1" }))
	vi.advanceTimersByTime(100)
	expect(commands).toEqual([])
})

const command = () =>
	tree(
		{ id: 1, attrs: { class: "bk-actions" } },
		{
			id: 2,
			parent: 1,
			tag: "button",
			attrs: { class: "bk-button bk-primary", "data-bk-primary": "" },
			events: ["click"],
		},
		{ id: 3, parent: 2, tag: "#text", text: "Run" },
		{ id: 4, parent: 1, tag: "details", attrs: { class: "bk-more" } },
		{ id: 5, parent: 4, tag: "summary" },
		{ id: 6, parent: 5, tag: "#text", text: "Actions" },
		{ id: 7, parent: 4, attrs: { class: "bk-menu" } },
		{ id: 8, parent: 7, tag: "button", events: ["click"] },
		{ id: 9, parent: 8, tag: "#text", text: "Undo" },
		{ id: 10, parent: 7, tag: "button", attrs: { disabled: "" }, events: ["click"] },
		{ id: 11, parent: 10, tag: "#text", text: "Off" },
		{ id: 12, parent: 7, tag: "button", events: ["click"] },
		{ id: 13, parent: 12, tag: "#text", text: "Reset" },
	)

it("runs a command from the keyboard: Return, the Actions menu, its arrows and Escape", () => {
	const { session, last, find, events, commands, controls } = mount("command")
	last().say(command())
	const menu = () => find("Undo")?.parent?.widget?.attrs
	const sent = () => events().map((line) => JSON.parse(line).id)
	expect(menu()?.hidden).toBe("1")
	expect(session?.keyboard("Enter")).toBe(true)
	expect(sent()).toEqual([2])
	expect(session?.keyboard("ModActions")).toBe(true)
	expect(menu()?.hidden).toBeUndefined()
	// Focus goes to the first action that can run, and the arrows skip the disabled one.
	expect(controls).toEqual(["focus " + find("Undo")?.id])
	expect(session?.keyboard("ArrowDown")).toBe(true)
	expect(controls.at(-1)).toBe("focus " + find("Reset")?.id)
	expect(session?.keyboard("ArrowDown")).toBe(true)
	expect(controls.at(-1)).toBe("focus " + find("Undo")?.id)
	expect(session?.keyboard("ArrowUp")).toBe(true)
	expect(session?.keyboard("Enter")).toBe(true)
	expect(sent()).toEqual([2, 12])
	expect(menu()?.hidden).toBe("1")
	session?.keyboard("ModActions")
	expect(session?.keyboard("Escape")).toBe(true)
	expect(menu()?.hidden).toBe("1")
	expect(commands).toEqual([])
	expect(session?.keyboard("Escape")).toBe(true)
	expect(commands).toEqual([{ _tag: "BackModCommand" }])
})

it("leaves the keyboard alone outside a command or a window", () => {
	const { session, last, events } = mount("sidebar")
	last().say(command())
	for (const key of ["Enter", "ModActions", "Escape", "ArrowDown"])
		expect(session?.keyboard(key)).toBe(false)
	expect(events()).toEqual([])
})

it("closes the Actions menu when the helper sends a tree without one", () => {
	const { session, last, find } = mount("command")
	last().say(command())
	session?.keyboard("ModActions")
	last().say(tree(...button(1, "Run")))
	last().say(command())
	expect(find("Undo")?.parent?.widget?.attrs.hidden).toBe("1")
})

it("passes a helper's focus request to the element that draws the part, and no other", () => {
	const { last, find, controls } = mount()
	last().say(tree({ id: 4, tag: "input", attrs: { "aria-label": "Name" } }))
	last().say('{"type":"control","action":"focus","id":4}')
	last().say('{"type":"control","action":"focus","id":99}')
	const field = find("Name")
	expect(field?.tag).toBe("input")
	expect(controls).toEqual(["focus " + field?.id])
})

it("draws nothing the tree did not ask for: a part's native attributes come from the host alone", () => {
	const { last, nodes } = mount()
	last().say(
		tree({
			id: 1,
			attrs: {
				absolute: "1",
				left: "-400",
				glyph: "icon-lock",
				widget: "window",
				drag: "drag",
				hidden: "1",
			},
		}),
	)
	const attrs = nodes().at(-1)?.widget?.attrs ?? {}
	for (const name of ["absolute", "left", "glyph", "widget", "drag", "hidden"])
		expect(attrs[name]).toBeUndefined()
})

it("draws a button's icon from the artwork of its name, and its label where the name has none", () => {
	const { last, find, nodes } = mount()
	const square = (id: number, label: string, icon: string): Part[] => [
		{
			id,
			tag: "ts:pressable",
			attrs: { recipe: "button", label, iconOnly: "true" },
			events: ["press"],
		},
		{ id: id + 10, parent: id, tag: "ts:image", attrs: { part: "icon", glyph: icon } },
	]
	last().say(
		tree(
			...square(1, "Hooks", "webhook"),
			...square(2, "Reload", "refresh"),
			...square(3, "Odd", "<svg>no</svg>"),
			{ id: 14, parent: 3, tag: "ts:text", attrs: { part: "label" }, text: "Odd" },
		),
	)
	const glyphs = (name: string) => {
		const control = find(name)
		const within = (node: Node): Node[] => [node, ...node.children.flatMap(within)]
		return control ? within(control).flatMap((node) => node.widget?.attrs.glyph ?? []) : []
	}
	// Tabler's own shapes: an icon Bark has no glyph of is drawn too.
	for (const name of ["Hooks", "Reload"]) {
		expect(glyphs(name)).toHaveLength(1)
		expect(glyphs(name)[0]).toMatch(/^<svg viewBox="0 0 24 24" [^>]*stroke="currentColor"[^>]*><path /)
	}
	expect(glyphs("Hooks")[0]).not.toBe(glyphs("Reload")[0])
	// A name is only ever looked up: what a helper writes in its place is never drawn as a picture.
	expect(glyphs("Odd")).toEqual([])
	expect(nodes().some((node) => node.text === "Odd")).toBe(true)
})

/**
 * A helper of the test's: a shell script, or on Windows, which runs none, the JavaScript runtime running
 * this test with `js` as the helper's script, which it is given as a real helper's is (`helperProcess`).
 */
const script = (sh: string, js: string) => {
	const dir = mkdtempSync(join(tmpdir(), "bark-widget-"))
	if (process.platform === "win32") {
		const helper = join(dir, "widget.exe")
		try {
			linkSync(process.execPath, helper)
		} catch {
			copyFileSync(process.execPath, helper)
		}
		writeFileSync(join(dir, "widget.js"), js)
		return dir
	}
	writeFileSync(join(dir, "widget"), "#!/bin/sh\n" + sh + "\n")
	chmodSync(join(dir, "widget"), 0o755)
	return dir
}

it("splits a real helper's output into lines and reports its exit", async () => {
	vi.useRealTimers()
	const dir = script(
		"printf 'one\\ntw'; sleep 0.1; printf 'o\\nthree'",
		'process.stdout.write("one\\ntw"); setTimeout(() => process.stdout.write("o\\nthree"), 100)',
	)
	const lines: string[] = []
	const gone = vi.fn()
	helperProcess(dir)({ line: (line) => lines.push(line), gone })
	await waitFor(() => expect(gone).toHaveBeenCalled(), 5000)
	// The last words had no newline, so they were never a message.
	expect(lines).toEqual(["one", "two"])
	rmSync(dir, { recursive: true, force: true })
})

it("stops reading a real helper that never ends its line", async () => {
	vi.useRealTimers()
	const dir = script(
		`head -c ${WIDGET_LIMITS.line + 4096} /dev/zero | tr '\\0' a; sleep 30`,
		`process.stdout.write("a".repeat(${WIDGET_LIMITS.line + 4096})); setTimeout(() => {}, 30000)`,
	)
	const lines: string[] = []
	const gone = vi.fn()
	const helper = helperProcess(dir)({ line: (line) => lines.push(line), gone })
	await waitFor(() => expect(gone).toHaveBeenCalled(), 5000)
	expect(lines).toEqual([])
	helper.kill()
	rmSync(dir, { recursive: true, force: true })
})

it("reports a helper that cannot be started as gone", async () => {
	vi.useRealTimers()
	const gone = vi.fn()
	helperProcess(join(tmpdir(), "bark-no-such-widget-dir"))({ line: () => {}, gone })
	await waitFor(() => expect(gone).toHaveBeenCalled(), 5000)
})

/** A view drawn by the real host, with scripted helpers behind its widgets and the patches it wrote. */
function hosted(
	query: Readonly<Record<string, string>>,
	open: BrowserState,
	size = { width: 400, height: 300 },
) {
	const { all, launch, last } = helpers()
	const encode = Schema.encodeSync(BrowserUpdate)
	const patches: string[] = []
	let revision = 0
	const state = (next: BrowserState) =>
		doc.message(Channel.state, encode({ _tag: "Snapshot", revision: ++revision, state: next }))
	const doc = runeDocument(
		3,
		(line) => {
			if (line.startsWith("surface 3 ")) patches.push(line.slice("surface 3 ".length))
		},
		(...message) => {
			if (message[0] === Channel.ready) state(open)
		},
		undefined,
		launch,
	)
	doc.resize(size)
	doc.mount(query)
	/** What the native side holds once every patch so far is applied. */
	const drawn = () => {
		const items = new Map<number, Patch["put"][number]>()
		for (const line of patches) {
			// SAFETY: the host wrote this line itself, as one `Patch`.
			const patch = JSON.parse(line) as Patch
			for (const id of patch.drop) items.delete(id)
			for (const item of patch.put) items.set(item.id, item)
		}
		return [...items.values()]
	}
	return { all, last, doc, state, open, drawn }
}

const modWindow = (mod: ModView) =>
	hosted({ view: "mod", id: mod.manifest.id, command: "run" }, { ...testBrowser, mods: [mod] })

const classed = (items: ReadonlyArray<Patch["put"][number]>, name: string) =>
	items.filter(
		(item) =>
			item.attrs.part === name ||
			[item.attrs.class, item.attrs.states].join(" ").split(" ").includes(name),
	)

it("sizes the palette to a command's header and the box its manifest asked for", async () => {
	vi.useRealTimers()
	const { all, doc, drawn } = hosted(
		{ view: "overlay" },
		{
			...testBrowser,
			mods: [view()],
			overlay: { _tag: "Palette", mode: "NewTab", mod: { id: "test.mod", command: "run" } },
		},
		{ width: 1440, height: 900 },
	)
	try {
		await waitFor(() => expect(all).toHaveLength(1))
		const [sheet] = classed(drawn(), "ts-sheet-panel")
		// 48 of header over the command's 120, centred, with nothing of the sheet's own around them.
		expect(sheet?.attrs).toMatchObject({ width: "600", height: "168", left: "420", clip: "1" })
		expect(sheet?.attrs["padding-top"] ?? "0").toBe("0")
		// The header is the sheet's first stack, a row under a rule.
		const sheetId = sheet?.id
		const header = classed(drawn(), "ts-stack").find((item) => sheet?.children[0] === item.id)
		expect(sheetId).toBeDefined()
		expect(header?.attrs).toMatchObject({ ruleBottom: "ink-line", axis: "row", height: "48" })
	} finally {
		doc.dispose()
	}
})

it("numbers the rows of a mod's list and leaves a single row bare", () => {
	vi.useRealTimers()
	return Effect.gen(function* () {
		const shell = yield* TestShell
		const patches = yield* Queue.unbounded<Patch>()
		yield* mountShell((patch) => Queue.offerUnsafe(patches, patch), helpers().launch)
		yield* Queue.take(patches)
		const rows = (count: number): ModView => ({
			...view("rows." + count),
			manifest: {
				manifestVersion: 1,
				id: "rows." + count,
				name: "Rows",
				sidebar: {
					rows: [{ text: "{a}" }],
					source: { url: "https://example.org/feed", minutes: 30 },
				},
			},
			rows: Array.from({ length: count }, (_, i) => ({
				text: "Row " + i,
				url: i ? "https://example.org" : null,
			})),
		})
		yield* shell.state({ ...sidebar(1), mods: [rows(3), rows(1)] })
		const { put } = yield* Queue.take(patches)
		expect(classed(put, "mod-row").map((row) => row.attrs.marker)).toEqual(["1", "2", "3", undefined])
		// `.mod-list .mod-row + .mod-row`: each row after the first stands 3 points off the one before.
		expect(classed(put, "mod-row").map((row) => row.attrs["margin-top"])).toEqual([
			undefined,
			"3",
			"3",
			undefined,
		])
	}).pipe(Effect.scoped, Effect.provide(testShell()), Effect.timeout("3 seconds"), Effect.runPromise)
})

it.each([
	[
		"disabled",
		(open: BrowserState) => ({ ...open, mods: open.mods.map((m) => ({ ...m, enabled: false })) }),
	],
	["uninstalled", (open: BrowserState) => ({ ...open, mods: [] })],
])("stops a view's helper and starts no other when its mod is %s", async (_, change) => {
	vi.useRealTimers()
	const { all, doc, state, open } = modWindow(view())
	try {
		await waitFor(() => expect(all).toHaveLength(1))
		all[0]?.say(tree(...button(1, "Log")))
		await waitFor(() => expect(doc.find("Log")).toBeDefined())
		state(change(open))
		await waitFor(() => expect(all[0]?.killed).toBe(true))
		await waitFor(() => expect(doc.find("Log")).toBeUndefined())
		expect(all).toHaveLength(1)
	} finally {
		doc.dispose()
	}
})

it("stops a view's helper on a profile switch, and the next profile's view starts its own", async () => {
	vi.useRealTimers()
	const { all, doc, state, open } = modWindow(view())
	try {
		await waitFor(() => expect(all).toHaveLength(1))
		all[0]?.say(tree(...button(1, "Log")))
		await waitFor(() => expect(doc.find("Log")).toBeDefined())
		state({ ...open, activeProfileId: ProfileId.make("work") })
		await waitFor(() => expect(all[0]?.killed).toBe(true))
		await waitFor(() => expect(all).toHaveLength(2))
		// Nothing of the first profile's view is carried over: the helper starts from its source.
		expect(doc.find("Log")).toBeUndefined()
		expect(all[1]?.sent[0]).toContain('"start"')
		expect(all[1]?.killed).toBe(false)
	} finally {
		doc.dispose()
	}
})

it("replaces a view's helper when the mod is installed again, and stops it with the window", async () => {
	vi.useRealTimers()
	const mod = view()
	const { all, doc, state, open } = modWindow(mod)
	try {
		await waitFor(() => expect(all).toHaveLength(1))
		all[0]?.say(tree(...button(1, "Old")))
		await waitFor(() => expect(doc.find("Old")).toBeDefined())
		state({ ...open, mods: [{ ...mod, instance: "test.mod-2" }] })
		await waitFor(() => expect(all).toHaveLength(2))
		expect(all[0]?.killed).toBe(true)
		// The first helper's last tree belongs to a view that is gone.
		all[0]?.say(tree(...button(1, "Stale")))
		all[1]?.say(tree(...button(1, "New")))
		await waitFor(() => expect(doc.find("New")).toBeDefined())
		expect(doc.find("Old")).toBeUndefined()
		expect(doc.find("Stale")).toBeUndefined()
		// A press goes through the host to the helper that drew the button.
		doc.input({ id: doc.find("New")!, kind: "click" })
		expect(all[1]?.sent.at(-1)).toContain('"event"')
	} finally {
		doc.dispose()
	}
	expect(all[1]?.killed).toBe(true)
})

/** What the host writes a helper for an event. */
const Sent = Schema.fromJsonString(
	Schema.TaggedStruct("event", {
		id: Schema.Int,
		kind: Schema.String,
		value: Schema.optional(Schema.String),
	}),
)

it("gives Return on a mod's button to the mod's key handlers first, then presses the button", async () => {
	vi.useRealTimers()
	const { all, doc } = modWindow(view())
	try {
		await waitFor(() => expect(all).toHaveLength(1))
		all[0]?.say(tree(...button(1, "Save", { events: ["click", "keydown"] })))
		await waitFor(() => expect(doc.find("Save")).toBeDefined())
		const sent = () => all[0]?.sent.filter((line) => line.includes('"event"')) ?? []
		expect(doc.input({ id: doc.find("Save")!, kind: "keydown", value: "Enter" })).toBe(true)
		expect(sent().map((line) => Schema.decodeSync(Sent)(line))).toEqual([
			{ _tag: "event", id: 1, kind: "keydown", value: "Enter" },
			{ _tag: "event", id: 1, kind: "click", value: "Enter" },
		])
		// Another key is the mod's alone.
		doc.input({ id: doc.find("Save")!, kind: "keydown", value: "a" })
		expect(sent()).toHaveLength(3)
	} finally {
		doc.dispose()
	}
})
