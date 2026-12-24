/**
 * The palette's matching and grouping against plain versions of them, on made-up texts and rows: the ones
 * the palette runs are written for thousands of pages a key (`fuzzy.ts`, `palette-dedupe.ts`), and must rank
 * no differently for it. The texts come from a seed, so a run that fails fails again.
 */
import { describe, expect, it } from "vitest"
import { fuzzyScore } from "./fuzzy.ts"
import { type DedupeRow, keptRows } from "./palette-dedupe.ts"

/** Numbers under `n`, the same ones on every run (a Lehmer generator). */
const numbers = (seed: number) => {
	let state = seed
	return (n: number) => {
		state = (state * 48_271) % 2_147_483_647
		return state % n
	}
}

const isWord = (character = "") => /[\p{L}\p{N}]/u.test(character)

/** `fuzzyScore` as it is said: every placement of the query's characters, the best score of them all. */
const plainScore = (query: string, text: string): number | null => {
	const wanted = Array.from(query.toLowerCase().replaceAll(/\s+/g, ""))
	const characters = Array.from(text)
	const lower = characters.map((character) => character.toLowerCase())
	const own = characters.map((character, at) => {
		const before = characters[at - 1]
		const capital = before !== undefined && /\p{Lu}/u.test(character) && /\p{Ll}/u.test(before)
		return !isWord(before) || capital ? 9 : 1
	})
	/** The best score of the query's characters from `i` on, when the one before was matched at `last`. */
	const from = (i: number, last: number): number => {
		if (i === wanted.length) return 0
		let best = -Infinity
		for (let at = last + 1; at < lower.length; at++)
			if (lower[at] === wanted[i])
				best = Math.max(best, (own[at] ?? 0) + (i > 0 && at === last + 1 ? 9 : 0) + from(i + 1, at))
		return best
	}
	if (wanted.length === 0) return 0
	const score = from(0, -1)
	if (score < wanted.length * 3) return null
	const begins = lower.join("").replaceAll(/\s+/g, "").startsWith(wanted.join(""))
	return score + (begins ? 12 : 0) - characters.length / 1000
}

/** `keptRows` as it is said, a row at a time. */
const plainRows = (rows: ReadonlyArray<DedupeRow>) => {
	const groups: Array<{ kept: number; score: number; first: number }> = []
	const byKey = new Map<string, number>()
	const order = rows
		.map((row, index) => ({ row, index }))
		.toSorted((a, b) => b.row.priority - a.row.priority)
	for (const { row, index } of order) {
		const into =
			row.tab === true ? undefined : row.keys.map((key) => byKey.get(key)).find((g) => g !== undefined)
		const group = into ?? groups.push({ kept: index, score: row.score, first: index }) - 1
		const held = groups[group]
		const kept = rows[held?.kept ?? -1]
		if (held === undefined || kept === undefined) continue
		if (into !== undefined) {
			if (kept.tab !== true && kept.priority === row.priority && row.score > kept.score)
				held.kept = index
			held.score = Math.max(held.score, row.score)
			held.first = Math.min(held.first, index)
			if (kept.tab === true) continue
		}
		for (const key of row.keys) if (!byKey.has(key)) byKey.set(key, group)
	}
	return groups.toSorted((a, b) => a.first - b.first).map(({ kept, score }) => ({ index: kept, score }))
}

describe("the palette's ranking, against plain versions of it", () => {
	it.each([
		["ASCII", "abcABC 12-/."],
		["spaces and tabs", "aAbB  \tzZ9"],
		// `İ` lowercases to two characters, `Σ` by where it is in a word, and an emoji is two code units.
		["beyond ASCII", "aéÉİiß Σσς😀ẋ -"],
	])("scores texts of %s the same", (_, alphabet) => {
		const next = numbers(alphabet.length)
		const letters = Array.from(alphabet)
		const made = (longest: number) =>
			Array.from({ length: next(longest) }, () => letters[next(letters.length)]).join("")
		let matched = 0
		for (let run = 0; run < 3000; run++) {
			const query = made(6)
			const text = made(18)
			const score = plainScore(query, text)
			if (score !== null) matched++
			expect(fuzzyScore(query, text), JSON.stringify({ query, text })).toBe(score)
		}
		expect(matched).toBeGreaterThan(300)
	})

	it("keeps the same rows, at the same scores", () => {
		const next = numbers(7)
		for (let run = 0; run < 3000; run++) {
			const rows = Array.from({ length: next(14) }, (): DedupeRow => {
				const priority = next(4)
				return {
					keys: Array.from({ length: 1 + next(2) }, () => `key ${next(6)}`),
					// A row the text does not match still takes the others of its page.
					score: next(3) === 0 ? -Infinity : next(5),
					priority,
					tab: priority >= 2,
				}
			})
			expect(keptRows(rows), JSON.stringify(rows)).toEqual(plainRows(rows))
		}
	})
})
