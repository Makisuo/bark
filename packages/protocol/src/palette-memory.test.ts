/** Ported from Cra's `CommandBarRankingTests` and `SuggestionDeletionTests`. */
import { describe, expect, it } from "vitest"
import {
	actionUses,
	EMPTY_PALETTE_MEMORY,
	forgetPicksOf,
	keepSwitchesOf,
	learnedFor,
	learnPick,
	noteActionUse,
	noteSwitch,
	PICKS_KEPT,
	recentSwitches,
} from "./palette-memory.ts"

const DAY = 24 * 60 * 60 * 1000

describe("learned picks", () => {
	it("remembers the page last picked for a text, whatever its case and spaces", () => {
		const memory = learnPick(EMPTY_PALETTE_MEMORY, " Mail ", "https://mail.example/")
		expect(learnedFor(memory, "mail")).toBe("https://mail.example/")
		expect(learnedFor(memory, "MAIL ")).toBe("https://mail.example/")
		expect(learnedFor(memory, "mai")).toBeUndefined()
		const again = learnPick(memory, "mail", "https://other.example/")
		expect(learnedFor(again, "mail")).toBe("https://other.example/")
	})

	it("learns nothing for nothing typed, nor for a text called like an object's own keys", () => {
		expect(learnPick(EMPTY_PALETTE_MEMORY, "  ", "https://a.example/")).toBe(EMPTY_PALETTE_MEMORY)
		expect(learnedFor(EMPTY_PALETTE_MEMORY, "constructor")).toBeUndefined()
	})

	// Cra: ImportedCommandBarPicks.cap, the oldest goes first.
	it("keeps the last 500 texts", () => {
		let memory = EMPTY_PALETTE_MEMORY
		for (let n = 0; n <= PICKS_KEPT; n++) memory = learnPick(memory, `text ${n}`, `https://${n}.example/`)
		expect(memory.picks).toHaveLength(PICKS_KEPT)
		expect(learnedFor(memory, "text 0")).toBeUndefined()
		expect(learnedFor(memory, `text ${PICKS_KEPT}`)).toBe(`https://${PICKS_KEPT}.example/`)
	})

	it("keeps a text picked again over others, and a number typed as long as a word", () => {
		let memory = learnPick(EMPTY_PALETTE_MEMORY, "mail", "https://mail.example/")
		for (let n = 1; n < PICKS_KEPT; n++) memory = learnPick(memory, `text ${n}`, `https://${n}.example/`)
		memory = learnPick(memory, "mail", "https://mail.example/")
		memory = learnPick(memory, "42", "https://example.com/pull/42")
		memory = learnPick(memory, "one more", "https://one.example/")
		expect(learnedFor(memory, "mail")).toBe("https://mail.example/")
		expect(learnedFor(memory, "42")).toBe("https://example.com/pull/42")
		expect(learnedFor(memory, "text 1")).toBeUndefined()
	})

	// Cra #779: a deleted suggestion is not boosted if it is visited again.
	it("forgets the picks of a page deleted from the history", () => {
		const memory = learnPick(
			learnPick(EMPTY_PALETTE_MEMORY, "a", "https://a.example/"),
			"b",
			"https://b.example/",
		)
		const forgotten = forgetPicksOf(memory, new Set(["https://a.example/"]))
		expect(learnedFor(forgotten, "a")).toBeUndefined()
		expect(learnedFor(forgotten, "b")).toBe("https://b.example/")
		expect(forgetPicksOf(memory, new Set(["https://c.example/"]))).toBe(memory)
	})
})

describe("switches", () => {
	it("counts a tab's switches of the last week, keeping its last ten", () => {
		let memory = EMPTY_PALETTE_MEMORY
		for (let n = 0; n < 12; n++) memory = noteSwitch(memory, "t", n * DAY)
		expect(memory.switches.t).toHaveLength(10)
		expect(recentSwitches(memory.switches.t, 11 * DAY)).toBe(7)
		expect(recentSwitches(undefined, 0)).toBe(0)
	})

	it("counts a tab called like an object's own keys from nothing", () => {
		expect(noteSwitch(EMPTY_PALETTE_MEMORY, "constructor", 5).switches.constructor).toEqual([5])
	})

	it("forgets the switches of tabs that closed", () => {
		const memory = noteSwitch(noteSwitch(EMPTY_PALETTE_MEMORY, "a", 1), "b", 2)
		expect(Object.keys(keepSwitchesOf(memory, new Set(["a"])).switches)).toEqual(["a"])
		expect(keepSwitchesOf(memory, new Set(["a", "b"]))).toBe(memory)
	})
})

describe("action uses", () => {
	it("counts the runs of each action", () => {
		const memory = noteActionUse(noteActionUse(EMPTY_PALETTE_MEMORY, "Reload"), "Reload")
		expect(actionUses(memory, "Reload")).toBe(2)
		expect(actionUses(memory, "toString")).toBe(0)
		expect(actionUses(noteActionUse(memory, "toString"), "toString")).toBe(1)
	})
})
