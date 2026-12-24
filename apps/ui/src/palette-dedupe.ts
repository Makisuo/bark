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

/** The address rows are compared by: its host lowercased and without `www.`, its path without a trailing slash. */
export const comparableUrl = (url: string): string => {
	const parsed = parse(url)
	return parsed === null || parsed.host === "" ? url : comparable(parsed)
}

const comparable = (parsed: URL): string => {
	const host = parsed.host.toLowerCase().replace(/^www\./, "")
	const path = parsed.pathname.endsWith("/") ? parsed.pathname.slice(0, -1) : parsed.pathname
	return `${parsed.protocol}//${host}${path}${parsed.search}${parsed.hash}`
}

/** The keys a row is matched to others by: its page, and on a site in the list its host and title too. */
export const dedupeKeys = (url: string, title: string): ReadonlyArray<string> => {
	const parsed = parse(url)
	if (parsed === null || parsed.host === "") return [url]
	const host = parsed.host.toLowerCase()
	const page = comparable(parsed)
	// An untitled page shares no title: two of them on one host are two pages.
	const named = title.trim() !== ""
	return named && TITLE_AND_HOST_HOSTS.has(host) ? [page, `${host}|${title.toLowerCase()}`] : [page]
}

/** The keys of each page asked for, while it is in the state or the history: a key typed asks for them all. */
const keysOf = new WeakMap<
	object,
	{ readonly url: string; readonly title: string; readonly keys: ReadonlyArray<string> }
>()

/** `dedupeKeys` of a page that is asked for again on every key typed: its address is parsed once. */
export const pageKeys = (page: { readonly url: string; readonly title: string }): ReadonlyArray<string> => {
	const known = keysOf.get(page)
	if (known !== undefined && known.url === page.url && known.title === page.title) return known.keys
	const { url, title } = page
	const keys = dedupeKeys(url, title)
	keysOf.set(page, { url, title, keys })
	return keys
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
 * Which rows stand for one page, which their scores do not change: the palette works it out once for the
 * pages it searches and folds each key's scores by it (`foldRows`).
 */
export interface RowGroups {
	/** The rows, the highest priority first, as they are folded. */
	readonly order: Int32Array
	/** Each row's group, by its index; the groups are numbered in the order of the first row of each. */
	readonly groupOf: Int32Array
	/** Whether a row takes its group's place from the row kept when it scores better: 1 where it does. */
	readonly rivals: Uint8Array
	readonly count: number
}

/** The rows' indices, the highest priority first and otherwise in their order: nearly all are of the lowest. */
const byPriority = (rows: ReadonlyArray<{ readonly priority: number }>): Int32Array => {
	const priorities = [...new Set(rows.map(({ priority }) => priority))].toSorted((a, b) => b - a)
	const order = new Int32Array(rows.length)
	let at = 0
	for (const wanted of priorities)
		rows.forEach(({ priority }, index) => {
			if (priority === wanted) order[at++] = index
		})
	return order
}

/**
 * Groups the rows that share a key. Every open tab is a group of its own. A row that shares a key with a
 * row of higher priority folds into it, the first open tab first; rows of one priority that share a key are
 * one.
 */
export const groupRows = (rows: ReadonlyArray<Omit<DedupeRow, "score">>): RowGroups => {
	const groups: Array<{ readonly priority: number; readonly tab: boolean }> = []
	const byKey = new Map<string, number>()
	const order = byPriority(rows)
	const made = new Int32Array(rows.length)
	const rivals = new Uint8Array(rows.length)
	for (const index of order) {
		const row = rows[index]
		if (row === undefined) continue
		let into: number | undefined
		if (row.tab !== true)
			for (const key of row.keys) {
				into = byKey.get(key)
				if (into !== undefined) break
			}
		const group = into ?? groups.push({ priority: row.priority, tab: row.tab === true }) - 1
		made[index] = group
		const held = groups[group]
		if (into !== undefined && held !== undefined) {
			if (!held.tab && held.priority === row.priority) rivals[index] = 1
			// A row folded into an open tab claims nothing more for it: the tab is its page, by the keys the
			// tab gave, so another page of the history that only shares a key with the folded row stays a row.
			if (held.tab) continue
		}
		for (const key of row.keys) if (!byKey.has(key)) byKey.set(key, group)
	}
	// Numbered again as the rows first come to them.
	const places = new Int32Array(groups.length).fill(-1)
	let next = 0
	const groupOf = made.map((group) => {
		if (places[group] === -1) places[group] = next++
		return places[group] ?? 0
	})
	return { order, groupOf, rivals, count: groups.length }
}

/**
 * The row each group keeps and the score it now ranks with, the best of the rows it stands for. Of rows of
 * one priority the one that scores best is kept.
 */
export const foldRows = ({ order, groupOf, rivals, count }: RowGroups, scores: Float64Array) => {
	const kept = new Int32Array(count).fill(-1)
	const best = new Float64Array(count)
	for (let at = 0; at < order.length; at++) {
		const index = order[at] ?? 0
		const group = groupOf[index] ?? 0
		const score = scores[index] ?? 0
		const held = kept[group] ?? -1
		if (held === -1) {
			kept[group] = index
			best[group] = score
			continue
		}
		if (rivals[index] === 1 && score > (scores[held] ?? 0)) kept[group] = index
		if (score > (best[group] ?? 0)) best[group] = score
	}
	return { kept, best }
}

/**
 * The rows kept, as indices into `rows`, with the score each now ranks with, in the order of the first
 * row of each (`groupRows`, `foldRows`).
 */
export const keptRows = (rows: ReadonlyArray<DedupeRow>): Array<Kept> => {
	const { kept, best } = foldRows(
		groupRows(rows),
		Float64Array.from(rows, ({ score }) => score),
	)
	return Array.from(kept, (index, group) => ({ index, score: best[group] ?? 0 }))
}
