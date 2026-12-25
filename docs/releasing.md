# Releasing

Bark ships as one Mac app, `Bark.app`, for Apple Silicon (there is no Intel app), signed with the Developer ID of team
`S6GNBR7Z39`, notarized, and published on [bark-releases](https://github.com/Makisuo/bark-releases/releases)
with the update feed Bark reads ([Updates](updates.md)). `release-repo/` holds that repo's README, license
and security policy.

## Cutting a release

```sh
BARK_RELEASE_NOTES_FILE=notes.md scripts/release.sh 0.2.0          # stable
BARK_RELEASE_NOTES_FILE=notes.md scripts/release.sh 0.2.0 --beta   # beta, a prerelease
BARK_RELEASE_NOTES_FILE=notes.md scripts/release.sh 0.2.0 --beta --ref some-branch   # a beta of a branch
```

`scripts/release.sh` checks the version is newer than every published release, stable and beta alike (one
sequence for both channels), then starts the Release workflow (`.github/workflows/release.yaml`) on `main`, or for a beta on the branch
`--ref` names (pushed to origin), whose own workflow then runs; a stable release is always `main`'s.
The workflow bumps `apps/shell/package.json` and tags the version (a stable release also pushes the bump to
`main`), packs, signs and notarizes the app on a macOS runner, and
publishes the release with every file only once they are all there:

| File                                      | What it is                                                       |
| ----------------------------------------- | ---------------------------------------------------------------- |
| `Bark-<version>-arm64.dmg`                | the notarized installer                                          |
| `Bark-mac-arm64.dmg`                      | the same, under a name `releases/latest/download/` always serves |
| `Bark-<version>-arm64.zip`                | the notarized app, stapled, which updates download               |
| `RELEASES.json`                           | the update feed                                                  |
| `Bark-<version>-from-<older>-arm64.patch` | what an update from `<older>` downloads instead of the zip       |
| `SHA256SUMS`                              | every file's SHA-256                                             |

The Patches job makes the patches ([Updates](updates.md#patches)) with
`apps/shell/scripts/release-patches.ts`: from the last three releases and the last stable one, of those whose
Bark reads patches (`BarkUpdatePatch`). It applies each one and compares the result with the release, and leaves
out one over half the zip's size. If anything there fails or takes too long, the release goes out with the
patches that were done, or none, and the run has a warning.

That job runs the repo's code, so it has no secrets. The Publish job, which has the token, runs none: it takes
the installer, the zip and the feed from the macOS job's own artifact, by its id, adds the patches by name and
works out itself what the feed says of them. `apps/shell/scripts/release-patches.test.ts` and
`release-publish.test.ts` run the steps of both, taken from the workflow file.

Deploy barkbrowser.com from `main` after each stable or beta release with `bun run deploy` in `apps/web`.
This refreshes the archive and publishes the version page that **What’s new** opens. See [the site](site.md).

The workflow needs these repository secrets: `MAC_CERTIFICATE_P12` and `MAC_CERTIFICATE_PASSWORD` (the
Developer ID Application certificate with its key, exported as .p12 and base64-encoded), `ASC_KEY_P8`,
`ASC_KEY_ID` and `ASC_ISSUER_ID` (an App Store Connect API key, for notarizing) and `BARK_RELEASES_TOKEN`
(a token that can write releases on bark-releases). `EVS_ACCOUNT_NAME` and `EVS_PASSWD`, a castlabs EVS
account, are optional: with them the app is VMP-signed for Widevine ([VMP](#vmp-for-widevine)), and without
them the run says it was not. `BARK_GOOGLE_API_KEY` is optional too: a key for Safe Browsing's list updates
([Safe Browsing](#safe-browsing)), which Bark ships without for now.

## Packing on a Mac

```sh
scripts/release.sh 0.2.0 --dry-run   # at a given version, signed, not notarized
scripts/pack-rune.sh [--dry-run]     # at apps/shell/package.json's version
```

Both leave in `release/` the installer, the update zip, the feed, and the app itself
(`Bark-<version>-arm64.app`) to try. `--dry-run` signs everything with the keychain's Developer ID
Application identity (or `BARK_SIGN_IDENTITY`) and notarizes nothing. Without it the script notarizes with
`ASC_KEY_PATH`, `ASC_KEY_ID` and `ASC_ISSUER_ID` when they name an API key, and with the `asc` tool's saved
sign-in otherwise. It needs an Apple Silicon Mac, Xcode 26 or later (the icon is an Icon Composer
document), Rust, Bun and Google Chrome (which renders the installer's background). The shell's build
downloads the Chromium Embedded Framework (`cef_macos_aarch64` in `apps/shell/dist/rune/cef`) and builds
against it, but the app carries [Bark's build of it](#barks-build-of-cef) when there is one.

## Bark's build of CEF

Stock CEF has no H.264 or AAC, and none of Bark's patches (`chromium/patches`: `cef-series` to CEF,
which makes Bark's pages Chrome's own tabs so extensions work in full ([Extensions](extensions.md)), and the
patches to Chromium that `chromium/patches/series` lists, in its order). `scripts/build-cef.sh`
builds CEF with both, at the commit and on the Chromium the manifest names
([Chromium embedder](chromium-embedder.md)), and

```sh
scripts/package-cef.sh --upload
```

packs its framework, flat as stock CEF's is, as `bark-cef-<cef>-arm64.tar.xz`, records its SHA-256 and the
Chromium it is built on (`chromium`, which the [engine security check](#engine-security) reads) in
`chromium/cef-build.json` and puts it on the release of this repo that the manifest's `tag` names. Commit the
manifest. `scripts/pack-rune.sh` (so the Release workflow, and a dry run) packs that framework in place of
the stock one (`scripts/fetch-cef.sh`, which checks its SHA-256, that it is the version the manifest names, that
the stock one is the `cef` crate's and that it has the patches); when the manifest has no build, it packs the
stock one and warns.
`BARK_CEF=stock` packs the stock one anyway. A build of other patches goes under a new tag: a tag's files
are never replaced, so an old release can be packed again as it was. When the manifest moves to another CEF,
build, package and upload it before releasing. The `cef` crate may stay on an older CEF, whose API the new one
still has ([Chromium embedder](chromium-embedder.md#building-cef-with-codecs)); the manifest's `crate` says so.

## Engine security

Chromium fixes security bugs only in its newest builds, so a release ships a CEF built on a Chromium with
every Critical and High security fix Chrome stable has shipped:

```sh
bun apps/shell/scripts/engine-security.ts           # the engine, Chrome stable and each recent fix
bun apps/shell/scripts/engine-security.ts --check   # exits 1 when it lacks a Critical or High one (scripts/release.sh)
```

It reads the builds Mac stable is serving (Google's version history; stable is the newest build at least
10 % of Macs get, so an early rollout is not taken for it), the security fixes each "Stable Channel Update for
Desktop" post on Chrome Releases lists, and Chromium's commit messages for the tags involved (commits only,
cached in `~/.cache/bark/chromium-log.git`). Blogger's feed gives the newest 50 posts, about four weeks of
stable, beta, dev and ChromeOS updates, so a fix posted before then is not read: an engine that old is behind
stable anyway. A fix is in the engine when the post's build is on the engine's branch and not newer than it, or,
when the post's build is on another branch, when every main revision of its commits there (a fix can take
several, or be reverted and landed again) either landed before the engine's branch left main or was merged into
the engine's tag; a fix with no main revision counts when a commit of the engine's tag names its bug. A merge
counts by the main revision it was cherry-picked from, whatever bug it names, until the branch reverts it. A patch in
`chromium/patches/series` counts too when it carries Chromium's commit
with its `Bug:` line kept in the header. A fix outside `chromium/src` (V8, Skia, ANGLE, Dawn) is counted when
the engine was tagged after the post, and is "not verifiable" before then. It compares fixes, not version
numbers: by version, an engine on the newer Beta 159 would pass while lacking stable 158's critical
CVE-2026-134401.

`--check` exits 1 when the engine lacks a Critical or High fix or cannot be shown to have one, and 3 when Google
or Chromium's git could not be read (which says nothing of the engine). A missing Medium or Low fix, an engine
only older than stable, or a newer build on an early rollout opens the issue below but lets a release go. The Release workflow runs it on the branch it releases,
before it tags; `scripts/release.sh` runs it first on `origin/<ref>`'s engine, so it says so before the workflow
starts. Both always print the report. With `allow_old_engine` (`BARK_ALLOW_OLD_ENGINE=1` for `scripts/release.sh`,
which passes it on) a failure lets the release through, and the release notes get a line saying it was made past
the check. It is off by default, so a failure stops the release unless `BARK_ALLOW_OLD_ENGINE=1` is given (`true`
and `yes` count too; anything else is off).
`BARK_ENGINE_SECURITY_DATA=<dir>` reads saved copies of Google's data and Chromium's tags and logs instead
(`apps/shell/src/fixtures/engine-security`, which the script's test runs on). Every hour the Engine updates workflow (`.github/workflows/engine-updates.yaml`) runs it with `--issue`,
which opens one "Chromium engine update available" issue naming the missing CVEs (a table of the Critical and
High ones, counts of the rest, within GitHub's 65,536-character limit), their severity and the build to move to, and updates it (with a comment) when a new fix or build appears. Close it once a release ships the
new CEF.

To move: name the CEF branch for that Chromium in `chromium/cef-build.json` (`cefBranch`, `cefCommit`), and the
Chromium tag itself (`chromiumCheckout`) when CEF's own pin is older; CEF has a branch for some Chromium
branches only, so a fix may mean the next milestone. Take the `cef` crate release for that CEF, or keep the older
crate and name it in `crate`. Then rebase the patches, `scripts/build-cef.sh` and `scripts/package-cef.sh --upload` under a
new tag. A single fix can instead ride on the current build as a patch.

## Safe Browsing

Chromium's phishing, malware and unwanted-download lists come from Google's Safe Browsing API, which needs an
API key. Bark ships none for now (decided 16 Dec 2026; the follow-up below comes first): without one Bark's Chromium asks Google for no list updates
(`chromium/patches/safe-browsing.patch`), so Safe Browsing has only what it keeps locally, and dangerous pages
load without a warning. Its file type policies (which downloads are dangerous) still update, as a component
([Chromium in Rune](rune-chromium.md#googles-services-and-security-updates)).

With a key, `BARK_GOOGLE_API_KEY=<key> scripts/pack-rune.sh` writes it to Info.plist as `BarkGoogleAPIKey`,
and the launcher hands it to Chromium as `GOOGLE_API_KEY` (one already set wins, for testing). Never commit
it: it is the Release workflow's `BARK_GOOGLE_API_KEY` secret. The key ships inside the app, so anyone can read
it: restrict it to the Safe Browsing API. Every copy of Bark then shares its quota (10,000 list updates a day),
so Bark's build waits at least a day between updates while it runs (the same patch; Chrome asks every ~30
minutes), and a new phishing site can take up to a day to be blocked. Each launch still asks once, a few
minutes after it starts. **Follow-up before a key ships:** a patch that skips that launch update while the lists
on disk are less than a day old; without it a Bark relaunched many times a day uses the quota up. The key's
plumbing (`BARK_GOOGLE_API_KEY`, `BarkGoogleAPIKey`, the launcher) stays in place, unset. The Safe Browsing API is for
non-commercial use; Google's commercial service, Web Risk, has its own protocol, which Chromium would need
patching for.

## Trying a packed app

Try a packed app with a profile of its own, so it neither takes nor changes the one in Application Support,
and quit any installed Bark first (both are `dev.bark.browser` to macOS):

```sh
BARK_PROFILE_DIR=$(mktemp -d) release/Bark-0.2.0-arm64.app/Contents/MacOS/Bark
```

## What is in Bark.app

```
Contents/
  Info.plist                    dev.bark.browser; http and https links; HTML and XHTML files (Viewer);
                                what macOS says when a page asks for the camera, microphone, location
                                or Bluetooth, or is on the local network
  embedded.provisionprofile     the Developer ID profile (apps/shell/macos/Bark.provisionprofile) for
                                Touch ID passkeys' keychain group and Apple's passkey capability
  MacOS/Bark                    the bundle executable: runs the launcher (apps/shell/native/macos/Launcher.swift)
                                when opened by macOS, and Rune + Chromium's browser process when started
                                by bark-shell (`BARK_RUNE_NATIVE=1`)
  Frameworks/libBarkNative.dylib  its Swift half
  Frameworks/Chromium Embedded Framework.framework
                                Chromium (CEF 160), which Bark loads at run time
  Frameworks/Bark Helper.app, Bark Helper (GPU).app, (Renderer).app, (Plugin).app, (Alerts).app
                                Chromium's other processes, one small executable in each
                                (apps/shell/native/chromium/helper)
  Resources/app/bark-shell      the shell, compiled ahead of time with Bun, with its helpers, the
                                intro's sound and grain beside it
  Resources/bark                the command line tool (apps/cli), which Install Command Line Tool… links
  Resources/dock-icons/         the app icons' pictures for the Dock
  Resources/Assets.car, Bark.icns  the icon, for macOS 26 and for older macOS
```

The app is about 566 MB on disk and its update zip about 231 MB (arm64), of which Chromium is 340 MB and
135 MB: without it they were about 226 MB and 97 MB.

Bark is two processes: the shell, a Bun executable compiled ahead of time (`apps/shell/scripts/rune.ts`), and the native window (`Contents/MacOS/Bark` with `BARK_RUNE_NATIVE=1`) it starts and keeps
up, starting it again if it crashes. When macOS opens `Contents/MacOS/Bark` directly, it runs the launcher (`Launcher.swift`), which takes the link or file that
opened Bark, hands it to the shell (`BARK_LAUNCH_LINKS`), and leaves once the window's process is up. macOS would hold the window to the launcher, and refuse it the
local network once the launcher had gone, whatever the person allowed: so the shell starts it with
`BARK_OWN_APP=1`, and it becomes its own app first (`OwnApp.swift`). The shell knows it runs from an app when
it is `Bark.app/Contents/Resources/app/bark-shell`, and then reads the version `scripts/rune.ts` baked in,
reports usage when the person agreed to, keeps its profile in `~/Library/Application Support/Bark` and
updates itself.

Everything is signed inside out with the hardened runtime and a timestamp. `Bark.app` carries
`apps/shell/macos/Bark.entitlements` (camera, microphone, location, Bluetooth) plus the WebAuthn keychain
group (and Apple's browser passkey entitlement when granted) from `apps/shell/macos/Bark.provisionprofile`.
`bark-shell` carries Bun's JIT entitlements, as `bark` does (`apps/shell/macos/shell.entitlements`). `bark`
carries Bun's JIT entitlements (`apps/cli/entitlements.plist`). WebKit's pages run in WebKit's own processes, which
need nothing of the app. Chromium's run in the helpers, each signed on its own: `Bark Helper
(Renderer)` with `allow-jit`, for V8 (`apps/shell/macos/helper-renderer.entitlements`), `Bark Helper
(GPU)` with `allow-jit`, for SwiftShader (`helper-gpu.entitlements`), the plain `Bark Helper`, which
runs the utility processes (the network, storage and audio services, and Widevine's CDM), with
`disable-library-validation` alone (`helper.entitlements`), since the CDM is Google's library, signed by
Google's team, and the rest, the GPU process when SwiftShader is off among them, with nothing. None needs
`allow-unsigned-executable-memory`, and the others load only the framework, signed with the app. The
framework and its `Libraries/` are signed too, before the helpers.

Chromium finds the helpers by the name of the executable that starts it (CEF's rule), which is why they are
`Bark Helper`: Chromium takes a renderer's helper, and the GPU process's when SwiftShader may run,
from that name by adding ` (Renderer)` or ` (GPU)`, and a path given to it instead would run every kind
from one helper. Each helper enters Chromium's sandbox before it
loads the framework (`libcef_sandbox.dylib`), and is `LSUIElement`, so none shows in the Dock. In Bark.app
Chromium keeps its cookie key in the login keychain as "Bark Chromium Safe Storage". An item the signed app
made it reads without asking, also after an update (the item trusts the Developer ID and `dev.bark.browser`'s
identifier); an item something else made, such as an older workspace build, asks the person once.
`Contents/MacOS/Bark` is signed with the app's identifier, `dev.bark.browser`: it is Chromium's browser
process, which starts the extensions' native messaging hosts, and 1Password's host trusts the browser that
started it by that identifier, matched against the app the person allowed in 1Password's Settings ›
Browser. (Bark 0.1.40 and earlier signed it as `bark-rune`, so the first update past them may ask
once for the keychain item.) The bare executable of a workspace run uses a stand-in key instead.

## Apple's browser passkey capability

Passkeys from iCloud Keychain and Apple Passwords need the managed capability
[`com.apple.developer.web-browser.public-key-credential`](https://developer.apple.com/documentation/bundleresources/entitlements/com.apple.developer.web-browser.public-key-credential).
macOS kills an app at launch that claims it without a provisioning profile that grants it, so
`scripts/profile-entitlements.sh` (run by `scripts/pack-rune.sh`) claims it only when
`apps/shell/macos/Bark.provisionprofile` does, and the pack says which. To turn it on:

1. The Account Holder of an **organization's** Apple Developer account asks for it with
   [Apple's form](https://developer.apple.com/contact/request/macos-browsers-passkeys/). Apple does not take
   the request from an individual membership.
2. Once granted, enable it on the `dev.bark.browser` App ID, generate the Developer ID profile again with the
   same Developer ID Application certificate, and replace `apps/shell/macos/Bark.provisionprofile`. Check that
   `security cms -D -i apps/shell/macos/Bark.provisionprofile` lists it under `Entitlements`.
3. Rebuild CEF if `chromium/cef-build.json` names one from before `passkeys.patch` gave Chrome's iCloud
   Keychain authenticator Bark's window ([Passkeys in Chromium](engines.md#passkeys-in-chromium)).
4. Run `scripts/release.sh <version> --dry-run`, which starts the signed app once to prove macOS accepts the
   profile, then sign in with a synced passkey in a Chromium tab and in a WebKit one.

Another team than `S6GNBR7Z39` also means a new keychain group in `passkeys.patch`, and passkeys saved with
local Touch ID under the old one are lost.

## VMP for Widevine

Chromium's pages play Widevine's protected media with Google's CDM, which Chromium's component updater
fetches on first launch ([Chromium in Rune](rune-chromium.md#stage-4-widevine-done-with-two-limits)). Widevine's license servers
give their better streams only to a browser whose CDM host is signed for Verified Media Path (VMP), which
castlabs' EVS does. Without it Widevine still plays at its lowest level (L3, software, unverified), and a
site decides what that gets: many give it a lower resolution, and some (Netflix among them) refuse it. When
EVS refuses to sign (an account not yet granted VMP for custom Chromium), the app is released unsigned for
VMP in the same way, with a warning on the run.

`scripts/pack-rune.sh` VMP-signs when `EVS_ACCOUNT_NAME` and `EVS_PASSWD` are set, with castlabs' client
(`castlabs-evs`, installed into a throwaway Python environment), after staging the app and **before** Apple's
signing: on macOS the VMP signatures are files that Apple's signature then seals with the rest (on Windows
it would be the other way round). It signs the two files Chromium checks in the process the CDM runs in:
`bark-rune Helper` (the signature goes in `Contents/Resources/bark-rune Helper.sig`) and the framework
(`Chromium Embedded Framework.framework/Resources/Chromium Embedded Framework.sig`). castlabs'
`vmp sign-pkg` knows only the layout of castlabs' Electron, so each file is signed on its own (`vmp sign`).

To set it up:

1. Make an EVS account: `python3 -m pip install castlabs-evs`, then `python3 -m castlabs_evs.account signup`.
2. Ask castlabs (3pl@castlabs.com) for VMP of a custom Chromium (their "3PL" certification): EVS's free
   signing covers castlabs' own Electron builds only, and signs Bark's CEF only once that is granted, after
   castlabs' audit. Refresh the account's sign-in after (`python3 -m castlabs_evs.account reauth`).
3. Set `EVS_ACCOUNT_NAME` and `EVS_PASSWD` as repository secrets, or in the environment of a local pack.

castlabs' sign-in lasts about a month; each pack signs in again with the account, so nothing expires.
