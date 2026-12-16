/**
 * Filter lists as Bark reads them (`docs/content-blocking.md`): hosts files and plain domain lists, and the
 * parts of Adblock Plus and uBlock Origin syntax Bark applies. Pure, so the matcher is tested without an
 * engine. A listed domain blocks its subdomains too.
 *
 * - `||ads.example^` (with no other path or options than `$third-party`) blocks a domain, and
 *   `@@||ads.example^` lets it through whatever list blocks it.
 * - `example.org##.ad` hides what the selector picks on the site and its subdomains, `##.ad` everywhere, and
 *   `example.org#@#.ad` stops a hiding rule on the site.
 * - `example.org##+js(name, args…)` runs one of Bark's scriptlets on the site (`page-script.ts`), and
 *   `example.org#?#selector:has-text(Ad)` hides by Bark's procedural operators (also `page-script.ts`). Neither runs
 *   for every site.
 *
 * Anything else (paths, regular expressions, redirects, options Bark does not know) is counted as skipped.
 */

/** A scriptlet a list calls: its name without `.js`, and its arguments. */
export type ScriptletCall = readonly [name: string, ...args: ReadonlyArray<string>]

export interface FilterList {
	/** Domains whose requests are blocked. */
	readonly blocked: ReadonlySet<string>
	/** Domains whose requests are let through, whatever list blocks them. */
	readonly allowed: ReadonlySet<string>
	/** Selectors hidden on every site. */
	readonly hidden: ReadonlyArray<string>
	/** Selectors hidden on a site and its subdomains, by site. */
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
	hidden: [],
	hiddenOn: new Map(),
	shownOn: new Map(),
	scriptlets: new Map(),
	procedural: new Map(),
	skipped: 0,
}

const DOMAIN = /^(?=.{1,253}$)(?:[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9])?\.)+[a-z0-9-]{2,63}$/

/** A domain as lists name it, lower case and without a trailing dot, or `null` for what is no domain. */
const domainOf = (text: string): string | null => {
	const name = text.trim().toLowerCase().replace(/\.$/, "")
	return DOMAIN.test(name) && !/^\d+(\.\d+){3}$/.test(name) ? name : null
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

/** What `!#if` conditions are true for Bark: uBlock Origin's list syntax, on a Chromium-like desktop. */
const TRUE_TOKENS = new Set(["env_chromium", "ext_ublock", "cap_user_stylesheet"])

/** An `!#if` condition (`env_chromium && !env_mobile`, with `||` and brackets), as uBlock Origin reads it. */
const conditionHolds = (condition: string): boolean => {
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
		return token !== undefined && TRUE_TOKENS.has(token)
	}
	return tokens.length > 0 && any()
}

const push = <K, V>(map: Map<K, V[]>, key: K, value: V) => {
	const list = map.get(key)
	if (list === undefined) map.set(key, [value])
	else list.push(value)
}

/**
 * Reads a list's text: a hosts file, a plain list of domains, or a filter list. `!#if` blocks for other
 * browsers than Chromium and WebKit's kind are left out.
 */
export const parseFilterList = (text: string): FilterList => {
	const blocked = new Set<string>()
	const allowed = new Set<string>()
	const hidden: string[] = []
	const hiddenOn = new Map<string, string[]>()
	const shownOn = new Map<string, string[]>()
	const scriptlets = new Map<string, ScriptletCall[]>()
	const procedural = new Map<string, string[]>()
	let skipped = 0
	/** The `!#if` blocks the reader is in: whether each holds, and whether the one around it is read. */
	const blocks: Array<{ readonly outer: boolean; holds: boolean }> = []
	const reading = () => blocks.every((block) => block.outer && block.holds)
	for (const raw of text.split(/\r?\n/)) {
		const line = raw.trim()
		if (line.startsWith("!#if")) {
			blocks.push({ outer: reading(), holds: conditionHolds(line.slice(4)) })
			continue
		}
		if (line.startsWith("!#else")) {
			const block = blocks.at(-1)
			if (block !== undefined) block.holds = !block.holds
			continue
		}
		if (line.startsWith("!#endif")) {
			blocks.pop()
			continue
		}
		if (
			!reading() ||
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
			if (kind === "#") {
				const call = scriptletOf(body)
				if (call !== null) {
					if (sites.length === 0 || exception === "@") skipped++
					else for (const site of sites) push(scriptlets, site, call)
					continue
				}
				if (PROCEDURAL.test(body) || body.includes(":style(")) {
					if (sites.length === 0 || exception === "@") skipped++
					else for (const site of sites) push(procedural, site, body)
					continue
				}
				// A generic exception (`#@#.ad`) is kept under `*`, for every site.
				if (exception === "@")
					for (const site of sites.length === 0 ? ["*"] : sites) push(shownOn, site, body)
				else if (sites.length === 0) hidden.push(body)
				else for (const site of sites) push(hiddenOn, site, body)
				continue
			}
			if (kind === "?#" && exception === "" && sites.length > 0) {
				for (const site of sites) push(procedural, site, body)
				continue
			}
			skipped++
			continue
		}
		const exception = line.startsWith("@@")
		const rule = DOMAIN_RULE.exec(exception ? line.slice(2) : line)
		if (rule !== null) {
			const domain = domainOf(rule[1] ?? "")
			if (domain === null) skipped++
			else (exception ? allowed : blocked).add(domain)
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
	return { blocked, allowed, hidden, hiddenOn, shownOn, scriptlets, procedural, skipped }
}

/** Every list's rules as one. */
export const mergeLists = (lists: ReadonlyArray<FilterList>): FilterList => {
	if (lists.length === 1 && lists[0] !== undefined) return lists[0]
	const blocked = new Set<string>()
	const allowed = new Set<string>()
	const hidden = new Set<string>()
	const hiddenOn = new Map<string, string[]>()
	const shownOn = new Map<string, string[]>()
	const scriptlets = new Map<string, ScriptletCall[]>()
	const procedural = new Map<string, string[]>()
	let skipped = 0
	for (const list of lists) {
		for (const domain of list.blocked) blocked.add(domain)
		for (const domain of list.allowed) allowed.add(domain)
		for (const selector of list.hidden) hidden.add(selector)
		for (const [site, each] of list.hiddenOn) for (const one of each) push(hiddenOn, site, one)
		for (const [site, each] of list.shownOn) for (const one of each) push(shownOn, site, one)
		for (const [site, each] of list.scriptlets) for (const one of each) push(scriptlets, site, one)
		for (const [site, each] of list.procedural) for (const one of each) push(procedural, site, one)
		skipped += list.skipped
	}
	return { blocked, allowed, hidden: [...hidden], hiddenOn, shownOn, scriptlets, procedural, skipped }
}

/** How many rules the list applies, each counted once. */
export const ruleCount = (list: FilterList): number => {
	let count = list.blocked.size + list.allowed.size + list.hidden.length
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
	return parsed === null || !/^(https?|wss?):$/.test(parsed.protocol) ? null : parsed.hostname.toLowerCase()
}

/** Why a request went through, or that it was blocked. */
export type Verdict = "Blocked" | "Allowed" | "Paused" | "FirstParty" | "Unlisted"

/**
 * Whether a page at `pageUrl` loads `requestUrl`, by the lists' domains: as the Chromium host decides it
 * (`bark-chromium`'s `blocking.rs`) and WebKit's compiled rules do (`engine/webkit/content-rules.ts`).
 *
 * - A request to a domain the lists let through, or from a page on a site the person paused, loads.
 * - A request to a listed domain that the page is under too is the site's own, and loads: visiting an ad
 *   network's own site works.
 */
export const verdictOf = (
	list: Pick<FilterList, "blocked" | "allowed">,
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
	if (page !== null && paused.has(page)) return "Paused"
	if (page !== null && listedIn(new Set([listed]), page) !== undefined) return "FirstParty"
	return "Blocked"
}
