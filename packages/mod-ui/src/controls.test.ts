import { View } from "@effect/ui"
import type { TesseraTags } from "@mapletechlabs/tessera"
import { expect, it } from "vitest"
import { UI, widgets } from "./controls.ts"
import { tablerIcons } from "./icons.ts"
import { type Control, type controls, iconNames } from "./vocabulary.ts"

const h = widgets.vocabulary.tags as Pick<TesseraTags<typeof controls, boolean>, Control>

it("provides artwork for every icon in the widget vocabulary", () => {
	for (const name of iconNames) expect(tablerIcons.get(name), name).toMatch(/<(path|rect|circle) /)
})

it("takes the annotation installed mods put on a toggle", () => {
	const toggle = View.build(h.toggle.annotate(UI.Presentation, "adaptive").label("Fahrenheit"), [])
	expect(toggle.props).toMatchObject({ recipe: "toggle", label: "Fahrenheit" })
})

it("composes every widget builder into shared primitive parts", () => {
	const node = View.build(
		h.stack.children(
			h.text.strong().children("Weather"),
			h.spacer,
			h.divider.label("or"),
			h.button.label("Push").icon("search").removable(),
			h.toggle.label("Enabled"),
			h.badge.label("Beta"),
			h.progress.value(0.4),
		),
		[],
	)
	const tags = new Set<string>()
	function visit(node: View.Node<unknown, unknown>) {
		if (node._tag !== "Element") return
		tags.add(node.tag)
		node.children.forEach(visit)
	}
	visit(node)
	expect(tags).toEqual(new Set(["ts:box", "ts:text", "ts:pressable", "ts:image"]))
	expect(node.children[3]).toMatchObject({
		props: { recipe: "button", label: "Push" },
		children: [
			{ props: { part: "icon", glyph: "search" } },
			{ props: { part: "label", words: "Push" } },
			{ props: { part: "remove", glyph: "close" } },
		],
	})
	expect(node.children[6]).toMatchObject({ children: [{ props: { part: "track", fraction: 0.4 } }] })
})

it("maps a widget press to exactly one controlled change, including the mixed state", () => {
	for (const [checked, mixed, next] of [
		[false, false, true],
		[true, false, false],
		[true, true, true],
	] as const) {
		const toggle = View.build(
			h.toggle
				.checked(checked)
				.indeterminate(mixed)
				.on("change", ({ checked }) => checked),
			[],
		)
		const { press } = toggle.handlers
		if (typeof press !== "function") throw new Error("Missing press handler")
		expect(press({})).toBe(next)
		expect(Object.keys(toggle.handlers)).toEqual(["press"])
	}
})
