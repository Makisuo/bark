/**
 * The palette lists a page once. Two rows name the same page when their addresses match without `www.`
 * and a trailing slash, or, on sites whose pages share titles, when host and title match (Arc's
 * `dedupByTitleAndHostList`). Of such rows the open tab's stays, so Enter switches to the tab rather than
 * opening the page again, and it ranks with the best score among them; an archived tab, likewise, keeps its
 * row over a page in the history. Ported from Cra's
 * `CommandBarDedupe`. Pure, so it is tested without a browser.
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

/** The address rows are compared by: its host lowercased and without `www.`, its path without a trailing slash. */
export const comparableUrl = (url: string): string => {
	const parsed = parse(url)
	if (parsed === null || parsed.host === "") return url
	const host = parsed.host.toLowerCase().replace(/^www\./, "")
	const path = parsed.pathname.endsWith("/") ? parsed.pathname.slice(0, -1) : parsed.pathname
	return `${parsed.protocol}//${host}${path}${parsed.search}${parsed.hash}`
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
	/** Which row of a page stays: the highest, then the best score. An open tab outranks the rest. */
	readonly priority: number
}

export interface Kept {
	/** The row's index in what was given. */
	readonly index: number
	/** The best score of the rows it stands for. */
	readonly score: number
}

/**
 * The rows kept, as indices into `rows`, with the score each now ranks with, in the order of the first
 * row of each page. Rows that share any key are one page; of them the highest priority wins, then the best
 * score.
 */
export const keptRows = (rows: ReadonlyArray<DedupeRow>): Array<Kept> => {
	const parent = rows.map((_, index) => index)
	const root = (index: number): number => {
		let at = index
		while (parent[at] !== at) {
			const up = parent[at] ?? at
			parent[at] = parent[up] ?? up
			at = up
		}
		return at
	}
	const byKey = new Map<string, number>()
	for (const [index, row] of rows.entries()) {
		for (const key of row.keys) {
			const other = byKey.get(key)
			if (other === undefined) {
				byKey.set(key, index)
				continue
			}
			const a = root(index)
			const b = root(other)
			if (a !== b) parent[Math.max(a, b)] = Math.min(a, b)
		}
	}
	const best = new Map<number, Kept>()
	const order: Array<number> = []
	for (const [index, row] of rows.entries()) {
		const group = root(index)
		const held = best.get(group)
		if (held === undefined) {
			best.set(group, { index, score: row.score })
			order.push(group)
			continue
		}
		const current = rows[held.index]
		const wins =
			current === undefined
				? true
				: row.priority !== current.priority
					? row.priority > current.priority
					: row.score > current.score
		best.set(group, { index: wins ? index : held.index, score: Math.max(held.score, row.score) })
	}
	return order.flatMap((group) => {
		const kept = best.get(group)
		return kept === undefined ? [] : [kept]
	})
}
