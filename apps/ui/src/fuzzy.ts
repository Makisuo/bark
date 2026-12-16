/**
 * Fuzzy matching for the command palette: the query's characters must appear in the text in order, and
 * a match scores higher the more of them start a word or follow one another, so `nt` finds `New Tab`
 * before `Print`. Pure, so it is tested without a browser.
 *
 * The palette scores every open tab, action and page in the history (a thousand of them, titles and
 * addresses both) on each keystroke, so a text's characters and word starts are worked out once and
 * kept, a text that lacks the query's characters in order is turned away before any scoring, and the
 * scoring steps between two rows of scores it keeps rather than making new ones for each character.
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

/** A text as it is scored: its characters lowercased, what each scores matched, and it without spaces. */
interface Prepared {
	readonly lower: ReadonlyArray<string>
	readonly own: Float64Array
	readonly compact: string
}

/**
 * Past this many texts kept, the cache starts over rather than holding on to pages long gone. A full
 * history (`MAX_HISTORY`, 5,000 pages: a title and an address each), the tabs and the actions fit: at
 * 8,192 it started over on every key, and a keystroke took four times as long.
 */
const KEPT = 16_384
const prepared = new Map<string, Prepared>()
/** How many texts were worked out rather than found kept, so a test can tell a key waited on none. */
let worked = 0

/** How many texts have been worked out, not found in the cache, since the palette loaded. */
export const fuzzyTextsWorked = (): number => worked

const prepare = (text: string): Prepared => {
	const kept = prepared.get(text)
	if (kept !== undefined) return kept
	worked++
	const characters = Array.from(text)
	const lower = characters.map((character) => character.toLowerCase())
	const own = Float64Array.from(
		characters,
		(_, j) => MATCHED + (startsWord(characters, j) ? WORD_START : 0),
	)
	const made = { lower, own, compact: lower.join("").replaceAll(/\s+/g, "") }
	if (prepared.size >= KEPT) prepared.clear()
	prepared.set(text, made)
	return made
}

/**
 * Works out each text's characters and word starts ahead of the first key, so it does not wait on a
 * full history's: the palette warms its cache with the history as the history arrives.
 */
export const warmFuzzy = (texts: Iterable<string>): void => {
	for (const text of texts) prepare(text)
}

/** A query as it is matched: its characters lowercased without spaces, and them joined. */
interface Needle {
	readonly query: string
	readonly needle: ReadonlyArray<string>
	readonly joined: string
}

/** The query last scored with: one query is scored against every text in turn. */
let lastQuery: Needle = { query: "", needle: [], joined: "" }

const needleOf = (query: string) => {
	if (lastQuery.query !== query) {
		const needle = Array.from(query.toLowerCase().replaceAll(/\s+/g, ""))
		lastQuery = { query, needle, joined: needle.join("") }
	}
	return lastQuery
}

/** Whether every character of the needle is in the text, in order: what any match needs. */
const inOrder = (needle: ReadonlyArray<string>, lower: ReadonlyArray<string>) => {
	let i = 0
	for (let j = 0; j < lower.length && i < needle.length; j++) if (lower[j] === needle[i]) i++
	return i === needle.length
}

/** The two rows of scores the matching steps between, grown to the longest text yet. */
let best = new Float64Array(256)
let next = new Float64Array(256)

/**
 * How well `query` matches `text`, or `null` when it doesn't. Case and the query's spaces don't count. An
 * empty query matches everything with a score of 0. Finds the best placement of the query's characters,
 * not the leftmost one: `best[j]` is the best score with the current character matched at `text[j]`.
 */
export const fuzzyScore = (query: string, text: string): number | null => {
	const { needle, joined } = needleOf(query)
	if (needle.length === 0) return 0
	const { lower, own, compact } = prepare(text)
	if (!inOrder(needle, lower)) return null
	const length = lower.length
	if (best.length < length) {
		best = new Float64Array(length * 2)
		next = new Float64Array(length * 2)
	}
	for (const [i, wanted] of needle.entries()) {
		/** The best score of the previous character at any place that leaves a gap before `j`. */
		let apart = -Infinity
		for (let j = 0; j < length; j++) {
			if (j >= 2) apart = Math.max(apart, best[j - 2] ?? -Infinity)
			if (lower[j] !== wanted) {
				next[j] = -Infinity
				continue
			}
			const matched = own[j] ?? MATCHED
			next[j] =
				i === 0
					? matched
					: matched +
						Math.max(apart, (j >= 1 ? (best[j - 1] ?? -Infinity) : -Infinity) + CONSECUTIVE)
		}
		const scored = next
		next = best
		best = scored
	}
	let score = -Infinity
	for (let j = 0; j < length; j++) score = Math.max(score, best[j] ?? -Infinity)
	if (score < needle.length * MIN_PER_CHARACTER) return null
	const prefix = compact.startsWith(joined) ? PREFIX_BONUS : 0
	// Between equal matches the shorter text is the closer one.
	return score + prefix - length / 1000
}
