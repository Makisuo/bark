/**
 * The pure part of Bark's updates (`macos/Updater.ts` runs them): how the state moves with what the updater
 * reports, versions, where Bark looks, what a feed offers, and the feed `scripts/pack-rune.sh` writes.
 *
 * The feed is a static file uploaded with each release to the public releases repo and read from its
 * latest stable release or a specific beta tag, so no server of our own is needed: `RELEASES.json` (Bark is for
 * Apple Silicon only), in Squirrel.Mac's JSON format, which the Electron Bark read too
 * (so it updates into the Rune app). `currentRelease` names the newest version, and the entry of
 * `releases` with that version names the zip of the signed, notarized app in `updateTo.url`. Bark
 * downloads it when it is newer than the running version, checks its code signature against the running
 * app's, and installs it when Bark quits.
 */
import {
	SOURCE_URL,
	type UpdatedCard,
	type UpdatedCardRow,
	updateBusy,
	type UpdateState,
	WEBSITE_URL,
} from "@bark/protocol"
import { Match, Option, Schema } from "effect"

/** Where Bark's releases are published (`.github/workflows/release.yaml`). */
export const RELEASES_REPO = "Makisuo/bark-releases"
/** The latest release's assets: GitHub redirects `latest/download` to the newest release's. */
const LATEST = `https://github.com/${RELEASES_REPO}/releases/latest/download`

/** The latest release's feed, under the name the Barks already installed read. */
export const DEFAULT_FEED_URL = `${LATEST}/RELEASES.json`

/** What the updater reports, and the timer that clears a finished message. */
export type UpdateEvent =
	| { readonly _tag: "CheckStarted"; readonly manual: boolean }
	| { readonly _tag: "Available" }
	| { readonly _tag: "NotAvailable" }
	| { readonly _tag: "Downloaded"; readonly version: string }
	| { readonly _tag: "Failed"; readonly message: string }
	/** A finished check's message (up to date, failed) has been shown long enough. */
	| { readonly _tag: "Dismissed" }

/**
 * The state after `event`. A downloaded update stays ready whatever comes after it: it installs on the
 * next relaunch. A quiet check never shows anything but that; one the user asked for says how it went.
 */
export const stepUpdate = (state: UpdateState, event: UpdateEvent): UpdateState => {
	if (state.status._tag === "Ready") return state
	return Match.value(event).pipe(
		Match.tagsExhaustive({
			// A check started while one runs joins it, and is the user's if either was.
			CheckStarted: ({ manual }) => ({
				...state,
				status: updateBusy(state.status) ? state.status : { _tag: "Checking" as const },
				manual: manual || (updateBusy(state.status) && state.manual),
			}),
			Available: () => ({ ...state, status: { _tag: "Downloading" as const } }),
			NotAvailable: () => ({
				...state,
				status: state.manual ? { _tag: "UpToDate" as const } : { _tag: "Idle" as const },
			}),
			Downloaded: ({ version }) => ({ ...state, status: { _tag: "Ready" as const, version } }),
			Failed: ({ message }) => ({
				...state,
				status: state.manual ? { _tag: "Failed" as const, message } : { _tag: "Idle" as const },
			}),
			Dismissed: () =>
				updateBusy(state.status)
					? state
					: { ...state, status: { _tag: "Idle" as const }, manual: false },
		}),
	)
}

const VERSION = /^(\d+)\.(\d+)\.(\d+)$/

/** `1.2.3` as its three numbers, or `undefined` for anything else. */
const partsOf = (version: string): readonly [number, number, number] | undefined => {
	const match = VERSION.exec(version.trim().replace(/^v/, ""))
	return match === null ? undefined : [Number(match[1]), Number(match[2]), Number(match[3])]
}

/** Whether `version` is a release version, `1.2.3` (a leading `v` is allowed). */
const isVersion = (version: string) => partsOf(version) !== undefined

/**
 * Compares two release versions numerically: negative when `a` is older, positive when newer, `0` when the
 * same. A version that is not `1.2.3` counts as older than any that is.
 */
export const compareVersions = (a: string, b: string): number => {
	const left = partsOf(a)
	const right = partsOf(b)
	if (left === undefined || right === undefined)
		return (left === undefined ? 0 : 1) - (right === undefined ? 0 : 1)
	for (const index of [0, 1, 2] as const) {
		const difference = left[index] - right[index]
		if (difference !== 0) return difference
	}
	return 0
}

/** What the "Bark updated!" card needs from the layout (`layout-prefs.ts`). */
interface UpdatedCardPrefs {
	readonly ranVersion: string | null
	readonly updatedCard: string | null
}

/**
 * The layout after Bark launched as `running`, as Arc's "Arc updated!" card: a release newer than the one
 * that last ran here is announced, and the card stays until its ✕ is pressed or a later update replaces it.
 * A new install (`ranVersion` `null`) has nothing to announce, and a build that is not a release (`dev`)
 * changes nothing.
 */
export const launchedAs = (prefs: UpdatedCardPrefs, running: string): UpdatedCardPrefs => {
	if (!isVersion(running)) return prefs
	const updated = prefs.ranVersion !== null && compareVersions(running, prefs.ranVersion) > 0
	return {
		ranVersion: running,
		updatedCard: updated || prefs.updatedCard === running ? running : null,
	}
}

/** The card the sidebar shows, or `null`: Star on GitHub until it was pressed once. */
export const updatedCardOf = (
	prefs: UpdatedCardPrefs & { readonly starAsked: boolean },
): UpdatedCard | null =>
	prefs.updatedCard === null
		? null
		: { version: prefs.updatedCard, rows: prefs.starAsked ? ["WhatsNew"] : ["WhatsNew", "Star"] }

/** Where a row of the card goes: the release's page on Bark's site, or Bark's repository. */
export const updatedCardUrl = (row: UpdatedCardRow, version: string) =>
	Match.value(row).pipe(
		Match.when("WhatsNew", () => `${WEBSITE_URL}/releases/${version}`),
		Match.when("Star", () => SOURCE_URL),
		Match.exhaustive,
	)

/** Mark beta builds in About and Restart to Update without changing the native version number. */
export const versionLabel = (version: string, beta: boolean) => (beta ? `${version} Beta` : version)

/** Both channels share one sequence of numeric versions. Ignore unrelated tags. */
export const newestReleaseTag = (tags: ReadonlyArray<string>) => {
	let newest: string | undefined
	for (const tag of tags) {
		if (!tag.startsWith("v") || !VERSION.test(tag.slice(1))) continue
		if (newest === undefined || compareVersions(tag, newest) > 0) newest = tag
	}
	return newest
}

/**
 * Why this copy of Bark cannot update itself, or `undefined` if it can. The update replaces the app where
 * it is, which it cannot do in a disk image (`/Volumes/…`) or where macOS runs a downloaded app it has not
 * moved, from a read-only copy (App Translocation).
 */
export const installProblem = (appPath: string): string | undefined =>
	appPath.startsWith("/Volumes/") || appPath.includes("/AppTranslocation/")
		? "Updates need Bark in Applications. Drag it there from the disk image and open it again."
		: undefined

/** Whether `url` is served from this machine: the only place `BARK_UPDATE_URL` may point a released Bark. */
export const isLoopback = (url: string) =>
	URL.canParse(url) &&
	["localhost", "127.0.0.1", "[::1]"].includes(new URL(url).hostname) &&
	["http:", "https:"].includes(new URL(url).protocol)

/**
 * Where Bark looks for updates: `BARK_UPDATE_URL` when set (a local feed, to try an update), else the
 * latest release's feed. `BARK_UPDATES=0` turns updates off, as `undefined`. Only a feed on this machine is taken
 * from the environment: anything that can set it cannot point Bark at someone else's builds.
 */
export const feedUrlOf = (env: Readonly<Record<string, string | undefined>>): string | undefined => {
	if (env.BARK_UPDATES === "0") return undefined
	const url = env.BARK_UPDATE_URL?.trim()
	return url === undefined || !isLoopback(url) ? DEFAULT_FEED_URL : url
}

/** The release asset an update downloads: the signed, notarized app, zipped with `ditto`. */
export const zipNameOf = (version: string) => `Bark-${version}-arm64.zip`

/**
 * The feed for a release, in Squirrel.Mac's JSON format: `currentRelease` and the one release it names.
 * The zip updates any older version, so older releases need no entry. `patches`, when there are any, are
 * beside `updateTo`: Squirrel and the Barks from before patches read past them.
 */
export const releasesFeed = (version: string, zipUrl: string, publishedAt: Date, notes: string) => {
	if (!isVersion(version)) throw new Error(`Not a release version: ${version}`)
	return {
		currentRelease: version,
		releases: [
			{
				version: version,
				updateTo: {
					version: version,
					// Squirrel's date formats have no fractional seconds (the Electron Bark reads this feed too).
					pub_date: publishedAt.toISOString().replace(/\.\d{3}Z$/, "Z"),
					notes: notes,
					// Squirrel reported this as the update's name, which the sidebar showed as its version.
					name: version,
					url: zipUrl,
				},
			},
		],
	}
}

/** Where a release's file is on GitHub. */
export const releaseFileUrl = (repo: string, version: string, name: string) =>
	`https://github.com/${repo}/releases/download/v${version}/${name}`

/** Where a release's zip is on GitHub. */
export const zipUrlOf = (repo: string, version: string) => releaseFileUrl(repo, version, zipNameOf(version))

/** The release asset that patches `from` into `version`. */
export const patchNameOf = (from: string, version: string) => `Bark-${version}-from-${from}-arm64.patch`

/** What GitHub says of the published releases. */
export const PublishedReleases = Schema.Array(
	Schema.Struct({ tag_name: Schema.String, draft: Schema.Boolean, prerelease: Schema.Boolean }),
)

/** How many releases back a release has patches from. Whoever is further behind downloads the zip. */
const PATCHED_RELEASES = 3

/**
 * The versions a release at `version` has patches from: the last few before it, and the last stable one,
 * which is what everyone runs who takes no betas.
 */
export const patchSources = (
	releases: typeof PublishedReleases.Type,
	version: string,
): ReadonlyArray<string> => {
	const before = releases
		.filter(({ tag_name, draft }) => !draft && tag_name.startsWith("v") && isVersion(tag_name))
		.map(({ tag_name, prerelease }) => ({ version: tag_name.slice(1), prerelease }))
		.filter((release) => compareVersions(release.version, version) < 0)
		.sort((a, b) => compareVersions(b.version, a.version))
	const stable = before.find(({ prerelease }) => !prerelease)
	return before
		.filter((release, index) => index < PATCHED_RELEASES || release === stable)
		.map((release) => release.version)
}

/** Whether a patch is worth its risk beside a zip of `zipSize` bytes: at most half of it, and not over the limit. */
export const worthPatching = (size: number, zipSize: number) => size <= MAX_PATCH && size * 2 <= zipSize

/** A feed as `releasesFeed` writes it, read back: only what an update needs of it. */
export const UpdateFeed = Schema.Struct({
	currentRelease: Schema.String,
	releases: Schema.Array(
		Schema.Struct({
			version: Schema.String,
			updateTo: Schema.Struct({ version: Schema.String, url: Schema.String }),
			/** Read apart (`PatchOffer`): patches this Bark cannot make sense of must not cost it the update. */
			patches: Schema.optionalKey(Schema.Unknown),
		}),
	),
})

/** The largest patch Bark downloads. A release offers none that is not much smaller than its zip. */
const MAX_PATCH = 256 * 1024 * 1024

/** A patch a feed offers: the one version it updates, where it is, its size in bytes and its SHA-256. */
export const PatchOffer = Schema.Struct({
	from: Schema.String,
	url: Schema.String,
	size: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: MAX_PATCH })),
	sha256: Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/)),
})
export type PatchOffer = typeof PatchOffer.Type

const decodePatches = Schema.decodeUnknownOption(Schema.Array(PatchOffer))

const FeedJson = Schema.fromJsonString(
	Schema.StructWithRest(
		Schema.Struct({
			currentRelease: Schema.String,
			releases: Schema.Array(
				Schema.StructWithRest(Schema.Struct({ version: Schema.String }), [
					Schema.Record(Schema.String, Schema.Unknown),
				]),
			),
		}),
		[Schema.Record(Schema.String, Schema.Unknown)],
	),
)

/** The feed `releasesFeed` wrote, as JSON, with `patches` beside its release's `updateTo` and nothing else changed. */
export const withPatches = (json: string, patches: ReadonlyArray<PatchOffer>) => {
	const feed = Schema.decodeSync(FeedJson)(json)
	const releases = feed.releases.map((release) =>
		release.version === feed.currentRelease ? { ...release, patches } : release,
	)
	return `${JSON.stringify({ ...feed, releases }, null, 2)}\n`
}

/** What a feed offers: the version it names, where its zip is, and a patch from the running version, if any. */
export interface OfferedUpdate {
	readonly version: string
	readonly url: string
	readonly patch?: PatchOffer
}

/** `address` as a URL to download from: over HTTPS, or from this machine when the feed is. */
const downloadUrl = (address: string, feedUrl: string) => {
	const url = URL.parse(address)
	return url !== null && (url.protocol === "https:" || (isLoopback(feedUrl) && isLoopback(url.href)))
		? url.href
		: undefined
}

/**
 * The update a feed read from `feedUrl` offers a Bark at `running`, or `undefined` when it offers none
 * newer. Its zip is downloaded over HTTPS, or from this machine when the feed is (a local feed, to try an
 * update).
 */
export const offeredUpdate = (
	feed: typeof UpdateFeed.Type,
	running: string,
	feedUrl: string,
): OfferedUpdate | undefined => {
	const release = feed.releases.find((each) => each.version === feed.currentRelease)
	if (release === undefined || !isVersion(release.updateTo.version)) return undefined
	if (compareVersions(release.updateTo.version, running) <= 0) return undefined
	const url = downloadUrl(release.updateTo.url, feedUrl)
	if (url === undefined) return undefined
	const offer = { version: release.updateTo.version, url }
	const patch = Option.getOrElse(decodePatches(release.patches), () => []).find(
		({ from }) => from === running,
	)
	const patchUrl = patch && downloadUrl(patch.url, feedUrl)
	return patch === undefined || patchUrl === undefined
		? offer
		: { ...offer, patch: { ...patch, url: patchUrl } }
}

/**
 * The running app's designated requirement, from what `codesign -d -r-` prints: the rule a new copy's
 * signature must meet (its identifier, and the same team's Developer ID), as Squirrel.Mac checked it.
 * `undefined` when there is none, as for an app signed ad hoc, which no update can match.
 */
export const designatedRequirementOf = (printed: string): string | undefined => {
	const line = printed.split("\n").find((each) => each.startsWith("designated => "))
	const requirement = line?.slice("designated => ".length).trim()
	return requirement === undefined || requirement === "" || requirement.startsWith("cdhash ")
		? undefined
		: requirement
}
