/** Compose the parts before mounting. Both Play and Rune see the same tree and accessibility hooks. */
import { Component, View } from "@effect/ui"
import {
	ANNOTATIONS_PROP,
	compose,
	defineVocabulary,
	GROUP_PROP,
	KEY_PROP,
	STYLE_PROP,
	tagName,
	THEME_PROP,
	type Elements,
} from "@mapletechlabs/tessera"
import type { BrandedStyleInput } from "@mapletechlabs/tessera/style"
import type { BarkTheme } from "../design/Tokens.ts"
import { NativeClass, nativeAttributes } from "../native-contract.ts"
import { capsOf, GLYPHS } from "./parts.ts"
import { type BarkControl, elements, isNative, nativeName } from "./vocabulary.ts"

type Element = View.Element<unknown, unknown>
type Attrs = Record<string, string>
const h = compose((h) => h)
const layouts = {
	div: h.box,
	section: h.box,
	hr: h.box,
	span: h.text,
	p: h.text,
	strong: h.text,
	kbd: h.text,
	h2: h.text,
	h3: h.text,
	button: h.pressable,
	img: h.image,
}
type Tag = keyof typeof layouts
const words = (value: unknown) => (typeof value === "string" ? value : "")
const run = (value: unknown) => View.text(words(value))
const part = (tag: Tag, attrs: Attrs, ...children: Element["children"]): Element => {
	const node = View.build(layouts[tag], [])
	return { ...node, props: { as: tag }, attrs, children }
}
const glyph = (value: unknown, name = "icon") =>
	typeof value === "string"
		? [
				part("span", {
					class: `icon icon-${GLYPHS.get(value) ?? value}`,
					"aria-hidden": "true",
					"data-ts-part": name,
				}),
			]
		: []
const line = (tag: Tag, name: string, value: unknown) =>
	part(tag, { "data-ts-part": name, ...(!words(value) && { hidden: "" }) }, run(value))

const universal = new Set([KEY_PROP, STYLE_PROP, THEME_PROP, GROUP_PROP, ANNOTATIONS_PROP])
// Effect UI matches siblings by tag and key. Distinct extensions now share ts:ext, so an
// unkeyed field replacing another kind of field must get a fresh native editor.
function identify(child: View.Node<unknown, unknown>, index: number): View.Node<unknown, unknown> {
	if (child._tag !== "Element" || child.elementKey !== undefined) return child
	if (child.tag === tagName("slot")) return { ...child, children: child.children.map(identify) }
	if (child.tag !== tagName("ext")) return child
	return { ...child, elementKey: words(child.props.ext) + ":" + index }
}

function render(key: BarkControl, source: Element): Element {
	const node = source.children.length ? { ...source, children: source.children.map(identify) } : source
	const props: Record<string, unknown> = {}
	const p: Record<string, unknown> = {}
	for (const [name, value] of Object.entries(node.props)) (universal.has(name) ? props : p)[name] = value
	if (isNative(key))
		return { ...node, tag: tagName("ext"), props: { ...props, ext: nativeName(key), args: p } }

	const attrs = { ...node.attrs }
	attrs["data-ts"] = key
	const root = (tag: Tag, children = node.children, ...consumed: string[]): Element => {
		for (const [name, value] of Object.entries(p)) {
			if (consumed.includes(name)) continue
			if (value === true) attrs["data-" + name] = ""
			if (typeof value === "string") attrs["data-" + name] = value
		}
		const base = layouts[tag]
		return { ...node, tag: base.tag, props: { ...props, as: tag }, attrs, children }
	}
	switch (key) {
		case "stack":
		case "grid":
		case "scroll":
			return root("div")
		case "screen":
			if (p.fill) attrs.class = NativeClass.overlay
			return root("div")
		case "frame":
			if (p.surface === "flush") attrs.class = NativeClass.modWindow
			return root("div")
		case "divider":
			return root("hr")
		case "text":
		case "spacer":
			return root("span")
		case "heading":
			return root(p.level === "3" ? "h3" : "h2")
		case "section":
			return root(
				"section",
				[
					part("h2", { "data-ts-part": "title" }, run(p.title)),
					part(
						"div",
						{
							"data-ts-part": "content",
							role: "group",
							...(words(p.title) && { "aria-label": words(p.title) }),
						},
						...node.children,
					),
				],
				"title",
			)
		case "property":
			return root(
				"div",
				[
					part(
						"div",
						{ "data-ts-part": "text" },
						line("span", "label", p.label),
						line("span", "description", p.description),
					),
					part("div", { "data-ts-part": "value" }, ...node.children),
				],
				"label",
				"description",
			)
		case "emptyState":
		case "banner":
			if (key === "banner")
				attrs.role = p.tone === "danger" || p.tone === "warning" ? "alert" : "status"
			return root(
				"div",
				[
					...glyph(p.icon),
					line("strong", "title", p.title),
					line("p", "description", p.description),
					...node.children,
				],
				"icon",
				"title",
				"description",
			)
		case "icon":
			attrs["aria-hidden"] = "true"
			if (p.name) attrs.class = "icon icon-" + (GLYPHS.get(words(p.name)) ?? words(p.name))
			return root("span", [], "name")
		case "badge":
			return root("span", [...glyph(p.icon), run(p.label)], "icon", "label")
		case "image":
			attrs.alt = ""
			attrs.draggable = "false"
			if (p.src) attrs.src = words(p.src)
			if (p.width) attrs["data-width"] = String(p.width)
			if (p.height) attrs["data-height"] = String(p.height)
			return root("img", [], "src")
		case "progress":
			attrs.role = "progressbar"
			if (p.label) attrs["aria-label"] = words(p.label)
			if (p.value !== undefined) {
				attrs["data-fraction"] = String(p.value)
				attrs["aria-valuenow"] = String(Math.round(Number(p.value) * 100))
			}
			return root("div", [], "label", "value")
		case "button": {
			attrs.type = "button"
			if (p.label) attrs["aria-label"] = attrs.title = words(p.label)
			props.holdFocus = true
			if (p.toggle || p.selected) attrs["aria-pressed"] = String(!!p.selected)
			props.disabled = p.disabled
			const children: View.Node<unknown, unknown>[] = glyph(p.icon)
			const shortcut = words(p.shortcut)
			if (shortcut)
				children.push(
					part(
						"span",
						{ "data-ts-part": "shortcut", "aria-label": shortcut.replaceAll(" ", "") },
						...capsOf(shortcut).map((cap) => part("kbd", {}, run(cap))),
					),
				)
			else if (!p.iconOnly && (p.detail || p.label)) children.push(run(p.detail || p.label))
			return root("button", children, "icon", "shortcut", "label", "detail")
		}
		case "toggle": {
			const check = p.appearance === "checkbox"
			attrs.type = "button"
			attrs.role = check ? "checkbox" : "switch"
			attrs["aria-checked"] = String(!!p.checked)
			if (!check) {
				Object.assign(attrs, nativeAttributes({ glidingSwitch: true }))
				if (p.label) attrs["aria-label"] = words(p.label)
			}
			props.disabled = p.disabled
			const children = check
				? [
						part(
							"span",
							{ "data-ts-part": "box" },
							...glyph(p.checked ? "check" : undefined, "check"),
						),
						part(
							"span",
							{ "data-ts-part": "label" },
							run(p.label),
							line("strong", "description", p.description),
						),
					]
				: [part("span", { "data-ts-part": "knob", ...nativeAttributes({ glidingKnob: true }) })]
			const toggle = root("button", children, "label", "description")
			const change = node.handlers.change
			return change === undefined
				? toggle
				: {
						...toggle,
						handlers: {
							press:
								typeof change === "function" ? () => change({ checked: !p.checked }) : change,
						},
					}
		}
		default:
			throw new Error("Unsupported Bark control " + key)
	}
}

export const bark = defineVocabulary(elements, render)
export type BarkElements = Elements<typeof elements, BarkControl, BrandedStyleInput<"bark">, BarkTheme>
export const barkScreen = Component.withElements<BarkElements>({
	...bark.vocabulary,
	// SAFETY: the same builders. Only the types of `style` and `theme` narrow, to Bark's own.
	tags: bark.vocabulary.tags as View.Vocabulary<BarkElements>["tags"],
})
