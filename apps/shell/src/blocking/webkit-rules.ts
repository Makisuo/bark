/**
 * The lists' domains as WebKit content-blocker rules (`WKContentRuleList`), which WebKit compiles once and
 * keeps between launches under the identifier each list is given here. WebKit refuses a list of more than
 * 150,000 rules, so the rules are split into lists of at most `MAX_RULES` (as Cra does), each ending with
 * every exception: an exception (`ignore-previous-rules`) only lets through what its own list blocked.
 *
 * Blocking is for third-party loads only (WebKit's `load-type`), as a page on the listed site itself loads
 * its own (`verdictOf`'s `FirstParty`). Hiding, scriptlets and procedural rules are not compiled here: they
 * run in the page's script on both engines (`page-script.ts`), so one selector WebKit cannot parse does not
 * fail a whole list.
 */
import { createHash } from "node:crypto"
import type { FilterList } from "./filters.ts"

/** The most rules in one compiled list, well under WebKit's 150,000. */
const MAX_RULES = 70_000

interface Rule {
	readonly trigger: { readonly "url-filter": string; readonly "load-type"?: ReadonlyArray<"third-party"> }
	readonly action: { readonly type: "block" | "ignore-previous-rules" }
}

/** The domain and every subdomain, in WebKit's subset of regular expressions (no `|`, no `{}`). */
const hostFilter = (domain: string) =>
	`^[^:]+://+([^:/]+\\.)?${domain.replace(/[.*+?^$()[\]\\]/g, "\\$&")}[:/]`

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
	list: Pick<FilterList, "blocked" | "allowed">,
	max: number = MAX_RULES,
): ReadonlyArray<CompiledList> => {
	if (list.blocked.size === 0) return []
	const exceptions: ReadonlyArray<Rule> = [...list.allowed].toSorted().map((domain) => ({
		trigger: { "url-filter": hostFilter(domain) },
		action: { type: "ignore-previous-rules" },
	}))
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
