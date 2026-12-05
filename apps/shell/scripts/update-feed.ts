/**
 * The Mac's update feed for a release (`src/updates.ts`), for `scripts/pack-mac.sh` and the Release workflow:
 *
 *   bun apps/shell/scripts/update-feed.ts write <version> <repo> <out.json> [notes.md] [arm64|x64]
 *     writes the feed naming the release's zip for that arch (arm64 by default) on <repo>.
 *   bun apps/shell/scripts/update-feed.ts check <version> <feed url>
 *     fails unless <version> is newer than the one the published feed offers, since a release always
 *     becomes the latest one, whose feed every Bark reads. A feed not published yet passes.
 */
import { Option, Schema } from "effect"
import { compareVersions, releasesFeed, zipUrlOf } from "../src/updates.ts"

const [command, version, target, out, notesFile, arch = "arm64"] = process.argv.slice(2)

function fail(message: string): never {
	console.error(message)
	process.exit(1)
}

/** What `check` reads of a published feed. */
const PublishedFeed = Schema.Struct({ currentRelease: Schema.String })

if (version === undefined || target === undefined) fail("usage: update-feed.ts write|check <version> …")

if (command === "write") {
	if (out === undefined)
		fail("usage: update-feed.ts write <version> <repo> <out.json> [notes.md] [arm64|x64]")
	if (arch !== "arm64" && arch !== "x64") fail(`no Mac feed for ${arch}: arm64 or x64`)
	const notes = notesFile === undefined || notesFile === "" ? "" : await Bun.file(notesFile).text()
	const feed = releasesFeed(version, zipUrlOf(target, version, arch), new Date(), notes.trim())
	await Bun.write(out, `${JSON.stringify(feed, null, 2)}\n`)
} else if (command === "check") {
	const response = await fetch(target)
	if (response.status === 404) process.exit(0)
	if (!response.ok) fail(`could not read the published feed (${response.status})`)
	// BOUNDARY: the published feed, as `write` wrote it; only `currentRelease` matters.
	const body: unknown = await response.json().catch(() => fail("the published feed is not JSON"))
	const published = Schema.decodeUnknownOption(PublishedFeed)(body)
	const current = Option.match(published, { onNone: () => "", onSome: (feed) => feed.currentRelease })
	if (compareVersions(version, current) <= 0)
		fail(`${version} is not newer than ${current}, the version Bark's update feed offers now`)
} else {
	fail(`unknown command ${command ?? ""}: write or check`)
}

export {}
