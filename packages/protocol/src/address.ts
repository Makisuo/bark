/**
 * What the address field makes of what is typed or pasted in it: an address to open, or a search with the
 * search engine chosen in Settings ▸ General. The palette, the shell and agents' `open` all go through
 * `resolveInput`, so what a person types can never run script or draw a page out of the address itself.
 */
import { Schema } from "effect"

/**
 * Where a search goes. Each preset is a template with `%s` where the query goes, as a `Custom` engine's
 * is: Kagi needs its account signed in, the rest work without one.
 */
export const SearchEngine = Schema.TaggedUnion({
	Google: {},
	DuckDuckGo: {},
	Bing: {},
	Brave: {},
	Kagi: {},
	Ecosia: {},
	Perplexity: {},
	/** A search of the user's own: an http or https URL with `%s` where the query goes. */
	Custom: { template: Schema.String },
})
export type SearchEngine = typeof SearchEngine.Type
export type SearchEngineName = SearchEngine["_tag"]

/** Until another is chosen, as in Chrome and Arc. */
export const DEFAULT_SEARCH_ENGINE: SearchEngine = SearchEngine.cases.Google.make({})

/** The presets, in the order Settings lists them, each with its name as people know it. */
export const SEARCH_ENGINES: ReadonlyArray<{
	readonly name: Exclude<SearchEngineName, "Custom">
	readonly label: string
	readonly template: string
}> = [
	{ name: "Google", label: "Google", template: "https://www.google.com/search?q=%s" },
	{ name: "DuckDuckGo", label: "DuckDuckGo", template: "https://duckduckgo.com/?q=%s" },
	{ name: "Bing", label: "Bing", template: "https://www.bing.com/search?q=%s" },
	{ name: "Brave", label: "Brave Search", template: "https://search.brave.com/search?q=%s" },
	{ name: "Kagi", label: "Kagi", template: "https://kagi.com/search?q=%s" },
	{ name: "Ecosia", label: "Ecosia", template: "https://www.ecosia.org/search?q=%s" },
	{ name: "Perplexity", label: "Perplexity", template: "https://www.perplexity.ai/search?q=%s" },
]

/** An http or https URL's host, with no sign-in part (`user@`) that could make it read as another site's. */
const TEMPLATE = /^https?:\/\/([^\s/?#@]+)(?:[/?#]\S*)?$/i

/**
 * Whether `template` can be a custom search: an http or https URL, with `%s` where the query goes, after
 * its host. A template of another scheme (`javascript:`, `data:`, `file:`) would run or open what the
 * person searched for.
 */
export const isSearchTemplate = (template: string): boolean => {
	const host = TEMPLATE.exec(template.trim())?.[1]
	return host !== undefined && !host.includes("%s") && template.includes("%s")
}

const presetTemplate = (name: Exclude<SearchEngineName, "Custom">) =>
	SEARCH_ENGINES.find((each) => each.name === name)?.template ?? "https://www.google.com/search?q=%s"

/** The engine's template; a custom one that is not a search template searches Google instead. */
const templateOf = (engine: SearchEngine): string =>
	engine._tag === "Custom"
		? isSearchTemplate(engine.template)
			? engine.template.trim()
			: presetTemplate("Google")
		: presetTemplate(engine._tag)

/** The engine's name, as the palette says where it searches: a custom one by its host. */
export const searchEngineLabel = (engine: SearchEngine): string =>
	engine._tag === "Custom"
		? isSearchTemplate(engine.template)
			? (TEMPLATE.exec(engine.template.trim())?.[1]?.toLowerCase() ?? "Google")
			: "Google"
		: (SEARCH_ENGINES.find((each) => each.name === engine._tag)?.label ?? "Google")

/** Where a search for `text` goes with `engine`. */
export const searchUrl = (engine: SearchEngine, text: string): string =>
	templateOf(engine).replaceAll("%s", () => encodeURIComponent(wellFormed(text.trim())))

/** `text` with each lone surrogate, which `encodeURIComponent` throws on, as U+FFFD. */
export const wellFormed = (text: string): string =>
	text.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "\uFFFD")

/**
 * Script in an address, which a typed or pasted one must never run: `javascript://x%0Aalert(1)` reads as
 * a URL with an authority, so it is looked for before anything else.
 */
const SCRIPT = /^(javascript|vbscript):/i

/** `https://…`, `chrome-extension://…`, or a scheme with no authority (`about:`, `data:`, `mailto:`). */
const SCHEME = /^([a-z][a-z0-9+.-]*:\/\/|(about|data|mailto|blob|view-source):)/i
const HOST_LIKE = /^(localhost|[\w-]+(\.[\w-]+)+|\d{1,3}(\.\d{1,3}){3})(:\d+)?(\/.*)?$/i

/**
 * The types a typed or pasted `data:` URL may open as: pictures, sound, video, plain text and PDFs. A
 * page (`text/html`, XHTML, SVG, XML) is never drawn from the address itself, since a link to one pasted
 * from a message would show any page, a bank's sign-in say, with an address that says nothing of where it
 * came from. Chromium already refuses pages that open them.
 */
const SAFE_DATA =
	/^(image\/(?!svg)[\w.+-]+|audio\/[\w.+-]+|video\/[\w.+-]+|text\/plain|application\/pdf|application\/json)$/

/** A `data:` URL's media type, lowercased: `text/plain` when it names none, as the URL standard reads it. */
const dataTypeOf = (url: string) => {
	const header = url.slice("data:".length).split(",", 1)[0] ?? ""
	const type = (header.split(";", 1)[0] ?? "").trim().toLowerCase()
	return type === "" ? "text/plain" : type
}

/**
 * The text as the URL parser reads it: without the spaces and control characters at either end, and
 * without the tabs and line breaks it drops anywhere, so `java\nscript:` is caught as `javascript:` is.
 */
// oxlint-disable-next-line eslint/no-control-regex -- WHATWG URL trimming strips C0 controls (U+0000..U+0020).
const parsedText = (text: string) => text.replace(/^[\u0000- ]+|[\u0000- ]+$/g, "").replace(/[\t\n\r]/g, "")

/**
 * Turns what the user typed in the address field into a URL: a URL as is, a bare host gets `https://`
 * (`http://` for localhost and IP addresses), and anything else is a search with `engine`. Typed or
 * pasted script (`javascript:`) and pages written into a `data:` URL are searched for instead, as text.
 */
export const resolveInput = (input: string, engine: SearchEngine): string => {
	const text = input.trim()
	if (text === "") return "about:blank"
	const url = parsedText(text)
	if (SCRIPT.test(url)) return searchUrl(engine, text)
	if (SCHEME.test(url) && !url.includes(" ")) {
		const data = url.slice(0, "data:".length).toLowerCase() === "data:"
		if (!data || SAFE_DATA.test(dataTypeOf(url))) return url
		return searchUrl(engine, text)
	}
	if (!text.includes(" ") && HOST_LIKE.test(text)) {
		const local = /^(localhost|\d{1,3}(\.\d{1,3}){3})/i.test(text)
		return `${local ? "http" : "https"}://${text}`
	}
	return searchUrl(engine, text)
}

/**
 * Whether what was typed opened as an address rather than a search: `linear.app pricing` is a search, even
 * though the search's own address has `linear.app` in it.
 */
export const resolvesToAddress = (input: string, engine: SearchEngine) =>
	resolveInput(input, engine) !== searchUrl(engine, input.trim())
