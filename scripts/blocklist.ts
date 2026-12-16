/**
 * Makes `apps/shell/src/blocking/bundled-list.ts`, the domains Bark blocks with no list downloaded: AdAway's
 * default hosts file (CC BY 3.0) and Anudeep's Blacklist (MIT), each at the commit named here, read as
 * Bark reads any list (`filters.ts`), merged, and with every domain whose parent is listed left out, as a
 * listed domain blocks its subdomains. `bun scripts/blocklist.ts` fetches them again; change the commits to
 * take newer copies, and the date in `apps/shell/src/blocking/NOTICE.md` with them.
 */
import { listedIn, parseFilterList } from "../apps/shell/src/blocking/filters.ts"

const SOURCES = [
	{
		name: "AdAway default blocklist",
		url: "https://raw.githubusercontent.com/AdAway/adaway.github.io/7b5368f03b35ec74e3984a8958494c6b88aa256b/hosts.txt",
		license:
			"CC BY 3.0 (https://creativecommons.org/licenses/by/3.0/), Kicelo, Dominik Schuermann and the AdAway contributors",
	},
	{
		name: "Anudeep's Blacklist (adservers.txt)",
		url: "https://raw.githubusercontent.com/anudeepND/blacklist/5179d7e164f3ec5b7ebb368071303fadc53e59e8/adservers.txt",
		license: "MIT, Copyright (c) 2018 Anudeep ND",
	},
] as const

const all = new Set<string>()
for (const source of SOURCES) {
	const response = await fetch(source.url)
	if (!response.ok) throw new Error(`${source.url} answered ${response.status}`)
	for (const domain of parseFilterList(await response.text()).blocked) all.add(domain)
}
const kept = [...all]
	.filter((domain) => listedIn(all, domain.slice(domain.indexOf(".") + 1)) === undefined)
	.toSorted()

const header = [
	"/*! Bark's bundled ad and tracker domains, made by scripts/blocklist.ts from:",
	...SOURCES.map((source) => ` * - ${source.name}: ${source.url}\n *   License: ${source.license}`),
	" * Converted to bare domains, merged, and with subdomains of listed domains left out. See NOTICE.md. */",
].join("\n")
await Bun.write(
	"apps/shell/src/blocking/bundled-list.ts",
	`${header}\n\n/** One domain a line. */\nexport const BUNDLED_DOMAINS = ${JSON.stringify(kept.join("\n"))}\n`,
)
console.log(`${kept.length} domains`)
