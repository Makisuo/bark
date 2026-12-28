/**
 * The controls Bark's own screens build with: a widget's (`@bark/mod-ui/vocabulary`) and the browser's. `screen.ts`
 * turns the `visual` ones into plain parts. The `native` ones keep state between renders, such as a field's edits
 * or a list's rows, so each is an extension the host draws (`primitives.ts`).
 */
import { controls as widget, IconName, Tone } from "@bark/mod-ui/vocabulary"
import {
	controlled,
	count,
	defineElement,
	flag,
	option,
	text,
	TextField,
	value,
} from "@mapletechlabs/tessera"
import { Schema } from "effect"

export type { IconName } from "@bark/mod-ui/vocabulary"

/** The first of each set is its default. */
const choice = <const L extends readonly [string, ...string[]]>(...names: L) =>
	option(Schema.Literals(names), names[0])
const none = Schema.Struct({})
const edits = { change: TextField.ChangePayload, submit: TextField.ChangePayload }

const TabTint = Schema.Literals([
	"muted",
	"gray",
	"red",
	"orange",
	"yellow",
	"green",
	"teal",
	"blue",
	"purple",
	"pink",
])
export type TabTint = typeof TabTint.Type

const Tab = Schema.Struct({
	id: Schema.String,
	label: Schema.String,
	icon: Schema.optional(IconName),
	tint: Schema.optional(TabTint),
})
const SelectOption = Schema.Struct({
	value: Schema.String,
	label: Schema.String,
	disabled: Schema.optional(Schema.Boolean),
})
const ChoiceOption = Schema.Struct({
	value: Schema.String,
	label: Schema.String,
	icon: Schema.optional(IconName),
	image: Schema.optional(Schema.String),
	disabled: Schema.optional(Schema.Boolean),
})
/** `KeyboardEvent.key`, after any of `ctrl+`, `alt+`, `shift+` and `meta+` in that order. */
const KeyChord = Schema.String.check(
	Schema.isPattern(/^(ctrl\+)?(alt\+)?(shift\+)?(meta\+)?([A-Za-z0-9]+|[^\sA-Za-z0-9])$/),
)

const visual = {
	...widget,
	grid: defineElement({
		content: "elements",
		props: { density: choice("regular", "tight", "relaxed") },
	}),
	scroll: defineElement({
		content: "elements",
		props: { inset: choice("none", "page") },
	}),
	screen: defineElement({
		content: "elements",
		props: { fill: flag },
	}),
	frame: defineElement({
		content: "elements",
		props: { surface: choice("card", "flush", "tile") },
	}),
	heading: defineElement({
		content: "text",
		props: { level: choice("2", "3") },
	}),
	section: defineElement({
		content: "elements",
		props: {
			title: text,
			appearance: choice("sidebar", "list", "eyebrow"),
		},
	}),
	property: defineElement({
		content: "elements",
		props: {
			label: text,
			description: text,
			appearance: choice("column", "justified"),
		},
	}),
	emptyState: defineElement({
		props: {
			description: text,
			icon: value(IconName),
		},
		slots: ["action"],
	}),
	banner: defineElement({
		content: "elements",
		props: {
			tone: option(Tone, "info"),
			appearance: choice("callout", "bar"),
			description: text,
		},
		slots: ["actions"],
	}),
	icon: defineElement({
		props: { name: value(IconName) },
	}),
	image: defineElement({
		props: {
			src: text,
			width: count,
			height: count,
		},
	}),
}

const native = {
	sheet: defineElement({
		content: "elements",
		props: {
			open: flag,
			title: text,
			appearance: choice("panel", "card"),
			detent: choice("fit", "medium", "large"),
			fill: flag,
			width: choice("regular", "narrow", "wide"),
			placement: choice("center", "top"),
			chrome: choice("standard", "none"),
		},
		events: { dismiss: none },
	}),
	dialog: defineElement({
		content: "elements",
		props: {
			open: flag,
			title: text,
			size: choice("regular", "large", "fullscreen"),
		},
		events: { dismiss: none },
	}),
	popover: defineElement({
		content: "elements",
		props: {
			open: flag,
			trigger: choice("press", "hover"),
			width: choice("auto", "regular"),
			compactSheet: flag,
			title: text,
		},
		slots: ["anchor"],
		events: { dismiss: none },
	}),
	list: defineElement({
		content: "elements",
		props: {
			/** `listbox`: options a field drives, which keeps the focus. */
			role: choice("list", "listbox"),
			label: text,
		},
	}),
	item: defineElement({
		content: "elements",
		props: {
			title: text,
			subtitle: text,
			/** Quieter text after the title, which gives way before the title does. */
			detail: text,
			selected: flag,
			/** The keyboard's row in a `listbox`: drawn as under the pointer and kept in view. */
			current: flag,
			disabled: flag,
			leadingSize: choice("regular", "large"),
			appearance: choice("row", "switcher", "account"),
			shortcut: text,
		},
		slots: ["leading", "trailing", "actions"],
		events: {
			press: none,
			/** The pointer moved onto the row, never a row moving under a still pointer. */
			hover: none,
		},
	}),
	searchField: defineElement({
		props: {
			placeholder: text,
			value: controlled(TextField.State),
			appearance: choice("field", "bare"),
			/** The rest of the suggestion the value begins. Tab or the right arrow at the end raises `accept`. */
			completion: text,
			/** A pill before the value, in `tokenColor`. Backspace in an empty field raises `clearToken`. */
			token: text,
			tokenColor: value(Schema.String.check(Schema.isPattern(/^#[0-9a-fA-F]{6}$/))),
			label: text,
			/** The keys the screen takes from the field, each raising `key`. */
			keys: value(Schema.Array(KeyChord)),
		},
		slots: ["leading", "trailing"],
		events: {
			...edits,
			key: Schema.Struct({ chord: KeyChord }),
			accept: none,
			clearToken: none,
		},
	}),
	textField: defineElement({
		props: {
			label: text,
			placeholder: text,
			value: controlled(TextField.State),
			error: text,
			readOnly: flag,
			secret: flag,
			autofocus: flag,
		},
		events: {
			...edits,
			focus: none,
			blur: none,
		},
	}),
	textArea: defineElement({
		props: {
			label: text,
			placeholder: text,
			value: controlled(TextField.State),
			disabled: flag,
		},
		events: edits,
	}),
	select: defineElement({
		props: {
			label: text,
			placeholder: text,
			options: value(Schema.Array(SelectOption)),
			value: text,
			disabled: flag,
		},
		events: { change: Schema.Struct({ value: Schema.String }) },
	}),
	slider: defineElement({
		props: {
			label: text,
			value: count,
			min: count,
			max: count,
			step: count,
			valueText: text,
			disabled: flag,
		},
		events: { change: Schema.Struct({ value: Schema.Finite }) },
	}),
	tabBar: defineElement({
		content: "elements",
		props: {
			tabs: value(Schema.Array(Tab)),
			selected: text,
			appearance: choice("app", "page"),
		},
		events: { change: Schema.Struct({ id: Schema.String }) },
	}),
	choiceGroup: defineElement({
		props: {
			label: text,
			options: value(Schema.Array(ChoiceOption)),
			selected: value(Schema.Array(Schema.String)),
			appearance: choice("list", "cards", "segmented"),
			disabled: flag,
			labelHidden: flag,
		},
		events: { change: Schema.Struct({ selected: Schema.Array(Schema.String) }) },
	}),
}

export const elements = { ...visual, ...native }
export type NativeControl = keyof typeof native
export type BarkControl = keyof typeof elements

export const nativeKeys = Object.keys(native) as NativeControl[]
export const isNative = (key: BarkControl): key is NativeControl => Object.hasOwn(native, key)
/** The extension that carries a native control to the host. */
export const nativeName = (key: NativeControl) => `bark.${key}`
