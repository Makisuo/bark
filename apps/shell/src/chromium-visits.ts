import { createHash } from "node:crypto"
import type { DatabaseSync, StatementSync } from "node:sqlite"
import { Option, Schema } from "effect"
import type { IncomingVisit } from "./visit-store.ts"

const decode = Schema.decodeUnknownOption(
	Schema.Struct({
		key: Schema.String,
		url: Schema.String,
		title: Schema.String,
		us: Schema.Int,
		hidden: Schema.Int,
	}),
)

const MIN_US = Number.MIN_SAFE_INTEGER
const MAX_US = Number.MAX_SAFE_INTEGER

/**
 * BOUNDARY: the visits in the rows of another browser's journal (`key`, `url`, `title`, `hidden` and the time in
 * microseconds from 1970, `us`), each with a key that is the same however often the profile is imported.
 */
export function* importedVisits(
	rows: StatementSync,
	browser: string,
	directory: string,
): Generator<IncomingVisit> {
	const source = createHash("sha256")
		.update(browser + "\0" + directory)
		.digest("hex")
	for (const raw of rows.iterate()) {
		const decoded = decode(raw)
		if (Option.isNone(decoded)) continue
		const row = decoded.value
		const hash = createHash("sha256").update(row.url).digest("hex")
		const instant = source + ":" + row.us + ":" + hash
		yield {
			...row,
			instant,
			key: row.key.startsWith("u") ? instant : instant + ":" + row.key,
			source: browser,
			hidden: row.hidden !== 0 || !/^(https?|file):\/\//i.test(row.url),
		}
	}
}

/**
 * BOUNDARY: read the actual visits in a snapshot of Chromium's History file.
 * Subtract the 1601 epoch in SQLite so microseconds fit in a JS safe integer.
 * Some old URL records have no individual visits left. Keep their last known time.
 */
export const chromiumVisits = (
	db: DatabaseSync,
	browser: string,
	directory: string,
): Generator<IncomingVisit> => {
	const hasVisits = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='visits'").get()
	const fields = "u.url,coalesce(u.title,'') AS title,u.hidden"
	const rows = db.prepare(
		(hasVisits
			? `
		SELECT 'v'||v.id AS key,${fields},v.visit_time-11644473600000000 AS us
		FROM visits v JOIN urls u ON v.url=u.id
		WHERE v.visit_time>0 AND v.visit_time-11644473600000000 BETWEEN ${MIN_US} AND ${MAX_US}
		UNION ALL`
			: "") +
			`
		SELECT 'u'||u.id AS key,${fields},u.last_visit_time-11644473600000000 AS us
		FROM urls u
		WHERE u.last_visit_time>0 AND u.last_visit_time-11644473600000000 BETWEEN ${MIN_US} AND ${MAX_US}
		${hasVisits ? "AND NOT EXISTS(SELECT 1 FROM visits v WHERE v.url=u.id AND v.visit_time>0)" : ""}`,
	)
	return importedVisits(rows, browser, directory)
}
