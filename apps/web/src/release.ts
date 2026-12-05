/**
 * The release the page offers, and where Bark's public releases are. Each platform's files are named in
 * `downloads.ts`.
 *
 * The version is the one in the shell's `package.json`, which the Release workflow tags and publishes on
 * the public releases repo. A link to that version's release goes stale when a newer one ships before the
 * site is built again, and is a 404 when the version was bumped but its release failed. A release that
 * also carries each file under a name without the version (`ASSET_NAMES`) is reached through
 * `releases/latest/download/<name>`, which always means the newest release, so the page needs no
 * rebuilding at all.
 */
import shell from "../../shell/package.json" with { type: "json" }

export const VERSION = shell.version

const RELEASES_REPO_URL = "https://github.com/Makisuo/bark-releases"

/** Every release, each with what changed in it: the changelog. */
export const RELEASES_URL = `${RELEASES_REPO_URL}/releases`

/** Where to report a problem or ask a question, in public. */
export const ISSUES_URL = `${RELEASES_REPO_URL}/issues`

/** The names a release's files go by: with the version in them, or without. */
export type AssetNames = "Versioned" | "Stable"

/**
 * Which names the download links use. `Versioned` until the Release workflow uploads each file a second
 * time without its version (`Bark-mac-arm64.dmg`, `Bark-windows-x64.exe`…; see the README's Releasing),
 * from the first release the current Release workflow publishes, then `Stable`, which links to whichever
 * release is latest.
 */
export const ASSET_NAMES: AssetNames = "Versioned"

/** Where the page lives, which its head names as canonical and the picture shared with a link is under. */
export const SITE_URL = "https://barkbrowser.com/"

/** The privacy policy, as `@bark/protocol`'s `PRIVACY_URL` names it for the app. */
export const PRIVACY_PATH = "privacy"
