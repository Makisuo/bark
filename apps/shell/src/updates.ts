/**
 * The pure part of Bark's updates (`updater.ts` runs them): how the state moves with what the updater
 * reports, versions, where Bark looks, how this copy of Bark can update, and the Mac's feed
 * `scripts/pack-mac.sh` writes.
 *
 * Every feed is a static file uploaded with each release to the public releases repo and read from its
 * latest release, so no server of our own is needed:
 *
 * - On the Mac, `RELEASES.json` (Apple Silicon) or `RELEASES-x64.json` (Intel) in Squirrel.Mac's JSON format (`serverType: "json"`). Squirrel reads
 *   `currentRelease`; when it is not the running version and not older, it downloads the zip that
 *   `releases[].updateTo.url` of that version names, checks its code signature against the running app's,
 *   and installs it when Bark quits.
 * - On Windows and Linux, electron-updater's `latest.yml`, `latest-linux.yml` and
 *   `latest-linux-arm64.yml`, which electron-builder writes beside the builds (`scripts/package.ts`). It
 *   downloads the installer, AppImage or .deb they name, checks its SHA-512, and installs it when Bark quits.
 */
import type { UpdateState, UpdateStatus } from "@bark/protocol"
import { Match } from "effect"

/** Where Bark's releases are published (`.github/workflows/release.yaml`). */
const RELEASES_REPO = "Makisuo/bark-releases"
/** The latest release's assets: GitHub redirects `latest/download` to the newest release's. */
const LATEST = `https://github.com/${RELEASES_REPO}/releases/latest/download`

/**
 * The Mac's feed among a release's assets, one per arch, since Squirrel.Mac downloads the zip the feed
 * names and the Apple Silicon and Intel apps are two zips. Apple Silicon's keeps the name it always had,
 * which the Bark already installed reads.
 */
const feedFileOf = (arch: string) => (arch === "x64" ? "RELEASES-x64.json" : "RELEASES.json")

/** The latest release's feed, for Apple Silicon (and the folder Windows' and Linux's feeds are read from). */
export const DEFAULT_FEED_URL = `${LATEST}/${feedFileOf("arm64")}`

/** What the updater (Squirrel.Mac, or electron-updater on Windows and Linux) reports, and the timer that clears a finished message. */
export type UpdateEvent =
	| { readonly _tag: "CheckStarted"; readonly manual: boolean }
	| { readonly _tag: "Available" }
	| { readonly _tag: "NotAvailable" }
	| { readonly _tag: "Downloaded"; readonly version: string }
	| { readonly _tag: "Failed"; readonly message: string }
	/** A finished check's message (up to date, failed) has been shown long enough. */
	| { readonly _tag: "Dismissed" }

const busy = (status: UpdateStatus) => status._tag === "Checking" || status._tag === "Downloading"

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
				status: busy(state.status) ? state.status : { _tag: "Checking" as const },
				manual: manual || (busy(state.status) && state.manual),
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
				busy(state.status) ? state : { ...state, status: { _tag: "Idle" as const }, manual: false },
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

/**
 * Why this copy of Bark cannot update itself, or `undefined` if it can. Squirrel replaces the app where it
 * is, which it cannot do in a disk image (`/Volumes/…`) or where macOS runs a downloaded app it has not
 * moved, from a read-only copy (App Translocation).
 */
export const installProblem = (appPath: string): string | undefined =>
	appPath.startsWith("/Volumes/") || appPath.includes("/AppTranslocation/")
		? "Updates need Bark in Applications. Drag it there from the disk image and open it again."
		: undefined

/**
 * How this copy of Bark updates itself, from where it runs:
 *
 * - `Squirrel`: the Mac app, with Electron's own `autoUpdater`.
 * - `Nsis`: Windows, installed by the installer, which electron-updater runs again, silently, to update.
 * - `AppImage`: Linux, run as an AppImage (which sets `APPIMAGE`), replaced with the new one.
 * - `Deb`: Linux, installed from the .deb (electron-builder leaves `resources/package-type` saying so),
 *   which electron-updater installs with `pkexec`, asking for the password.
 * - `Cannot`: a copy that has nothing to update with, and what to tell the user.
 */
export type UpdateRoute =
	| { readonly _tag: "Squirrel" }
	| { readonly _tag: "Nsis" }
	| { readonly _tag: "AppImage" }
	| { readonly _tag: "Deb" }
	| { readonly _tag: "Cannot"; readonly message: string }

/** What `routeOf` needs to know about where Bark runs. */
export interface Installation {
	readonly platform: NodeJS.Platform
	/** Where an AppImage runs from (its `APPIMAGE`), if Bark is one. */
	readonly appImage: string | undefined
	/** What `resources/package-type` says, if electron-builder left one. */
	readonly packageType: string | undefined
	/** Whether the Windows installer's uninstaller sits beside Bark, so it was installed, not unzipped. */
	readonly installed: boolean
}

const DOWNLOAD_INSTEAD = "Download the new version from barkbrowser.com."

/** How this copy of Bark updates itself (`UpdateRoute`). */
export const routeOf = (where: Installation): UpdateRoute => {
	if (where.platform === "darwin") return { _tag: "Squirrel" }
	if (where.platform === "win32")
		return where.installed
			? { _tag: "Nsis" }
			: { _tag: "Cannot", message: `The portable Bark does not update itself. ${DOWNLOAD_INSTEAD}` }
	if (where.platform === "linux") {
		if (where.appImage !== undefined && where.appImage !== "") return { _tag: "AppImage" }
		if (where.packageType === "deb") return { _tag: "Deb" }
		return {
			_tag: "Cannot",
			message: `Bark updates itself as an AppImage or from the .deb, not from the tarball. ${DOWNLOAD_INSTEAD}`,
		}
	}
	return { _tag: "Cannot", message: `Bark does not update itself here. ${DOWNLOAD_INSTEAD}` }
}

/**
 * The folder electron-updater reads `latest*.yml` from: the one the feed is in, so `BARK_UPDATE_URL`
 * names one place for every platform (a local folder serving `RELEASES.json` and the `latest*.yml`).
 */
export const feedFolderOf = (feedUrl: string): string => new URL(".", feedUrl).href

/** The message Squirrel.Mac gives when the app is on a read-only volume. */
export const isReadOnlyError = (message: string) => /read-only volume/i.test(message)

/** Whether `url` is served from this machine: the only place `BARK_UPDATE_URL` may point a released Bark. */
const isLoopback = (url: string) =>
	URL.canParse(url) &&
	["localhost", "127.0.0.1", "[::1]"].includes(new URL(url).hostname) &&
	["http:", "https:"].includes(new URL(url).protocol)

/**
 * Where Bark looks for updates: `BARK_UPDATE_URL` when set (a local feed, to try an update), else the
 * latest release's feed for the arch Bark is built for (`process.arch`: an Intel Bark under Rosetta stays
 * an Intel Bark). `BARK_UPDATES=0` turns updates off, as `undefined`. Only a feed on this machine is taken
 * from the environment: anything that can set it cannot point Bark at someone else's builds.
 */
export const feedUrlOf = (
	env: Readonly<Record<string, string | undefined>>,
	arch: string,
): string | undefined => {
	if (env.BARK_UPDATES === "0") return undefined
	const url = env.BARK_UPDATE_URL?.trim()
	return url === undefined || !isLoopback(url) ? `${LATEST}/${feedFileOf(arch)}` : url
}

/** The release asset Squirrel downloads: the signed, notarized app, zipped with `ditto`. */
const zipNameOf = (version: string, arch: string) => `Bark-${version}-${arch}.zip`

/**
 * The feed for a release, in Squirrel.Mac's JSON format: `currentRelease` and the one release it names.
 * Squirrel downloads the whole app whatever version it runs, so older releases need no entry.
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
					// Squirrel's date formats have no fractional seconds.
					pub_date: publishedAt.toISOString().replace(/\.\d{3}Z$/, "Z"),
					notes: notes,
					// Squirrel reports this as the update's name, which the sidebar shows as its version.
					name: version,
					url: zipUrl,
				},
			},
		],
	}
}

/** Where a release's zip for `arch` is on GitHub. */
export const zipUrlOf = (repo: string, version: string, arch: string) =>
	`https://github.com/${repo}/releases/download/v${version}/${zipNameOf(version, arch)}`
