import { describe, expect, it } from "vitest"
import { fuzzyScore } from "./fuzzy.ts"

/** The texts that match, best first. */
const ranked = (query: string, texts: ReadonlyArray<string>) =>
	texts
		.flatMap((text) => {
			const score = fuzzyScore(query, text)
			return score === null ? [] : [{ text, score }]
		})
		.toSorted((a, b) => b.score - a.score)
		.map(({ text }) => text)

describe("fuzzyScore", () => {
	it("matches characters in order, whatever their case", () => {
		expect(fuzzyScore("RLD", "Reload")).not.toBeNull()
		expect(fuzzyScore("dlr", "Reload")).toBeNull()
	})

	it("does not match a text that lacks one of the characters", () => {
		expect(fuzzyScore("reloadx", "Reload")).toBeNull()
	})

	it("ranks word starts above letters inside words", () => {
		expect(ranked("nt", ["Print", "Open New Tab", "New Tab"])).toEqual([
			"New Tab",
			"Open New Tab",
			"Print",
		])
	})

	it("uses the best placement of the query, not the leftmost", () => {
		const leftmost = fuzzyScore("ta", "Toggle Sidebar")
		const wordStart = fuzzyScore("ta", "xt Tab")
		expect(leftmost).not.toBeNull()
		expect(wordStart).toBeGreaterThan(leftmost ?? Infinity)
	})

	it("ranks a run of characters above the same characters apart", () => {
		expect(ranked("side", ["Sunlit Garden", "Toggle Sidebar"])[0]).toBe("Toggle Sidebar")
	})

	it("rejects letters scattered inside words", () => {
		expect(fuzzyScore("vlp", "Developer Tools")).toBeNull()
	})

	it("ranks a text the query begins above one it matches inside", () => {
		expect(ranked("set", ["Reset Sidebar Width", "Settings…"])[0]).toBe("Settings…")
	})

	it("ignores spaces in the query", () => {
		expect(fuzzyScore("new tab", "New Tab")).toBe(fuzzyScore("newtab", "New Tab"))
	})

	it("starts a word at a capital inside camel case", () => {
		expect(fuzzyScore("dt", "DevTools")).toBeGreaterThan(fuzzyScore("dt", "Devtools") ?? Infinity)
	})

	it("matches everything for an empty query", () => {
		expect(fuzzyScore("  ", "anything")).toBe(0)
	})

	// promise: feedback#1
	it("scores a text the same whatever was scored before it", () => {
		const first = fuzzyScore("nt", "Open New Tab")
		fuzzyScore("side", "Toggle Sidebar")
		fuzzyScore("nt", "Print")
		fuzzyScore("x", "Open New Tab")
		expect(fuzzyScore("nt", "Open New Tab")).toBe(first)
		// Each text is its own, however much it shares with one scored before it.
		expect(fuzzyScore("x", "Open Xcode")).not.toBeNull()
		expect(fuzzyScore("x", "Open Bookmarks")).toBeNull()
	})

	// promise: feedback#1
	it("scores texts longer than any before them", () => {
		// Two word starts apart, past 600 characters that do not match: 9 + 9, less the length's 0.607.
		const text = `${"x/".repeat(300)}New Tab`
		expect(fuzzyScore("nt", text)).toBeCloseTo(18 - text.length / 1000)
		expect(fuzzyScore("nt", "New Tab")).toBeCloseTo(18 - 7 / 1000)
	})
})
