/**
 * Fuzzy matching for the command palette: the query's characters must appear in the text in order, and
 * a match scores higher the more of them start a word or follow one another, so `nt` finds `New Tab`
 * before `Print`. Pure, so it is tested without a browser.
 */

const MATCHED = 1
const WORD_START = 8
/** Above a word start: `pin` is `Pin Tab` before it is `Picture in Picture`. */
const CONSECUTIVE = 9
/** What a match must score for each character of the query: scattered letters inside words don't. */
const MIN_PER_CHARACTER = 3
/** For a text the query begins, spaces aside: `set` is `Settings…` before it is `Reset Sidebar Width`. */
export const PREFIX_BONUS = 12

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
	// Worked out once per text, not once per character of the query: the palette scores every tab and
	// action on each keystroke.
	const lower = characters.map((character) => character.toLowerCase())
	const own = characters.map((_, j) => MATCHED + (startsWord(characters, j) ? WORD_START : 0))
	let best: Array<number> = []
	for (const [i, wanted] of needle.entries()) {
		const next = characters.map(() => -Infinity)
		/** The best score of the previous character at any place that leaves a gap before `j`. */
		let apart = -Infinity
		for (let j = 0; j < characters.length; j++) {
			if (j >= 2) apart = Math.max(apart, best[j - 2] ?? -Infinity)
			if (lower[j] !== wanted) continue
			const matched = own[j] ?? MATCHED
			next[j] = i === 0 ? matched : matched + Math.max(apart, (best[j - 1] ?? -Infinity) + CONSECUTIVE)
		}
		best = next
	}
	const score = Math.max(...best)
	if (score < needle.length * MIN_PER_CHARACTER) return null
	const prefix = lower.join("").replaceAll(/\s+/g, "").startsWith(needle.join("")) ? PREFIX_BONUS : 0
	// Between equal matches the shorter text is the closer one.
	return score + prefix - characters.length / 1000
}
