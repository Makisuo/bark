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

/** The longest text sent for suggestions; past it, an engine has little to add. */
const MAX_SUGGESTED_TEXT = 200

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

/**
 * Whether `text` may be sent to the engine for suggestions: the engine has them (`suggestionsUrl`), and
 * the text, neither empty nor too long, is searched for, as Return would. An
 * address (`localhost:3000`, `https://intranet.example/doc?token=…`), what passes for one, the name of a
 * shortcut, or a scheme searched only because it cannot be opened, is never sent.
 */
export const asksSuggestionsFor = (
	text: string,
	engine: SearchEngine,
	keywords: ReadonlyArray<SiteSearch>,
): boolean => {
	const words = text.trim()
	return (
		suggestionsUrl(engine, words) !== null &&
		!SCHEME_FIRST.test(words) &&
		keywordShortcut(words, keywords) === null &&
		resolveInput(words, engine) === searchUrl(engine, words)
	)
}

const OpenSearchAnswer = Schema.Tuple([Schema.String, Schema.Array(Schema.Unknown)])
const decodeAnswer = Schema.decodeUnknownOption(OpenSearchAnswer)

/**
 * BOUNDARY: an engine's OpenSearch answer, as JSON gives it, as the searches it suggests for `typed`: the
 * first `MAX_SEARCH_SUGGESTIONS` that are text, once each, without the typed text itself. Anything else is
 * none.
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
				if (suggestion === "" || seen.has(key)) return []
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
