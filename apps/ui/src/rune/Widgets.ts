import { MOD_STATE_LIMIT, ShellCommand, type ModView, type BrowserState } from "@bark/protocol"
import { tablerIcons } from "@bark/mod-ui/icons"
import { Style } from "@bark/mod-ui/style"
import { controls } from "@bark/mod-ui/vocabulary"
import { Equal, Option, Schema } from "effect"
import { nativeStyle, type ShellStyle } from "./Styles.ts"
import { resolveWidgetColor, resolveWidgetStyle, type WidgetColorToken } from "./WidgetDesign.ts"
import type { Node, Input } from "./Host.ts"
import { numberRow, WIDGET_CONTROL_ACTIONS } from "./Wire.ts"

/** What a widget whose own code failed says in its box. */
const BROKEN = "Widget could not start. Check its code in Settings."

/** What one helper may send. Past a hard limit the widget alone is replaced by "Widget unavailable". */
export const WIDGET_LIMITS = {
	/** Elements in one tree. */
	parts: 512,
	/** Levels below the widget's own box. */
	depth: 24,
	/** UTF-16 units in one message, and waiting for the end of one. */
	line: 524288,
	/** Messages in any one second. */
	messages: 360,
	/** Characters drawn from one text run, label, value or tooltip. Longer text is cut, not refused. */
	text: 2048,
	/** Bytes queued for a helper that has stopped reading. */
	backlog: 1048576,
	/** Milliseconds a helper has to send its first tree. */
	startup: 4000,
	/** Waits before each restart of a failed helper. After the last one it stays unavailable. */
	restarts: [1000, 4000, 16000],
	/** A helper that ran this long had a healthy start, so its next failure starts the waits over. */
	healthy: 30000,
} as const

// The helper never chooses a native ID, an action, an owner, a glyph path or
// a screen position. Accept a bounded preorder tree within the assigned box.
const id = Schema.Int.check(Schema.isGreaterThan(0))
const Part = Schema.Struct({
	id,
	parent: Schema.Int,
	tag: Schema.String,
	text: Schema.optional(Schema.String),
	attrs: Schema.Record(Schema.String, Schema.String),
	events: Schema.Array(Schema.String),
})
type Part = typeof Part.Type
const decode = Schema.decodeUnknownOption(
	Schema.fromJsonString(
		Schema.Union([
			Schema.Struct({
				type: Schema.Literal("tree"),
				parts: Schema.Array(Part).check(Schema.isMaxLength(WIDGET_LIMITS.parts)),
			}),
			Schema.Struct({
				type: Schema.Literal("state"),
				value: Schema.String.check(Schema.isMaxLength(MOD_STATE_LIMIT)),
			}),
			Schema.Struct({
				type: Schema.Literal("control"),
				action: Schema.Literals(WIDGET_CONTROL_ACTIONS),
				id,
			}),
			Schema.Struct({ type: Schema.Literal("failed") }),
		]),
	),
)
const styleOf = Schema.decodeUnknownOption(Schema.fromJsonString(Style))

type Attrs = Record<string, string>
interface Look {
	readonly tag: string
	readonly attrs: Attrs
	readonly recipe?: Readonly<Attrs>
	/** Whether text inside wraps. Buttons, badges and key caps keep one line. */
	readonly wraps: boolean
}
/** What an element hands down: CSS-inherited text properties and whether runs wrap. */
interface Scope {
	readonly recipe?: Readonly<Attrs>
	readonly attrs: Attrs
	readonly wraps: boolean
}
const inherited = ["size", "weight", "tracking", "color", "leading", "numeric", "family", "upper"]
const cut = (value: string) =>
	value.length > WIDGET_LIMITS.text ? value.slice(0, WIDGET_LIMITS.text) + "…" : value
// How each part of a mod's `kit` looks. Extra geometry the style language has no word
// for (minimum heights, rules, the menu's anchor) is added in `kit` below.
const kitStyles = new Map<string, ShellStyle>(
	Object.entries({
		"bk-stack": { layout: "column", gap: 7 },
		"bk-row": { layout: "row", gap: 7 },
		"bk-card": { radius: 9, background: "field", padding: 9, shadow: "field" },
		"bk-title": { font: "heading" },
		"bk-caption": { font: "caption", foreground: "muted" },
		"bk-badge": { background: "key", radius: 6, inset: [2, 6, 2, 6] },
		"bk-spacer": { expand: true },
		"bk-list": { layout: "column", gap: 2 },
		"bk-item": { layout: "row", gap: 6, inset: [6, 8, 6, 8], radius: 7 },
		// The rule over the actions takes a pixel of its own, above the 10 of padding.
		"bk-actions": { layout: "row", gap: 6, justify: "end", inset: [11, 0, 0, 0], margin: [5, 0, 0, 0] },
		"bk-key": { background: "key", radius: 4, inset: [0, 5, 0, 5] },
		"bk-field": { background: "field", radius: 7, inset: [5, 9, 5, 9], shadow: "field" },
		"bk-progress": { height: 5, radius: 3, background: "line" },
		"bk-menu": { layout: "column", padding: 5, radius: 11, background: "palette" },
	}),
)
const SUMMARY_HEIGHT = 26
const inline = new Set(
	"#text span strong b em i small kbd a label output code abbr time mark u s sub sup".split(" "),
)
const headings = new Map<string, string>(
	Object.entries({
		h1: "26",
		h2: "19.5",
		h3: "15",
		h4: "13",
		h5: "11",
		h6: "9",
	}),
)

const pad = (out: Attrs, x: number, y = 0) => {
	out["padding-left"] = out["padding-right"] = String(x)
	if (y) out["padding-top"] = out["padding-bottom"] = String(y)
}

/** Only a control's own options and named artwork cross the helper boundary. */
const recipes = new Set<string>(Object.keys(controls))
function tessera(p: Part, scope: Scope, bar: boolean): Look | undefined {
	const { tag, attrs: a } = p
	if (tag !== "ts:box" && tag !== "ts:text" && tag !== "ts:pressable" && tag !== "ts:image")
		return undefined
	const root = a.part ? scope.recipe : a
	const name = root?.recipe
	if (!root || !name || !recipes.has(name)) return undefined
	const on = (key: string) => root[key] === "true"
	const part = a.part
	const flags = [
		"strong",
		"numeric",
		"truncate",
		"clamp",
		"pill",
		"indeterminate",
		"iconOnly",
		"circle",
		"toggle",
		"destructive",
	].filter(on)
	const states = [
		...(on("checked") || on("selected") ? ["selected" as const] : []),
		...(on("loading") ? ["loading" as const] : []),
		...(on("disabled") ? ["disabled" as const] : []),
	]
	const style = (part?: string) =>
		resolveWidgetStyle(name, bar, {
			part,
			flags,
			states,
			options: {
				axis: root.axis,
				density: root.density,
				align: root.align,
				inset: root.inset,
				role: root.role,
				tone: root.tone,
				size: root.size,
				variant: root.variant,
				appearance: root.appearance,
				severity: root.severity,
			},
		})
	const ink = (token: WidgetColorToken) => resolveWidgetColor(token, bar)
	const out = { ...style(part) }
	let wraps = scope.wraps
	let element = tag === "ts:pressable" ? "button" : "div"
	if (!part) {
		wraps = name !== "button" && name !== "badge" && !on("truncate") && root.role !== "kbd"
		if (on("regularOnly")) out.hidden = "1"
		if (name === "text" || (name === "stack" && a.axis !== "horizontal")) out.shrink = "1"
		if (name === "badge" && on("truncate")) Object.assign(out, { maxWidth: "128", shrink: "1" })
		if (a.label) out.label = cut(a.label)
		if (name === "toggle" && a.appearance !== "checkbox")
			Object.assign(out, {
				switch: on("checked") ? "on" : "off",
				switchSize: "40 24 3",
				switchTrack: ink("pressed"),
				switchEdge: ink("line"),
			})
		if (name === "progress" && a.appearance !== "meter" && scope.attrs.axis !== "row") delete out.grow
	}
	if (name === "divider" && (part?.startsWith("line") || (!a.label && !part))) {
		const line = style("line")
		return {
			tag: "div",
			attrs: {
				...(part && { grow: "1" }),
				height: line.height ?? "1",
				fill: line.fill ?? ink("line"),
			},
			wraps,
			recipe: root,
		}
	}
	if (tag === "ts:text" && part) {
		element = "text"
		if (name === "toggle") out.wrap = "1"
		if (part === "shortcut") out.hidden = "1"
		if (on("loading") && on("over")) out.opacity = "0"
	}
	if (name === "toggle") {
		if (part === "text") out.shrink = "1"
		if (part === "control") {
			if (root.appearance !== "checkbox") out.hidden = "1"
			else out.height = out.minHeight ?? "24"
		}
		if (part === "box" && !on("checked") && !on("indeterminate")) out.border = out.ring ?? ink("box-ring")
	}
	if (part === "track") {
		const value = Number(a.fraction)
		Object.assign(out, {
			height: out.minHeight ?? (root.appearance === "meter" ? "4" : "6"),
			radius: "3",
			fill: out.fill ?? ink("key"),
			label: cut(a.label ?? ""),
			progress: String(Number.isFinite(value) ? Math.min(100, Math.max(0, value * 100)) : 0),
		})
		if (a.waiting === "true") out.waiting = "1"
	}
	if (tag === "ts:image") {
		const size =
			out.width ??
			(part === "mark" || part === "remove" ? "16" : name === "button" && part === "icon" ? "20" : "12")
		const glyph = a.glyph && tablerIcons.get(a.glyph)
		if (a.spinner) {
			Object.assign(out, {
				spinner: "1",
				width: "14",
				height: "14",
				color: scope.attrs.color ?? ink("muted"),
			})
			if (a.over === "true") out.pin = numberRow("pin", [0, 0, 0, 0])
		} else if (glyph)
			Object.assign(out, {
				glyph,
				width: size,
				height: size,
				color: out.color ?? scope.attrs.color ?? ink("muted"),
			})
		else out.hidden = "1"
		if (part === "remove") {
			element = "button"
			Object.assign(out, { label: "Remove", widgetButton: "1" })
		}
	}
	return { tag: element, attrs: out, wraps, recipe: root }
}

/** A Bark kit part or a plain HTML element. */
function kit(p: Part, bar: boolean, inside: ReadonlySet<string>, flows: boolean, inRow: boolean): Look {
	const ink = (name: string) => (bar ? "bar-" : "ink-") + name
	const textColor = ink("text")
	const lineColor = ink("line")
	const keyColor = ink("key")
	const { attrs: a, tag } = p
	const names = (a.class ?? "").split(" ")
	const has = (name: string) => names.includes(name)
	const button = tag === "button" || tag === "summary"
	const style: { -readonly [K in keyof ShellStyle]: ShellStyle[K] } = {}
	for (const name of names) Object.assign(style, kitStyles.get(name))
	const custom =
		a["bark-style"] !== undefined && a["bark-style"].length <= 1024 ? styleOf(a["bark-style"]) : undefined
	const own =
		custom &&
		Option.isSome(custom) &&
		Object.values(custom.value).every((v) => typeof v !== "number" || v <= 2048)
			? custom.value
			: undefined
	const out: Attrs = {}
	const menuItem = tag === "button" && inside.has("bk-menu")
	if (button) {
		// `.bk-button`, which every button in a widget starts from.
		Object.assign(out, { axis: "row", align: "center", justify: "center" })
		if (menuItem) {
			// `.bk-menu button`: a plain row in the body font.
			Object.assign(out, { justify: "start", radius: "6", hover: ink("hover") })
			pad(out, 9, 7)
		} else if (tag === "summary") {
			Object.assign(out, {
				gap: "6",
				radius: "7",
				height: String(SUMMARY_HEIGHT),
				size: "12",
				weight: "550",
			})
			Object.assign(out, { hover: ink("hover"), tracking: "0" })
			pad(out, 8)
		} else if (has("bk-compact")) {
			Object.assign(out, { height: "28", grow: "1", gap: "6", radius: "7", size: "12", weight: "600" })
			Object.assign(out, { numeric: "tabular", tracking: "0", hover: ink("hover") })
			pad(out, 3)
		} else if (has("bk-switch")) {
			// `justify-content: space-between`: the track keeps its size at the trailing edge.
			Object.assign(out, { gap: "8", minHeight: "26", justify: "between" })
			Object.assign(out, {
				switch: a["aria-checked"] === "true" ? "on" : "off",
				switchSize: "30 18 2",
				switchTrack: lineColor,
			})
		} else {
			Object.assign(out, { minHeight: "28", radius: "7", size: "12", weight: "550", tracking: "0" })
			pad(out, 9, 5)
			if (has("bk-primary")) {
				const text = ink("text")
				const mix = (share: number) => text + "+" + ink("palette") + "@" + share
				Object.assign(out, {
					fill: text,
					color: ink("palette"),
					hover: mix(0.86),
					press: mix(0.74),
				})
			} else
				Object.assign(out, {
					fill: keyColor,
					hover: ink("hover"),
					press: ink("pressed"),
				})
		}
	}
	Object.assign(out, nativeStyle({ ...style, ...own }, bar))
	// A fill of the mod's own stays as it is under the pointer.
	if (own?.background) {
		delete out.hover
		delete out.press
	}
	if (tag === "strong" || tag === "b") out.weight ??= "700"
	if (tag === "code" || tag === "pre" || tag === "samp" || (tag === "kbd" && !has("bk-key")))
		out.family = "mono"
	const heading = headings.get(tag)
	if (heading) Object.assign(out, { size: out.size ?? heading, weight: out.weight ?? "700" })
	if (has("bk-badge") && !own?.font) Object.assign(out, { size: "11", weight: "600", numeric: "tabular" })
	if (has("bk-key")) {
		if (!own?.font) Object.assign(out, { size: "11", weight: "500", leading: "1.5", tracking: "0" })
		// `.bk-button .bk-key`: set off from the label, in a wash of the button's own ink.
		if (inside.has("bk-button")) {
			out["margin-left"] = "7"
			if (!own?.background) out.fill = (inside.has("bk-primary") ? ink("palette") : textColor) + "@0.15"
		}
	}
	if (has("bk-actions")) out.ruleTop = lineColor
	if (has("bk-field")) Object.assign(out, { minHeight: "28", justify: "center" })
	if (tag === "hr") {
		Object.assign(out, { height: "1", fill: lineColor })
		out["margin-top"] = out["margin-bottom"] = "2"
	}
	if (tag === "input" || tag === "textarea") {
		out.widgetField = "1"
		// `.bk-field { width: 100% }`: all of a row's spare width.
		if (inRow) out.grow = "1"
		out.value = cut(a.value ?? "")
		out.placeholder = cut(a.placeholder ?? "")
		out.label = cut(a["aria-label"] ?? a.placeholder ?? "")
		if (a.type === "password") out.type = "password"
	}
	if (has("bk-progress")) {
		out.label = cut(a["aria-label"] ?? "")
		const value = Number(a["aria-valuenow"] ?? 0)
		out.progress = String(Number.isFinite(value) ? Math.min(100, Math.max(0, value)) : 0)
	}
	// The host draws the track of a kit switch, so its placeholder element takes no room.
	if (has("bk-track")) out.hidden = "1"
	if (has("bk-switch") && !has("bk-track")) out.label = cut(a["aria-label"] ?? "")
	// Inline content runs along the line. A block of only inline children is one line too.
	if (!out.axis && (inline.has(tag) || flows)) Object.assign(out, { axis: "row", align: "center" })
	if (inline.has(tag) && !out.grow) out.shrink = "1"
	const oneLine = button || has("bk-badge") || has("bk-key") || tag === "kbd"
	return {
		tag: button ? "button" : tag === "input" || tag === "textarea" ? tag : "div",
		attrs: out,

		wraps: !oneLine,
	}
}

const events = ["click", "pointerenter", "pointerleave", "input", "blur", "keydown", "change"]

/** One element of a mod's tree as native attributes. `inside` holds the classes of its ancestors. */
function appearance(p: Part, scope: Scope, bar: boolean, inside: ReadonlySet<string>, flows: boolean): Look {
	const { attrs: a, tag } = p
	if (tag === "#text") {
		const attrs: Attrs = {}
		for (const name of inherited) if (scope.attrs[name]) attrs[name] = scope.attrs[name]
		if (scope.wraps) Object.assign(attrs, { wrap: "1", anywhere: "1" })
		return { tag: "text", attrs, wraps: scope.wraps }
	}
	const inRow = scope.attrs.axis === "row"
	const look = tessera(p, scope, bar) ?? kit(p, bar, inside, flows, inRow)
	const out = look.attrs
	const pressable = look.tag === "button"
	for (const name of inherited)
		if (out[name] === undefined && scope.attrs[name]) out[name] = scope.attrs[name]
	if (a.disabled !== undefined) {
		Object.assign(out, { disabled: "1", opacity: tag.startsWith("ts:") ? "0.5" : "0.48" })
		delete out.hover
		delete out.press
	} else if (a.loading === "true") {
		// A loading button keeps its look and its place in the tab order, and swallows presses.
		delete out.hover
		delete out.press
	}
	if (a.title && !out.title) out.title = cut(a.title)
	if (pressable) out.widgetButton = "1"
	out.events = p.events.filter((e) => events.includes(e)).join(" ")
	if (a.part === "remove" || p.events.includes("press")) out.events += " click"
	if (a.removable === "true") out.events += " keydown"
	return { ...look, attrs: out }
}

/** The margin around a widget, by surface. */
const frame = (surface: string): Attrs => {
	const fill = { axis: "column", grow: "1" }
	const inset = (top: number, sides: number, bottom: number) => ({
		...fill,
		"padding-top": String(top),
		"padding-right": String(sides),
		"padding-bottom": String(bottom),
		"padding-left": String(sides),
	})
	if (surface === "command" || surface === "window") return inset(14, 16, 14)
	return surface === "toolbar" || surface === "littleArc" ? fill : inset(4, 6, 6)
}

/** The isolated process behind one widget. A test drives the same session with a scripted one. */
export interface Helper {
	/** False when the helper has stopped reading and the line was not sent. */
	readonly write: (line: string) => boolean
	readonly kill: () => void
}
export type Launch = (on: { line: (line: string) => void; gone: () => void }) => Helper

export interface WidgetNode {
	attrs: Record<string, string>
	input: (event: typeof Input.Type) => boolean
}
export interface WidgetHooks {
	create: (tag: string) => Node
	remove: (node: Node) => void
	mark: (node: Node) => void
	commit: () => void
	control?: (action: "focus" | "blur" | "select" | "scroll", id: string) => void
	send: (command: ShellCommand) => void
}
export function attachWidget(launch: Launch, owner: Node, browser: BrowserState, hooks: WidgetHooks) {
	const profile = browser.activeProfileId
	const key = owner.attrs.get("data-mod")
	const surface = owner.attrs.get("data-surface")
	const command = owner.attrs.get("data-command") ?? ""
	const mod = browser.mods.find((m) => m.manifest.id === key)
	if (!mod?.enabled || !surface || profile !== owner.attrs.get("data-profile")) return
	const { manifest, instance } = mod
	const source = manifest.ui?.source ?? manifest.sidebar?.widget?.source
	if (!source) return

	const bar = () => owner.style?.bar ?? false
	const room = Number(owner.attrs.get("data-height"))
	// Native elements by the part or the host-made piece they draw: "7", "7/0", "7/0/1".
	const nodes = new Map<string, Node>()
	/** The names the draw in progress has placed. The rest are removed when it ends. */
	const used = new Set<string>()
	let parts: ReadonlyArray<Part> = []
	let helper: Helper | undefined
	let closed = false
	let expanded = false
	let latest: ModView = mod
	let sent: ModView | undefined
	let index = 0
	let pending: string | undefined
	let timer: ReturnType<typeof setTimeout> | undefined
	let startup: ReturnType<typeof setTimeout> | undefined
	let retry: ReturnType<typeof setTimeout> | undefined
	let failures = 0
	let started = 0
	let epoch = 0
	let messages = 0
	const flush = () => {
		if (instance && pending !== undefined)
			hooks.send(
				ShellCommand.cases.SetModState.make({ profile, id: manifest.id, instance, value: pending }),
			)
		pending = undefined
	}
	const send = <T>(value: T) => {
		if (helper && !helper.write(JSON.stringify(value))) fail()
	}
	function dispatch(p: Part, event: typeof Input.Type, raises?: string) {
		if (closed || !helper) return false
		if (p.attrs.disabled !== undefined || p.attrs.loading === "true") return false
		if (event.kind === "click" && p.tag === "summary") {
			toggleActions()
			return true
		}
		const removes =
			p.attrs.removable === "true" &&
			event.kind === "keydown" &&
			(event.value === "Delete" || event.value === "Backspace")
		const kind = removes
			? "remove"
			: event.kind !== "click"
				? event.kind
				: (raises ?? (p.events.includes("change") ? "change" : "click"))
		send({ _tag: "event", id: p.id, kind, value: event.value })
		if (event.kind === "click" && expanded) toggleActions()
		return true
	}
	const menu = () => parts.find((p) => p.attrs.class === "bk-menu")
	function buttons() {
		const parent = menu()?.id
		return parts.filter(
			(p) => p.parent === parent && p.tag === "button" && p.attrs.disabled === undefined,
		)
	}
	function focus(p?: Part) {
		const node = p && nodes.get(String(p.id))
		if (node) hooks.control?.("focus", String(node.id))
	}
	function toggleActions() {
		expanded = !expanded
		index = 0
		draw()
		focus(expanded ? buttons()[0] : parts.find((p) => p.tag === "summary"))
	}
	const base = (): Scope => ({
		attrs: {
			size: "13",
			weight: "400",
			leading: "1.35",
			tracking: "0",
			color: resolveWidgetColor("fg", bar()),
		},
		wraps: true,
	})
	function place(
		name: string,
		tag: string,
		attrs: Attrs,
		parent: Node,
		text?: string,
		part?: Part,
		raises?: string,
	) {
		let node = nodes.get(name)
		if (node && node.tag !== tag) {
			hooks.remove(node)
			node = undefined
		}
		const drawn = node ?? hooks.create(tag)
		drawn.parent = parent
		drawn.children = []
		drawn.text = text
		// A press can arrive after the tree that drew its target was replaced: it reaches nothing.
		const input = (event: typeof Input.Type) =>
			part !== undefined && nodes.get(name) === drawn && dispatch(part, event, raises)
		drawn.widget = { attrs, input }
		nodes.set(name, drawn)
		used.add(name)
		parent.children.push(drawn)
		hooks.mark(drawn)
		return drawn
	}
	// Rebuild from the last tree. Native IDs are kept per part, so a press already on its
	// way still reaches the control it was aimed at, and never one that replaced it.
	function draw(message?: string) {
		used.clear()
		for (const n of nodes.values()) n.children = []
		owner.children = []
		hooks.mark(owner)
		const root = place("root", "div", frame(surface ?? ""), owner)
		const start = base()
		if (message !== undefined) {
			// A widget whose own code failed says so in its own text. A limit it met is a note.
			const look: Attrs =
				message === BROKEN ? { wrap: "1" } : { size: "12", color: resolveWidgetColor("muted", bar()) }
			place("notice", "text", { ...start.attrs, ...look, title: message }, root, message)
		}
		const scopes = new Map<number, Scope>()
		const owners = new Map<number, Part>()
		const classes = new Map<number, ReadonlySet<string>>([[0, new Set()]])
		const children = new Map<number, Part[]>()
		for (const p of parts) children.set(p.parent, [...(children.get(p.parent) ?? []), p])
		for (const p of message === undefined ? parts : []) {
			const parent = nodes.get(String(p.parent)) ?? root
			const scope = scopes.get(p.parent) ?? start
			const inside = classes.get(p.parent) ?? new Set<string>()
			const below = children.get(p.id) ?? []
			const flows = below.length > 1 && below.every((c) => inline.has(c.tag))
			const look = appearance(p, scope, bar(), inside, flows)
			const { attrs } = look
			if (p.attrs.class === "bk-menu") {
				// `.bk-menu`: above its trigger, flush with its trailing edge, scrolling when tall.
				Object.assign(attrs, {
					actions: "1",
					pin: numberRow("pin", [null, null, 0, SUMMARY_HEIGHT + 6]),
					width: "205",
					border: resolveWidgetColor("line", bar()),
					lift: "1",
					scroll: "1",
					maxHeight: String(Math.max(60, (Number.isFinite(room) ? room : 420) - 60)),
				})
				if (!expanded) attrs.hidden = "1"
			}
			const remove = p.tag === "ts:image" && p.attrs.part === "remove"
			const owner = remove ? owners.get(p.parent) : p
			place(
				String(p.id),
				look.tag,
				attrs,
				parent,
				p.text === undefined ? undefined : cut(p.text),
				owner,
				remove ? "remove" : undefined,
			)
			if (look.tag === "button")
				attrs.label ??= cut(
					p.attrs["aria-label"] ?? p.attrs.label ?? below.map((c) => c.text ?? "").join(""),
				)
			const names = new Set(inside)
			for (const name of (p.attrs.class ?? "").split(" ")) names.add(name)
			classes.set(p.id, names)
			scopes.set(p.id, { attrs, wraps: look.wraps, recipe: look.recipe })
			if (p.tag === "ts:pressable") owners.set(p.id, p)
		}
		for (const [name, node] of nodes)
			if (!used.has(name)) {
				hooks.remove(node)
				nodes.delete(name)
			}
		hooks.commit()
	}
	function show(next: ReadonlyArray<Part>) {
		const depth = new Map([[0, 0]])
		for (const part of next) {
			const level = depth.get(part.parent)
			if (level === undefined || level >= WIDGET_LIMITS.depth || depth.has(part.id)) return fail()
			depth.set(part.id, level + 1)
		}
		clearTimeout(startup)
		parts = next
		if (!menu()) expanded = false
		draw()
	}
	function stop() {
		clearTimeout(startup)
		clearTimeout(timer)
		timer = undefined
		flush()
		const running = helper
		helper = undefined
		running?.kill()
	}
	function close() {
		if (closed) return
		closed = true
		clearTimeout(retry)
		stop()
	}
	// One widget's fault: end its helper, say so in its own box and try again a few times. `broken` is
	// its own code throwing. The rest are limits the host has.
	function fail(broken = false) {
		if (closed || !helper) return
		if (performance.now() - started > WIDGET_LIMITS.healthy) failures = 0
		stop()
		parts = []
		expanded = false
		draw(broken ? BROKEN : "Widget unavailable")
		const wait = WIDGET_LIMITS.restarts[failures++]
		if (wait !== undefined) retry = setTimeout(start, wait)
	}
	function receive(from: Helper, line: string) {
		if (closed || helper !== from) return
		const now = performance.now()
		if (now - epoch > 1000) {
			epoch = now
			messages = 0
		}
		if (++messages > WIDGET_LIMITS.messages || line.length > WIDGET_LIMITS.line) return fail()
		const message = decode(line)
		if (Option.isNone(message)) return fail()
		const payload = message.value
		if (payload.type === "failed") return fail(true)
		if (payload.type === "tree") return show(payload.parts)
		if (payload.type === "control") {
			const target = nodes.get(String(payload.id))
			if (target) hooks.control?.(payload.action, String(target.id))
			return
		}
		if (!instance || !payload.value) return
		pending = payload.value
		if (!timer) {
			flush()
			timer = setTimeout(() => {
				timer = undefined
				flush()
			}, 50)
		}
	}
	function start() {
		if (closed) return
		started = epoch = performance.now()
		messages = 0
		sent = undefined
		// A stale helper's last lines and exit must never end its replacement.
		const running: Helper = launch({
			line: (line) => receive(running, line),
			// An error nothing in the widget caught ends its helper.
			gone: () => {
				if (helper === running) fail(true)
			},
		})
		helper = running
		startup = setTimeout(fail, WIDGET_LIMITS.startup)
		update(latest)
	}
	function update(next: ModView) {
		latest = next
		if (!helper) return
		const data = { rows: next.rows, status: next.status, shared: next.shared ?? null }
		if (
			sent &&
			sent.shared === next.shared &&
			sent.status === next.status &&
			Equal.equals(sent.rows, next.rows)
		)
			return
		const first = sent === undefined
		sent = next
		send(first ? { _tag: "start", route: { surface, command }, source, data } : { _tag: "update", data })
	}
	start()
	return {
		close,
		update,
		instance,

		profile,
		keyboard(value: string) {
			if (surface !== "command" && surface !== "window") return false
			if (value === "ModActions" && parts.some((p) => p.tag === "summary")) {
				toggleActions()
				return true
			}
			if (expanded && value !== "Escape") {
				const choices = buttons()
				if (!choices.length) return true
				if (value === "ArrowDown" || value === "ArrowUp") {
					index = (index + (value === "ArrowUp" ? -1 : 1) + choices.length) % choices.length
					focus(choices[index])
					return true
				}
				const action = choices[index]
				return (
					value === "Enter" &&
					action !== undefined &&
					dispatch(action, { kind: "click", id: action.id })
				)
			}
			if (value === "Escape") {
				if (expanded) toggleActions()
				else if (surface === "command") hooks.send(ShellCommand.cases.BackModCommand.make({}))
				else return false
				return true
			}
			const primary = parts.find(
				(p) => p.attrs["data-bk-primary"] !== undefined && p.attrs.disabled === undefined,
			)
			return (
				value === "Enter" &&
				primary !== undefined &&
				dispatch(primary, { kind: "click", id: primary.id })
			)
		},
	}
}
