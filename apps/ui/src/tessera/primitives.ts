/**
 * The shared primitive host and Bark's stateful extensions. Native parts keep their edit revisions,
 * list relationships, focus and exit motion between patches. Layout and text come from screen.ts.
 */
import type { View } from "@effect/ui"
import type { Html } from "@effect/ui/html"
import type { ScrollTarget } from "@mapletechlabs/tessera"
import * as Revisions from "@mapletechlabs/tessera/native/revisions"
import { Predicate, Schema } from "effect"
import { NativeClass } from "../native-contract.ts"
import { capsOf, GLYPHS } from "./parts.ts"
import { steppedChoice } from "../SheetControls.ts"
import { extensions } from "./extensions.ts"
import { nativeKeys, nativeName, type NativeControl } from "./vocabulary.ts"
import { commandHeight, introCover, isStepping, tabLayout } from "./presentation.ts"

/** A listener on one of a primitive's parts: the host's payload in, whether it dispatched. */
type Listener = (payload: unknown, onMessage?: (options: View.EventOptions) => void) => boolean

interface Events {
	readonly handlers: Readonly<Record<string, View.Handler<unknown, any>>>
	readonly dispatch: (
		event: string,
		handler: View.Handler<unknown, any>,
		payload: unknown,
		onMessage?: (options: View.EventOptions) => void,
	) => boolean
}

/** One `ts:*` element: its outer node, the node its children go in, and how it applies a prop. */
export interface Primitive<N> {
	readonly key: string
	readonly outer: N
	readonly content: N
	readonly set: (name: string, value: unknown) => void
	readonly annotations?: (value: unknown) => void
	events: Events | undefined
	/** The slot it is, for the primitive it goes in (`ts:slot`'s `name`). */
	readonly slot?: string
	/** The row key it carries (`key`), for a list's `scrollTo({ key })`. */
	rowKey?: string
	/** Places a child itself, where its slot goes; false leaves it to the content node. */
	readonly place?: (child: N, ref: N | undefined, slot: string | undefined) => boolean
	/** The part focus and selection go to (a field's input). */
	readonly focus?: N
	/** After a patch changed anything: work out what depends on other primitives (a field's listbox). */
	readonly sync?: () => void
	readonly scrollTo?: (to: ScrollTarget) => boolean
	/** Whether a listbox list (`role` `listbox`), and its content's id. */
	readonly listbox?: () => string | undefined
	/** A listbox row that is current: its option's id. */
	readonly currentOption?: () => string | undefined
	readonly dispose?: () => void
}

/** What a primitive builds with: the inner host's node operations, and the wrapper's shared state. */
export interface Kit<N> {
	readonly el: (tag: string, attrs?: Readonly<Record<string, string | undefined>>) => N
	readonly text: (value: string) => N
	readonly setText: (node: N, value: string) => void
	readonly attr: (node: N, name: string, value: string | undefined) => void
	readonly prop: (node: N, name: string, value: unknown) => void
	readonly append: (parent: N, child: N, ref?: N) => void
	readonly remove: (node: N) => void
	readonly on: (
		node: N,
		listeners: Readonly<Record<string, Listener>>,
		options?: Readonly<Record<string, View.EventOptions>>,
	) => void
	readonly fire: (
		primitive: Primitive<N>,
		event: string,
		payload?: unknown,
		onMessage?: (options: View.EventOptions) => void,
	) => boolean
	/** Runs once the patch is committed: a command on a part the patch made (scrolling a row into view). */
	readonly later: (run: () => void) => void
	readonly html: Html.Host["Service"]
	readonly element: (node: N) => globalThis.Element
	/** Whether the pointer is somewhere new: a row moving under a still pointer is not hovered. */
	readonly moved: (at: { readonly x: number; readonly y: number }) => boolean
	readonly id: (prefix: string) => string
	readonly ancestors: (node: N) => Iterable<N>
	readonly primitives: () => Iterable<Primitive<N>>
	readonly primitiveOf: (node: N) => Primitive<N> | undefined
}

type Make = <N>(kit: Kit<N>, key: string, props: Readonly<Record<string, unknown>>) => Primitive<N>

const textOf = (value: unknown) => (typeof value === "string" ? value : "")

const flag = <N>(kit: Kit<N>, node: N, name: string, value: unknown) =>
	kit.attr(node, `data-${name}`, value === true ? "" : undefined)

const option = <N>(kit: Kit<N>, node: N, name: string, value: unknown) =>
	kit.attr(node, `data-${name}`, typeof value === "string" ? value : undefined)

/** A Bark glyph, drawn by the host from its class (`Icon.ts`). */
const glyph = <N>(kit: Kit<N>, name: string, part?: string) =>
	kit.el("span", { class: `icon icon-${name}`, "aria-hidden": "true", "data-ts-part": part })

// BOUNDARY: a host's event payloads, plain data from Rune or the test host; each listener decodes its own.
const KeyPayload = Schema.Struct({
	key: Schema.String,
	ctrl: Schema.Boolean,
	alt: Schema.Boolean,
	shift: Schema.Boolean,
	meta: Schema.Boolean,
	composing: Schema.optional(Schema.Boolean),
	selectionStart: Schema.optional(Schema.NullOr(Schema.Finite)),
	selectionEnd: Schema.optional(Schema.NullOr(Schema.Finite)),
})
const decodeKey = Schema.decodeUnknownOption(KeyPayload)
const decodeValue = Schema.decodeUnknownOption(
	Schema.Struct({ value: Schema.String, inputType: Schema.optional(Schema.String) }),
)
const decodePoint = Schema.decodeUnknownOption(Schema.Struct({ x: Schema.Finite, y: Schema.Finite }))

const decodeOptions = Schema.decodeUnknownOption(
	Schema.Array(
		Schema.Struct({
			value: Schema.String,
			label: Schema.String,
			icon: Schema.optional(Schema.String),
			image: Schema.optional(Schema.String),
			disabled: Schema.optional(Schema.Boolean),
		}),
	),
)

const decodeSelectOptions = Schema.decodeUnknownOption(
	Schema.Array(
		Schema.Struct({
			value: Schema.String,
			label: Schema.String,
			disabled: Schema.optional(Schema.Boolean),
		}),
	),
)

const decodeTabs = Schema.decodeUnknownOption(
	Schema.Array(
		Schema.Struct({
			id: Schema.String,
			label: Schema.String,
			icon: Schema.optional(Schema.String),
			tint: Schema.optional(Schema.String),
		}),
	),
)

/**
 * A press on a button or a choice leaves the keyboard where it was, as a Mac's controls do: a sheet's field
 * keeps its keys after a click on a choice or a row's button.
 */
const HOLD_FOCUS = { mousedown: { preventDefault: "always" } } as const

/** `ctrl+alt+shift+meta+key`, in the order the vocabulary's `KeyChord` reads. */
const chordOf = (key: typeof KeyPayload.Type) =>
	`${key.ctrl ? "ctrl+" : ""}${key.alt ? "alt+" : ""}${key.shift ? "shift+" : ""}${key.meta ? "meta+" : ""}${key.key}`

/** A modal over the page: a scrim that dismisses it, and the panel its children go in. */
const sheet: Make = (kit, key) => {
	const outer = kit.el("div", { "data-ts": key })
	const backdrop = kit.el("div", { "data-ts-part": "backdrop" })
	const panel = kit.el("div", { "data-ts-part": "panel", role: "dialog", "aria-modal": "true", inert: "" })
	kit.append(outer, backdrop)
	kit.append(outer, panel)
	// Closed, it stays drawn and inert, so opening only turns it on; just closed, it is `leaving` while the
	// host plays its exit.
	let open = false
	let leaving = false
	const self: Primitive<typeof outer> = {
		key,
		outer,
		content: panel,
		events: undefined,
		annotations: (value) => kit.attr(panel, "data-command-height", commandHeight(value)?.toString()),
		set: (name, value) => {
			if (name === "open") {
				const next = value === true
				leaving = next ? false : open || leaving
				open = next
				kit.attr(outer, "data-states", open ? "open" : leaving ? "leaving" : undefined)
				kit.attr(panel, "inert", open ? undefined : "")
			} else if (name === "title") kit.attr(panel, "aria-label", textOf(value) || undefined)
			else if (name === "fill") flag(kit, outer, name, value)
			else option(kit, outer, name, value)
		},
	}
	kit.on(backdrop, { pointerdown: () => kit.fire(self, "dismiss") })
	return self
}

/**
 * A search field. As a command field (`style` `bare`) it is the combobox of the listbox beside it, names
 * its current row, and gives the screen the keys it asks for before its own handling: Tab or → at the end
 * accepting the `completion`, Backspace on an empty field clearing the `token`, Return submitting.
 */
const searchField: Make = (kit, key) => {
	const outer = kit.el("label", { "data-ts": key })
	const icon = glyph(kit, "search", "icon")
	const token = kit.el("span", { "data-ts-part": "token", hidden: "" })
	const tokenText = kit.text("")
	kit.append(token, tokenText)
	const box = kit.el("span", { "data-ts-part": "box" })
	// The completion lies over the input in its type: the typed text, unseen, holds the rest's place.
	const completion = kit.el("span", { "data-ts-part": "completion", "aria-hidden": "true", hidden: "" })
	const typed = kit.el("span", { "data-ts-part": "typed" })
	const typedText = kit.text("")
	const rest = kit.el("span", { "data-ts-part": "rest" })
	const restText = kit.text("")
	kit.append(typed, typedText)
	kit.append(rest, restText)
	kit.append(completion, typed)
	kit.append(completion, rest)
	const input = kit.el("input", {
		"data-ts-part": "input",
		type: "text",
		spellcheck: "false",
		autocomplete: "off",
		"aria-label": "Search",
	})
	kit.append(box, completion)
	kit.append(box, input)
	for (const part of [icon, token, box]) kit.append(outer, part)

	let field = Revisions.initial
	let placeholder = ""
	let label: string | undefined
	let suggestion = ""
	let keys: ReadonlySet<string> = new Set()
	let tokened = false
	const named = () => kit.attr(input, "aria-label", label ?? (placeholder || "Search"))
	const shown = () => {
		const offered = suggestion !== ""
		kit.attr(completion, "hidden", offered ? undefined : "")
		kit.setText(typedText, field.text)
		kit.setText(restText, suggestion)
		kit.attr(input, "data-completion", offered ? suggestion : undefined)
	}
	const change = (step: ReturnType<typeof Revisions.edit>) => {
		field = step.field
		shown()
		if (step.change !== undefined) kit.fire(self, "change", { ...step.change })
	}
	let combobox: { list: string; option: string | undefined } | undefined
	const self: Primitive<typeof outer> = {
		key,
		outer,
		content: outer,
		focus: input,
		events: undefined,
		set: (name, value) => {
			if (name === "placeholder") {
				placeholder = textOf(value)
				kit.attr(input, "placeholder", placeholder)
				named()
			} else if (name === "label") {
				label = typeof value === "string" ? value : undefined
				named()
			} else if (name === "value") {
				const incoming = Revisions.decode(value)
				if (incoming === undefined) return
				const step = Revisions.receive(field, incoming)
				if (step.field.text !== field.text) kit.prop(input, "value", step.field.text)
				change(step)
			} else if (name === "completion") {
				suggestion = textOf(value)
				shown()
			} else if (name === "token") {
				const words = textOf(value)
				tokened = words !== ""
				kit.setText(tokenText, words)
				kit.attr(token, "hidden", words === "" ? "" : undefined)
				kit.attr(token, "aria-label", words === "" ? undefined : `Searching ${words}`)
				flag(kit, outer, "tokened", words !== "")
			} else if (name === "tokenColor")
				kit.attr(token, "data-color", typeof value === "string" ? value : undefined)
			else if (name === "keys") {
				keys = new Set(Array.isArray(value) ? value.filter((each) => typeof each === "string") : [])
				kit.attr(input, "data-keys", keys.size ? [...keys].join(" ") : undefined)
			} else option(kit, outer, name, value)
		},
		place: (child, ref, slot) => {
			// Its only children are its slots: what leads it stands in the search glyph's place, what trails
			// it at its end.
			if (slot === "leading") {
				kit.append(outer, child, icon)
				kit.attr(icon, "hidden", "")
			} else kit.append(outer, child, ref)
			return true
		},
		// Beside a listbox it is its combobox: the listbox under its nearest ancestor that has one, short of
		// its own sheet's edge, so another sheet's list (a closed palette's) is never its.
		sync: () => {
			const sheets = new Set<typeof outer>()
			for (const each of kit.primitives()) if (each.key === "sheet") sheets.add(each.outer)
			const above = [...kit.ancestors(outer)]
			const edge = above.findIndex((each) => sheets.has(each))
			const mine = edge < 0 ? above : above.slice(0, edge + 1)
			let found: { depth: number; list: Primitive<typeof outer> } | undefined
			for (const each of kit.primitives()) {
				if (each.listbox?.() === undefined) continue
				for (const above of kit.ancestors(each.outer)) {
					const depth = mine.indexOf(above)
					if (depth < 0) continue
					if (found === undefined || depth < found.depth) found = { depth, list: each }
					break
				}
			}
			const list = found?.list.listbox?.()
			let current: string | undefined
			if (found !== undefined)
				for (const each of kit.primitives()) {
					const row = each.currentOption?.()
					if (row === undefined) continue
					for (const above of kit.ancestors(each.outer))
						if (above === found.list.outer) {
							current = row
							break
						}
					if (current !== undefined) break
				}
			if (combobox?.list === list && combobox?.option === current) return
			combobox = list === undefined ? undefined : { list, option: current }
			kit.attr(input, "role", list === undefined ? undefined : "combobox")
			kit.attr(input, "aria-controls", list)
			kit.attr(input, "aria-expanded", list === undefined ? undefined : "true")
			kit.attr(input, "aria-autocomplete", list === undefined ? undefined : "list")
			kit.attr(input, "aria-activedescendant", current)
		},
	}
	kit.on(
		input,
		{
			input: (payload) => {
				const typedValue = decodeValue(payload)
				if (typedValue._tag === "None") return false
				// The host keeps what it was last given: this is what the field holds now.
				const { value, inputType } = typedValue.value
				kit.prop(input, "value", value)
				change(
					Revisions.edit(
						field,
						value,
						inputType === undefined ? undefined : inputType.startsWith("insert"),
					),
				)
				return true
			},
			keydown: (payload, onMessage) => {
				const decoded = decodeKey(payload)
				if (decoded._tag === "None") return false
				const pressed = decoded.value
				if (pressed.composing === true) return false
				// A key the field gives the screen is the screen's, in place of the field's own handling: its
				// default goes, whatever the screen's handler asked of the event.
				const taken =
					onMessage === undefined
						? undefined
						: (options: View.EventOptions) => onMessage({ ...options, preventDefault: true })
				const chord = chordOf(pressed)
				if (keys.has(chord)) return kit.fire(self, "key", { chord }, taken)
				const plain = !pressed.shift && !pressed.ctrl && !pressed.alt && !pressed.meta
				const end = field.text.length
				const atEnd = (pressed.selectionStart ?? end) === end && (pressed.selectionEnd ?? end) === end
				if (
					suggestion !== "" &&
					plain &&
					(pressed.key === "Tab" || (pressed.key === "ArrowRight" && atEnd))
				)
					return kit.fire(self, "accept", {}, taken)
				if (
					tokened &&
					pressed.key === "Backspace" &&
					field.text === "" &&
					(pressed.selectionEnd ?? 0) === 0
				)
					return kit.fire(self, "clearToken", {}, taken)
				if (pressed.key === "Enter")
					return kit.fire(self, "submit", { ...Revisions.current(field) }, taken)
				return false
			},
		},
		{ keydown: { preventDefault: true } },
	)
	return self
}

/** A list; as a `listbox`, the options a field drives. */
const list: Make = (kit, key) => {
	const outer = kit.el("div", { "data-ts": key })
	// Where `scrollTo({ to: "start" })` goes: before every row.
	const start = kit.el("span", { "data-ts-part": "start", "aria-hidden": "true" })
	kit.append(outer, start)
	let listbox: string | undefined
	const self: Primitive<typeof outer> = {
		key,
		outer,
		content: outer,
		events: undefined,
		set: (name, value) => {
			if (name === "label") kit.attr(outer, "aria-label", textOf(value) || undefined)
			else if (name === "role") {
				listbox = value === "listbox" ? kit.id("ts-listbox") : undefined
				kit.attr(outer, "role", value === "listbox" ? "listbox" : undefined)
				kit.attr(outer, "id", listbox)
				option(kit, outer, name, value)
			} else if (typeof value === "boolean" || value === undefined) flag(kit, outer, name, value)
			else option(kit, outer, name, value)
		},
		listbox: () => listbox,
		scrollTo: (to) => {
			if ("to" in to && to.to === "start") {
				kit.html.scrollIntoView(kit.element(start), { block: "start" })
				return true
			}
			if (!("key" in to)) return false
			for (const each of kit.primitives()) {
				if (each.rowKey !== to.key) continue
				for (const above of kit.ancestors(each.outer))
					if (above === outer) {
						kit.html.scrollIntoView(kit.element(each.outer), {
							block: to.center === true ? "center" : "nearest",
						})
						return true
					}
			}
			return false
		},
	}
	return self
}

/**
 * A row: its leading slot, title, detail on the title's line, its trailing slot and its shortcut's key
 * caps. In a listbox it is an option; `current` is the keyboard's row, kept in view.
 */
const item: Make = (kit, key) => {
	const outer = kit.el("div", { "data-ts": key })
	const id = kit.id("ts-option")
	const control = kit.el("div", { "data-ts-part": "control", id })
	const title = kit.el("span", { "data-ts-part": "title" })
	const titleText = kit.text("")
	const detail = kit.el("span", { "data-ts-part": "detail" })
	const detailText = kit.text("")
	kit.append(title, titleText)
	kit.append(detail, detailText)
	kit.append(control, title)
	kit.append(control, detail)
	kit.append(outer, control)
	let shortcut: typeof outer | undefined
	let words: typeof outer | undefined
	let subtitle: typeof outer | undefined
	let subtitleText: typeof outer | undefined
	let titleWords = ""
	let itemStyle = "row"
	let current = false
	let selected = false
	let disabled = false
	let isOption = false
	let isButton = false
	const buttonLabel = () =>
		itemStyle === "account"
			? titleWords === ""
				? undefined
				: `Profiles, current profile ${titleWords}`
			: titleWords || undefined
	const self: Primitive<typeof outer> = {
		key,
		outer,
		content: control,
		// The row's box is its control: where it is clicked, measured and focused.
		focus: control,
		events: undefined,
		set: (name, value) => {
			if (name === "title") {
				titleWords = textOf(value)
				kit.setText(titleText, titleWords)
				if (isButton || (isOption && itemStyle === "switcher"))
					kit.attr(control, "aria-label", buttonLabel())
				if (itemStyle === "account")
					kit.attr(control, "title", titleWords === "" ? undefined : `Profiles · ${titleWords}`)
			} else if (name === "appearance") {
				itemStyle = textOf(value) || "row"
				option(kit, outer, name, value)
				if (isButton || (isOption && itemStyle === "switcher"))
					kit.attr(control, "aria-label", buttonLabel())
				if (itemStyle === "account")
					kit.attr(control, "title", titleWords === "" ? undefined : `Profiles · ${titleWords}`)
			} else if (name === "subtitle") {
				const text = textOf(value)
				if (text !== "" && words === undefined) {
					words = kit.el("span", { "data-ts-part": "words" })
					subtitle = kit.el("span", { "data-ts-part": "subtitle" })
					subtitleText = kit.text(text)
					kit.append(subtitle, subtitleText)
					kit.append(control, words, title)
					kit.append(words, title)
					kit.append(words, subtitle)
				} else if (subtitleText !== undefined && subtitle !== undefined) {
					kit.setText(subtitleText, text)
					kit.attr(subtitle, "hidden", text === "" ? "" : undefined)
				}
			} else if (name === "detail") kit.setText(detailText, textOf(value))
			else if (name === "disabled") {
				disabled = value === true
				flag(kit, outer, "disabled", disabled)
				kit.attr(control, "aria-disabled", disabled ? "true" : undefined)
			} else if (name === "selected") {
				selected = value === true
				flag(kit, outer, "selected", selected)
				if (isButton) kit.attr(control, "aria-pressed", selected ? "true" : "false")
			} else if (name === "current") {
				const next = value === true
				if (next && !current)
					kit.later(() => kit.html.scrollIntoView(kit.element(control), { block: "nearest" }))
				current = next
				flag(kit, outer, "current", next)
				if (isOption) kit.attr(control, "aria-selected", current ? "true" : "false")
			} else if (name === "shortcut") {
				if (shortcut !== undefined) kit.remove(shortcut)
				shortcut = undefined
				const words = textOf(value)
				if (words === "") return
				shortcut = kit.el("span", {
					"data-ts-part": "shortcut",
					"aria-label": words.replaceAll(" ", ""),
				})
				for (const cap of capsOf(words)) {
					const kbd = kit.el("kbd")
					kit.append(kbd, kit.text(cap))
					kit.append(shortcut, kbd)
				}
				kit.append(control, shortcut)
			} else if (typeof value === "boolean" || value === undefined) flag(kit, outer, name, value)
			else if (typeof value === "string") option(kit, outer, name, value)
		},
		place: (child, ref, slot) => {
			if (slot === "leading") kit.append(control, child, words ?? title)
			// What trails it, then the actions it offers, stand before its shortcut's caps.
			else if ((slot === "trailing" || slot === "actions") && shortcut !== undefined)
				kit.append(control, child, shortcut)
			else kit.append(control, child, ref)
			return true
		},
		// In a listbox (the nearest list above it) it is an option, selected while current;
		// outside a listbox, a pressable item is a button.
		sync: () => {
			let inListbox = false
			for (const above of kit.ancestors(outer)) {
				const owner = kit.primitiveOf(above)
				if (owner?.key !== "list") continue
				inListbox = owner.listbox?.() !== undefined
				break
			}
			const nextButton = !inListbox && self.events?.handlers.press !== undefined
			if (inListbox === isOption && nextButton === isButton) return
			isOption = inListbox
			isButton = nextButton
			kit.attr(control, "role", isOption ? "option" : isButton ? "button" : undefined)
			kit.attr(
				control,
				"aria-label",
				isButton || (isOption && itemStyle === "switcher") ? buttonLabel() : undefined,
			)
			kit.attr(control, "aria-selected", isOption ? (current ? "true" : "false") : undefined)
			kit.attr(control, "aria-pressed", isButton ? (selected ? "true" : "false") : undefined)
		},
		currentOption: () => (isOption && current ? id : undefined),
	}
	kit.on(control, {
		click: (_payload, onMessage) => (disabled ? false : kit.fire(self, "press", {}, onMessage)),
		pointerenter: (payload) => {
			const at = decodePoint(payload)
			return at._tag === "Some" && kit.moved(at.value) && kit.fire(self, "hover")
		},
	})
	return self
}

/**
 * A group of choices, one picked (`style` `segmented`: a row of them in a track). Its label names the group,
 * shown unless `labelHidden`; each choice is a radio that raises `change` with what it picks.
 */
const choiceGroup: Make = (kit, key) => {
	const outer = kit.el("div", { "data-ts": key })
	const label = kit.el("span", { "data-ts-part": "label" })
	const labelText = kit.text("")
	kit.append(label, labelText)
	const choices = kit.el("div", { "data-ts-part": "choices", role: "radiogroup" })
	kit.append(outer, label)
	kit.append(outer, choices)
	let options: ReadonlyArray<{
		readonly value: string
		readonly label: string
		readonly icon?: string | undefined
		readonly image?: string | undefined
		readonly disabled?: boolean | undefined
	}> = []
	let selected: ReadonlySet<string> = new Set()
	let groupDisabled = false
	let drawn: Array<{
		readonly value: string
		readonly icon: string | undefined
		readonly image: string | undefined
		readonly node: typeof outer
		readonly check: typeof outer | undefined
	}> = []
	const self: Primitive<typeof outer> = {
		key,
		outer,
		content: outer,
		events: undefined,
		set: (name, value) => {
			if (name === "label") {
				kit.setText(labelText, textOf(value))
				kit.attr(choices, "aria-label", textOf(value) || undefined)
			} else if (name === "labelHidden") kit.attr(label, "hidden", value === true ? "" : undefined)
			else if (name === "disabled") {
				groupDisabled = value === true
				flag(kit, outer, name, value)
				draw()
			} else if (name === "options") {
				const decoded = decodeOptions(value)
				options = decoded._tag === "Some" ? decoded.value : []
				draw()
			} else if (name === "selected") {
				selected = new Set(
					Array.isArray(value) ? value.filter((each) => typeof each === "string") : [],
				)
				draw()
			} else if (typeof value === "boolean" || value === undefined) flag(kit, outer, name, value)
			else option(kit, outer, name, value)
		},
	}
	// Each choice is made again when the options change; a pick only marks them.
	const draw = () => {
		const same =
			drawn.length === options.length &&
			options.every(
				(each, at) =>
					drawn[at]?.value === each.value &&
					drawn[at]?.icon === each.icon &&
					drawn[at]?.image === each.image,
			)
		if (!same) {
			for (const each of drawn) kit.remove(each.node)
			drawn = options.map((each) => {
				const choice = kit.el("button", {
					type: "button",
					role: "radio",
					"data-ts-part": "choice",
					"data-value": each.value,
					title: each.image !== undefined ? each.label : undefined,
				})
				let check: typeof outer | undefined
				if (each.image !== undefined && each.image.startsWith("layout:")) {
					const preview = kit.el("span", {
						"data-ts-part": "windowPreview",
						"data-layout": each.image.slice("layout:".length),
						"aria-hidden": "true",
					})
					kit.append(preview, kit.el("span", { "data-ts-part": "windowPage" }))
					kit.append(preview, kit.el("span", { "data-ts-part": "windowTabs" }))
					kit.append(preview, kit.el("span", { "data-ts-part": "windowAddress" }))
					kit.append(choice, preview)
					kit.append(choice, kit.text(each.label))
				} else if (each.image !== undefined) {
					const picture = kit.el("span", { "data-ts-part": "picture" })
					kit.append(picture, kit.el("img", { src: each.image, alt: "", draggable: "false" }))
					check = kit.el("span", { "data-ts-part": "check", hidden: "" })
					kit.append(check, glyph(kit, "check", "icon"))
					kit.append(picture, check)
					kit.append(choice, picture)
					const nameNode = kit.el("span", { "data-ts-part": "name" })
					kit.append(nameNode, kit.text(each.label))
					kit.append(choice, nameNode)
				} else {
					if (each.icon !== undefined)
						kit.append(choice, glyph(kit, GLYPHS.get(each.icon) ?? each.icon, "icon"))
					kit.append(choice, kit.text(each.label))
				}
				kit.on(
					choice,
					{
						click: (_payload, onMessage) =>
							groupDisabled || each.disabled === true
								? false
								: kit.fire(self, "change", { selected: [each.value] }, onMessage),
						mousedown: () => false,
						// The arrows step the pick round the group, as a radio group's do.
						keydown: (payload, onMessage) => {
							if (groupDisabled || each.disabled === true) return false
							const decoded = decodeKey(payload)
							if (decoded._tag === "None") return false
							const values = options.filter((o) => o.disabled !== true).map((o) => o.value)
							const next = steppedChoice(
								values,
								values.find((value) => selected.has(value)) ?? each.value,
								decoded.value.key,
							)
							if (next === undefined) return false
							const taken =
								onMessage === undefined
									? undefined
									: (eventOptions: View.EventOptions) =>
											onMessage({ ...eventOptions, preventDefault: true })
							return kit.fire(self, "change", { selected: [next] }, taken)
						},
					},
					{ ...HOLD_FOCUS, keydown: { preventDefault: true } },
				)
				kit.append(choices, choice)
				return {
					value: each.value,
					icon: each.icon,
					image: each.image,
					node: choice,
					check,
				}
			})
		}
		// One Tab stop for the group: the pick, or the first choice while nothing is picked.
		const stop = options.find((each) => selected.has(each.value))?.value ?? options[0]?.value
		for (const [at, each] of options.entries()) {
			const entry = drawn[at]
			if (entry === undefined) continue
			const on = selected.has(each.value)
			const off = groupDisabled || each.disabled === true
			kit.attr(entry.node, "tabindex", each.value === stop ? "0" : "-1")
			kit.attr(entry.node, "aria-checked", on ? "true" : "false")
			kit.attr(entry.node, "data-selected", on ? "" : undefined)
			kit.attr(entry.node, "disabled", off ? "" : undefined)
			kit.attr(entry.node, "data-disabled", off ? "" : undefined)
			if (entry.check !== undefined) kit.attr(entry.check, "hidden", on ? undefined : "")
		}
	}
	return self
}

/** A named slot: content a primitive places where that slot goes. */
const slot: Make = (kit, key, props) => {
	const name = textOf(props.name)
	const outer = kit.el("div", { "data-ts": key, "data-ts-slot": name })
	// What an item offers is reached by the pointer and its shortcut, not by Tab: each row's button would
	// otherwise be a stop, hidden ones too.
	const place =
		name === "actions"
			? (child: typeof outer, ref: typeof outer | undefined) => {
					kit.append(outer, child, ref)
					kit.attr(child, "tabindex", "-1")
					return true
				}
			: undefined
	return { key, outer, content: outer, slot: name, events: undefined, set: () => {}, place }
}

/**
 * A platform extension: one Bark draws (`extensions.ts`) by its `args`, else its fallback slot. The fallback
 * of one Bark draws waits unseen.
 */
const ext: Make = <N>(kit: Kit<N>, key: string, props: Readonly<Record<string, unknown>>) => {
	let self: Primitive<N> | undefined
	const drawing = extensions
		.get(textOf(props.ext))
		?.create(
			kit,
			(event, payload, onMessage) =>
				self === undefined ? false : kit.fire(self, event, payload, onMessage),
			props.args,
		)
	const outer = drawing?.node ?? kit.el("div", { "data-ts": key })
	const extName = textOf(props.ext)
	if (extName !== "") kit.attr(outer, "data-ext", extName)
	const content = drawing?.content ?? outer
	let unseen: N | undefined
	self = {
		key,
		outer,
		content,
		focus: drawing?.focus,
		events: undefined,
		set: (name, value) => {
			if (name === "args") drawing?.set(value)
		},
		place: (child, ref, name) => {
			if (drawing !== undefined && name === "fallback") {
				if (unseen === undefined) {
					unseen = kit.el("div", { hidden: "" })
					kit.append(outer, unseen)
				}
				kit.append(unseen, child)
				return true
			}
			if (drawing?.place?.(child, ref, name)) return true
			kit.append(content, child, ref)
			return true
		},
	}
	return self
}

/** A controlled single-line text field: its label, its input, and its error state. */
const textField: Make = (kit, key) => {
	const outer = kit.el("label", { "data-ts": key })
	const label = kit.el("span", { "data-ts-part": "label", hidden: "" })
	const labelText = kit.text("")
	kit.append(label, labelText)
	const input = kit.el("input", {
		"data-ts-part": "input",
		type: "text",
		spellcheck: "false",
		autocomplete: "off",
	})
	kit.prop(input, "value", "")
	kit.append(outer, label)
	kit.append(outer, input)
	let field = Revisions.initial
	const change = (step: ReturnType<typeof Revisions.edit>) => {
		field = step.field
		if (step.change !== undefined) kit.fire(self, "change", { ...step.change })
	}
	const self: Primitive<typeof outer> = {
		key,
		outer,
		content: outer,
		focus: input,
		events: undefined,
		set: (name, value) => {
			if (name === "label") {
				const words = textOf(value)
				kit.setText(labelText, words)
				kit.attr(label, "hidden", words === "" ? "" : undefined)
				kit.attr(input, "aria-label", words || undefined)
			} else if (name === "placeholder") {
				kit.attr(input, "placeholder", textOf(value) || undefined)
			} else if (name === "value") {
				const incoming = Revisions.decode(value)
				if (incoming === undefined) return
				const step = Revisions.receive(field, incoming)
				if (step.field.text !== field.text) kit.prop(input, "value", step.field.text)
				change(step)
			} else if (name === "error") {
				const words = textOf(value)
				kit.attr(input, "aria-invalid", words === "" ? undefined : "true")
				flag(kit, outer, "error", words !== "")
			} else if (name === "readOnly") {
				const on = value === true
				kit.attr(input, "readonly", on ? "" : undefined)
				kit.prop(input, "readOnly", on)
				flag(kit, outer, name, value)
			} else if (name === "autofocus") {
				kit.attr(input, "autofocus", value === true ? "" : undefined)
				flag(kit, outer, name, value)
			} else if (name === "secret") {
				kit.attr(input, "type", value === true ? "password" : "text")
				flag(kit, outer, name, value)
			} else if (typeof value === "boolean" || value === undefined) flag(kit, outer, name, value)
			else option(kit, outer, name, value)
		},
	}
	kit.on(input, {
		input: (payload) => {
			const typedValue = decodeValue(payload)
			if (typedValue._tag === "None") return false
			const { value, inputType } = typedValue.value
			kit.prop(input, "value", value)
			change(
				Revisions.edit(
					field,
					value,
					inputType === undefined ? undefined : inputType.startsWith("insert"),
				),
			)
			return true
		},
		keydown: (payload, onMessage) => {
			const decoded = decodeKey(payload)
			if (decoded._tag === "None" || decoded.value.composing === true) return false
			if (decoded.value.key !== "Enter") return false
			return kit.fire(self, "submit", { ...Revisions.current(field) }, onMessage)
		},
		pointerdown: () => kit.fire(self, "focus"),
		focus: () => kit.fire(self, "focus"),
		blur: () => kit.fire(self, "blur"),
	})
	return self
}

/** A controlled multi-line text area: its label and its textarea. */
const textArea: Make = (kit, key) => {
	const outer = kit.el("label", { "data-ts": key })
	const label = kit.el("span", { "data-ts-part": "label", hidden: "" })
	const labelText = kit.text("")
	kit.append(label, labelText)
	const input = kit.el("textarea", {
		"data-ts-part": "input",
		rows: "5",
		autocomplete: "off",
	})
	kit.prop(input, "value", "")
	kit.append(outer, label)
	kit.append(outer, input)
	let field = Revisions.initial
	const change = (step: ReturnType<typeof Revisions.edit>) => {
		field = step.field
		if (step.change !== undefined) kit.fire(self, "change", { ...step.change })
	}
	const self: Primitive<typeof outer> = {
		key,
		outer,
		content: outer,
		focus: input,
		events: undefined,
		set: (name, value) => {
			if (name === "label") {
				const words = textOf(value)
				kit.setText(labelText, words)
				kit.attr(label, "hidden", words === "" ? "" : undefined)
				kit.attr(input, "aria-label", words || undefined)
			} else if (name === "placeholder") {
				kit.attr(input, "placeholder", textOf(value) || undefined)
			} else if (name === "value") {
				const incoming = Revisions.decode(value)
				if (incoming === undefined) return
				const step = Revisions.receive(field, incoming)
				if (step.field.text !== field.text) kit.prop(input, "value", step.field.text)
				change(step)
			} else if (name === "disabled") {
				const off = value === true
				kit.attr(input, "disabled", off ? "" : undefined)
				kit.attr(input, "readonly", off ? "" : undefined)
				flag(kit, outer, name, value)
			} else if (typeof value === "boolean" || value === undefined) flag(kit, outer, name, value)
			else option(kit, outer, name, value)
		},
	}
	kit.on(input, {
		input: (payload) => {
			const typedValue = decodeValue(payload)
			if (typedValue._tag === "None") return false
			const { value, inputType } = typedValue.value
			kit.prop(input, "value", value)
			change(
				Revisions.edit(
					field,
					value,
					inputType === undefined ? undefined : inputType.startsWith("insert"),
				),
			)
			return true
		},
	})
	return self
}

/** A native `<select>` control backed by `<option>` children so Rune's native select and Play both work. */
const select: Make = (kit, key) => {
	const outer = kit.el("select", { "data-ts": key })
	let options: ReadonlyArray<{
		readonly value: string
		readonly label: string
		readonly disabled?: boolean | undefined
	}> = []
	let chosen = ""
	let drawn: Array<{ readonly value: string; readonly label: string; readonly node: typeof outer }> = []
	const sync = () => {
		const same =
			drawn.length === options.length &&
			options.every((each, at) => drawn[at]?.value === each.value && drawn[at]?.label === each.label)
		if (!same) {
			for (const each of drawn) kit.remove(each.node)
			drawn = options.map((each) => {
				const opt = kit.el("option", { value: each.value })
				kit.append(opt, kit.text(each.label))
				kit.append(outer, opt)
				return { value: each.value, label: each.label, node: opt }
			})
		}
		for (const each of drawn) kit.attr(each.node, "selected", each.value === chosen ? "" : undefined)
		kit.prop(outer, "value", chosen)
	}
	const self: Primitive<typeof outer> = {
		key,
		outer,
		content: outer,
		focus: outer,
		events: undefined,
		set: (name, value) => {
			if (name === "label") kit.attr(outer, "aria-label", textOf(value) || undefined)
			else if (name === "placeholder") kit.attr(outer, "title", textOf(value) || undefined)
			else if (name === "disabled") {
				kit.attr(outer, "disabled", value === true ? "" : undefined)
				flag(kit, outer, name, value)
			} else if (name === "options") {
				const decoded = decodeSelectOptions(value)
				options = decoded._tag === "Some" ? decoded.value : []
				sync()
			} else if (name === "value") {
				chosen = textOf(value)
				sync()
			} else if (typeof value === "boolean" || value === undefined) flag(kit, outer, name, value)
			else option(kit, outer, name, value)
		},
	}
	kit.on(outer, {
		change: (payload, onMessage) => {
			const decoded = decodeValue(payload)
			if (decoded._tag === "None") return false
			chosen = decoded.value.value
			return kit.fire(self, "change", { value: chosen }, onMessage)
		},
	})
	return self
}

/** A range slider: its native `<input type="range">` and optional formatted readout. */
const slider: Make = (kit, key) => {
	const outer = kit.el("div", { "data-ts": key })
	const input = kit.el("input", { "data-ts-part": "input", type: "range" })
	const readout = kit.el("span", { "data-ts-part": "value", "aria-hidden": "true", hidden: "" })
	const readoutText = kit.text("")
	kit.append(readout, readoutText)
	kit.append(outer, input)
	kit.append(outer, readout)
	const self: Primitive<typeof outer> = {
		key,
		outer,
		content: outer,
		focus: input,
		events: undefined,
		set: (name, value) => {
			if (name === "label") kit.attr(input, "aria-label", textOf(value) || undefined)
			else if (name === "min" || name === "max" || name === "step")
				kit.attr(input, name, typeof value === "number" ? String(value) : undefined)
			else if (name === "value") {
				const text = typeof value === "number" ? String(value) : "0"
				kit.attr(input, "value", text)
				kit.prop(input, "value", text)
			} else if (name === "valueText") {
				const words = textOf(value)
				kit.attr(input, "aria-valuetext", words || undefined)
				kit.setText(readoutText, words)
				kit.attr(readout, "hidden", words === "" ? "" : undefined)
			} else if (name === "disabled") {
				kit.attr(input, "disabled", value === true ? "" : undefined)
				flag(kit, outer, name, value)
			} else if (typeof value === "boolean" || value === undefined) flag(kit, outer, name, value)
			else option(kit, outer, name, value)
		},
	}
	kit.on(input, {
		input: (payload, onMessage) => {
			const decoded = decodeValue(payload)
			if (decoded._tag === "None") return false
			const num = Number(decoded.value.value)
			return Number.isFinite(num) ? kit.fire(self, "change", { value: num }, onMessage) : false
		},
	})
	return self
}

/** A tab bar (`role="tablist"`): its tabs and optional indicator, stepping with arrows. */
const tabBar: Make = (kit, key, props) => {
	let sidebar = tabLayout(props.annotations) === "sidebar"
	const outer = kit.el("div", { "data-ts": key, role: "tablist" })
	let indicator: typeof outer | undefined
	let tabs: ReadonlyArray<{
		readonly id: string
		readonly label: string
		readonly icon?: string | undefined
		readonly tint?: string | undefined
	}> = []
	let selected = ""
	let drawn: Array<{
		readonly label: string
		readonly id: string
		readonly icon: string | undefined
		readonly tint: string | undefined
		readonly node: typeof outer
	}> = []
	const self: Primitive<typeof outer> = {
		key,
		outer,
		content: outer,
		events: undefined,
		annotations: (value) => {
			const next = tabLayout(value) === "sidebar"
			if (next === sidebar) return
			sidebar = next
			draw()
		},
		set: (name, value) => {
			if (name === "tabs") {
				const decoded = decodeTabs(value)
				tabs = decoded._tag === "Some" ? decoded.value : []
				draw()
			} else if (name === "selected") {
				selected = textOf(value)
				draw()
			} else if (typeof value === "boolean" || value === undefined) flag(kit, outer, name, value)
			else option(kit, outer, name, value)
		},
	}
	const draw = () => {
		kit.attr(outer, "aria-orientation", sidebar ? "vertical" : undefined)
		const same =
			(indicator !== undefined) === sidebar &&
			drawn.length === tabs.length &&
			tabs.every(
				(each, at) =>
					drawn[at]?.id === each.id &&
					drawn[at]?.label === each.label &&
					drawn[at]?.icon === each.icon &&
					drawn[at]?.tint === each.tint,
			)
		if (!same) {
			if (indicator !== undefined) kit.remove(indicator)
			indicator = undefined
			for (const each of drawn) kit.remove(each.node)
			if (sidebar) {
				indicator = kit.el("span", {
					"data-ts-part": "indicator",
					"aria-hidden": "true",
					"data-at": "0",
				})
				kit.append(outer, indicator)
			}
			drawn = tabs.map((each) => {
				const tab = kit.el("button", {
					type: "button",
					role: "tab",
					"data-ts-part": "tab",
					"data-id": each.id,
					"aria-label": each.label,
					title: each.label,
				})
				if (each.icon !== undefined) {
					const iconNode = glyph(kit, GLYPHS.get(each.icon) ?? each.icon, "icon")
					if (sidebar || each.tint !== undefined) {
						const tile = kit.el("span", {
							"data-ts-part": "tile",
							"data-tint": each.tint,
							"aria-hidden": "true",
						})
						kit.append(tile, iconNode)
						kit.append(tab, tile)
					} else {
						kit.append(tab, iconNode)
					}
				}
				const nameNode = kit.el("span", { "data-ts-part": "label" })
				kit.append(nameNode, kit.text(each.label))
				kit.append(tab, nameNode)
				kit.on(
					tab,
					{
						click: (_payload, onMessage) => kit.fire(self, "change", { id: each.id }, onMessage),
						keydown: (payload, onMessage) => {
							const decoded = decodeKey(payload)
							if (decoded._tag === "None") return false
							const step =
								decoded.value.key === "ArrowDown" || decoded.value.key === "ArrowRight"
									? 1
									: decoded.value.key === "ArrowUp" || decoded.value.key === "ArrowLeft"
										? -1
										: 0
							if (step === 0 || tabs.length === 0) return false
							const at = tabs.findIndex((item) => item.id === selected)
							const nextIndex = ((at === -1 ? 0 : at) + step + tabs.length) % tabs.length
							const next = tabs[nextIndex]
							if (next === undefined) return false
							const taken =
								onMessage === undefined
									? undefined
									: (eventOptions: View.EventOptions) =>
											onMessage({ ...eventOptions, preventDefault: true })
							const nextNode = drawn[nextIndex]?.node
							if (nextNode !== undefined)
								kit.later(() =>
									kit.html.focus(kit.element(nextNode), { preventScroll: false }),
								)
							return kit.fire(self, "change", { id: next.id }, taken)
						},
					},
					{ keydown: { preventDefault: true } },
				)
				kit.append(outer, tab)
				return { id: each.id, label: each.label, icon: each.icon, tint: each.tint, node: tab }
			})
		}
		const at = Math.max(
			0,
			tabs.findIndex((each) => each.id === selected),
		)
		if (indicator !== undefined) kit.attr(indicator, "data-at", String(at))
		for (const [index, each] of tabs.entries()) {
			const tab = drawn[index]?.node
			if (tab === undefined) continue
			const on = each.id === selected
			kit.attr(tab, "aria-selected", on ? "true" : "false")
			kit.attr(tab, "tabindex", on ? "0" : "-1")
			kit.attr(tab, "data-selected", on ? "" : undefined)
		}
	}
	return self
}

/** A floating popover (`trigger: "hover"`: Downloads card; `compactSheet`: icon picker; `width: "regular"`: site-anchored card; default `"auto"`: Find bar). */
const popover: Make = (kit, key, props) => {
	const hover = props.trigger === "hover"
	const compact = !hover && props.compactSheet === true
	const anchored = !hover && !compact && props.width === "regular"
	const baseClass = compact ? "icon-picker-layer" : anchored ? "site-layer prompt-layer" : undefined
	const outer = kit.el("div", {
		"data-ts": key,
		class: baseClass,
	})
	const backdrop =
		hover || compact || anchored
			? kit.el("div", {
					"data-ts-part": "backdrop",
					class: hover ? NativeClass.dlOutside : NativeClass.siteBackdrop,
				})
			: undefined
	let expanded = props.width === "regular"
	const panel = kit.el("div", {
		"data-ts-part": "panel",
		class: hover
			? `${NativeClass.dlCard} ${expanded ? "big" : "peek"}`
			: compact
				? NativeClass.iconPicker
				: anchored
					? `${NativeClass.sitePopover} prompt-popover`
					: NativeClass.findBar,
		role: hover || compact ? "dialog" : anchored ? "alertdialog" : "search",
	})
	if (anchored) {
		kit.append(
			panel,
			kit.el("span", { "data-ts-part": "arrow", class: "site-arrow", "aria-hidden": "true" }),
		)
	}
	if (backdrop !== undefined) kit.append(outer, backdrop)
	if (compact) {
		kit.append(
			outer,
			kit.el("span", { "data-ts-part": "anchor", class: "icon-picker-anchor", "aria-hidden": "true" }),
		)
	}
	kit.append(outer, panel)
	let open = false
	const syncHoverClasses = () => {
		const outerClasses: string[] = []
		if (expanded) outerClasses.push("expanded")
		if (!open) outerClasses.push(NativeClass.leaving)
		kit.attr(outer, "class", outerClasses.length > 0 ? outerClasses.join(" ") : undefined)
		kit.attr(panel, "class", `${NativeClass.dlCard} ${expanded ? "big" : "peek"}`)
	}
	const self: Primitive<typeof outer> = {
		key,
		outer,
		content: panel,
		events: undefined,
		place: hover
			? (child, _ref, name) => {
					if (name === "anchor") {
						kit.append(outer, child, panel)
						return true
					}
					return false
				}
			: undefined,
		set: (name, value) => {
			if (name === "open") {
				open = value === true
				kit.attr(outer, "data-states", open ? "open" : "leaving")
				if (hover) syncHoverClasses()
				else
					kit.attr(
						outer,
						"class",
						baseClass !== undefined
							? open
								? baseClass
								: `${baseClass} ${NativeClass.leaving}`
							: open
								? undefined
								: NativeClass.leaving,
					)
			} else if (name === "width" && hover) {
				expanded = value === "regular"
				option(kit, outer, name, value)
				syncHoverClasses()
			} else if (name === "title") {
				const words = textOf(value)
				kit.attr(panel, "aria-label", words || undefined)
				if (anchored) kit.attr(panel, "role", words === "Sign In" ? "dialog" : "alertdialog")
			} else if (typeof value === "boolean" || value === undefined) flag(kit, outer, name, value)
			else option(kit, outer, name, value)
		},
	}
	if (backdrop !== undefined) kit.on(backdrop, { pointerdown: () => kit.fire(self, "dismiss") })
	return self
}

/** A modal dialog (`size: "large"`: Peek's card; `size: "fullscreen"`: Intro cover & onboarding host). */
const dialog: Make = (kit, key, props) => {
	const fullscreen = props.size === "fullscreen"
	if (fullscreen) {
		const outer = kit.el("div", { "data-ts": key, class: NativeClass.introLayer })
		const cover = kit.el("div", { "data-ts-part": "panel", class: NativeClass.intro })
		let mounted = false
		let invitation: typeof cover | undefined
		const annotations = (value: unknown) => {
			const { phase = "Starting", dark, replay, onboarding } = introCover(value) ?? {}
			const stepping = isStepping(phase)
			// The dog is whole after the first step, even when its build was skipped.
			const settled = onboarding && (stepping || phase === "Opening")
			const classes: string[] = [NativeClass.intro]
			if (dark) classes.push(NativeClass.dark)
			if (replay) classes.push("replay")
			if (onboarding) classes.push("tour")
			if (phase === "Invitation" && !invitation) {
				invitation = kit.el("div", { class: NativeClass.obInvitation })
				const title = kit.el("h1", { class: "ob-headline" })
				kit.append(title, kit.text("A browser for you."))
				const arrow = kit.el("button", {
					class: NativeClass.obNext,
					type: "button",
					"aria-label": "Continue to setup",
				})
				kit.append(arrow, kit.text("→"))
				kit.on(arrow, { click: (_payload, onMessage) => kit.fire(self, "dismiss", {}, onMessage) })
				kit.append(invitation, title)
				kit.append(invitation, arrow)
				kit.append(cover, invitation)
			} else if (phase !== "Invitation" && invitation) {
				kit.remove(invitation)
				invitation = undefined
			}
			if (settled) classes.push(NativeClass.settled)
			if (phase === "Onboarding") classes.push("onboarding")
			if (phase === "Returning") classes.push("returning")
			if (phase === "Opening") classes.push("opening")
			kit.attr(cover, "class", classes.join(" "))
			kit.attr(cover, "data-phase", phase)
			kit.attr(cover, "role", stepping || invitation ? undefined : "img")
			kit.attr(cover, "aria-label", stepping ? undefined : "Bark")
		}
		const self: Primitive<typeof outer> = {
			key,
			outer,
			content: cover,
			annotations,
			events: undefined,
			set: (name, value) => {
				if (name === "open") {
					const next = value === true
					if (next && !mounted) {
						mounted = true
						kit.append(outer, cover)
					} else if (!next && mounted) {
						mounted = false
						kit.remove(cover)
					}
				} else if (typeof value === "boolean" || value === undefined) flag(kit, outer, name, value)
				else option(kit, outer, name, value)
			},
		}
		kit.on(cover, { pointerdown: (_payload, onMessage) => kit.fire(self, "dismiss", {}, onMessage) })
		return self
	}
	const large = props.size === "large"
	const outer = kit.el("div", { "data-ts": key })
	const backdrop = kit.el("div", {
		"data-ts-part": "backdrop",
		class: large ? NativeClass.peekScrim : undefined,
	})
	const panel = kit.el("div", {
		"data-ts-part": "panel",
		class: large ? NativeClass.peekCard : undefined,
		role: "dialog",
	})
	kit.append(outer, backdrop)
	kit.append(outer, panel)
	const self: Primitive<typeof outer> = {
		key,
		outer,
		content: panel,
		events: undefined,
		set: (name, value) => {
			if (name === "open") {
				const open = value === true
				kit.attr(outer, "data-states", open ? "open" : "leaving")
				kit.attr(outer, "class", open ? undefined : NativeClass.leaving)
			} else if (name === "title") {
				kit.attr(panel, "aria-label", textOf(value) || undefined)
			} else if (typeof value === "boolean" || value === undefined) flag(kit, outer, name, value)
			else option(kit, outer, name, value)
		},
	}
	kit.on(backdrop, { pointerdown: () => kit.fire(self, "dismiss") })
	return self
}

const drawings = {
	sheet,
	popover,
	dialog,
	searchField,
	textField,
	textArea,
	select,
	slider,
	tabBar,
	list,
	item,
	choiceGroup,
} satisfies Record<NativeControl, Make>
const native = new Map<string, NativeControl>(nativeKeys.map((key) => [nativeName(key), key]))

const argsOf = (value: unknown): Readonly<Record<string, unknown>> => (Predicate.isObject(value) ? value : {})

/** Extensions receive one args record. Apply only changed fields so edits and scroll positions survive. */
function control<N>(kit: Kit<N>, key: NativeControl, props: Readonly<Record<string, unknown>>) {
	const drawing = drawings[key](kit, key, { ...argsOf(props.args), annotations: props.annotations })
	let previous: Readonly<Record<string, unknown>> = {}
	const update = drawing.set
	return Object.assign(drawing, {
		set(name: string, value: unknown) {
			if (name !== "args") return
			const next = argsOf(value)
			for (const field of Object.keys(previous))
				if (!Object.hasOwn(next, field)) update(field, undefined)
			for (const [field, data] of Object.entries(next))
				if (previous[field] !== data) update(field, data)
			previous = next
		},
	})
}

const elements = new Map([
	["box", "div"],
	["text", "span"],
	["pressable", "button"],
	["image", "img"],
])

export const create = <N>(
	kit: Kit<N>,
	tag: string,
	props: Readonly<Record<string, unknown>>,
): Primitive<N> => {
	if (tag === "ts:slot") return slot(kit, "slot", props)
	if (tag === "ts:ext") {
		const key = native.get(textOf(props.ext))
		return key ? control(kit, key, props) : ext(kit, "ext", props)
	}
	const key = tag.slice(3)
	const fallback = elements.get(key)
	if (!fallback) throw new Error("Unsupported Tessera primitive " + tag)
	const outer = kit.el(textOf(props.as) || fallback)
	let disabled = false
	const self: Primitive<N> = {
		key,
		outer,
		content: outer,
		events: undefined,
		focus: key === "pressable" ? outer : undefined,
		set(name, value) {
			if (name === "disabled") {
				disabled = value === true
				kit.attr(outer, "disabled", disabled ? "" : undefined)
			}
		},
	}
	if (key === "pressable") {
		const click: Listener = (_, onMessage) => !disabled && kit.fire(self, "press", {}, onMessage)
		if (props.holdFocus) kit.on(outer, { click, mousedown: () => false }, HOLD_FOCUS)
		else kit.on(outer, { click })
	}
	return self
}
