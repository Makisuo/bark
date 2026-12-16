/**
 * Filter lists as Bark reads them (`docs/content-blocking.md`): hosts files and plain domain lists, and the
 * parts of Adblock Plus and uBlock Origin syntax Bark applies. Pure, so the matcher is tested without an
 * engine. A listed domain blocks its subdomains too.
 *
 * - `||ads.example^` (with no other path or options than `$third-party`) blocks a domain, and
 *   `@@||ads.example^` lets it through whatever list blocks it. An exception with a path or on some sites
 *   (`@@||ads.example/player.js$domain=news.example`) lets through the addresses it names, on those sites'
 *   pages, and `$document`, `$elemhide` and `$generichide` exempt a site's pages.
 * - `example.org##.ad` hides what the selector picks on the site and its subdomains, `##.ad` everywhere, and
 *   `example.org#@#.ad` stops a hiding rule on the site.
 * - `example.org##+js(name, args…)` runs one of Bark's scriptlets on the site (`page-script.ts`), and
 *   `example.org#?#selector:has-text(Ad)` hides by Bark's procedural operators (also `page-script.ts`). Neither runs
 *   for every site.
 *
 * Anything else (block rules with paths, regular expressions, redirects, options Bark does not know) is
 * counted as skipped. Rules in an `!#if` block for one engine (`env_chromium`, `env_safari`) hide and run
 * scriptlets on that engine alone; a network rule is read as Chromium reads it, on both.
 */

/** A scriptlet a list calls: its name without `.js`, and its arguments. */
export type ScriptletCall = readonly [name: string, ...args: ReadonlyArray<string>]

/**
 * An exception that lets a request through by its address, on the pages of the sites it names
 * (`@@||cdn.example/player.js$domain=news.example|~sport.news.example`).
 */
interface NetworkException {
	/** The address, as lists write it: `||` before a host and its subdomains, `|` at an end, `*` and `^`. */
	readonly pattern: string
	/** The sites, with their subdomains, whose pages it holds on; none for every site. */
	readonly domains: ReadonlyArray<string>
	/** The sites whose pages it does not hold on. */
	readonly notDomains: ReadonlyArray<string>
}

/** What a site's pages are exempt from: everything (`$document`), hiding, or only hiding for every site. */
export type PageException = "Document" | "Hiding" | "GenericHiding"

/** The engines a hiding or scriptlet rule in an `!#if` block for one engine keeps to, as a key's prefix. */
type BlockingEngine = "chromium" | "webkit"

export interface FilterList {
	/** Domains whose requests are blocked. */
	readonly blocked: ReadonlySet<string>
	/** Domains whose requests are let through, whatever list blocks them. */
	readonly allowed: ReadonlySet<string>
	/** Addresses let through on some sites' pages, or by their path. */
	readonly exceptions: ReadonlyArray<NetworkException>
	/** What each site's pages, with its subdomains', are exempt from. */
	readonly pageExceptions: ReadonlyMap<string, ReadonlySet<PageException>>
	/** Selectors hidden on every site. */
	readonly hidden: ReadonlyArray<string>
	/**
	 * Selectors hidden on a site and its subdomains, by site. Here and in the other maps by site, a rule for
	 * one engine alone has its key after the engine's name (`webkit:news.example`), and `*` is every site.
	 */
	readonly hiddenOn: ReadonlyMap<string, ReadonlyArray<string>>
	/** Selectors a site keeps showing, by site; `*` for those every site keeps. */
	readonly shownOn: ReadonlyMap<string, ReadonlyArray<string>>
	/** The scriptlets each site runs. */
	readonly scriptlets: ReadonlyMap<string, ReadonlyArray<ScriptletCall>>
	/** The procedural selectors each site runs. */
	readonly procedural: ReadonlyMap<string, ReadonlyArray<string>>
	/** Lines that are rules Bark does not apply. */
	readonly skipped: number
}

export const EMPTY_LIST: FilterList = {
	blocked: new Set(),
	allowed: new Set(),
	exceptions: [],
	pageExceptions: new Map(),
	hidden: [],
	hiddenOn: new Map(),
	shownOn: new Map(),
	scriptlets: new Map(),
	procedural: new Map(),
	skipped: 0,
}

const DOMAIN = /^(?=.{1,253}$)(?:[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9])?\.)+[a-z0-9-]{2,63}$/

/** File names some hosts files list by mistake (`_chartbeat.js`): their last part is no top-level domain. */
const FILE_ENDINGS = new Set([
	"js",
	"css",
	"php",
	"html",
	"htm",
	"gif",
	"png",
	"jpg",
	"jpeg",
	"webp",
	"svg",
	"ico",
	"swf",
	"json",
	"xml",
	"txt",
	"aspx",
	"asp",
	"cgi",
	"woff",
	"woff2",
])

/** A domain as lists name it, lower case and without a trailing dot, or `null` for what is no domain. */
const domainOf = (text: string): string | null => {
	const name = text.trim().toLowerCase().replace(/\.$/, "")
	return DOMAIN.test(name) &&
		!/^\d+(\.\d+){3}$/.test(name) &&
		!FILE_ENDINGS.has(name.split(".").at(-1) ?? "")
		? name
		: null
}

/** What a hosts file points its names at: none of them are blocked hosts. */
const HOSTS_ADDRESSES = new Set(["0.0.0.0", "127.0.0.1", "::", "::1", "::0"])
/** Names a hosts file keeps for the machine itself. */
const LOCAL_NAMES = new Set(["localhost", "localhost.localdomain", "local", "broadcasthost", "ip6-localhost"])

/** `||host^` or `||host^$third-party`: a network rule that names only a domain. */
const DOMAIN_RULE = /^\|\|([a-z0-9._-]+)\^(?:\$(third-party|3p))?$/i
/** `sites##selector`, `sites#@#selector`, `sites#?#selector`, `sites##+js(…)`. */
const COSMETIC = /^([^#]*)#(@?)(#|\?#|\$#|%#)(.+)$/

/** Splits a scriptlet's arguments at commas that are not escaped, as uBlock Origin does. */
const scriptletArgs = (text: string): ReadonlyArray<string> => {
	const args: string[] = []
	let current = ""
	let quote: string | null = null
	for (let i = 0; i < text.length; i++) {
		const char = text[i] ?? ""
		if (char === "\\" && text[i + 1] === ",") {
			current += ","
			i++
		} else if (quote === null && (char === "'" || char === '"') && current.trim() === "") {
			quote = char
			current = ""
		} else if (quote !== null && char === quote) quote = null
		else if (quote === null && char === ",") {
			args.push(current.trim())
			current = ""
		} else current += char
	}
	args.push(current.trim())
	return args
}

/** `##+js(set-constant, a, 1)` → `["set-constant", "a", "1"]`, or `null` for another kind of rule. */
const scriptletOf = (body: string): ScriptletCall | null => {
	const match = /^\+js\((.*)\)$/.exec(body)
	if (match === null) return null
	const [name, ...args] = scriptletArgs(match[1] ?? "")
	if (name === undefined || name === "") return null
	return [name.replace(/\.js$/, ""), ...args]
}

/** Procedural operators, which a plain stylesheet cannot apply. */
const PROCEDURAL =
	/:(?:has-text|contains|-abp-contains|-abp-has|upward|nth-ancestor|min-text-length|matches-css|xpath|remove)\(/

/** What `!#if` conditions are true for each of Bark's engines: uBlock Origin's list syntax, on a desktop. */
const TRUE_TOKENS = {
	chromium: new Set(["env_chromium", "ext_ublock", "cap_user_stylesheet"]),
	webkit: new Set(["env_safari", "ext_ublock", "cap_user_stylesheet"]),
} satisfies Record<BlockingEngine, ReadonlySet<string>>

/** An `!#if` condition (`env_chromium && !env_mobile`, with `||` and brackets), as uBlock Origin reads it. */
const conditionHolds = (condition: string, engine: BlockingEngine): boolean => {
	const tokens = condition.match(/!|&&|\|\||\(|\)|[A-Za-z0-9_]+/g) ?? []
	let at = 0
	const any = (): boolean => {
		let value = all()
		while (tokens[at] === "||") {
			at++
			value = all() || value
		}
		return value
	}
	const all = (): boolean => {
		let value = one()
		while (tokens[at] === "&&") {
			at++
			value = one() && value
		}
		return value
	}
	const one = (): boolean => {
		const token = tokens[at++]
		if (token === "!") return !one()
		if (token === "(") {
			const value = any()
			if (tokens[at] === ")") at++
			return value
		}
		return token !== undefined && TRUE_TOKENS[engine].has(token)
	}
	return tokens.length > 0 && any()
}

const push = <K, V>(map: Map<K, V[]>, key: K, value: V) => {
	const list = map.get(key)
	if (list === undefined) map.set(key, [value])
	else list.push(value)
}

/**
 * Options an exception may carry that do not narrow what it lets through, as Bark blocks: Bark blocks only
 * what a page loads from another site, so `$third-party` holds for nearly every request it would block. (Bark
 * counts a request as its page's own by the listed domain, not the registrable one, so this is close, not
 * exact.)
 */
const LOOSE_OPTIONS = new Set(["third-party", "3p", "important"])

/**
 * Options that narrow an exception to a kind of request or a party Bark does not tell apart. Bark lets the
 * exception through for every kind when an address or the sites it names keep it narrow, and skips it when
 * dropping the option would let a whole host through everywhere (`@@||ads.example^$popup`).
 */
const NARROWING_OPTIONS = new Set([
	"~third-party",
	"~3p",
	"first-party",
	"1p",
	"strict3p",
	"strict1p",
	"script",
	"image",
	"stylesheet",
	"css",
	"object",
	"xmlhttprequest",
	"xhr",
	"subdocument",
	"frame",
	"ping",
	"beacon",
	"websocket",
	"webrtc",
	"media",
	"font",
	"other",
	"popup",
	"match-case",
])

/** What `$document`, `$elemhide` and `$generichide` (and their short names) exempt a site's pages from. */
const PAGE_OPTIONS = new Map<string, PageException>([
	["document", "Document"],
	["doc", "Document"],
	["elemhide", "Hiding"],
	["ehide", "Hiding"],
	["generichide", "GenericHiding"],
	["ghide", "GenericHiding"],
])

type ExceptionRule =
	| { readonly _tag: "Domain"; readonly domain: string }
	| { readonly _tag: "Address"; readonly exception: NetworkException }
	| { readonly _tag: "Page"; readonly site: string; readonly exempt: ReadonlySet<PageException> }

/**
 * The path an address pattern names after its host (`||ads.example/player/` → `player`), or `null` when it
 * names no host (`*`, `|http`, `^`) or nothing past one (`||ads.example^*`, `||ads.example/`).
 */
const pathOf = (pattern: string): string | null => {
	const host = /^(?:\|\||\|?[a-z][a-z0-9+.-]*:\/\/)[a-z0-9._-]+/.exec(pattern)
	if (host === null) return null
	const path = pattern.slice(host[0].length).replace(/^[\^/*|]+|[\^/*|]+$/g, "")
	return path === "" ? null : path
}

/**
 * An exception's rule (after `@@`), or `null` for one Bark does not apply: a regular expression, an option
 * that changes something other than whether a request loads (`$csp`, `$removeparam`), or sites it cannot read.
 */
const exceptionOf = (rule: string): ExceptionRule | null => {
	const dollar = rule.lastIndexOf("$")
	const pattern = (dollar < 0 ? rule : rule.slice(0, dollar)).toLowerCase()
	const options = dollar < 0 ? [] : rule.slice(dollar + 1).split(",")
	if (pattern.startsWith("/") && pattern.endsWith("/") && pattern.length > 1) return null
	const domains: string[] = []
	const notDomains: string[] = []
	const exempt = new Set<PageException>()
	let narrowed = false
	for (const option of options) {
		const name = option.trim().toLowerCase()
		const sites = /^(?:domain|from)=(.*)$/.exec(name)
		if (sites !== null) {
			for (const site of (sites[1] ?? "").split("|")) {
				const not = site.startsWith("~")
				const domain = domainOf(not ? site.slice(1) : site)
				// A site Bark cannot read (`example.*`) would widen the exception to every site.
				if (domain === null) return null
				;(not ? notDomains : domains).push(domain)
			}
			continue
		}
		const page = PAGE_OPTIONS.get(name)
		if (page !== undefined) exempt.add(page)
		else if (NARROWING_OPTIONS.has(name) || NARROWING_OPTIONS.has(name.replace(/^~/, ""))) narrowed = true
		else if (!LOOSE_OPTIONS.has(name)) return null
	}
	const host = /^\|\|([a-z0-9._-]+)\^?$/.exec(pattern)
	const domain = host === null ? null : domainOf(host[1] ?? "")
	if (exempt.size > 0)
		return domain === null || domains.length + notDomains.length > 0
			? null
			: { _tag: "Page", site: domain, exempt }
	// A whole host for one kind of request would be the whole host for every kind, everywhere; and one for
	// every address, more still. Without sites to keep it narrow, it must name a host and a path on it.
	if (narrowed && domains.length === 0 && pathOf(pattern) === null) return null
	if (domain !== null && domains.length + notDomains.length === 0) return { _tag: "Domain", domain }
	return pattern === "" ? null : { _tag: "Address", exception: { pattern, domains, notDomains } }
}

/**
 * Reads a list's text: a hosts file, a plain list of domains, or a filter list. `!#if` blocks for other
 * browsers than Chromium and WebKit's kind are left out.
 */
export const parseFilterList = (text: string): FilterList => {
	const blocked = new Set<string>()
	const allowed = new Set<string>()
	const exceptions: NetworkException[] = []
	const pageExceptions = new Map<string, Set<PageException>>()
	const hidden: string[] = []
	const hiddenOn = new Map<string, string[]>()
	const shownOn = new Map<string, string[]>()
	const scriptlets = new Map<string, ScriptletCall[]>()
	const procedural = new Map<string, string[]>()
	let skipped = 0
	/** The `!#if` blocks the reader is in, for each engine: whether each holds, and the one around it is read. */
	const blocks: Array<Record<BlockingEngine, { readonly outer: boolean; holds: boolean }>> = []
	const reading = (engine: BlockingEngine) =>
		blocks.every((block) => block[engine].outer && block[engine].holds)
	for (const raw of text.split(/\r?\n/)) {
		const line = raw.trim()
		if (line.startsWith("!#if")) {
			const condition = line.slice(4)
			blocks.push({
				chromium: { outer: reading("chromium"), holds: conditionHolds(condition, "chromium") },
				webkit: { outer: reading("webkit"), holds: conditionHolds(condition, "webkit") },
			})
			continue
		}
		if (line.startsWith("!#else")) {
			const block = blocks.at(-1)
			if (block !== undefined) {
				block.chromium.holds = !block.chromium.holds
				block.webkit.holds = !block.webkit.holds
			}
			continue
		}
		if (line.startsWith("!#endif")) {
			blocks.pop()
			continue
		}
		const onChromium = reading("chromium")
		const onWebKit = reading("webkit")
		if (
			(!onChromium && !onWebKit) ||
			line === "" ||
			line.startsWith("!") ||
			(line.startsWith("#") && !COSMETIC.test(line)) ||
			line.startsWith("[")
		)
			continue
		const cosmetic = COSMETIC.exec(line)
		if (cosmetic !== null) {
			const [, sitesText = "", exception, kind, body = ""] = cosmetic
			// A hosts file's `## Section` or `#### ####` is a comment, not a selector; `###id` is one.
			if (sitesText === "" && exception === "" && kind === "#" && /^(\s|#+(\s|$))/.test(body)) continue
			const sites = sitesText
				.split(",")
				.map((site) => site.trim().toLowerCase())
				.filter((site) => site !== "")
			// A rule for every site but some (`~site##`) is not one Bark applies.
			if (sites.some((site) => site.startsWith("~"))) {
				skipped++
				continue
			}
			// A rule for one engine alone is kept under that engine's name.
			const only = onChromium && onWebKit ? "" : onChromium ? "chromium:" : "webkit:"
			const keys = (sites.length === 0 ? ["*"] : sites).map((site) => only + site)
			if (kind === "#") {
				const call = scriptletOf(body)
				if (call !== null) {
					if (sites.length === 0 || exception === "@") skipped++
					else for (const key of keys) push(scriptlets, key, call)
					continue
				}
				if (PROCEDURAL.test(body) || body.includes(":style(")) {
					if (sites.length === 0 || exception === "@") skipped++
					else for (const key of keys) push(procedural, key, body)
					continue
				}
				// A generic exception (`#@#.ad`) is kept under `*`, for every site.
				if (exception === "@") for (const key of keys) push(shownOn, key, body)
				else if (sites.length === 0 && only === "") hidden.push(body)
				else for (const key of keys) push(hiddenOn, key, body)
				continue
			}
			if (kind === "?#" && exception === "" && sites.length > 0) {
				for (const key of keys) push(procedural, key, body)
				continue
			}
			skipped++
			continue
		}
		// A network rule is read as Chromium reads it, for both engines.
		if (!onChromium) continue
		if (line.startsWith("@@")) {
			const rule = exceptionOf(line.slice(2))
			if (rule === null) skipped++
			else if (rule._tag === "Domain") allowed.add(rule.domain)
			else if (rule._tag === "Address") exceptions.push(rule.exception)
			else {
				const exempt = pageExceptions.get(rule.site) ?? new Set<PageException>()
				for (const each of rule.exempt) exempt.add(each)
				pageExceptions.set(rule.site, exempt)
				// A page exempt from everything loads everything, as on a paused site.
				if (rule.exempt.has("Document"))
					exceptions.push({ pattern: "", domains: [rule.site], notDomains: [] })
			}
			continue
		}
		const rule = DOMAIN_RULE.exec(line)
		if (rule !== null) {
			const domain = domainOf(rule[1] ?? "")
			if (domain === null) skipped++
			else blocked.add(domain)
			continue
		}
		// A hosts file's line (`0.0.0.0 ads.example`) or a bare domain.
		const words = line.replace(/#.*$/, "").trim().split(/\s+/)
		const [first, ...rest] = words
		const names =
			first !== undefined && HOSTS_ADDRESSES.has(first) ? rest : words.length === 1 ? words : []
		const domains = names.filter((name) => !LOCAL_NAMES.has(name.toLowerCase())).map(domainOf)
		if (domains.length === 0 || domains.some((domain) => domain === null)) {
			if (names.length === 0 || !names.every((name) => LOCAL_NAMES.has(name.toLowerCase()))) skipped++
			continue
		}
		for (const domain of domains) if (domain !== null) blocked.add(domain)
	}
	return {
		blocked,
		allowed,
		exceptions,
		pageExceptions,
		hidden,
		hiddenOn,
		shownOn,
		scriptlets,
		procedural,
		skipped,
	}
}

/** Every list's rules as one. */
export const mergeLists = (lists: ReadonlyArray<FilterList>): FilterList => {
	if (lists.length === 1 && lists[0] !== undefined) return lists[0]
	const blocked = new Set<string>()
	const allowed = new Set<string>()
	const exceptions: NetworkException[] = []
	const pageExceptions = new Map<string, Set<PageException>>()
	const hidden = new Set<string>()
	const hiddenOn = new Map<string, string[]>()
	const shownOn = new Map<string, string[]>()
	const scriptlets = new Map<string, ScriptletCall[]>()
	const procedural = new Map<string, string[]>()
	let skipped = 0
	for (const list of lists) {
		for (const domain of list.blocked) blocked.add(domain)
		for (const domain of list.allowed) allowed.add(domain)
		exceptions.push(...list.exceptions)
		for (const [site, each] of list.pageExceptions) {
			const exempt = pageExceptions.get(site) ?? new Set<PageException>()
			for (const one of each) exempt.add(one)
			pageExceptions.set(site, exempt)
		}
		for (const selector of list.hidden) hidden.add(selector)
		for (const [site, each] of list.hiddenOn) for (const one of each) push(hiddenOn, site, one)
		for (const [site, each] of list.shownOn) for (const one of each) push(shownOn, site, one)
		for (const [site, each] of list.scriptlets) for (const one of each) push(scriptlets, site, one)
		for (const [site, each] of list.procedural) for (const one of each) push(procedural, site, one)
		skipped += list.skipped
	}
	return {
		blocked,
		allowed,
		exceptions,
		pageExceptions,
		hidden: [...hidden],
		hiddenOn,
		shownOn,
		scriptlets,
		procedural,
		skipped,
	}
}

/** How many rules the list applies, each counted once. */
export const ruleCount = (list: FilterList): number => {
	let count = list.blocked.size + list.allowed.size + list.exceptions.length + list.hidden.length
	for (const each of list.pageExceptions.values()) count += each.size
	for (const map of [list.hiddenOn, list.shownOn, list.scriptlets, list.procedural])
		for (const each of map.values()) count += each.length
	return count
}

/** The domain, and each of its parents, the host is under: `a.b.example` → `a.b.example`, `b.example`, `example`. */
const parentsOf = (host: string): ReadonlyArray<string> => {
	const labels = host.toLowerCase().replace(/\.$/, "").split(".")
	return labels.map((_, index) => labels.slice(index).join("."))
}

/** The listed domain the host is under, if any. */
export const listedIn = (domains: ReadonlySet<string>, host: string): string | undefined =>
	parentsOf(host).find((each) => domains.has(each))

const hostOf = (url: string): string | null => {
	const parsed = URL.parse(url)
	return parsed === null || !/^https?:$/.test(parsed.protocol) ? null : parsed.hostname.toLowerCase()
}

/** An address pattern as a regular expression: `||` a host or its subdomains, `|` an end, `*` and `^`. */
const patterns = new Map<string, RegExp>()
const patternOf = (pattern: string): RegExp => {
	const known = patterns.get(pattern)
	if (known !== undefined) return known
	let body = pattern
	let source = ""
	if (body.startsWith("||")) {
		source = "^[a-z][a-z0-9+.-]*://(?:[^/?#]*\\.)?"
		body = body.slice(2)
	} else if (body.startsWith("|")) {
		source = "^"
		body = body.slice(1)
	}
	const end = body.endsWith("|")
	if (end) body = body.slice(0, -1)
	for (const char of body)
		source +=
			char === "*" ? ".*" : char === "^" ? "(?:[^\\w.%-]|$)" : char.replace(/[.+?${}()|[\]\\/]/, "\\$&")
	const regex = new RegExp(source + (end ? "$" : ""), "i")
	patterns.set(pattern, regex)
	return regex
}

/** Whether an exception lets `requestUrl` through on a page of `page`'s host. */
const exceptionHolds = (exception: NetworkException, requestUrl: string, page: string | null) => {
	const on = (sites: ReadonlyArray<string>) => page !== null && listedIn(new Set(sites), page) !== undefined
	if (exception.domains.length > 0 && !on(exception.domains)) return false
	if (on(exception.notDomains)) return false
	return exception.pattern === "" || patternOf(exception.pattern).test(requestUrl)
}

/** Why a request went through, or that it was blocked. */
export type Verdict = "Blocked" | "Allowed" | "Excepted" | "Paused" | "FirstParty" | "Unlisted"

/**
 * Whether a page at `pageUrl` loads `requestUrl`, by the lists' domains: as the Chromium host decides it
 * (`bark-chromium`'s `blocking.rs`) and WebKit's compiled rules do (`engine/webkit/content-rules.ts`).
 *
 * - A request to a domain the lists let through, or that an exception names on the page's site, loads.
 * - A request from a page on a site the person paused, or under it, loads.
 * - A request to a listed domain that the page is under too is the site's own, and loads: visiting an ad
 *   network's own site works.
 */
export const verdictOf = (
	list: Pick<FilterList, "blocked" | "allowed" | "exceptions">,
	paused: ReadonlySet<string>,
	requestUrl: string,
	pageUrl: string,
): Verdict => {
	const host = hostOf(requestUrl)
	if (host === null) return "Unlisted"
	const listed = listedIn(list.blocked, host)
	if (listed === undefined) return "Unlisted"
	if (listedIn(list.allowed, host) !== undefined) return "Allowed"
	const page = hostOf(pageUrl)
	if (list.exceptions.some((exception) => exceptionHolds(exception, requestUrl, page))) return "Excepted"
	if (page !== null && listedIn(paused, page) !== undefined) return "Paused"
	if (page !== null && listedIn(new Set([listed]), page) !== undefined) return "FirstParty"
	return "Blocked"
}
