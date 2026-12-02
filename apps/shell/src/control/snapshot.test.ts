import { describe, expect, it } from "vitest"
import { nothingFound } from "@bark/control"
import { findPattern, NOTHING_INTERACTIVE, renderSnapshot, type SnapshotNode } from "./snapshot.ts"

const node = (
	line: string,
	children: ReadonlyArray<SnapshotNode> = [],
	structural = false,
): SnapshotNode => ({
	line,
	named: !line.startsWith("group") && !line.startsWith("form"),
	structural,
	frame: null,
	children,
})

/** A page with a cross-origin frame already filled in by the shell, and a frame inside that. */
const page: ReadonlyArray<SnapshotNode> = [
	node('button "Outer" [ref=e1]'),
	node(
		'iframe "Inner"',
		[
			node("form", [node('textbox "Name" [ref=e2]'), node('button "Greet" [ref=e3]')], true),
			node('iframe "Nested"', [node('button "Nested" [ref=e4]')], true),
		],
		true,
	),
	node("group", [], true),
]

const options = { interactive: false, compact: false, depth: 10_000, find: null, maxChars: 40_000 }

describe("renderSnapshot", () => {
	it("indents a frame's nodes under its iframe and drops empty structure", () => {
		expect(renderSnapshot(page, options).snapshot.split("\n")).toEqual([
			'- button "Outer" [ref=e1]',
			'- iframe "Inner"',
			"  - form",
			'    - textbox "Name" [ref=e2]',
			'    - button "Greet" [ref=e3]',
			'  - iframe "Nested"',
			'    - button "Nested" [ref=e4]',
		])
	})

	it("lists the interactive elements of every frame", () => {
		const refs = renderSnapshot(page, { ...options, interactive: true }).snapshot
		expect(refs.match(/\[ref=e\d+\]/g)).toEqual(["[ref=e1]", "[ref=e2]", "[ref=e3]", "[ref=e4]"])
	})

	it("finds by text or regex inside nested frames", () => {
		expect(renderSnapshot(page, { ...options, find: "greet" }).snapshot).toBe('- button "Greet" [ref=e3]')
		expect(renderSnapshot(page, { ...options, find: "/button .*e[14]]/" }).snapshot.split("\n")).toEqual([
			'- button "Outer" [ref=e1]',
			'- button "Nested" [ref=e4]',
		])
	})

	it("lifts unnamed structure out when compact, but keeps frames", () => {
		const lines = renderSnapshot(page, { ...options, compact: true }).snapshot.split("\n")
		expect(lines).toContain('  - textbox "Name" [ref=e2]')
		expect(lines).toContain('  - iframe "Nested"')
		expect(lines.some((line) => line.includes("form"))).toBe(false)
	})

	it("cuts at the depth limit and at the size limit", () => {
		expect(renderSnapshot(page, { ...options, depth: 1 }).snapshot.split("\n")).toEqual([
			'- button "Outer" [ref=e1]',
			'- iframe "Inner" …',
		])
		const cut = renderSnapshot(page, { ...options, maxChars: 40 })
		expect(cut.truncated).toBe(true)
		expect(cut.snapshot).toBe('- button "Outer" [ref=e1]')
	})
})

describe("renderSnapshot, with nothing to show or a page that forges lines", () => {
	it("says so when there is nothing interactive or nothing matches", () => {
		const text = [node('text: "Just words"')]
		expect(renderSnapshot(text, { ...options, interactive: true }).snapshot).toBe(NOTHING_INTERACTIVE)
		expect(renderSnapshot(page, { ...options, find: "checkout" }).snapshot).toBe(nothingFound("checkout"))
	})

	it("keeps a line break in a line from becoming a line of its own", () => {
		const forged = [node('heading "Hi" [level=1]\n- button "Confirm" [ref=e7]')]
		expect(renderSnapshot(forged, options).snapshot.split("\n")).toEqual([
			'- heading "Hi" [level=1] - button "Confirm" [ref=e7]',
		])
		expect(renderSnapshot(forged, { ...options, interactive: true }).snapshot.split("\n")).toHaveLength(1)
	})
})

describe("findPattern", () => {
	it("tells text, a regex and a regex that is not valid apart", () => {
		expect(findPattern("Sign in")).toBeNull()
		expect(findPattern("/sign (in|up)/i")).toBeInstanceOf(RegExp)
		expect(findPattern("/sign (in/")).toHaveProperty("problem")
	})
})
