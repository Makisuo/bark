import { View } from "@effect/ui"
import { TestHost } from "@effect/ui/testing"
import {
	ANNOTATIONS_PROP,
	Host as TesseraHost,
	KEY_PROP,
	STYLE_PROP,
	THEME_PROP,
	type NoTextInput,
	type TesseraTags,
} from "@mapletechlabs/tessera"
import { kitTokens } from "@mapletechlabs/tessera/kit/style"
import { createTheme, style, StyleContractError } from "@mapletechlabs/tessera/style"
import { Effect } from "effect"
import { expect, it } from "vitest"
import { barkDesign } from "../design/Tokens.ts"
import { runPlay } from "../test-play.ts"
import { bark } from "./screen.ts"
import { TabLayout } from "./presentation.ts"
import type { BarkControl, elements } from "./vocabulary.ts"

const h = bark.vocabulary.tags as Pick<TesseraTags<typeof elements, never>, BarkControl>
const build = (key: BarkControl) => View.build(h[key], [])

it("lowers the fluent controls before they enter the renderer", () => {
	for (const [key, tag] of [
		["button", "ts:pressable"],
		["toggle", "ts:pressable"],
		["section", "ts:box"],
		["heading", "ts:text"],
		["image", "ts:image"],
	] as const) {
		const node = build(key)
		expect(node.tag).toBe(tag)
		expect(node.attrs["data-ts"]).toBe(key)
	}
	expect(build("section").children).toMatchObject([
		{ tag: "ts:text", attrs: { "data-ts-part": "title" } },
		{ tag: "ts:box", attrs: { "data-ts-part": "content" } },
	])
	expect(build("sheet")).toMatchObject({ tag: "ts:ext", props: { ext: "bark.sheet" } })
})

it("keeps a field across edits and replaces its editor when the field kind changes", () => {
	const identity = (child: NoTextInput<never>) => {
		const first = View.build(h.stack.children(child), []).children[0]
		if (first?._tag !== "Element") throw new Error("Missing field")
		return first.elementKey
	}
	expect(identity(h.textField.label("Name"))).toBe(identity(h.textField.label("New name")))
	expect(identity(h.textField)).not.toBe(identity(h.searchField))
	expect(identity(h.textArea.key("notes"))).toBe("notes")
})

it("retains style hooks, row identity and shortcut labels on primitive buttons", () => {
	const actionStyle = barkDesign.style({ height: barkDesign.size.controlLg })
	const button = View.build(h.button.key("open").style(actionStyle).label("Open").shortcut("⌘O"), [])
	expect(button).toMatchObject({
		tag: "ts:pressable",
		elementKey: "open",
		props: { key: "open", style: actionStyle },
		attrs: { "aria-label": "Open", title: "Open" },
		children: [
			{
				attrs: { "data-ts-part": "shortcut" },
				children: [
					{ props: { as: "kbd" }, children: [{ text: "⌘" }] },
					{ props: { as: "kbd" }, children: [{ text: "O" }] },
				],
			},
		],
	})
})

it("keeps an annotation it doesn't know off the HTML", () =>
	runPlay(
		Effect.gen(function* () {
			const { host } = yield* TestHost.TestHost
			const toggle = build("toggle")
			const node = host.createElement(toggle.tag, toggle.props)
			host.setProp(node, ANNOTATIONS_PROP, { "apple.symbol": "bell" })
			if (node._tag !== "Element") throw new Error("Missing toggle")
			expect(node.attrs).not.toHaveProperty("data-annotations")
			expect(node.props).not.toHaveProperty("annotations")
		}),
	))

it("uses the current tab layout independently of tint and restores a strip after removal", () =>
	runPlay(
		Effect.gen(function* () {
			const { host } = yield* TestHost.TestHost
			const tabBarView = build("tabBar")
			const node = host.createElement(tabBarView.tag, tabBarView.props)
			if (node._tag !== "Element") throw new Error("Missing tab bar")
			const indicator = () =>
				node.children.find(
					(part) => part._tag === "Element" && part.attrs["data-ts-part"] === "indicator",
				)
			host.setProp(node, "args", { tabs: [{ id: "a", label: "General", tint: "gray" }] })
			expect(indicator()).toBeUndefined()
			host.setProp(node, "args", { tabs: [{ id: "a", label: "General" }] })
			host.setProp(node, ANNOTATIONS_PROP, { [TabLayout.key]: "sidebar" })
			expect(node.attrs["aria-orientation"]).toBe("vertical")
			expect(indicator()).toBeDefined()
			host.setProp(node, ANNOTATIONS_PROP, undefined)
			expect(node.attrs["aria-orientation"]).toBeUndefined()
			expect(indicator()).toBeUndefined()
		}),
	))

it("distinguishes a requested scroll from verified row placement", () =>
	runPlay(
		Effect.gen(function* () {
			const { host } = yield* TestHost.TestHost
			const commands = yield* TesseraHost
			const listView = build("list")
			const list = host.createElement(listView.tag, listView.props)
			const itemView = build("item")
			const row = host.createElement(itemView.tag, itemView.props)
			host.setProp(row, KEY_PROP, "match")
			host.insertBefore(list, row, undefined)
			yield* commands.scrollTo(list, { to: "start" })
			yield* commands.scrollTo(list, { key: "match" })
			expect(yield* Effect.flip(commands.scrollTo(list, { key: "missing" }))).toMatchObject({
				command: "scrollTo",
			})
			expect(
				yield* Effect.flip(commands.revealRow(list, { key: "match", center: true })),
			).toMatchObject({
				command: "revealRow",
				reason: "post-scroll measurements unavailable",
			})
		}),
	))

it("rejects unbranded styles and foreign themes at runtime in the shared Tessera host", () =>
	runPlay(
		Effect.gen(function* () {
			const { host } = yield* TestHost.TestHost
			const listView = build("list")
			const list = host.createElement(listView.tag, listView.props)
			const rogueStyle = style({ background: "#ff00ff" })
			const foreignTheme = createTheme(kitTokens, { name: "foreign" })
			expect(() => host.setProp(list, STYLE_PROP, rogueStyle)).toThrow(StyleContractError)
			expect(() => host.setProp(list, THEME_PROP, foreignTheme)).toThrow(StyleContractError)
		}),
	))
