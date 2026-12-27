# Updates

As in Arc, Bark updates itself without asking. Half a minute after launch and every four hours it looks
for a newer release, quietly, and downloads it; then Arc's card waits at the sidebar's foot: **An update is
ready!**, **Click to restart**, by a heart with a download arrow cut out of it, which pops in as a ripple
grows from its edge. Both cards are Arc's: white fading across the theme, their words and glyphs in the
theme's own hue. Click it to relaunch into the
update (as **Restart to Update** in the Bark menu and the palette does), or leave it: the update installs
when Bark quits.

The first launch of a newer release shows Arc's other card there: **Bark updated!**, with stars twinkling round it,
**What's new** (the installed version’s notes at `barkbrowser.com/releases/<version>`) and **Star on GitHub** (Bark's repository). Both open
in a new tab, as an address typed there would, so a route in Air Traffic Control can send them to another
profile. Star on GitHub goes from the card once pressed, and no later card asks again. The card stays until
its ✕ is pressed, or the next update's replaces it; a downloaded update's card takes its place meanwhile.
Bark keeps the version it last ran as in `layout.json` to know, so a new install shows no card, and the first
release that keeps it tells a Bark that was already installed it was updated.
**Check for Updates…** (the Bark menu or the palette) looks at once and says at the sidebar's foot how it
went: checking, downloading, up to date (with the version running), or what went wrong. A quiet check that
fails says nothing and tries again later.

**Settings → About → Bark online** opens the [website](https://barkbrowser.com) or
[GitHub repository](https://github.com/Makisuo/bark) in a Little Arc, even after the update card is gone.
**Help → Bark Website** and **Help → Bark on GitHub** open them in a new tab, and so does typing
"website" or "github" in the palette.

## Beta updates

**Settings → About → Beta updates** lets you try new features early. Beta versions can be less reliable.
The switch starts off and applies to all profiles on this installation. Changing it checks for updates
right away in a packaged app. Turn it off to receive the next newer stable version. Bark keeps your
current version until then. An update already downloaded still installs on restart.

When enabled, Bark reads the recent public releases on GitHub without signing in. If the newest build is
a prerelease it uses that tag's feeds. Otherwise it checks stable. If discovery fails, a background check
still tries stable and a manual check reports the error. Stable users and local test feeds skip discovery.

## Update feeds

There is no update server: each release on [bark-releases](https://github.com/Makisuo/bark-releases)
carries a feed and the app, zipped, and Bark reads the latest stable release's feed
(`releases/latest/download/RELEASES.json`). Bark is for Apple Silicon only; releases before the Rune app
also carried `RELEASES-x64.json` for Intel Macs, which no newer release has. The feed is
in Squirrel.Mac's JSON format: `currentRelease` names the newest version, and the release of that version
names its zip (`scripts/pack-rune.sh` writes it, with `apps/shell/scripts/update-feed.ts`).

`apps/shell/src/macos/Updater.ts` downloads the zip when its version is newer than the running one, into
`~/Library/Caches/dev.bark.browser/Updates`, unpacks it with `ditto`, and installs it only if:

- its code signature is valid, deep and strict, and meets the running app's designated requirement
  (`codesign -R`): Bark's identifier, `dev.bark.browser`, signed with the same team's Developer ID. An app
  signed ad hoc, or not at all, has no such requirement and cannot update.
- its `CFBundleShortVersionString` is the version the feed promised.
- the zip came over HTTPS (or, with a local feed, from this machine).

### Patches

Most of an update is what is installed already, so the feed may offer patches beside the zip: each release's
`patches` names, for one older version each, a file, its size and its SHA-256. A Bark at exactly that version
downloads the patch instead of the zip. With no patch for its version it downloads the zip, and so do Barks
from before patches, which read past the list.

A patch (`apps/shell/src/update-patch.ts`) lists everything in the new app, with each file's mode and SHA-256,
and carries what changed, compressed with zstd against the installed file. The shell starts itself once more
(`--apply-update-patch`) to build the new app from it in the updates folder. It takes about 0.8 GB of memory for
a moment, nearly all of it for Chromium's 253 MB file, and gives it back as it exits. The installed app is only
read: what did not change is cloned from it, which takes no room on APFS. The new app must then be exactly what
the patch lists, down to modes and links, with nothing else in it. Quarantine flags do not
come along.

The feed and the patch are not trusted. A path or a link may not leave the app being built, and sizes are
bounded. The finished app goes through every check above, as an unpacked zip does: they decide what installs.

Anything in the way means the zip, in the same check and without a word to the person (the log says why): a
download that drops or stalls for 30 seconds, a changed, missing or locked file in the installed app, a patch that does
not fit, a signature that does not hold, less than 1.5 GB of memory or too little disk to spare, or a patch
that takes over two minutes. Each patch is tried once while Bark runs.

An app that reads patches says so with `BarkUpdatePatch` in its `Info.plist`, which is the format's number.

### Before the restart

After signature and version checks, a build that supports `--update-preflight` starts its shell once,
which has the native executable load Chromium's framework and run each helper app, and exits before opening
a profile or window. macOS checks an app's code the first time it runs, which takes seconds, so this moves
that cost before the update card appears. An update that waits runs its preflight again every four hours. A
build without that capability skips this step. Releases advertise `BarkUpdatePreflight` version 2.
Installers that only recognize version 1 skip preflight and use their regular installer, which already
opens the app through macOS.

**Restart to Update** aims to take little more than a second, with little to see: the window holds
still, and is the new Bark's. What happens meanwhile:

1. A stand-in, the old app's executable with `--hold`, has waited since the update was ready. It swaps the
   prepared app with the running one in one atomic exchange, and asks macOS to open the new Bark in the
   background. This needs both on one volume, and a new app that waits for the profile (`BarkUpdateOverlap`
   in its `Info.plist`).
2. The old window keeps its last frame, which the stand-in shows over it. The old Bark saves and quits, and
   the stand-in keeps the keyboard with Bark. Under the cover it takes a picture of each page on screen,
   which the new Bark shows while it loads them again.
3. The new Bark starts its shell and its window while the old one quits, and waits for the profile's lock
   (15 seconds at most). It draws its sidebar before it starts Chromium.
4. The stand-in fades once the new window has drawn, and no sooner than a second after the new window's
   process started. The Dock has a tile for a moment for each process of a restart, and a Bark that joined it
   among them got a second icon beside the one kept there. Nor can the window come first: the menu bar of an
   app that joins the Dock while it is in front stays another app's. The selected tab can finish loading while you
   use the sidebar. The new window takes the focus only if Bark still had it.

A restart that takes longer than half a second shows **Updating Bark…** over the window. With Reduce Motion
on, the message stays still and the stand-in goes without a fade.

If a question calls the quit off (a download, "Leave site?"), the stand-in ends the new Bark, puts the apps
back and goes. If macOS declines the launch, it puts the previous version back and opens that.

The regular installer, a script that waits for Bark to exit, handles other updates, including install on
quit. It stages a copy if the download is on another volume and puts the old app back if the second
rename fails. A restart that it cannot install opens the Bark that is there.

Only a packaged Bark updates, and only from where it can replace itself: run from the disk image (or where
macOS runs a downloaded app it has not moved), it says to move Bark to Applications, and in a folder it
cannot write to, it says so.

`BARK_UPDATE_URL` points Bark at a feed on this machine instead, to try an update
(`http://127.0.0.1:8000/RELEASES.json`); any other address is ignored. `BARK_UPDATES=0` turns updates off.

### From the Electron Bark

The Electron Bark (0.1.34 and earlier) reads the same `RELEASES.json`, and Squirrel.Mac's signature check
passes for the Rune app, which has the same identifier and team. So the first Rune release updates every
Electron install into the Rune app, in place. The Rune app keeps its profile in the same folder,
`~/Library/Application Support/Bark`, and reads the JSON files the Electron app wrote there with the same
shell code: the sidebar, profiles, themes, layout, boosts, history, the archive, closed tabs, downloads, live
folders and site permissions carry over.

**Sign-ins carry over too.** The Electron Bark kept each profile's cookies in a Chromium session in the same
folder: the default profile's in `Partitions/bark`, any other's in `Partitions/bark-<id>` (and the app's own
session, at the folder's top, with the default profile's). On the first launch, after the tabs are back,
the Rune app reads each of those `Cookies` databases from a copy, decrypts the cookies still good with the
key in the login keychain's "Bark Safe Storage" item (account "Bark Key", which Electron made), and sets
them in the profile of the same id, in Chromium, the browser's engine (its own cookies, under `Chromium/`,
encrypted with its own key, "Bark Chromium Safe Storage"). A Chromium page already open in such a profile
loads again, signed in. macOS asks once whether Bark may read the old item; the dialog names `security`,
the tool Bark asks with. It runs once (`electron-sign-ins.json` in the folder says how it went): when the
item is not there, macOS's question is refused, or its key opens none of the cookies, it ends with nothing
brought over and does not ask again. Cookies a site set inside another site's page (partitioned ones) are
left out, as in the Arc import. Imported cookies go into Bark's own cookie store too, which gives them to
WebKit (below).

**One cookie store for both engines.** Chromium and WebKit each keep a jar of their own, and Bark keeps the
one both are copies of: `cookies.sqlite` in each profile's folder (the default profile's in the top of the
folder, any other's in `profiles/<id>/`), each cookie encrypted with AES-256-GCM under a key in the login
keychain's "Bark Cookie Store" item, which Bark makes the first time. It is Bark's own item rather than
Chromium's "Bark Chromium Safe Storage": Chromium made that one, and macOS would ask whether Bark's shell
may read it. A private profile's store is in memory and gone when it closes, as its jars are; without the
keychain's key a store is in memory for the run, and the engines keep their cookies on disk meanwhile.

The first launch of this version seeds the store from both jars: Chromium's (the Electron Bark's sign-ins
among them) and what WebKit already had. On a cookie both have, Chromium's is kept. From then on, Bark reads
both jars and syncs them with the store (`content/cookie-sync.ts`):

- Before a WebKit page goes to a site, Bark syncs the site's cookies, and WebKit waits for it (3 seconds at
  most). That is every main-frame navigation: an address typed, a link, a server's or a page's redirect, a
  new tab, a window a page opens, and Peek. A subframe goes on at once: WebKit blocks another site's
  cookies in a frame anyway.
- Before a tab of either engine opens a page, or changes engine, Bark syncs the site's cookies.
- A second after a page of either engine finishes loading, or WebKit says its cookies changed (it does not
  for every store, and Chromium never does), every minute, and as a profile closes, Bark syncs all of them.

A sync takes each engine's changes into the store and then gives each jar the store's cookies, replacing
the jar's other values (`content/cookie-store.ts`). Engines do not say when a cookie changed, so Bark compares
each jar with what it last saw of it, and a change counts from when Bark reads it: **the last writer wins**.
When both engines changed the same cookie since the last sync, the engine a page is about to load in wins,
and on a tab moving to the other engine, the engine it leaves. A cookie a site deletes or lets expire in
either engine (a sign-out) is deleted in the store, which keeps a tombstone for 30 days, and from the other
engine: it is not written back from the other engine's copy. A cookie an engine refuses (one it judges
invalid) is not taken for a sign-out. WebKit forgets session cookies (those with no expiry) when it quits,
which is no sign-out either: the store gives them back. Clearing a site's data, or all browsing data,
clears the store's cookies for it first, so no sync brings them back. Cookies set in another site's page
(partitioned ones) are not kept in the store where the engine says which they are: WebKit does, and CEF's
cookie API does not.

What sites kept in their own storage does not carry over: `Local Storage`, IndexedDB, service workers and
caches stay in the Electron sessions' folders, and a site that keeps its sign-in there rather than in a
cookie asks again. They would have to be in Chromium's profile folder before Chromium opens it, which it
does as the first tabs come back. The Electron Bark's files (`Cookies`, `Local Storage`, `Partitions`,
caches, `Extensions`) are neither changed nor removed. While an Electron Bark still runs on the folder (its
`SingletonLock` names a live Electron process), the Rune app refuses to open it and says why, rather than
both writing the same files.
