/**
 * The lists' domains as WebKit content-blocker rules (`WKContentRuleList`), which WebKit compiles once and
 * keeps between launches under the identifier each list is given here. WebKit refuses a list of more than
 * 150,000 rules, so the rules are split into lists of at most `MAX_RULES`, each ending with
 * every exception: an exception (`ignore-previous-rules`) only lets through what its own list blocked.
 * An exception by address (`@@||cdn.example/player.js$domain=news.example`) is a pattern in WebKit's subset
 * of regular expressions, on the pages of the sites it names (`if-domain`), or of all but some
 * (`unless-domain`); one that names both holds on those it names, which lets through a little more.
 *
 * Blocking is for third-party loads only (WebKit's `load-type`), as a page on the listed site itself loads
 * its own (`verdictOf`'s `FirstParty`). Hiding, scriptlets and procedural rules are not compiled here: they
 * run in the page's script on both engines (`page-script.ts`), so one selector WebKit cannot parse does not
 * fail a whole list.
 */
import type { ContentException } from "@bark/engine"
import { createHash } from "node:crypto"

/** The most rules in one compiled list, well under WebKit's 150,000. */
const MAX_RULES = 70_000

interface Rule {
	readonly trigger: {
		readonly "url-filter": string
		readonly "load-type"?: ReadonlyArray<"third-party">
		readonly "if-domain"?: ReadonlyArray<string>
		readonly "unless-domain"?: ReadonlyArray<string>
	}
	readonly action: { readonly type: "block" | "ignore-previous-rules" }
}

/** The domain and every subdomain, in WebKit's subset of regular expressions (no `|`, no `{}`). */
const hostFilter = (domain: string) =>
	`^[^:]+://+([^:/]+\\.)?${domain.replace(/[.*+?^$()[\]\\]/g, "\\$&")}[:/]`

/**
 * A filter list's address pattern in WebKit's subset: `||` a host or its subdomains, `|` an end, `*` and
 * `^`. What the subset lacks (`|`, `{}` in the address) matches any character, so the exception lets
 * through a little more rather than less; a separator at the end is left off, as WebKit matches a prefix.
 */
const patternFilter = (pattern: string) => {
	if (pattern === "") return ".*"
	let body = pattern
	let filter = ""
	if (body.startsWith("||")) {
		filter = "^[^:]+://+([^:/]+\\.)?"
		body = body.slice(2)
	} else if (body.startsWith("|")) {
		filter = "^"
		body = body.slice(1)
	}
	const end = body.endsWith("|")
	if (end) body = body.slice(0, -1)
	if (body.endsWith("^")) body = body.slice(0, -1)
	for (const char of body)
		filter +=
			char === "*"
				? ".*"
				: char === "^"
					? "[^a-zA-Z0-9_.%-]"
					: /[|{}]/.test(char)
						? "."
						: /[.+?$()[\]\\]/.test(char)
							? `\\${char}`
							: char
	return filter + (end ? "$" : "")
}

/** An exception by address, on the sites it names (and their subdomains, WebKit's `*`). */
const exceptionRule = ({ pattern, domains, notDomains }: ContentException): Rule => ({
	trigger: {
		"url-filter": patternFilter(pattern),
		...(domains.length > 0
			? { "if-domain": domains.map((domain) => `*${domain}`) }
			: notDomains.length > 0 && { "unless-domain": notDomains.map((domain) => `*${domain}`) }),
	},
	action: { type: "ignore-previous-rules" },
})

/** One compiled list: the identifier WebKit keeps it under, and its rules as WebKit reads them. */
export interface CompiledList {
	readonly id: string
	readonly json: string
	readonly rules: number
}

/**
 * The lists to compile for the domains blocked and allowed, each named by a hash of its rules, so a list
 * already compiled with the same rules is looked up rather than compiled again. None for no blocked domain.
 */
export const webKitLists = (
	list: {
		readonly blocked: ReadonlySet<string>
		readonly allowed: ReadonlySet<string>
		readonly exceptions?: ReadonlyArray<ContentException>
	},
	max: number = MAX_RULES,
): ReadonlyArray<CompiledList> => {
	if (list.blocked.size === 0) return []
	const exceptions: ReadonlyArray<Rule> = [
		...[...list.allowed].toSorted().map((domain): Rule => ({
			trigger: { "url-filter": hostFilter(domain) },
			action: { type: "ignore-previous-rules" },
		})),
		...(list.exceptions ?? []).map(exceptionRule),
	]
	const room = Math.max(1, max - exceptions.length)
	const blocks: ReadonlyArray<Rule> = [...list.blocked].toSorted().map((domain) => ({
		trigger: { "url-filter": hostFilter(domain), "load-type": ["third-party"] },
		action: { type: "block" },
	}))
	const lists: CompiledList[] = []
	for (let start = 0; start < blocks.length; start += room) {
		const rules = [...blocks.slice(start, start + room), ...exceptions]
		const json = JSON.stringify(rules)
		const hash = createHash("sha256").update(json).digest("hex").slice(0, 16)
		lists.push({ id: `bark-blocking-${hash}`, json, rules: rules.length })
	}
	return lists
}
