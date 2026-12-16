/**
 * The search engine's suggestions for what is typed in the palette, as Arc and Chrome show them: up to
 * five searches the engine offers, fetched by the shell from the engine's OpenSearch suggestion address.
 * They send what is typed to the engine as it is typed, so the palette asks first (`Ask`); the answer
 * turns them on or off (Settings ▸ General). Pure, so it is tested without a network.
 */
import { Match, Option, Schema } from "effect"
import { resolveInput, type SearchEngine, searchUrl, wellFormed } from "./address.ts"
import { keywordShortcut, type SiteSearch } from "./site-search.ts"

/** Whether the palette shows the engine's suggestions: not asked yet, on, or off. */
export const SearchSuggestions = Schema.Literals(["Ask", "On", "Off"])
export type SearchSuggestions = typeof SearchSuggestions.Type

/** How many of the engine's suggestions the palette lists. */
export const MAX_SEARCH_SUGGESTIONS = 5

/**
 * The longest text sent for suggestions; past it, an engine has little to add, and a longer text is more
 * likely something pasted than a search being typed.
 */
const MAX_SUGGESTED_TEXT = 100

/** The longest suggestion listed; an engine's longer answer is dropped. */
const MAX_SUGGESTION = 200

/**
 * Where the engine suggests searches for `text`, answering in OpenSearch's form (`[text, [suggestion…]]`),
 * or `null` for an engine with no such address: Kagi's needs its sign-in, Perplexity has none, and the
 * user's own is unknown.
 */
export const suggestionsUrl = (engine: SearchEngine, text: string): string | null => {
	const words = text.trim()
	if (words === "" || words.length > MAX_SUGGESTED_TEXT) return null
	const q = encodeURIComponent(wellFormed(words))
	return Match.value(engine).pipe(
		Match.tagsExhaustive({
			Google: () => `https://suggestqueries.google.com/complete/search?client=firefox&q=${q}`,
			DuckDuckGo: () => `https://duckduckgo.com/ac/?type=list&q=${q}`,
			Bing: () => `https://api.bing.com/osjson.aspx?query=${q}`,
			Brave: () => `https://search.brave.com/api/suggest?q=${q}`,
			Ecosia: () => `https://ac.ecosia.org/autocomplete?type=list&q=${q}`,
			Kagi: () => null,
			Perplexity: () => null,
			Custom: () => null,
		}),
	)
}

/** Whether the engine suggests searches at all. */
export const suggestsSearches = (engine: SearchEngine): boolean => suggestionsUrl(engine, "a") !== null

/** A scheme at the text's start (`javascript:alert`, `data:text`), which a search box would not be sent. */
const SCHEME_FIRST = /^[a-z][a-z0-9+.-]*:\S/i

/** A control character (a tab, a newline): no search typed has one, and it can hide a scheme. */
const CONTROL = /\p{Cc}/u

/** A format character, unseen as it is typed: a zero-width space or join, or a right-to-left override. */
const FORMAT = /\p{Cf}/u

/** A percent escape (`%3A`, `%2F`): typed into a search box, it is an address or a path pasted escaped. */
const ESCAPE = /%[0-9a-f]{2}/i

/**
 * A word that reads as a place rather than words: a path from the root, home or a share (`/etc/passwd`,
 * `~/notes`, `\\server\share`, `//host/x`); a sign-in or an email (`@`); a bracketed host (`[::1]`); a `?`
 * or `#` with more after it (`x.com?token=…`); or a name with a port or a scheme's colon (`intranet:8080`,
 * `https//`). A slash inside a word is a place too, unless both sides are short words (`PATH_WORDS`).
 */
const PLACE = /^[/~\\]|[@[\]\\]|[?#]\S|^[\w.-]*[a-z][\w.-]*:(?:\d|\/)/iu

/** A word that is two short words with a slash between (`24/7`, `a/b`, `tcp/ip`), not a path. */
const PATH_WORDS = /^\w{1,4}\/\w{1,4}$/u

/** An address of IPv6, unbracketed: hex digits with two colons or more (`::1`, `2001:db8::1`). */
const IPV6 = /^[0-9a-f]*:[0-9a-f]*:[0-9a-f:.]*$/i

/** A secret given its name, as an address or a file does (`token=…`, `password=…`). */
const ASSIGNED = /(?:pass(?:word|wd)?|pwd|key|token|secret|auth)=/i

/**
 * A key or token by its maker's prefix: GitHub's, OpenAI's and Anthropic's, Stripe's, Slack's, AWS's,
 * Google's, GitLab's.
 */
const KEY_PREFIX =
	/^(?:gh[opsur]_|github_pat_|sk-|[spr]k_(?:live|test)_|rk_|xox[abeprs]-|AKIA|ASIA|AIza|glpat-)/i

/**
 * A word that reads as a secret: a known key's prefix, or 20 or more characters of letters, digits and
 * `+/=_-` that mix in digits or capitals after the first, as a token, a hash or base64 does
 * (`internationalization` is a word; `a1b2…` and `Zm9vYmFy…` are not).
 */
const isSecretLike = (word: string) =>
	KEY_PREFIX.test(word) ||
	(/^[\w+/=-]{20,}$/.test(word) && (/\d/.test(word) || /[A-Z]/.test(word.slice(1))))

/** A word that reads as a place: `PLACE`, a slash between more than short words, or an IPv6 address. */
const isPlaceLike = (word: string) =>
	PLACE.test(word) || (word.includes("/") && !PATH_WORDS.test(word)) || IPV6.test(word)

/** Twelve digits or more in a run, spaces of any kind or dashes between: a card's or an account's number. */
const CARD_LIKE = /(?:\d[\s-]?){12,}/u

/**
 * Whether `text`, already normalized (NFKC), reads as private rather than a search: an address or a path
 * in any form, escaped or not, a key or a token, a secret given by name, a card's number, or an email; or
 * it hides characters that aren't seen. Better a search goes without suggestions than such a text leaves.
 */
const readsAsPrivate = (text: string) =>
	CONTROL.test(text) ||
	FORMAT.test(text) ||
	ESCAPE.test(text) ||
	CARD_LIKE.test(text) ||
	text.split(/\s+/).some((word) => isPlaceLike(word) || isSecretLike(word) || ASSIGNED.test(word))

/**
 * Whether `text` may be sent to the engine for suggestions: the engine has them (`suggestionsUrl`), the
 * text, neither empty nor longer than `MAX_SUGGESTED_TEXT`, is searched for, as Return would, and reads as
 * no secret (`readsAsPrivate`). An address (`localhost:3000`, `https://intranet.example/doc?token=…`), what
 * passes for one, the name of a shortcut, a scheme searched only because it cannot be opened, a path, a
 * key, a card's number or an email is never sent. It is judged as NFKC makes it, so fullwidth letters
 * (`ｌｏｃａｌｈｏｓｔ`) and signs (`＠`) count as the ones they stand for. A single word ("intranet") can't be
 * told from a search, and goes.
 */
export const asksSuggestionsFor = (
	text: string,
	engine: SearchEngine,
	keywords: ReadonlyArray<SiteSearch>,
): boolean => {
	const words = text.normalize("NFKC").trim()
	return (
		suggestionsUrl(engine, words) !== null &&
		!SCHEME_FIRST.test(words) &&
		!readsAsPrivate(words) &&
		keywordShortcut(words, keywords) === null &&
		resolveInput(words, engine) === searchUrl(engine, words)
	)
}

const OpenSearchAnswer = Schema.Tuple([Schema.String, Schema.Array(Schema.Unknown)])
const decodeAnswer = Schema.decodeUnknownOption(OpenSearchAnswer)

/**
 * BOUNDARY: an engine's OpenSearch answer, as JSON gives it, as the searches it suggests for `typed`: the
 * first `MAX_SEARCH_SUGGESTIONS` that are text of at most `MAX_SUGGESTION` characters, once each, without
 * the typed text itself. Anything else is none.
 */
export const suggestionsFrom = (answer: unknown, typed: string): Array<string> => {
	const text = typed.trim().toLowerCase()
	const seen = new Set([text])
	return Option.match(decodeAnswer(answer), {
		onNone: () => [],
		onSome: ([, suggested]) =>
			suggested.flatMap((each) => {
				if (typeof each !== "string") return []
				const suggestion = each.trim()
				const key = suggestion.toLowerCase()
				if (suggestion === "" || suggestion.length > MAX_SUGGESTION || seen.has(key)) return []
				seen.add(key)
				return [suggestion]
			}),
	}).slice(0, MAX_SEARCH_SUGGESTIONS)
}

/** The suggestions the shell found for a text, which the palette shows while that text is typed. */
export const SuggestedSearches = Schema.Struct({
	text: Schema.String,
	suggestions: Schema.Array(Schema.String),
})
export type SuggestedSearches = typeof SuggestedSearches.Type
