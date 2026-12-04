/**
 * The release the page offers: the version in the shell's `package.json`, which `scripts/release.sh`
 * tags and publishes on the public releases repo, where each platform's files are (`downloads.ts`).
 */
import shell from "../../shell/package.json" with { type: "json" }

export const VERSION = shell.version

export const RELEASES_URL = "https://github.com/Makisuo/bark-releases/releases"

/** Where the page lives, which its head names as canonical and the picture shared with a link is under. */
export const SITE_URL = "https://barkbrowser.com/"
