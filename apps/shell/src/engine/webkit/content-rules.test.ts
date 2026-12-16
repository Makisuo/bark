import { describe, expect, it } from "vitest"
import { parseFilterList } from "../../blocking/filters.ts"
import { webKitLists } from "./content-rules.ts"

interface Rule {
	readonly trigger: { readonly "url-filter": string; readonly "load-type"?: ReadonlyArray<string> }
	readonly action: { readonly type: string }
}
// SAFETY: the lists are JSON that `webKitLists` wrote from `Rule`s a moment ago.
const rulesOf = (json: string) => JSON.parse(json) as ReadonlyArray<Rule>

describe("WebKit content-blocker lists", () => {
	it("blocks third-party loads of a domain and its subdomains, and no other host", () => {
		const [list] = webKitLists(parseFilterList("ads.tracker.test"))
		const [rule] = rulesOf(list?.json ?? "[]")
		expect(rule?.action.type).toBe("block")
		expect(rule?.trigger["load-type"]).toEqual(["third-party"])
		const filter = new RegExp(rule?.trigger["url-filter"] ?? "")
		expect(filter.test("https://ads.tracker.test/a.js")).toBe(true)
		expect(filter.test("https://x.ads.tracker.test:8443/a.js")).toBe(true)
		expect(filter.test("https://notads.tracker.test/a.js")).toBe(false)
		expect(filter.test("https://ads.tracker.test.example/a.js")).toBe(false)
		expect(filter.test("https://ads-tracker-test.example/a.js")).toBe(false)
	})

	it("splits rules under the cap, ending every list with every exception", () => {
		const blocked = Array.from({ length: 10 }, (_, i) => `t${i}.test`).join("\n")
		const lists = webKitLists(parseFilterList(`${blocked}\n@@||ok.t1.test^\n@@||ok.t2.test^`), 6)
		expect(lists.map(({ rules }) => rules)).toEqual([6, 6, 4])
		for (const list of lists) {
			const rules = rulesOf(list.json)
			expect(rules.slice(-2).map(({ action }) => action.type)).toEqual([
				"ignore-previous-rules",
				"ignore-previous-rules",
			])
		}
		const blocks = lists
			.flatMap(({ json }) => rulesOf(json))
			.filter(({ action }) => action.type === "block")
		expect(blocks).toHaveLength(10)
	})

	it("names a list by its rules, so an unchanged list is not compiled again", () => {
		const first = webKitLists(parseFilterList("a.test\nb.test"))
		const again = webKitLists(parseFilterList("b.test\na.test"))
		const other = webKitLists(parseFilterList("a.test\nc.test"))
		expect(again.map(({ id }) => id)).toEqual(first.map(({ id }) => id))
		expect(other[0]?.id).not.toBe(first[0]?.id)
		expect(webKitLists(parseFilterList(""))).toEqual([])
	})
})
