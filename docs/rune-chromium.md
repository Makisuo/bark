# Chromium in Rune (stages)

The Electron build drew its pages with Chromium. Rune drew them with WebKit alone until Chromium came
back through the Chromium Embedded Framework (CEF), as an engine of its own that a platform lists among
those it has: macOS lists Chromium then WebKit, in one window, and a platform with Chromium alone (a
Windows host, say) would list it by itself ([Add a host](engines.md#add-a-host)). How Chromium pages work
now is in [The Rune host](engines.md#pages-in-chromium). This page lists what they lack and the order the
rest arrives in.

Stock CEF is used, not a Chromium fork such as Helium or ungoogled-chromium. Neither of those ships a CEF
build, so using one means building CEF from Chromium's source with its patches: about 100 GB and hours a
build, again for every security release. Helium's own patches are GPL-3.0, which does not fit Bark's MIT
licence. ungoogled-chromium's are BSD and could be applied in a custom CEF build later, once a network log
shows which of Chromium's calls the switches in `bark-chromium` leave. What comes after stock CEF (a
build with codecs, then possibly an embedder of Bark's own) is in [A Chromium embedder](chromium-embedder.md).

## Stage 1: pages (done)

CEF in the native process, on its own tagged channel of the native line (`"engine": "chromium"`, as
WebKit's is `"engine": "webkit"`), Chromium as the browser's engine with WebKit for the sites whose rule
names it, navigation and
history, titles, favicons, Find, zoom, muting, printing, Developer Tools, scripts and isolated worlds,
snapshots, crashes, links opened in a new tab or window (a popup, and a plain link pressed with ⌘, ⇧⌘, ⇧
or the middle button), `view-source:` pages, a page's `alert`, `confirm`, `prompt` and the question
before it leaves, and cookies for carrying sign-ins between engines.

## Stage 2: what a page asks of the browser (done)

Each of these is a `transport.ts` event that WebKit's pages already send, which CEF now sends too:

| Done                                 | From CEF                                                                   |
| ------------------------------------ | -------------------------------------------------------------------------- |
| Downloads                            | `CefDownloadHandler`, to `Download`, `DownloadProgress`, `DownloadDone`    |
| Camera, microphone, location         | `CefPermissionHandler`, to `Permission`                                    |
| HTTP sign-in                         | `GetAuthCredentials` (on Chromium's network thread), to `SignIn`           |
| Untrusted certificates               | `OnCertificateError`, to `Certificate`, with Chromium's name for the error |
| Links for other apps (`mailto:`)     | `OnBeforeBrowse` for a scheme that is not the web's, to `External`         |
| Clearing a site's data and the cache | DevTools `Storage.clearDataForOrigin` and `Network.clearBrowserCache`      |
| Clearing a profile's data            | Each origin it knows, as a site's; its folder, before Chromium opens it    |
| A page's dialogs                     | `CefJSDialogHandler`, as sheets, as WebKit's pages show theirs             |
| `window.open` windows (sign-ins)     | `OnBeforePopup`: CEF makes the popup in a window's container of Swift's    |
| Full screen                          | `OnFullscreenModeChange`, to `FullScreen`: the page fills the window       |
| The tab's sound indicator            | The page's media elements, told through the media binding, to `Audio`      |

A window a page opens with a size or `popup` (a sign-in, a payment sheet) is made by CEF itself
([`popups.rs`](../apps/shell/native/chromium/src/popups.rs)), in a window beside the browser's that
[`Popups.swift`](../apps/shell/native/chromium/Popups.swift) makes, as WebKit's pages open theirs: it keeps
`window.opener`, is no tab, closes with its page, and asks what it asks of the browser (signing in, a
certificate, the camera, a link for another app, a download) as its page; its dialogs are sheets over
its own window. Any other window a page opens is a tab, as before, and a link the shell lets be a window
(`popup`) opens the same way, with no opener. An element shown full screen is the page's `FullScreen`,
which the browser answers as Electron's did: the window goes full screen with the page filling it, and
comes back as it was. CEF tells only an `AudioHandler` that a page plays, and one takes the sound from the
speakers, so each frame says instead whether a media element of its own plays with its sound on
([`sound-page.ts`](../apps/shell/src/engine/chromium/sound-page.ts), counted per page in `sound.rs`). Web
Audio is not heard this way: a Chromium page that plays only through an `AudioContext` shows no sound, and
a muted page still counts as heard, as Chromium leaves the page playing. The smoke run checks a popup's
opener and a page's media sound in both engines, Web Audio in WebKit alone, and an element's full screen
filling the window in Chromium, when Chromium grants it: it grants full screen only to a window in front,
which a hidden window, or another engine's run beside it, often is not.

Clearing a profile's data clears each origin the profile knows (`Known` in `bark-chromium`): every origin
its pages and their frames went to, kept beside its data so the list outlives the process. Data a site
stored partitioned under another site, as a third-party frame does, is keyed by both, and is cleared
only where `Storage.clearDataForOrigin` reaches it. A profile whose data Chromium has not opened in this
process has its folder removed whole. A download the shell starts with no Chromium page of the profile
open goes to WebKit. `cef::shutdown()` does not return in CEF 158: quitting closes every page and flushes
each profile's cookies, then gives Chromium a second before the process ends.
macOS gives the camera, microphone and location only to an app whose bundle says why it uses them, so
the bare executable refuses them unasked, in Chromium as in WebKit; Bark.app asks the person.

## Stage 3: an app bundle, the sandbox and signing (done)

Bark.app carries Chromium as the workspace build does, and Chromium is its engine
([What is in Bark.app](releasing.md#what-is-in-barkapp)). `scripts/pack-rune.sh` copies the framework the
build downloaded for the arch packed into `Contents/Frameworks`, and beside it the helper apps CEF lays out
on macOS: `bark-rune Helper.app` and its GPU, Renderer, Plugin and Alerts variants, each running
[a small executable](../apps/shell/native/chromium/helper/src/main.rs) that enters Chromium's sandbox, loads
the framework and hands the process to Chromium. It signs the framework, its libraries and each helper
with the hardened runtime, the Renderer and the GPU helper with `allow-jit`, and checks each.

`bark-chromium` tells the two apart by the helper beside the framework: in Bark.app the helpers run
sandboxed, found by CEF's name for them, and Chromium uses the keychain; the bare executable of a workspace
run is its own helper, unsandboxed, with a stand-in key (`use-mock-keychain`). `macos/engines.ts` looks
for the framework in `Frameworks` beside the native process's folder, so the shell finds it in both.

The smoke run passes against the packed app's native process (both engines, each alone; run
at once, Chromium's Picture in Picture check can miss its 10 seconds there as in the workspace). To run it,
build the smoke bundles (`BARK_RUNE_INPUT=offscreen bun run dev --smoke`), copy `smoke-launcher.js`,
`smoke-main` and `check.html` from `apps/shell/dist/rune` into a copy of the app's `Resources/app`, link
the repo's `packages` four folders above that, and run `bun
…/smoke-launcher.js` with `BARK_UPDATES=0`.

Not yet checked: notarization itself (the dry run signs and verifies every piece), and an Intel app, which
the same steps pack from the `cef` crate's x86_64 download.

## Stage 4: Widevine (done, with two limits)

CEF ships no Widevine CDM, but CEF 158 is built with Widevine and Chromium's component updater, which
fetches Google's CDM. `bark-chromium` lets the updater fetch the components it names and nothing else: this
one and the [security components](#googles-services-and-security-updates). Its periodic check, which would ask
Google for every component Chromium registers (19 in CEF 158: models, Privacy Sandbox's lists and so on), waits
a year, so no session reaches it, and it sends Google no pings
(`--component-updater=initial-delay=31536000,disable-pings`). Once Chromium has registered its components, a
moment after its context is up, it asks for Widevine (`CefComponentUpdater::Update`, its id
`oimompecagnajdejgnnjijobebaeigek`). The first launch downloads the CDM into the Chromium folder's
`WidevineCdm` in about 10 seconds. Later launches register it as Chromium starts, and ask again only to update
it. The components no one asks for stay at version 0.0.0.0, not downloaded.

The engine says where Widevine is (`EngineCapabilities.widevine`): `Pending` until Chromium says, `Ready`
once the CDM is installed, `Unsupported` when it could not be fetched (offline, say). A page loaded before
the CDM arrived may need loading again. In Bark.app the CDM runs in `bark-rune Helper`, which may load
Google's library ([What is in Bark.app](releasing.md#what-is-in-barkapp)). The Chromium smoke run waits for
the CDM and makes Widevine's MediaKeys in a page. It only warns when the CDM cannot be fetched. Widevine's
Angel One stream on Shaka Player's demo plays in a Chromium tab.

The two limits:

- **No H.264 or AAC.** CEF's builds leave out the codecs Chromium licenses (`proprietary_codecs`), so a
  Chromium page decodes VP8, VP9, AV1, Opus, Vorbis and FLAC, not H.264 or AAC. Widevine plays a site's
  VP9 or AV1 streams, and a site that sends only H.264 or AAC (Bitmovin's DRM demo, by its stream) plays
  nothing in Chromium, with Widevine or without. Those codecs need a CEF built with `proprietary_codecs`
  and `ffmpeg_branding="Chrome"`, which brings their licences. Until then such sites belong in WebKit
  (`site-engines.ts`).
- **No VMP without castlabs.** Widevine gives its better streams only to a browser signed for VMP. The
  release signs Bark.app with castlabs' EVS when it has an account for it
  ([VMP for Widevine](releasing.md#vmp-for-widevine)). Without one, Widevine plays at L3 alone, and sites
  may lower its quality or refuse it.

## Google's services and security updates

Chromium keeps a browser's security current with data Google pushes between releases. Bark keeps those
updates on and Google's other services off (`SWITCHES`, `DISABLED_FEATURES` and `SECURITY_COMPONENTS` in
`apps/shell/native/chromium/src/lib.rs`, each switch commented there).

On, as in Chrome:

| What                                                                                                                        | How                                                                                                    | Without it                                                                |
| --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------- |
| CRLSet (`hfnkpimlhhgieaddgfemjhofmfblmnib`)                                                                                 | asked for at launch and every 5 hours                                                                  | a revoked certificate or key still passes                                 |
| PKI metadata (`efniojlnjndmcbiieegkicadnoecjjef`): Certificate Transparency's log list, key pins, Chrome Root Store updates | the same                                                                                               | CT-required certificates fail once the built-in log list is ten weeks old |
| Safe Browsing's file type policies (`khaoiebndkojlmppeemjhbpbandiljpe`)                                                     | the same                                                                                               | download warnings judge by the list the build shipped with                |
| Safe Browsing's lists                                                                                                       | Chromium's own update, a day apart, only with an API key ([Safe Browsing](releasing.md#safe-browsing)) | Bark ships no key yet, so none are fetched                                |

The updater asks for each by id (`security_components`) once Widevine's request is done (or after two minutes, if it never is), one at a time (three
asked at once came back with nothing for two), in the foreground until it is installed and in the background
after, with no pings, again 30 minutes after a round in which one failed; its periodic check, which would fetch all 19 components, stays off. A first launch installed CRLSet
10995, PKI metadata 1863 and file type policies 159.0.8152.0 within seconds (16 Dec 2026). `--disable-background-networking` is gone: in Chromium
160 it is what stops Safe Browsing's list updates. What else it held back stays off without it:

- Translate's language list, fetched from Google: Translate is off by its own setting (below).
- UMA uploads: `metrics-recording-only`.
- Updates of Web Store extensions: Bark installs extensions unpacked, and Chrome's updater skips every
  location but the Web Store's and policy's ([Extensions](extensions.md)).
- The intranet redirect probe (random host names asked of the Mac's own DNS server): off by default since
  Chromium 97.
- Chrome's upgrade detector: compiled only into Google Chrome, and there is nothing to upgrade in CEF.
- The variations seed, which a Chromium not built as Chrome fetches only from a `--variations-server-url`
  Bark does not give.
  Chromium's
  network time queries are their own feature (`NetworkTimeServiceQuerying`), which the switch never held back. `CertificateTransparencyComponentUpdater`
  left `--disable-features` too: Chromium 160 has no such feature, and its CT log list comes with PKI metadata.

The on-device model manifest (Optimization Guide, `ceofaddefefcbblgcgnibnonglccbfja`), which Chromium asks the
updater for itself as it starts, whatever Bark's switches say, is off by `optimization-guide-manifest.patch`: the
request waits for a `BarkOnDeviceModelManifest` feature that is off. With no manifest no on-device model is
offered or downloaded. Like every patch, it takes effect in a CEF built with it.

Off: Chrome Sync, Domain Reliability's reports, UMA uploads (`metrics-recording-only`), Translate (Chrome's
own `translate.enabled` setting, set on every profile as it starts: Chromium 160 has no `Translate` feature for
`--disable-features` to turn off, and ignores one it does not know), optimization hints and their models, the on-device model manifest (in a CEF built with its patch), Media Router's device discovery, Autofill's server queries, the
first-run and default-browser prompts.

The Chromium smoke run (`BARK_TRIAL_SMOKE=1`) prints each security component's version once its update
finishes (`bark-chromium: security component …`), and Translate's setting as Chromium holds it
(`bark-chromium: preference translate.enabled Some(false) …`).

## The message pump

Bark does Chromium's main-thread work itself (`pump` in `native/chromium/src/lib.rs`) when CEF asks for it
(`on_schedule_message_pump_work`). CEF does not ask for all of it: its pump says nothing of a timer it comes
to in its own turn, or of what it leaves when a turn's 10 ms run out (`browser_message_loop.cc`).

- **Out of time:** Bark asks for the next turn itself (`turn`). On the Mac it comes at once, after the
  window's events and the main queue's other work. On Linux and Windows, whose loops can take it before the
  window's events, it comes at the heartbeat's pace. An ask for later never takes the place of one for now
  (`Asks`).
- **Out of time with nothing left:** with a timer due within the 10 ms, CEF only waits for it, holding the
  thread. After a turn cut short Bark puts a task of its own in CEF's queue (`Mark`): coming straight back to
  itself, it says the queue is empty, and the next turn waits for the heartbeat.
- **A timer:** a heartbeat does the work too while Chromium has a page. It beats 30 times a second while CEF
  asks for work or runs out of time, and slows to 4 on the Mac while it does neither, so a timer CEF did not
  mention is at most 250 ms late there. A CEF patch that asked for those too would let the heartbeat go.

## Memory

What Bark does with Chromium's memory policies:

- **Five frames in total per browser, not ten.** A hidden tab keeps its last frame in GPU memory for an
  instant switch back: about 21 MB for a 1440×900 window on a Retina display, up to 59 MB for a full-screen 5K
  one. Chromium keeps five such frames in total per browser and doubles that when memory is plentiful
  (`ScalableFrameEviction`); Bark turns the doubling off.
- **Freezing background tabs: built, and off** ([#113](https://github.com/Makisuo/bark/issues/113)). Start Bark
  with `BARK_TAB_FREEZING=1`, on a CEF with `tab-freezing.patch` and `cef-tab-freezing.patch`, to turn it on. A
  frozen page runs no script and no timer but for five seconds a minute; it keeps its memory, so it is processor
  time and wakeups it saves, and Bark's own sleep (Memory Saver, [Settings](settings.md)) is still what frees
  memory. Chromium's `InfiniteTabsFreezing`, which is off in Chrome itself, picks the pages. A page freezes only
  when all of these hold:
    - Bark let it go (`mayFreeze`, `bark_cef_hold_awake`). Bark lets go of a tab five minutes after it was last
      shown (one minute when memory is short), by the rules it puts tabs to sleep by (`tab-lifecycle.ts`): never
      one an agent drives, that loads, is heard, is inspected or in Picture in Picture, nor one whose site may
      show notifications. It takes a tab back before it shows it, before an agent drives it and as it starts to
      play. Chromium holds every page Bark never spoke of: Little Arc, popups, an agent's own pages.
    - It is not among the five tabs used last, and was hidden for five minutes. `InfiniteTabsFreezing` alone has
      no such grace period.
    - It has no WebSocket, WebTransport or unfinished request (`fetch`, XHR, server-sent events, an upload), nor
      has one of its frames or dedicated workers, and had none in the last minute. A page that opened a WebSocket
      counts until it goes to another address, so one whose connection dropped can open it again.
    - It plays no media, muted media included, and has none in Picture in Picture.
    - Chromium itself has nothing against it: capture, a call, a Web Lock, a USB or Bluetooth device, typed text.

    Chromium's discarding of frozen pages whose memory grows stays off with it: it asks the page nothing. So does
    `LoadingTasksUnfreezable`, without which Blink says that a page has an unfinished request; the price is that
    such a page, once left for another address, is loaded again on Back instead of kept in the back/forward cache.
    A CEF without the patches cannot keep a page awake for Bark, so freezing stays off there whatever is asked.
    `BARK_TAB_FREEZING=quick` shortens the waits to seconds, for the smoke run's check (`checkFreezing`):
    `BARK_TAB_FREEZING=quick bun run dev --smoke`. The policy's unit tests are in the patch (`BarkTabFreezingTest`).
    **Before it is on by default:** measure what it saves (processor time and wakeups of a profile with twenty
    tabs over ten minutes, with and without it), and use it for some days with chat, mail and music tabs open.

- **Aperitif helpers: not yet.** Chrome's newer helper apps ("… Helper (Aperitif …)") link the framework at
  launch instead of loading it with `dlopen`, so its 12 MB `__DATA_CONST` stays clean and shared in every page,
  GPU and utility process. Chromium 160 has no switch for them any more and starts its processes from the
  helpers of the usual names, as CEF lays them out: CEF's helpers enter the sandbox through `libcef_sandbox` before loading the
  framework, and CEF builds no `libaperitif.dylib`. Turning it on in Bark takes a CEF build that ships
  `libaperitif.dylib` in the framework, a helper (`apps/shell/native/chromium/helper`) linked against it and
  the framework, helper apps of the Aperitif names with their install names rewritten, and a new signing pass:
  a change to how every process of Bark.app enters its sandbox. It stays deferred (decided 16 Dec 2026).

Not measured, and not to be measured in a window on screen (decided 16 Dec 2026): a hidden window's pages draw
no frames, so the frame cap changes nothing in a headless run, and the five frames ship on Chromium's own
reckoning of their size. Anyone measuring it by hand on their own Mac can alternate a build with and without
the switch (`BARK_CEF_FRAMEWORK` names a local CEF build), open 20 tabs of one page in a window on
screen, switch through each, wait a minute, and sum the footprint of Bark's GPU processes (`footprint -p`);
count a difference only when the min–max ranges of the runs do not overlap.

## Engine fixes

Fixes Bark carries in Chromium (`chromium/patches/series`), each explained in its header:

- **Speech recognition on this Mac** (`speech-on-device.patch`). Chromium sends a page's `SpeechRecognition`
  audio to Google's speech service, which takes an API key Google gives no other browser, so every `start()`
  failed with `network`. Pages get Chromium's on-device recognizer instead (SODA, as if they had asked for
  `processLocally`), with no fallback to Google's service, even for a page that asked for one: no audio leaves
  the Mac. A frame not allowed to recognize on device (an iframe without the `on-device-speech-recognition`
  permission) gets `service-not-allowed`. A language pack not yet on the Mac starts downloading when a frame
  that may recognize on device starts recognition in it (the `start()` still fails, and the next one works),
  but only for a frame the person used, whose gesture it spends (one gesture, one download), or one already
  allowed the microphone: the packs are shared by every site and profile, so a frame on its own must not fill
  the Mac with them, nor write what another site could read back. A page's check of whether a language is
  available downloads nothing. A private profile downloads none and leaves no date of use (the pack's
  uninstall timer), since Chromium keeps both in its local state; it uses the packs already there. **To verify
  on the first build with it:** Chromium gives SODA `google_apis::GetSodaAPIKey()`, which is `dummytoken` in a
  build without Google API keys, as Bark's is; if SODA refuses that, recognition does not work at all.
- **A page on screen is not discarded** (`shown-pages-tabs-discard.patch`). Every page of a Bark window is a
  tab of its Chrome window and only the focused one is Chrome's active tab, so a tab manager extension that
  spares the active tab (`chrome.tabs.discard`) discarded the other pane of a split, or Little Arc's page,
  which then stayed white. A page that is shown, even covered, is kept, and so is a hidden one whose video or
  document plays in Picture in Picture; any other hidden one is still discarded, and loads again when shown.
  This guards `chrome.tabs.discard(tabId)` only: called with no tab, Chrome picks one itself by its own rules,
  which may still take a covered pane.

All three take a CEF built with them: until `chromium/cef-build.json` names one, Bark's Chromium behaves as
before.

## Stage 5: extensions and agents

Extensions are back on Chromium pages (done, with limits). CEF 158 has no extension API of its own, and
every Bark page is an Alloy-style browser, which Chrome's extension system runs content scripts in but
keeps out of its windows and toolbar. `bark-chromium` keeps a hidden Chrome-style `chrome://extensions`
page per profile (`native/chromium/src/extensions.rs`) and loads, lists, turns on or off and removes
extensions through `chrome.developerPrivate` and `chrome.management` there. The shell installs from the
Chrome Web Store itself, shows a toolbar popup as a Chromium view over the window, finds tab ids with an
extension of its own, opens what an extension opens as Bark tabs, and copies other browsers' native
messaging hosts. [Extensions](extensions.md) has the whole of it: what works, what was checked, and what
cannot work (`action.onClicked`, `activeTab`, badges, context menus, side panels, `tabs.query` from a
worker, updates).

Agents (done): agent control drives a Chromium tab through the page's own DevTools protocol, as the
Electron build's `webContents.debugger` did, and a WebKit tab through WebKit's equivalents as before
([Agents](agents.md#on-the-rune-app)). Each command is an `agent` request on Chromium's line, which
`bark-chromium` sends the page's DevTools agent (`send_dev_tools_message`) in the session it names, and
the page's events come back while an agent drives it, through a `CefDevToolsMessageObserver` that reads
each message whole (`on_dev_tools_message`), since the parsed calls leave out the session. A driven
page's dialogs wait for the agent instead of showing as sheets. The pages agent control makes for itself
(devices, styled shots, `run_code`) are WebKit's; a platform with Chromium alone drives its tabs without
them.
