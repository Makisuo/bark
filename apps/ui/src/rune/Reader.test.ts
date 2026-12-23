import { Schema } from "effect"
import { expect, it } from "vitest"
import { Heard, nameOf, type Part, reading } from "./Reader.ts"

const decode = Schema.decodeUnknownSync(Schema.fromJsonString(Heard))
const frame = [100, 100, 800, 600]
const node = (id: number, role: string, more: Partial<Part> = {}): Part => ({
	type: "RuneA11yNode",
	id: String(id),
	role,
	frame: [120, 120, 200, 24],
	...more,
})
const page: Part = { type: "WKWebView", page: true, frame: [360, 100, 540, 600] }
const shell = [node(4, "AXButton", { title: "Back" }), node(9, "AXButton", { title: "New Tab" })]
const palette = node(22, "AXWindow", {
	surface: 3,
	subrole: "AXDialog",
	label: "Command Bar",
	children: [
		node(26, "AXTextField", { label: "Search or enter URL", focused: true }),
		node(27, "AXList", {
			label: "Results",
			children: [node(32, "AXStaticText", { value: "Reload", selected: true })],
		}),
	],
})

it("decodes what the native process read, however deep", () => {
	const heard = decode(JSON.stringify({ children: [palette], frame, focused: palette.children?.[0] }))
	expect(heard.children[0]?.children?.[1]?.children?.[0]?.value).toBe("Reload")
	expect(heard.focused?.id).toBe("26")
	expect(() => decode(JSON.stringify({ children: [{ role: "AXButton" }], frame }))).toThrow()
})

it("names a control by its title and a text by its value", () => {
	expect(nameOf(node(1, "AXButton", { title: "Back" }))).toBe("Back")
	expect(nameOf(node(1, "AXTextField", { label: "Search", value: "typed" }))).toBe("Search")
	expect(nameOf(node(1, "AXStaticText", { value: "Reload" }))).toBe("Reload")
	expect(nameOf(node(1, "AXTextField", { value: "typed" }))).toBeUndefined()
})

it("meets a surface's parts by the host's node, with their role, name and focus", () => {
	const now = reading({ children: [palette], frame })
	expect(now.of(3).map((part) => part.id)).toEqual(["22", "26", "27", "32"])
	now.part(3, 26, { role: "AXTextField", name: "Search or enter URL", focused: true })
	expect(nameOf(now.part(3, 32, { role: "AXStaticText" }))).toBe("Reload")
	expect(() => now.part(3, 26, { role: "AXButton" })).toThrow(/met \{"role":"AXTextField"\}/)
	expect(() => now.part(3, 27, { role: "AXList", focused: true })).toThrow(/"focused":false/)
	expect(() => now.part(3, 99, { role: "AXButton" })).toThrow(/met undefined/)
	// The same node of another surface is another part.
	expect(() => now.part(4, 26, { role: "AXTextField" })).toThrow()
})

it("refuses a part a reader could not find on the window", () => {
	const off = node(26, "AXTextField", { surface: 3, frame: [2000, 120, 200, 24] })
	const flat = node(27, "AXList", { surface: 3, frame: [120, 120, 0, 0] })
	const now = reading({ children: [off, flat], frame })
	expect(() => now.part(3, 26, { role: "AXTextField" })).toThrow(/not on the window/)
	expect(() => now.part(3, 27, { role: "AXList" })).toThrow(/not on the window/)
})

it("a sheet is reached alone, and what is behind it fails the check", () => {
	reading({ children: [palette], frame }).modal(3)
	expect(() => reading({ children: [...shell, page, palette], frame }).modal(3)).toThrow(
		/behind the sheet: \["Back","New Tab",null\]/,
	)
	expect(() => reading({ children: [page, palette], frame }).modal(3)).toThrow(/behind the sheet/)
	// Peek's page is over its frame, and is the one page a reader has.
	reading({ children: [palette, page], frame }).modal(3)
	expect(() => reading({ children: shell, frame }).modal(3)).toThrow(/does not reach the open surface/)
})

it("with nothing open a reader has the shell, then the page, and nothing of the surface", () => {
	reading({ children: [...shell, page], frame }).closed(3)
	expect(() => reading({ children: [...shell, page, palette], frame }).closed(3)).toThrow(/still reads/)
	expect(() => reading({ children: shell, frame }).closed(3)).toThrow(/does not reach the page/)
	expect(() => reading({ children: [page], frame }).closed(3)).toThrow(/shell's controls/)
	expect(() => reading({ children: [page, ...shell], frame }).closed(3)).toThrow(/page before the shell/)
})
