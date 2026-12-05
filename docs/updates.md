# Updates

As in Arc, Bark updates itself without asking. Half a minute after launch and every four hours it looks
for a newer release, quietly, and downloads it; then **Restart to Update**, with the new version, waits at
the sidebar's foot. Click it to relaunch into the update, or leave it: the update installs when Bark quits.
**Check for Updates…** (the Bark menu or the palette) looks at once and says at the sidebar's foot how it
went: checking, downloading, up to date (with the version running), or what went wrong. A quiet check that
fails says nothing and tries again later.

It is Electron's `autoUpdater` (Squirrel.Mac, `apps/shell/src/updater.ts`) reading a static feed, so there is
no server: each release on [bark-releases](https://github.com/Makisuo/bark-releases) carries a feed in
Squirrel's JSON format and the app zipped, for each arch, and Bark reads the latest release's feed for its own
(`releases/latest/download/RELEASES.json` on Apple Silicon, `RELEASES-x64.json` on Intel). Windows and Linux
read electron-updater's `latest*.yml` from the same folder. Squirrel installs a zip only if its code signature matches the
running app's. Only a packaged Bark updates, and only from where it can replace itself: run from the disk
image (or where macOS runs a downloaded app it has not moved), it says to move Bark to Applications.
