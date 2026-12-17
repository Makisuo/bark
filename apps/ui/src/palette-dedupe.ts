/**
 * The palette lists a page once. Two rows name the same page when their addresses match without `www.`
 * and a trailing slash, or, on sites whose pages share titles, when host and title match (Arc's
 * `dedupByTitleAndHostList`). Of such rows the open tab's stays, so Enter switches to the tab rather than
 * opening the page again, and it ranks with the best score among them; an archived tab, likewise, keeps its
 * row over a page in the history. Pure, so it is tested without a browser.
 */

/** Arc's `command_bar_behavior.json`: `dedupByTitleAndHostList`. */
const TITLE_AND_HOST_HOSTS: ReadonlySet<string> = new Set([
	"figma.com",
	"www.figma.com",
	"notion.so",
	"www.notion.so",
	"github.com",
	"zoom.us",
	"maps.google.com",
	"console.cloud.google.com",
	"app.slack.com",
	"linear.app",
	"www.youtube.com",
	"docs.google.com",
	"mail.google.com",
])

const parse = (url: string): URL | null => {
	try {
		return new URL(url)
	} catch {
		return null
	}
}

/**
 * The fields Google adds to a search's address to say where it came from. Two searches that differ only by
 * them are one search; accounts (`authuser`), modes (`udm`) and filters (`tbs`) keep them apart.
 */
const GOOGLE_ATTRIBUTION: ReadonlyArray<string> = [
	"source",
	"sourceid",
	"client",
	"ei",
	"ved",
	"oq",
	"gs_lcrp",
	"sclient",
	"sca_esv",
	"gs_lp",
	"iflsig",
	"uact",
	"gs_lcp",
]

/** A Google search's query without its attribution fields, in a fixed order; any other query as it is. */
const comparableSearch = (host: string, parsed: URL): string => {
	if (host !== "google.com" || parsed.pathname !== "/search" || !parsed.searchParams.get("q"))
		return parsed.search
	const params = new URLSearchParams(parsed.searchParams)
	for (const key of GOOGLE_ATTRIBUTION) params.delete(key)
	params.sort()
	return "?" + params.toString()
}

/**
 * The address rows are compared by: its host lowercased and without `www.`, its path without a trailing
 * slash, and its query, less the fields a Google search adds to say where it came from.
 */
export const comparableUrl = (url: string): string => {
	const parsed = parse(url)
	if (parsed === null || parsed.host === "") return url
	const host = parsed.host.toLowerCase().replace(/^www\./, "")
	const path = parsed.pathname.endsWith("/") ? parsed.pathname.slice(0, -1) : parsed.pathname
	return `${parsed.protocol}//${host}${path}${comparableSearch(host, parsed)}${parsed.hash}`
}

/** The keys a row is matched to others by: its page, and on a site in the list its host and title too. */
export const dedupeKeys = (url: string, title: string): ReadonlyArray<string> => {
	const parsed = parse(url)
	if (parsed === null || parsed.host === "") return [url]
	const host = parsed.host.toLowerCase()
	const page = comparableUrl(url)
	// An untitled page shares no title: two of them on one host are two pages.
	const named = title.trim() !== ""
	return named && TITLE_AND_HOST_HOSTS.has(host) ? [page, `${host}|${title.toLowerCase()}`] : [page]
}

export interface DedupeRow {
	readonly keys: ReadonlyArray<string>
	readonly score: number
	/** Which row a page folds into: the highest, then the best score. An open tab outranks the rest. */
	readonly priority: number
	/**
	 * An open tab, which is a row of its own however much it shares with another tab (two tabs on one page,
	 * or two untitled documents, are two rows): only the Archive's and the history's rows fold into it.
	 */
	readonly tab?: boolean
}

export interface Kept {
	/** The row's index in what was given. */
	readonly index: number
	/** The best score of the rows it stands for. */
	readonly score: number
}

/**
 * The rows kept, as indices into `rows`, with the score each now ranks with, in the order of the first
 * row of each. Every open tab is kept. A row that shares a key with a row of higher priority folds into
 * it, the first open tab first; rows of one priority that share a key are one, the best score kept.
 */
export const keptRows = (rows: ReadonlyArray<DedupeRow>): Array<Kept> => {
	const groups: Array<{ index: number; score: number; first: number }> = []
	const byKey = new Map<string, number>()
	const order = rows
		.map((_, index) => index)
		.toSorted((a, b) => (rows[b]?.priority ?? 0) - (rows[a]?.priority ?? 0))
	for (const index of order) {
		const row = rows[index]
		if (row === undefined) continue
		const into =
			row.tab === true ? undefined : row.keys.map((key) => byKey.get(key)).find((g) => g !== undefined)
		const group = into ?? groups.push({ index, score: row.score, first: index }) - 1
		const held = groups[group]
		if (held === undefined) continue
		if (into !== undefined) {
			const kept = rows[held.index]
			if (
				kept !== undefined &&
				kept.tab !== true &&
				kept.priority === row.priority &&
				row.score > kept.score
			)
				held.index = index
			held.score = Math.max(held.score, row.score)
			held.first = Math.min(held.first, index)
		}
		// A row folded into an open tab claims nothing more for it: the tab is its page, by the keys the tab
		// gave, so another page of the history that only shares a key with the folded row stays a row.
		if (into !== undefined && rows[held.index]?.tab === true) continue
		for (const key of row.keys) if (!byKey.has(key)) byKey.set(key, group)
	}
	return groups.toSorted((a, b) => a.first - b.first).map(({ index, score }) => ({ index, score }))
}
