import { Exit, Option } from "effect"
import { describe, expect, it } from "vitest"
import { parseLine } from "./Lines.ts"

/** What a line decodes to, or `"unreadable"`, or `"engine"` for one that is the page engine's. */
const read = (line: string) =>
	Option.match(parseLine(line), {
		onNone: () => "engine" as const,
		onSome: Exit.match({ onSuccess: (said) => said, onFailure: () => "unreadable" as const }),
	})

describe("the native process's lines", () => {
	it("decodes each word with its fields", () => {
		expect(read("patch-lost")).toEqual({ _tag: "PatchLost" })
		expect(read("surface-lost 12")).toEqual({ _tag: "SurfaceLost", id: 12 })
		expect(read("sidebar-frame 3 0.5")).toEqual({ _tag: "SidebarFrame", generation: 3, time: 0.5 })
		expect(read("app-action OpenLocation")).toEqual({ _tag: "MenuAction", id: "OpenLocation" })
		expect(read("app-action bogus")).toBe("unreadable")
		expect(read("extension-button reader")).toEqual({ _tag: "ExtensionButton", id: "reader" })
		expect(read("extension-button")).toBe("unreadable")
		expect(read("select-at tab -1")).toEqual({ _tag: "SelectAt", target: "tab", index: -1 })
		expect(read("link split 4 https://example.com/a b")).toEqual({
			_tag: "Link",
			place: "split",
			page: 4,
			address: "https://example.com/a b",
		})
		expect(read("link source 4 https://example.com/")).toMatchObject({ _tag: "Link", place: "source" })
		expect(read("motion reduce")).toEqual({ _tag: "Motion", reduce: true })
		expect(read("motion full")).toEqual({ _tag: "Motion", reduce: false })
		expect(read('ax 7 {"shell":[]}')).toEqual({ _tag: "Ax", serial: 7, answer: '{"shell":[]}' })
		expect(read("appearance Dark")).toEqual({ _tag: "Appearance", scheme: "Dark" })
		expect(read("quit asked")).toEqual({ _tag: "QuitAsked" })
		expect(read("quit")).toEqual({ _tag: "Quit" })
		expect(read('event {"kind":"click","id":3}')).toMatchObject({
			_tag: "Event",
			input: { kind: "click", id: 3 },
		})
	})

	it("leaves the page engine's lines to it, and reports what it cannot read", () => {
		expect(read('{"_tag":"Ready","id":1}')).toBe("engine")
		expect(read("surface-lost twelve")).toBe("unreadable")
		expect(read("appearance Sepia")).toBe("unreadable")
		expect(read("link elsewhere 4 https://example.com/")).toBe("unreadable")
		expect(read("event {not json")).toBe("unreadable")
	})
})
