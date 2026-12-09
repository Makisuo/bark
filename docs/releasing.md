# Releasing

Release from GitHub, with the **Release** workflow: `BARK_RELEASE_NOTES_FILE=notes.md bun run release 0.1.2`
starts it (`scripts/release.sh`, after checking the version is new and newer than the latest release's), as
do Actions ▸ Release ▸ Run workflow and `gh workflow run release.yaml -f version=0.1.2 -f notes="$(cat notes.md)"`.
It commits the version to `main` and tags `v0.1.2`, packs the Mac app for Apple Silicon and Intel on macOS
runners (`scripts/pack-mac.sh`) and the Windows and Linux builds (`.github/workflows/desktop-builds.yaml`,
`apps/shell/scripts/package.ts`), and publishes them all as one release on
[bark-releases](https://github.com/Makisuo/bark-releases), only once every platform's build and update feed
is there: the release becomes the latest one, whose feeds every installed Bark reads. The same notes then
go out as a release on this repo too, without the files, linking to the downloads. The notes are for
Bark's users, not a list of commits: write what changed in Markdown. Then deploy barkbrowser.com,
whose downloads link to that release, with `bun run deploy` in `apps/web` (signed in to Wrangler). The
secrets it needs are listed at the top of `.github/workflows/release.yaml`. If a later job fails, fix it and
run the workflow again for the same version: it finds the tag it pushed and builds that, rather than bumping
again.

Beside each file named for its version, a release carries the installers under names without it, which
`https://github.com/Makisuo/bark-releases/releases/latest/download/<name>` always serves from the latest
release: `Bark-mac-arm64.dmg`, `Bark-mac-x64.dmg`, `Bark-windows-x64.exe`, `Bark-linux-x64.AppImage`,
`Bark-linux-arm64.AppImage`, `Bark-linux-x64.deb` and `Bark-linux-arm64.deb`. `SHA256SUMS` lists the SHA-256
of every file. `ASSET_NAMES` in `apps/web/src/release.ts` is `"Stable"`, so primary site downloads always
reach the latest release; redeploy `apps/web` after a release to refresh the shown version and portable
`.zip`/`.tar.gz` links.

On the Mac, the app's code is packed into `app.asar` (the haptics helper and the Picture in Picture addon
beside it, unpacked), Electron's fuses are flipped (`apps/shell/scripts/fuses.ts`: no `ELECTRON_RUN_AS_NODE`,
`NODE_OPTIONS` or `--inspect`, only the `app.asar` whose hash the signed Info.plist carries, and cookies
encrypted on disk), castLabs EVS VMP-signs the castLabs Electron (`+wvcus`) bundle for Widevine DRM, and
then it is signed with the Developer ID Application identity and the hardened runtime (re-signing
`Bark Helper.app` with `com.apple.security.cs.disable-library-validation` so Google's Widevine CDM loads),
notarized and stapled. The Windows and Linux builds get the same asar and fuses from electron-builder;
Windows builds are also VMP-signed with castLabs EVS when `EVS_*` secrets are set. The app carries the
`bark` command line tool, signed on its own with the JIT entitlements its Bun runtime needs
(`apps/cli/entitlements.plist`) and skipped by the app's signing, which would sign it again without them.
The Windows build is signed with Azure Trusted Signing when its secrets are set, and then installs only
updates signed by the same publisher; without them it is released unsigned, with a warning on the run.

To pack the Mac app on a Mac without releasing anything, `bun run release 0.1.2 --dry-run` (add
`--arch x64` for Intel) builds it at that version, signs it with the keychain's Developer ID Application
identity, and stops at the signed DMG, with the zip (of the signed app, not notarized) and the feed beside it
in `release/`. Nothing is ever published from a Mac.

`release-repo/` holds the public releases repo's own files (its README, SECURITY.md, issue templates and
license), to copy there when they change.

To try an update, package two versions as the dry run does, zip the newer one with
`ditto -c -k --sequesterRsrc --keepParent`, write a feed naming the zip at a local URL, serve both
(`python3 -m http.server`), and open the older Bark from outside a disk image with
`BARK_UPDATE_URL=http://localhost:8000/RELEASES.json`.

## The installer

`apps/shell/scripts/dmg/make-dmg.sh <Bark.app> <out.dmg>` packs a built and signed Bark.app into a disk
image dressed like the intro: grainy paper with its colour in the corners and an ink arrow from Bark to
Applications. The background is `background.html` next to it, rendered at 1x and 2x with Google Chrome. It
uses the intro's light paper, since Finder draws the icons' names in black over a background image.
