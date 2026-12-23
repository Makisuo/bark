/**
 * What assistive technology is told about one part. The web renderer gets this from the DOM and the
 * ARIA attributes the components set. Rune has neither, so the host works out the same role, name
 * and states here and sends them with the part, for the native side to hand to Rune.
 */

import { numberRow } from "./Wire.ts"

/** The parts of the host's tree this reads. */
export interface Part {
	readonly id: number
	readonly tag: string
	readonly text?: string
	readonly attrs: ReadonlyMap<string, string>
	readonly children: readonly Part[]
	readonly parent?: Part
}

/**
 * What one part says. `fromContent` is set when a change inside the part changes what it says.
 * `live` is what a live part holds now, which a reader is told when it changes.
 */
export interface Spoken {
	readonly attrs: Readonly<Record<string, string>>
	readonly fromContent: boolean
	readonly live?: { readonly words: string; readonly assertive: boolean }
}

const TAG_ROLES = new Map(
	Object.entries({
		a: "link",
		aside: "complementary",
		button: "button",
		dialog: "dialog",
		hr: "separator",
		img: "img",
		main: "main",
		nav: "navigation",
		ol: "list",
		progress: "progressbar",
		summary: "button",
		textarea: "textbox",
		ul: "list",
	}),
)
const INPUT_ROLES = new Map(
	Object.entries({
		checkbox: "checkbox",
		radio: "radio",
		range: "slider",
		search: "searchbox",
	}),
)
/** Roles a reader names by the words inside them, when the component gave no `aria-label`. */
const NAMED_BY_CONTENT = new Set([
	"button",
	"checkbox",
	"combobox",
	"link",
	"menuitem",
	"menuitemcheckbox",
	"menuitemradio",
	"option",
	"radio",
	"switch",
	"tab",
	"treeitem",
])
/** Roles that carry a number between two ends. */
const RANGED = new Set(["slider", "progressbar", "meter", "scrollbar", "spinbutton"])
const HEADING = /^h([1-6])$/
/** A shortcut a tooltip ends with: "Send Feedback (⌥⌘F)". */
const TITLE_KEYS = /\(([⌃⌥⇧⌘][^()]*)\)\s*$/
const KEY_NAMES = new Map(Object.entries({ Control: "⌃", Alt: "⌥", Shift: "⇧", Meta: "⌘" }))

const truthy = (value: string | undefined) => value !== undefined && value !== "false"

/** Whether a field takes no typing: a component sets `readonly` as an attribute or `readOnly` as a property. */
export const isReadOnly = (attrs: ReadonlyMap<string, string>) =>
	attrs.has("readonly") || attrs.has("readOnly")
const tidy = (words: string) => words.replace(/\s+/g, " ").trim()

/** Whether the part and everything in it is kept from a reader, as `aria-hidden` and `inert` do. */
const silent = (part: Part) =>
	part.attrs.get("aria-hidden") === "true" ||
	part.attrs.has("hidden") ||
	part.attrs.has("inert") ||
	(part.tag === "img" && part.attrs.get("alt") === "" && !part.attrs.has("aria-label"))

const silentAbove = (part: Part) => {
	for (let above = part.parent; above; above = above.parent) if (silent(above)) return true
	return false
}

/** The explicit role, else the one HTML gives the tag. A part with neither is a plain box. */
export const roleOf = (part: Part): string | undefined => {
	const explicit = part.attrs.get("role")
	if (explicit) return explicit
	if (part.tag === "input") return INPUT_ROLES.get(part.attrs.get("type") ?? "text") ?? "textbox"
	if (HEADING.test(part.tag)) return "heading"
	// A list item outside a list means nothing, and a region or form with no name is no landmark.
	if (part.tag === "li") return part.parent && roleOf(part.parent) === "list" ? "listitem" : undefined
	if (part.tag === "section" || part.tag === "form") {
		const named = part.attrs.has("aria-label") || part.attrs.has("aria-labelledby")
		return named ? (part.tag === "form" ? "form" : "region") : undefined
	}
	// Rune draws a select as its choice, which opens into its options: a pop-up button, then a list.
	if (part.tag === "select") return part.attrs.has("expanded") ? "listbox" : undefined
	if (part.tag === "option") return part.parent?.attrs.has("expanded") ? "option" : "combobox"
	// With no role of its own a live part would join its parent, and nothing would be announced.
	if (part.attrs.has("aria-live")) return part.attrs.get("aria-live") === "assertive" ? "alert" : "status"
	return TAG_ROLES.get(part.tag)
}

/**
 * The words inside a part as a reader says them: text in order, each element's words set apart,
 * without what is hidden from readers and without key caps, which `keys` collects instead.
 */
const wordsIn = (part: Part, keys: string[]): string => {
	let words = ""
	for (const child of part.children) {
		if (child.tag === "text") words += child.text ?? ""
		else if (silent(child)) continue
		else if (isKeys(child))
			keys.push((child.attrs.get("aria-label") ?? capsIn(child)).replace(/\s+/g, ""))
		else {
			const own =
				child.attrs.get("aria-label") ?? (child.tag === "img" ? child.attrs.get("alt") : undefined)
			words += " " + (own ?? wordsIn(child, keys)) + " "
		}
	}
	return words
}

/** Everything written on a run of key caps. */
const capsIn = (part: Part): string => part.text ?? part.children.map(capsIn).join("")

/** A key cap, or a run of nothing but key caps: a shortcut as it is drawn. */
const isKeys = (part: Part): boolean =>
	part.tag === "kbd" || (part.children.length > 0 && part.children.every((child) => child.tag === "kbd"))

/** `aria-keyshortcuts` ("Meta+O") as macOS writes a shortcut ("⌘O"). */
const keysOf = (shortcut: string) =>
	shortcut
		.split(" ")[0]
		?.split("+")
		.map((key) => KEY_NAMES.get(key) ?? key.toUpperCase())
		.join("")

/** The nearest part above that a reader treats as one control, whose key caps are its shortcut. */
const controlAbove = (part: Part) => {
	for (let above = part.parent; above; above = above.parent) {
		const role = roleOf(above)
		if (role !== undefined && NAMED_BY_CONTENT.has(role)) return above
	}
	return undefined
}

/** The first control inside a part, in the order a reader meets them. */
const firstControl = (part: Part): Part | undefined => {
	for (const child of part.children) {
		if (child.tag === "text" || silent(child)) continue
		const role = roleOf(child)
		if (role !== undefined && NAMED_BY_CONTENT.has(role)) return child
		const inside = firstControl(child)
		if (inside) return inside
	}
	return undefined
}

/**
 * The parts an id list (`aria-labelledby="title hint"`) names, in its order, without those not there.
 * One part is handed to the native side by its key. Several are said as their words run together,
 * as the web does, since the native side takes a single key.
 */
const referenced = (
	list: string | undefined,
	find: (id: string) => Part | undefined,
): { readonly key?: string; readonly words?: string } | undefined => {
	const parts = (list ?? "")
		.split(/\s+/)
		.filter((id) => id !== "")
		.flatMap((id) => find(id) ?? [])
	const [only, ...more] = parts
	if (only === undefined) return undefined
	if (more.length === 0) return { key: String(only.id) }
	return { words: tidy(parts.map((part) => part.attrs.get("aria-label") ?? wordsIn(part, [])).join(" ")) }
}

/** The `label` element a field sits in, which names it as the DOM's label does. */
const labelAbove = (part: Part) => {
	for (let above = part.parent; above; above = above.parent) if (above.tag === "label") return above
	return undefined
}

/**
 * What the part says: `role`, `label` (`row` for a list item named for the control in it),
 * `describe`, `keys`, `level`, `meter` ("now min max"), `valueText`, the keys of the parts `aria-labelledby`, `aria-describedby` and
 * `aria-activedescendant` name, and `aria`, its states as words. `find` resolves a DOM id.
 */
export const spoken = (part: Part, find: (id: string) => Part | undefined): Spoken => {
	const get = (name: string) => part.attrs.get(name)
	const attrs: Record<string, string> = {}
	const states: string[] = []
	let fromContent = false
	// A control's key caps are its shortcut, which it says itself.
	if (silent(part) || (isKeys(part) && controlAbove(part))) {
		return { attrs: { aria: "hidden" }, fromContent }
	}
	const role = roleOf(part)
	if (role === undefined) return { attrs, fromContent }
	if (role === "presentation" || role === "none") return { attrs, fromContent }
	// A list with nothing in it is not worth a stop: a reader would hear "list, 0 items".
	if (role === "list" && part.children.length === 0) return { attrs, fromContent }
	attrs.role = role

	const keys: string[] = []
	const explicit = get("aria-label") ?? (part.tag === "img" ? get("alt") : undefined)
	let label = explicit
	if (label === undefined && part.tag === "option") {
		// The pop-up button is named for its setting and says its choice as its value.
		const choice = tidy(wordsIn(part, keys))
		label = role === "combobox" ? (part.parent?.attrs.get("aria-label") ?? choice) : choice
		if (role === "combobox" && label !== choice) attrs.valueText = choice
		fromContent = true
	} else if (label === undefined && NAMED_BY_CONTENT.has(role)) {
		label = tidy(wordsIn(part, keys))
		fromContent = true
	} else if (NAMED_BY_CONTENT.has(role)) {
		wordsIn(part, keys)
		fromContent = true
	}
	if (label === undefined && role === "listitem") {
		// Rune leaves a list item without a name, and a reader then says only "group". A row is named
		// for its first control, since for a folder of rows everything in it is all of their names run
		// together, and a row with no control for its words. The name goes as `row`: `label` is how a
		// control is found by name, and the row is not the control.
		const first = firstControl(part)
		const name = first?.attrs.get("aria-label") ?? tidy(wordsIn(first ?? part, []))
		if (name) attrs.row = name
		fromContent = true
	}
	if (label === undefined && (part.tag === "input" || part.tag === "textarea")) {
		const field = labelAbove(part)
		label = (field && tidy(wordsIn(field, []))) || get("title") || get("placeholder")
	}
	const target = label ? undefined : referenced(get("aria-labelledby"), find)
	if (target?.key) attrs.labelledBy = target.key
	else if (target?.words) label = target.words
	const title = get("title")
	// An icon alone says nothing: its tooltip names it, without the shortcut the tooltip ends with.
	if (!label && !target?.key && NAMED_BY_CONTENT.has(role) && title)
		label = tidy(title.replace(TITLE_KEYS, ""))
	if (label) attrs.label = label

	const shortcut =
		keys.filter((key) => key !== "").join("") ||
		(title && TITLE_KEYS.exec(title)?.[1]) ||
		keysOf(get("aria-keyshortcuts") ?? "") ||
		""
	if (shortcut) attrs.keys = shortcut
	const current = get("aria-current")
	const said = [
		truthy(current) ? (current === "true" ? "current" : "current " + current) : "",
		get("aria-description") ?? "",
		// The tooltip, unless it only repeats the name. The native side says it when nothing else does.
		shortcut || truthy(current)
			? title && !tidy(title).startsWith(attrs.label ?? "\0")
				? title
				: ""
			: "",
		shortcut,
	].filter((words) => words !== "")
	if (said.length) attrs.describe = said.join(", ")
	const describer = said.length ? undefined : referenced(get("aria-describedby"), find)
	if (describer?.key) attrs.describedBy = describer.key
	else if (describer?.words) attrs.describe = describer.words
	const active = get("aria-activedescendant")
	const highlighted = active === undefined ? undefined : find(active)
	if (highlighted) attrs.active = String(highlighted.id)

	const level = get("aria-level") ?? HEADING.exec(part.tag)?.[1]
	if (level) attrs.level = level
	if (RANGED.has(role)) {
		const now = get("aria-valuenow") ?? (part.tag === "input" ? get("value") : undefined)
		const read = (value: string | undefined) =>
			value === undefined || value.trim() === "" ? Number.NaN : Number(value)
		const meter = [
			read(now),
			read(get("aria-valuemin") ?? get("min") ?? "0"),
			read(get("aria-valuemax") ?? get("max") ?? "100"),
		] as const
		// A value that is not a number leaves the reader without one, as Rust would refuse the row.
		if (meter.every(Number.isFinite)) attrs.meter = numberRow("meter", meter)
	}
	const text = get("aria-valuetext")
	if (text) attrs.valueText = text

	const checked =
		get("aria-checked") ??
		get("aria-pressed") ??
		(part.tag === "input" && (role === "checkbox" || role === "radio")
			? String(part.attrs.has("checked"))
			: undefined)
	if (checked !== undefined)
		states.push(checked === "mixed" ? "mixed" : checked === "true" ? "checked" : "unchecked")
	const selected =
		get("aria-selected") ??
		(part.tag === "option" && role === "option"
			? String(part.parent?.attrs.get("value") === get("value"))
			: undefined)
	if (selected === "true") states.push("selected")
	const expanded =
		get("aria-expanded") ?? (role === "combobox" && part.tag === "option" ? "false" : undefined)
	if (expanded !== undefined) states.push(expanded === "true" ? "expanded" : "collapsed")
	if (get("aria-disabled") === "true") states.push("dimmed")
	if (get("aria-busy") === "true") states.push("busy")
	if (truthy(get("aria-invalid"))) states.push("invalid")
	if (get("aria-readonly") === "true" || isReadOnly(part.attrs)) states.push("readonly")
	const live = get("aria-live")
	if (live === "polite" || live === "assertive") states.push(live)
	else if (live === "off") states.push("quiet")
	if (states.length) attrs.aria = states.join(" ")
	// `status`, `log` and `alert` are live without saying so, as they are on the web.
	const urgency =
		live === "polite" || live === "assertive"
			? live
			: live === "off"
				? undefined
				: role === "alert"
					? "assertive"
					: role === "status" || role === "log"
						? "polite"
						: undefined
	if (urgency === undefined || silentAbove(part)) return { attrs, fromContent }
	const words = attrs.label ?? tidy(wordsIn(part, []))
	return { attrs, fromContent: true, live: { words, assertive: urgency === "assertive" } }
}
