/**
 * Expands a widget's controls into the few parts the helper sends (`rune.ts`). Bark styles them itself
 * (`apps/ui/src/rune/WidgetDesign.ts`): a part carries its control and its name, never a style.
 */
import { View } from "@effect/ui"
import { annotation, compose, defineVocabulary } from "@mapletechlabs/tessera"
import { Schema } from "effect"
import { controls, iconNames, type Control } from "./vocabulary.ts"

type Element = View.Element<unknown, unknown>
type Props = Element["props"]
const h = compose((h) => h)
const artwork = new Set<string>(iconNames)
const words = (value: unknown) => (typeof value === "string" ? value : "")
const part = (
	kind: "box" | "image" | "text",
	name: string,
	props: Props = {},
	children: Element[] = [],
): Element => ({
	...View.build(h[kind], []),
	elementKey:
		name + (props.src ? "-image" : props.spinner ? "-" + props.spinner : props.bars ? "-bars" : ""),
	props: { part: name, ...props },
	children,
})
const label = (name: string, value: unknown) => part("text", name, { words: words(value) })
const icon = (name: string, value: unknown) => part("image", name, { glyph: value })

// A toggle and an action both accept a press, but take the focus differently.
function identify(child: View.Node<unknown, unknown>, index: number) {
	if (child._tag !== "Element" || child.elementKey !== undefined || !child.props.recipe) return child
	return { ...child, elementKey: words(child.props.recipe) + ":" + index }
}

function render(key: Control, node: Element): Element {
	const p = node.props
	const title = words(p.label)
	const props: Record<string, unknown> = {}
	props.recipe = key
	if (p.key !== undefined) props.key = p.key
	const root = (
		kind: "box" | "pressable" | "text",
		children: Element["children"],
		...options: string[]
	): Element => {
		for (const name of options) if (name in p) props[name] = p[name]
		return { ...node, tag: h[kind].tag, props, children }
	}
	const children: Element[] = []
	switch (key) {
		case "stack":
			return root(
				"box",
				node.children.map(identify),
				"axis",
				"density",
				"align",
				"inset",
				"wrap",
				"regularOnly",
				"compactOnly",
				"pinned",
				"entering",
			)
		case "spacer":
			return root("box", [])
		case "text":
			return root(
				"text",
				node.children,
				"role",
				"tone",
				"strong",
				"numeric",
				"truncate",
				"clamp",
				"dot",
				"regularOnly",
			)
		case "divider":
			if (title) children.push(part("box", "lineStart"), label("label", title), part("box", "lineEnd"))
			return root("box", children, "label")
		case "badge":
			if (p.severity && p.severity !== "none")
				children.push(
					part("image", "icon", { bars: p.severity, standalone: p.appearance === "plain" }),
				)
			else if (p.image) children.push(part("image", "icon", { src: p.image }))
			else if (p.icon) children.push(icon("icon", p.icon))
			children.push(label("label", title))
			if (p.detail) children.push(label("detail", p.detail))
			props.title = p.title ?? (p.truncate ? title : undefined)
			return root(
				"box",
				children,
				"label",
				"tone",
				"appearance",
				"size",
				"severity",
				"pill",
				"truncate",
				"regularOnly",
			)
		case "progress": {
			const spin = p.appearance === "spinner" || p.appearance === "inline"
			if (spin) children.push(part("image", "spinner", { spinner: p.appearance }))
			if (title && p.appearance !== "inline" && p.appearance !== "meter")
				children.push(label("label", title))
			if (!spin)
				children.push(
					part("box", "track", {
						fraction: p.value ?? 0,
						waiting: p.indeterminate,
						label: title,
						meter: p.appearance === "meter",
					}),
				)
			return root("box", children, "label", "appearance", "indeterminate", "value")
		}
		case "button": {
			const hasIcon = artwork.has(words(p.icon))
			const bare = (p.iconOnly || p.compactIconOnly) && hasIcon
			if (bare) props.iconOnly = true
			if (p.loading && !hasIcon) props.over = true
			props.label = title && p.detail ? words(p.detail) + " " + title : title
			if (p.loading) children.push(part("image", "icon", { spinner: "inline", over: !hasIcon }))
			else if (hasIcon) children.push(icon("icon", p.icon))
			if (!bare) {
				if (title && p.detail) children.push(label("detail", p.detail))
				if (title) children.push(label("label", title))
				if (p.trailingIcon) children.push(icon("trailingIcon", p.trailingIcon))
				if (p.shortcut) children.push(label("shortcut", p.shortcut))
			}
			if (p.removable) children.push(icon("remove", "close"))
			return root(
				"pressable",
				children,
				"disabled",
				"loading",
				"selected",
				"toggle",
				"circle",
				"destructive",
				"removable",
				"variant",
				"size",
				"regularOnly",
				"autoFocus",
				"shortcut",
			)
		}
		case "toggle": {
			const check = p.appearance === "checkbox"
			const lines = [label("label", title)]
			if (p.description) lines.push(label("description", p.description))
			const text = part("box", "text", {}, lines)
			const mark = p.indeterminate ? "minus" : p.checked ? "check" : undefined
			const indicator = check
				? part("box", "box", {}, mark ? [icon("mark", mark)] : [])
				: part("box", "thumb")
			const control = part(
				"box",
				"control",
				{
					check,
					checked: p.checked,
					mixed: p.indeterminate,
					disabled: p.disabled,
					label: title,
					description: p.description,
				},
				[indicator],
			)
			const toggle = root(
				"pressable",
				check ? [control, text] : [text, control],
				"label",
				"appearance",
				"disabled",
				"checked",
				"indeterminate",
			)
			const change = node.handlers.change
			return change === undefined
				? toggle
				: {
						...toggle,
						handlers: {
							press:
								typeof change === "function"
									? () => change({ checked: p.indeterminate === true || !p.checked })
									: change,
						},
					}
		}
		default:
			throw new Error("Unsupported widget control " + key)
	}
}

export const widgets = defineVocabulary(controls, render)
const keys = Object.keys(controls) as Control[]
export const UI = {
	/** Mods name it to ask for a system switch. Bark draws every control itself, so it changes nothing. */
	Presentation: annotation("tessera.presentation", ["toggle"], Schema.Literals(["adaptive", "custom"])),
	component: widgets.subset(keys),
	subset: <K extends Control>(names: readonly K[]) => widgets.subset(names),
}
