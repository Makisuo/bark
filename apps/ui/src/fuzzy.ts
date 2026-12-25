/**
 * Fuzzy matching for the command palette: the query's characters must appear in the text in order, and
 * a match scores higher the more of them start a word or follow one another, so `nt` finds `New Tab`
 * before `Print`. Pure, so it is tested without a browser.
 *
 * The palette scores every open tab, action and page in the history (thousands of them, titles and
 * addresses both) on each keystroke, so a text is worked out once (`prepareText`) and kept: its characters
 * as numbers, what each scores matched, and which characters it has at all as the bits of one number, which
 * turn most texts away in one comparison. What is left is scored only between the first and the last place
 * each of the query's characters could be, in two rows of scores that are kept rather than made anew.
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

/** A text as it is scored. */
export interface PreparedText {
	/**
	 * Its characters lowercased, as code points; `UNMATCHED` for one whose lower case is more than one
	 * character (`İ`), which no single character of a query is.
	 */
	readonly codes: Int32Array
	/** What each character scores matched. */
	readonly own: Uint8Array
	/** The characters it has, as `bitOf` marks them. */
	readonly bits: number
	/** It lowercased, without spaces; `null` for a text all in ASCII, whose `codes` say it as well. */
	readonly compact: string | null
}

const UNMATCHED = -1

/**
 * The bit a character marks in a text's `bits`: a letter of a to z its own, the digits, the rest of ASCII and
 * everything else one each. A text without a bit the query has cannot match it.
 */
const bitOf = (code: number) => {
	if (code >= 97 && code <= 122) return 1 << (code - 97)
	if (code >= 48 && code <= 57) return 1 << 26
	return code < 128 ? 1 << 27 : 1 << 28
}

const codeOf = (lower: string) => {
	const code = lower.codePointAt(0)
	return code === undefined || lower.length > (code > 0xffff ? 2 : 1) ? UNMATCHED : code
}

/**
 * Past this many texts kept, the cache starts over rather than holding on to pages long gone. A full
 * history (`MAX_HISTORY`, 5,000 pages: a title and an address each), the tabs and the actions fit: at
 * 8,192 it started over on every key, and a keystroke took four times as long.
 */
const KEPT = 16_384
const prepared = new Map<string, PreparedText>()
/** How many texts were worked out rather than found kept, so a test can tell a key waited on none. */
let worked = 0

/** How many texts have been worked out, not found in the cache, since the palette loaded. */
export const fuzzyTextsWorked = (): number => worked

/** Lets go of every text kept, so a test counts from an empty cache, whatever ran before it in its worker. */
export const forgetFuzzyTexts = (): void => prepared.clear()

/** What an ASCII character is to a word: nothing, a small letter or a digit, or a capital. */
const Kind = { Separator: 0, Word: 1, Capital: 2 } as const
const kindOf = (code: number) => {
	if (code >= 97 && code <= 122) return Kind.Word
	if (code >= 65 && code <= 90) return Kind.Capital
	return code >= 48 && code <= 57 ? Kind.Word : Kind.Separator
}

/** `prepareText` for a text all in ASCII, as nearly every address is, or `undefined` for any other. */
const prepareAscii = (text: string): PreparedText | undefined => {
	const length = text.length
	const codes = new Int32Array(length)
	const own = new Uint8Array(length)
	let bits = 0
	/** The character before, and whether it is a small letter, which a capital after starts a word. */
	let before: number = Kind.Separator
	let small = false
	for (let j = 0; j < length; j++) {
		const code = text.charCodeAt(j)
		if (code > 127) return undefined
		const kind = kindOf(code)
		const lower = kind === Kind.Capital ? code + 32 : code
		codes[j] = lower
		bits |= bitOf(lower)
		own[j] =
			before === Kind.Separator || (kind === Kind.Capital && small) ? MATCHED + WORD_START : MATCHED
		before = kind
		small = code >= 97 && code <= 122
	}
	return { codes, own, bits, compact: null }
}

const prepareAny = (text: string): PreparedText => {
	const characters = Array.from(text)
	const lower = characters.map((character) => character.toLowerCase())
	const codes = Int32Array.from(lower, codeOf)
	let bits = 0
	for (const code of codes) if (code !== UNMATCHED) bits |= bitOf(code)
	return {
		codes,
		own: Uint8Array.from(characters, (_, j) => MATCHED + (startsWord(characters, j) ? WORD_START : 0)),
		bits,
		compact: lower.join("").replaceAll(/\s+/g, ""),
	}
}

/** The text as it is scored (`preparedScore`), worked out once and then found kept. */
export const prepareText = (text: string): PreparedText => {
	const kept = prepared.get(text)
	if (kept !== undefined) return kept
	worked++
	const made = prepareAscii(text) ?? prepareAny(text)
	if (prepared.size >= KEPT) prepared.clear()
	prepared.set(text, made)
	return made
}

/** A query as it is matched: its characters lowercased without spaces, and them joined. */
interface Needle {
	readonly query: string
	readonly codes: Int32Array
	readonly bits: number
	readonly joined: string
	/** The last place in the text each character could be matched at, for the text being scored. */
	readonly last: Int32Array
}

const needleFor = (query: string): Needle => {
	const characters = Array.from(query.toLowerCase().replaceAll(/\s+/g, ""))
	const codes = Int32Array.from(characters, codeOf)
	let bits = 0
	for (const code of codes) bits |= bitOf(code)
	return { query, codes, bits, joined: characters.join(""), last: new Int32Array(codes.length) }
}

const isSpace = (code: number | undefined) => code === 32 || (code !== undefined && code >= 9 && code <= 13)

/** Whether the text, spaces aside, begins with the query. */
const begins = ({ codes, compact }: PreparedText, needle: Needle) => {
	if (compact !== null) return compact.startsWith(needle.joined)
	let j = 0
	for (const wanted of needle.codes) {
		while (isSpace(codes[j])) j++
		if (codes[j++] !== wanted) return false
	}
	return true
}

/** The query last scored with: one query is scored against every text in turn. */
let lastQuery: Needle = needleFor("")

/** The two rows of scores the matching steps between, grown to the longest text yet. */
let best = new Float64Array(256)
let next = new Float64Array(256)

/** What `preparedScore` gives a text the query does not match: below every score. */
export const NO_MATCH = -Infinity

/**
 * How well `query` matches the text, or `NO_MATCH`. Case and the query's spaces don't count. An empty query
 * matches everything with a score of 0. Finds the best placement of the query's characters, not the
 * leftmost one: `best[j]` is the best score with the current character matched at `text[j]`.
 */
export const preparedScore = (query: string, text: PreparedText): number => {
	if (lastQuery.query !== query) lastQuery = needleFor(query)
	const { codes: needle, bits, last } = lastQuery
	const count = needle.length
	if (count === 0) return 0
	const { codes, own } = text
	if ((bits & text.bits) !== bits) return NO_MATCH
	const length = codes.length
	// The last place each character could be, from the end back: a text that runs out first lacks one of
	// them in order.
	let at = length - 1
	for (let i = count - 1; i >= 0; i--) {
		const wanted = needle[i]
		while (at >= 0 && codes[at] !== wanted) at--
		if (at < 0) return NO_MATCH
		last[i] = at--
	}
	if (best.length < length) {
		best = new Float64Array(length * 2)
		next = new Float64Array(length * 2)
	}
	/** The first place the current character could be, and the previous one; its row starts there. */
	let from = 0
	let before = 0
	for (let i = 0; i < count; i++) {
		const wanted = needle[i]
		while (codes[from] !== wanted) from++
		const to = last[i] ?? 0
		/** Where the previous character's row of scores ends. */
		const end = i === 0 ? -1 : (last[i - 1] ?? 0)
		/** The best score of the previous character at any place that leaves a gap before `j`. */
		let apart = NO_MATCH
		let gap = before
		for (let j = from; j <= to; j++) {
			if (codes[j] !== wanted) {
				next[j] = NO_MATCH
				continue
			}
			const matched = own[j] ?? MATCHED
			if (i === 0) {
				next[j] = matched
				continue
			}
			for (; gap <= j - 2 && gap <= end; gap++) {
				const score = best[gap] ?? NO_MATCH
				if (score > apart) apart = score
			}
			const beside =
				j - 1 >= before && j - 1 <= end ? (best[j - 1] ?? NO_MATCH) + CONSECUTIVE : NO_MATCH
			next[j] = matched + (beside > apart ? beside : apart)
		}
		const scored = next
		next = best
		best = scored
		before = from++
	}
	let score = NO_MATCH
	for (let j = before; j <= (last[count - 1] ?? 0); j++) {
		const each = best[j] ?? NO_MATCH
		if (each > score) score = each
	}
	if (score < count * MIN_PER_CHARACTER) return NO_MATCH
	const prefix = begins(text, lastQuery) ? PREFIX_BONUS : 0
	// Between equal matches the shorter text is the closer one.
	return score + prefix - length / 1000
}

/** How well `query` matches `text` (`preparedScore`), or `null` when it doesn't. */
export const fuzzyScore = (query: string, text: string): number | null => {
	const score = preparedScore(query, prepareText(text))
	return score === NO_MATCH ? null : score
}
