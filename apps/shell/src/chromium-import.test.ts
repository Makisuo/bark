import { describe, expect, it } from "vitest"
import { DatabaseSync } from "node:sqlite"
import { faviconRowsIn, historyRowsIn } from "./chromium-import.ts"
import { historyOf } from "./chromium.ts"

/** Chrome's `History` and `Favicons` tables, as much of them as the import reads. */
const database = () => {
	const opened = new DatabaseSync(":memory:")
	opened.exec(`
		CREATE TABLE urls (id INTEGER PRIMARY KEY, url LONGVARCHAR, title LONGVARCHAR,
			visit_count INTEGER DEFAULT 0 NOT NULL, typed_count INTEGER DEFAULT 0 NOT NULL,
			last_visit_time INTEGER NOT NULL, hidden INTEGER DEFAULT 0 NOT NULL);
		CREATE TABLE icon_mapping (id INTEGER PRIMARY KEY, page_url LONGVARCHAR NOT NULL, icon_id INTEGER);
		CREATE TABLE favicon_bitmaps (id INTEGER PRIMARY KEY, icon_id INTEGER NOT NULL,
			last_updated INTEGER DEFAULT 0, image_data BLOB, width INTEGER DEFAULT 0, height INTEGER DEFAULT 0);
	`)
	return opened
}

describe("historyRowsIn", () => {
	it("reads Chrome's microseconds from 1601, which no JavaScript number holds exactly, as milliseconds", () => {
		const history = database()
		// 2024-01-01T00:00:00Z.
		const at = (1_704_067_200_000n + 11_644_473_600_000n) * 1000n
		const insert = history.prepare(
			"INSERT INTO urls (url, title, visit_count, last_visit_time, hidden) VALUES (?, ?, ?, ?, ?)",
		)
		insert.run("https://a.example/", "A", 4, at, 0)
		insert.run("https://hidden.example/", "Hidden", 1, at, 1)
		insert.run("https://b.example/", "B", 1, at + 2_000_000n, 0)
		expect(historyOf(historyRowsIn(history))).toEqual([
			{ url: "https://b.example/", title: "B", favicon: null, lastVisit: 1_704_067_202_000, visits: 1 },
			{ url: "https://a.example/", title: "A", favicon: null, lastVisit: 1_704_067_200_000, visits: 4 },
		])
	})
})

describe("faviconRowsIn", () => {
	it("reads the icons of the pages asked for alone", () => {
		const favicons = database()
		favicons.exec(`
			INSERT INTO icon_mapping (page_url, icon_id) VALUES ('https://a.example/', 1), ('https://b.example/', 2);
			INSERT INTO favicon_bitmaps (icon_id, image_data, width) VALUES (1, x'01', 16), (2, x'02', 16);
		`)
		expect(faviconRowsIn(favicons, ["https://a.example/"])).toEqual([
			{ page_url: "https://a.example/", width: 16, image_data: new Uint8Array([1]) },
		])
	})
})
