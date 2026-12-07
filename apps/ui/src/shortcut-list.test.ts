import { ACTIONS } from "@bark/protocol"
import { describe, expect, it } from "vitest"
import { SHORTCUT_SECTIONS, shortcutMatches } from "./shortcut-list.ts"

describe("SHORTCUT_SECTIONS", () => {
	it("lists every action that has a shortcut, once", () => {
		const listed = SHORTCUT_SECTIONS.flatMap((section) => section.rows.map((row) => row.title))
		const withShortcuts = ACTIONS.filter((each) => each.shortcut !== null).map((each) =>
			each.title.replace(/…$/, ""),
		)
		for (const title of withShortcuts) expect(listed.filter((each) => each === title)).toHaveLength(1)
	})

	it("gives each key a chip of its own, with no empty rows", () => {
		const rows = SHORTCUT_SECTIONS.flatMap((section) => section.rows)
		for (const row of rows) expect(row.keys.length).toBeGreaterThan(0)
		const copy = rows.find((row) => row.title === "Copy URL")
		expect(copy?.keys).toEqual(["⇧", "⌘", "C"])
	})
})

describe("shortcutMatches", () => {
	it("keeps the rows with every word typed, in their sections", () => {
		expect(shortcutMatches("copy markdown")).toEqual([
			{ title: "Page", rows: [{ title: "Copy URL as Markdown", keys: ["⌥", "⇧", "⌘", "C"] }] },
		])
	})

	it("lists everything with nothing typed, and nothing for words no row has", () => {
		expect(shortcutMatches("  ")).toBe(SHORTCUT_SECTIONS)
		expect(shortcutMatches("teleport")).toEqual([])
	})
})
