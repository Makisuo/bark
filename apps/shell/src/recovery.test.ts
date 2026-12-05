import { Option } from "effect"
import { describe, expect, it } from "vitest"
import { backupOf, entryWise, isSetAside, listOf, setAsideOf, wholly } from "./recovery.ts"

const decodeNumber = (each: unknown) => (typeof each === "number" ? Option.some(each) : Option.none())

describe("wholly", () => {
	it("reads a file whole or not at all", () => {
		const readable = wholly((text) => (text === "ok" ? Option.some(text) : Option.none()))
		expect(readable("ok")).toBe("Whole")
		expect(readable("{")).toBe("Unreadable")
	})
})

describe("entryWise", () => {
	it("tells a list read whole from one read in part and from one that is no list", () => {
		const readable = entryWise(
			(text) => (text.startsWith("[") ? Option.some(JSON.parse(text)) : Option.none()),
			(each) => typeof each === "number",
		)
		expect(readable("[1,2]")).toBe("Whole")
		expect(readable('[1,"two"]')).toBe("Partial")
		expect(readable("{")).toBe("Unreadable")
	})
})

describe("listOf", () => {
	it("keeps the entries it can read and leaves out the others", () => {
		const numbers = listOf(decodeNumber)
		expect(numbers.read('[1,"two",3]')).toEqual([1, 3])
		expect(numbers.readable('[1,"two",3]')).toBe("Partial")
		expect(numbers.readable("[1,3]")).toBe("Whole")
	})

	it("reads a missing file, or one that is no list, as no entries", () => {
		const numbers = listOf(decodeNumber)
		expect(numbers.read(undefined)).toEqual([])
		expect(numbers.read('{"one":1}')).toEqual([])
		expect(numbers.readable('{"one":1}')).toBe("Unreadable")
	})
})

describe("names beside a file", () => {
	it("keeps the backup and the set-aside copies next to the file, the copies with no colons", () => {
		expect(backupOf("/data/sidebar.json")).toBe("/data/sidebar.json.bak")
		const aside = setAsideOf("/data/sidebar.json", Date.UTC(2026, 11, 5, 9, 30))
		expect(aside).toBe("/data/sidebar.json.corrupt-2026-12-05T09-30-00.000Z")
		expect(isSetAside("sidebar.json", "sidebar.json.corrupt-2026-12-05T09-30-00.000Z")).toBe(true)
		expect(isSetAside("sidebar.json", "sidebar.json.bak")).toBe(false)
	})
})
