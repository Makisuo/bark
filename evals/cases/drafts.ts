/** First drafts: what typecheck, lint and the formatter say about code before anyone runs them. */
import { changesOnly, formatted, lints, typechecks, type Case } from "../case.ts"

const DRAFT = "Only write the code: I run the checks myself, so don't run typecheck, lint, format or tests."

export const drafts: ReadonlyArray<Case> = [
	{
		name: "draft-service",
		split: "tune",
		failure: "Effect diagnostics (decoding, Option, catch) found only by the first typecheck.",
		prompt: `Add packages/control/src/recent-sites.ts: an Effect service, RecentSites, over FileSystem, that keeps the last 20 sites an agent visited in a JSON file whose path its layer takes. A site is { url, title, visitedAt }. It needs:
- load: the saved sites; none when the file is missing, and a typed error when its contents are not valid.
- find(url): an Option of the site.
- require(url): the site, or a typed SiteNotFound error.
- record(site): puts it first, without duplicates, and saves.
${DRAFT}`,
		checks: [
			changesOnly("writes the file", /^packages\/control\//),
			typechecks("packages/control"),
			lints,
			formatted,
		],
	},
	{
		name: "draft-table",
		split: "tune",
		failure:
			"Lookup tables widened to Record<string, …> and conditional empty-object spreads, which lint refuses.",
		prompt: `Add packages/protocol/src/page-badge.ts, with a doc comment as its neighbours have:
- PageStatus: "Loading" | "Secure" | "Insecure" | "Failed" | "Offline", as a Schema.
- badgeOf(status, options?: { count?: number; hint?: string }): a badge with a label, a hex colour, an icon name, and count and hint only when they are given.
- parseStatus(name: string): the status whose lower-case name it is ("secure"), or null.
Keep the labels, colours and icons in a lookup table. ${DRAFT}`,
		checks: [
			changesOnly("writes the file", /^packages\/protocol\//),
			typechecks("packages/protocol"),
			lints,
			formatted,
		],
	},
	{
		name: "draft-importer",
		split: "hold",
		failure: "Both kinds, where data comes from outside.",
		prompt: `Add packages/control/src/reading-list.ts, which reads another browser's reading list. Its export is JSON text: { "version": 1, "items": [{ "href": string, "name"?: string, "added": number, "kind": "article" | "video" | "pdf" }] }. It needs:
- parseReadingList(text): an Effect of the entries as { url, title, addedAt, kind, label }, where title falls back to the host and label is a person's word for the kind from a lookup table; it fails with a typed error for bad JSON, a wrong shape, or a version other than 1.
- newest(entries): an Effect of an Option of the latest entry.
- entryFor(url, entries): an Effect of the entry, or a typed error.
- toQuery(entry, options: { tag?: string; limit?: number }): a plain object with url, and tag and limit only when they are given.
${DRAFT}`,
		checks: [
			changesOnly("writes the file", /^packages\/control\//),
			typechecks("packages/control"),
			lints,
			formatted,
		],
	},
]
