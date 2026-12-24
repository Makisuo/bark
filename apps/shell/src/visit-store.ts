/** Durable, per-profile visit log. history.json remains a bounded palette cache. */
import { DatabaseSync } from "node:sqlite"
import { chmodSync } from "node:fs"
import { join } from "node:path"
import { Schema } from "effect"
import {
	type History,
	type HistoryEntry,
	isRemembered,
	MAX_HISTORY,
	VISITS_PER_PAGE,
	type VisitFilter,
	type VisitPage,
} from "@bark/protocol"

export const JOURNAL = "visits.sqlite"
export interface IncomingVisit {
	readonly key: string
	readonly source: string
	readonly instant?: string
	readonly url: string
	readonly title: string
	readonly us: number
	readonly hidden: boolean
}

const fold = (text: string) => text.normalize("NFC").toLowerCase()
const searchable = (title: string, url: string) => {
	let decoded = ""
	try {
		decoded = decodeURI(url)
	} catch {
		/* malformed escapes remain searchable verbatim */
	}
	return fold(title + "\n" + url + (decoded && decoded !== url ? "\n" + decoded : ""))
}
const RecentVisit = Schema.Struct({ url: Schema.String, title: Schema.String, lastVisit: Schema.Finite })
const recentVisit = Schema.decodeUnknownSync(RecentVisit)
const lastTitle = Schema.decodeUnknownSync(Schema.UndefinedOr(Schema.Struct({ title: Schema.String })))
const decodeWeights = Schema.decodeUnknownSync(
	Schema.Array(Schema.Struct({ url: Schema.String, extra: Schema.Int })),
)
const VisitRow = Schema.Struct({
	id: Schema.Int,
	url: Schema.String,
	title: Schema.String,
	at: Schema.Finite,
	source: Schema.String,
	hidden: Schema.Int,
})
const decodeRows = Schema.decodeUnknownSync(Schema.Array(VisitRow))
const Numbers = Schema.fromJsonString(Schema.Array(Schema.Int))
/** How many visits a search found, and their ids, newest first: all of them, or the page's when they are many. */
const decodeFound = Schema.decodeUnknownSync(Schema.Struct({ total: Schema.Int, ids: Numbers }))
const decodeNumbers = Schema.decodeUnknownSync(Schema.Struct({ found: Numbers }))
/** A search that found up to this many visits keeps their ids, for its other pages and a longer text. */
const KEPT_HITS = 20_000
interface Searched {
	/** The range and whether hidden visits were looked in. */
	readonly scope: string
	readonly query: string
	readonly ids: ReadonlyArray<number>
}
/** Up to this many visits in a range are read through the time index, each looked up on its own. */
const FEW_VISITS = 5000
const countOf = Schema.decodeUnknownSync(Schema.Struct({ total: Schema.Int }))
const removedUrl = Schema.decodeUnknownOption(Schema.Struct({ url: Schema.String }))
/** Clamps a millisecond boundary to a safe SQLite microsecond integer without overflowing JS Number. */
const boundUs = (ms: number | null, fallback: number): number => {
	if (ms === null || !Number.isFinite(ms)) return fallback
	const us = Math.trunc(ms) * 1000
	if (!Number.isSafeInteger(us)) return ms < 0 ? Number.MIN_SAFE_INTEGER : Number.MAX_SAFE_INTEGER
	return us
}

export function openVisitStore(dir: string, legacy: History) {
	const file = join(dir, JOURNAL)
	const db = new DatabaseSync(file)
	const atomic = <T>(fn: () => T) => {
		db.exec("BEGIN IMMEDIATE")
		try {
			const result = fn()
			db.exec("COMMIT")
			return result
		} catch (error) {
			db.exec("ROLLBACK")
			throw error
		}
	}
	try {
		chmodSync(file, 0o600)
		// Visits and title updates run on the shell's main loop: WAL + NORMAL avoids blocking
		// every navigation on a full fsync, while explicit deletions checkpoint to purge erased bytes.
		db.exec(`PRAGMA journal_mode=WAL;
			PRAGMA synchronous=NORMAL;
			PRAGMA busy_timeout=3000;
			PRAGMA secure_delete=ON;
			PRAGMA mmap_size=268435456;
			CREATE TABLE IF NOT EXISTS visits (
				id INTEGER PRIMARY KEY AUTOINCREMENT, origin_key TEXT UNIQUE,
				source TEXT NOT NULL, url TEXT NOT NULL, title TEXT NOT NULL,
				us INTEGER NOT NULL, hidden INTEGER NOT NULL, search TEXT NOT NULL,
				weight INTEGER NOT NULL DEFAULT 1
			) STRICT;
			CREATE INDEX IF NOT EXISTS visits_time ON visits(us DESC,id DESC);
			CREATE INDEX IF NOT EXISTS visits_url ON visits(url,us DESC);
			CREATE INDEX IF NOT EXISTS visits_visible_url ON visits(hidden,url,us DESC,id DESC);
			CREATE INDEX IF NOT EXISTS visits_legacy ON visits(url,us) WHERE source='Legacy';
		`)
		const insert = db.prepare(
			"INSERT INTO visits(origin_key,source,url,title,us,hidden,search,weight) VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(origin_key) DO NOTHING",
		)
		// Old Bark had only a last-seen timestamp and count for each address.
		// Never invent the missing visit times, even on a subsequent migration.
		if (db.prepare("PRAGMA user_version").get()?.user_version === 0)
			atomic(() => {
				for (const entry of legacy)
					if (isRemembered(entry.url)) {
						insert.run(
							null,
							"Legacy",
							entry.url,
							entry.title,
							Math.round(entry.lastVisit * 1000),
							0,
							searchable(entry.title, entry.url),
							entry.visits ?? 1,
						)
					}
				db.exec("PRAGMA user_version=1")
			})
		const reconcile = db.prepare(
			"DELETE FROM visits WHERE source='Legacy' AND url=? AND us BETWEEN ? AND ?",
		)
		const knownVisit = db.prepare("SELECT 1 FROM visits WHERE origin_key >= ? AND origin_key < ? LIMIT 1")
		const discardSummary = db.prepare("DELETE FROM visits WHERE origin_key=?")
		const rewrite = db.prepare("UPDATE visits SET url=?, title=?, search=? WHERE id=? AND source='Bark'")
		const describe = db.prepare(
			"UPDATE visits SET title=?,search=? WHERE url=? AND source='Bark' AND id=?",
		)
		const newest = db.prepare(
			"SELECT url,title,us/1000 AS lastVisit FROM visits INDEXED BY visits_time WHERE hidden=0 ORDER BY us DESC,id DESC",
		)
		const named = db.prepare(
			"SELECT title FROM visits WHERE url=? AND hidden=0 AND title!='' ORDER BY us DESC,id DESC LIMIT 1",
		)
		// Asked of every page the palette keeps at once: a question for each would take most of a launch's time here.
		const visitsTo = db.prepare(
			`SELECT json_group_array(total) AS found FROM (
				SELECT (SELECT count(*) FROM visits WHERE hidden=0 AND url=value) AS total
				FROM json_each(?) ORDER BY key LIMIT ${MAX_HISTORY}
			)`,
		)
		// Only a summary from before the journal stands for more than one visit.
		const summaries = db.prepare(
			"SELECT url,sum(weight-1) AS extra FROM visits INDEXED BY visits_legacy WHERE source='Legacy' AND hidden=0 GROUP BY url",
		)
		const everyVisit = db.prepare("SELECT count(*) AS total FROM visits")
		const visibleVisits = db.prepare(
			"SELECT (SELECT count(*) FROM visits)-(SELECT count(*) FROM visits WHERE hidden=1) AS total",
		)
		const narrow = db.prepare(
			"SELECT json_group_array(v.id) AS found FROM json_each(?) kept JOIN visits v ON v.id=kept.value WHERE instr(v.search,?)>0",
		)
		const rowsOf = db.prepare(
			`SELECT v.id,v.url,v.title,v.us/1000 AS at,v.source,v.hidden
				FROM json_each(?) page JOIN visits v ON v.id=page.value ORDER BY v.us DESC,v.id DESC`,
		)
		/** The last search, until a visit is written or taken away. */
		let searched: Searched | undefined
		/** The ids `query` finds, where the last search found all of them and more. */
		const narrowed = (scope: string, query: string) => {
			if (searched === undefined || searched.scope !== scope || !query.includes(searched.query))
				return undefined
			if (searched.query === query) return searched.ids
			const found = new Set(decodeNumbers(narrow.get(JSON.stringify(searched.ids), query)).found)
			return searched.ids.filter((id) => found.has(id))
		}
		return {
			close: () => db.close(),
			importVisits: (visits: Iterable<IncomingVisit>) =>
				atomic(() => {
					searched = undefined
					let added = 0
					for (const visit of visits) {
						const { url, title, us, key, source, hidden } = visit
						// A URL-only summary stands in for missing visit records at this instant.
						// Never merge distinct Chromium visit IDs, even in the same microsecond.
						if (visit.instant) {
							if (key === visit.instant) {
								// ';' is ASCII ':' + 1, so this prefix range uses the UNIQUE index on origin_key.
								if (knownVisit.get(visit.instant + ":", visit.instant + ";")) continue
							} else discardSummary.run(visit.instant)
						}
						const result = insert.run(
							key,
							source,
							url,
							title,
							us,
							Number(hidden),
							searchable(title, url),
							1,
						)
						if (result.changes) {
							const ms = Math.floor(us / 1000) * 1000
							// The old importer rounded Chromium timestamps down to a millisecond.
							reconcile.run(url, ms, ms + 999)
							added++
						}
					}
					return added
				}),
			record: (url: string, title: string, ms: number, replace?: number) => {
				if (!isRemembered(url)) return
				searched = undefined
				const text = searchable(title, url)
				if (replace !== undefined && rewrite.run(url, title, text, replace).changes) return replace
				return Number(
					insert.run(null, "Bark", url, title, Math.round(ms * 1000), 0, text, 1).lastInsertRowid,
				)
			},
			describe: (url: string, title: string, id: number) => {
				if (!title || !isRemembered(url)) return
				searched = undefined
				describe.run(title, searchable(title, url), url, id)
			},
			remove: (id: number): string | undefined => {
				searched = undefined
				const row = removedUrl(db.prepare("DELETE FROM visits WHERE id=? RETURNING url").get(id))
				if (row._tag === "Some") {
					db.exec("PRAGMA wal_checkpoint(TRUNCATE)")
					return row.value.url
				}
				return undefined
			},
			/** Every visit to `url`, as the palette's Delete Suggestion forgets the page. */
			forget: (url: string) => {
				searched = undefined
				const result = db.prepare("DELETE FROM visits WHERE url=?").run(url)
				if (result.changes) db.exec("PRAGMA wal_checkpoint(TRUNCATE)")
				return result
			},
			clear: (since: number) => {
				searched = undefined
				if (since === -Infinity) db.exec("DELETE FROM visits")
				else db.prepare("DELETE FROM visits WHERE us>=?").run(Math.floor(since * 1000))
				db.exec("PRAGMA wal_checkpoint(TRUNCATE)")
			},
			/** Refill the palette after imports and deletions. The journal has no retention limit. */
			recent: (previous: History): History => {
				const icons = new Map(previous.map((e) => [e.url, e.favicon]))
				// Newest first, only as far back as it takes to find the pages the palette keeps.
				const latest = new Map<string, typeof RecentVisit.Type>()
				for (const row of newest.iterate()) {
					const visit = recentVisit(row)
					if (latest.has(visit.url) || !isRemembered(visit.url)) continue
					latest.set(visit.url, visit)
					if (latest.size === MAX_HISTORY) break
				}
				const extra = new Map(decodeWeights(summaries.all()).map((row) => [row.url, row.extra]))
				const totals = decodeNumbers(visitsTo.get(JSON.stringify([...latest.keys()]))).found
				return [...latest.values()].map(({ url, title, lastVisit }, at): HistoryEntry => ({
					url,
					title: title || (lastTitle(named.get(url))?.title ?? ""),
					favicon: icons.get(url) ?? null,
					lastVisit,
					visits: (totals[at] ?? 0) + (extra.get(url) ?? 0),
				}))
			},
			page: (filter: VisitFilter): Pick<VisitPage, "total" | "offset" | "rows"> => {
				const parts: string[] = []
				const values: Array<number | string> = []
				if (filter.from !== null) {
					parts.push("us>=?")
					values.push(boundUs(filter.from, Number.MIN_SAFE_INTEGER))
				}
				if (filter.until !== null) {
					parts.push("us<?")
					values.push(boundUs(filter.until, Number.MAX_SAFE_INTEGER))
				}
				const ranged = parts.length > 0
				const inRange = parts.join(" AND ")
				if (!filter.includeHidden) parts.push("hidden=0")
				const query = fold(filter.text.trim())
				const offsetIn = (total: number) =>
					Math.max(
						0,
						Math.min(filter.offset, Math.floor((total - 1) / VISITS_PER_PAGE) * VISITS_PER_PAGE),
					)
				if (query) {
					const scope = JSON.stringify([filter.from, filter.until, filter.includeHidden])
					const pageOf = (ids: ReadonlyArray<number>, total: number, offset: number) => ({
						total,
						offset,
						rows: decodeRows(rowsOf.all(JSON.stringify(ids))).map((row) => ({
							...row,
							hidden: !!row.hidden,
						})),
					})
					const kept = narrowed(scope, query)
					if (kept !== undefined) {
						searched = { scope, query, ids: kept }
						const offset = offsetIn(kept.length)
						return pageOf(kept.slice(offset, offset + VISITS_PER_PAGE), kept.length, offset)
					}
					parts.push("instr(search,?)>0")
					// Reading a visit's text through an index is a lookup for each visit, many times slower than
					// reading the table through: only a range of few visits is worth its index.
					const few =
						ranged &&
						countOf(
							db
								.prepare(
									`SELECT count(*) AS total FROM (SELECT 1 FROM visits WHERE ${inRange} LIMIT ${FEW_VISITS})`,
								)
								.get(...values),
						).total < FEW_VISITS
					// The text is matched once, for the count and the page alike. The inner query's LIMIT keeps its
					// order for the array made of it.
					const { total, ids } = decodeFound(
						db
							.prepare(`WITH hits AS MATERIALIZED (
								SELECT id,us FROM visits ${few ? "INDEXED BY visits_time" : "NOT INDEXED"}
								WHERE ${parts.join(" AND ")}
							), counted AS MATERIALIZED (
								SELECT count(*) AS total, count(*)<=${KEPT_HITS} AS kept FROM hits
							)
							SELECT total, (SELECT json_group_array(id) FROM (
								SELECT id FROM hits ORDER BY us DESC,id DESC
								LIMIT (SELECT iif(kept,${KEPT_HITS},${VISITS_PER_PAGE}) FROM counted)
								OFFSET (SELECT iif(kept,0,max(0,min(?,(total-1)/${VISITS_PER_PAGE}*${VISITS_PER_PAGE}))) FROM counted)
							)) AS ids FROM counted`)
							.get(...values, query, filter.offset),
					)
					const offset = offsetIn(total)
					if (total > KEPT_HITS) return pageOf(ids, total, offset)
					searched = { scope, query, ids }
					return pageOf(ids.slice(offset, offset + VISITS_PER_PAGE), total, offset)
				}
				// Hidden visits are few and indexed, so without a range they are counted rather than the rest.
				const { total } = countOf(
					ranged
						? db
								.prepare("SELECT count(*) AS total FROM visits WHERE " + parts.join(" AND "))
								.get(...values)
						: (filter.includeHidden ? everyVisit : visibleVisits).get(),
				)
				const offset = offsetIn(total)
				const rows = decodeRows(
					db
						.prepare(`SELECT id,url,title,us/1000 AS at,source,hidden
							FROM visits INDEXED BY visits_time ${parts.length ? "WHERE " + parts.join(" AND ") : ""}
							ORDER BY us DESC,id DESC LIMIT ? OFFSET ?`)
						.all(...values, VISITS_PER_PAGE, offset),
				)
				return { total, offset, rows: rows.map((row) => ({ ...row, hidden: !!row.hidden })) }
			},
		}
	} catch (error) {
		db.close()
		throw error
	}
}
export type VisitStore = ReturnType<typeof openVisitStore>
