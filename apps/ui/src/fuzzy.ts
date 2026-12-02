/**
 * Fuzzy matching for the command palette: the query's characters must appear in the text in order, and
 * a match scores higher the more of them start a word or follow one another, so `nt` finds `New Tab`
 * before `Print`. Pure, so it is tested without a browser.
 */

const MATCHED = 1
const WORD_START = 8
const CONSECUTIVE = 5
/** What a match must score for each character of the query: scattered letters inside words don't. */
const MIN_PER_CHARACTER = 3

const isWordCharacter = (character: string | undefined) =>
	character !== undefined && /[\p{L}\p{N}]/u.test(character)

/** Whether the character at `index` starts a word: after a separator, or a capital after a small letter. */
const startsWord = (characters: ReadonlyArray<string>, index: number) => {
	const before = characters[index - 1]
	const at = characters[index]
	if (!isWordCharacter(before)) return true
	return at !== undefined && before !== undefined && /\p{Lu}/u.test(at) && /\p{Ll}/u.test(before)
}

/**
 * How well `query` matches `text`, or `null` when it doesn't. Case and the query's spaces don't count. An
 * empty query matches everything with a score of 0. Finds the best placement of the query's characters,
 * not the leftmost one: `best[j]` is the best score with the current character matched at `text[j]`.
 */
export const fuzzyScore = (query: string, text: string): number | null => {
	const needle = Array.from(query.toLowerCase().replaceAll(/\s+/g, ""))
	if (needle.length === 0) return 0
	const characters = Array.from(text)
	let best: Array<number> = []
	for (const [i, wanted] of needle.entries()) {
		const next = characters.map(() => -Infinity)
		/** The best score of the previous character at any place that leaves a gap before `j`. */
		let apart = -Infinity
		for (const [j, character] of characters.entries()) {
			if (j >= 2) apart = Math.max(apart, best[j - 2] ?? -Infinity)
			if (character.toLowerCase() !== wanted) continue
			const own = MATCHED + (startsWord(characters, j) ? WORD_START : 0)
			next[j] = i === 0 ? own : own + Math.max(apart, (best[j - 1] ?? -Infinity) + CONSECUTIVE)
		}
		best = next
	}
	const score = Math.max(...best)
	if (score < needle.length * MIN_PER_CHARACTER) return null
	// Between equal matches the shorter text is the closer one.
	return score - characters.length / 1000
}
