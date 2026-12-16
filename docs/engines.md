# The Rune host

The shipping combination is macOS and Rune, with Chromium and WebKit as its page engines
([Pages in Chromium](#pages-in-chromium)). `BARK_ENGINE=webkit`, or a build without Chromium, runs WebKit
alone. The in-memory host runs the same
[browser](../apps/shell/src/browser.ts) in tests. It can exercise other desktop configurations.
Windows and Linux have development builds with Chromium.

## Development on Windows and Linux

Install Bun 1.5 or later (`bun upgrade --canary` until it is released) and a current stable Rust
toolchain. On Windows use the MSVC toolchain
with Visual Studio C++ Build Tools, CMake and the Windows SDK. On Linux use an X11 or XWayland
session with a Vulkan driver, a C/C++ toolchain, pkg-config, GLib and Chromium's runtime
dependencies including GTK, NSS, ALSA and libxkbcommon-x11. On Debian and Ubuntu, install
`libxkbcommon-dev` for linking and `libxkbcommon-x11-0` at runtime. The launcher selects X11 for Rune
so it can embed Chromium child windows. A native Wayland session needs XWayland.
Use a non-root session with user namespaces available to Chromium. Desktop requests use
Python 3 with PyGObject, GTK 3, libsecret, xdg-utils and notify-send on Linux. Sync needs
an unlocked Secret Service keyring. Windows uses Windows PowerShell, WinForms and DPAPI.

From the repository root, run `bun install --frozen-lockfile` and `bun run dev`. The first
build downloads CEF. Use `bun run build` then `bun run start` to run a saved build.

On Windows, run the build from a shell with the MSVC environment (`vcvars64.bat`), and CMake and Ninja on
`PATH`, which build CEF's C++ wrapper. MSVC opens no path of 260 characters or more, and the wrapper's
objects nest deep in Cargo's target folder, so on Windows that folder is a short one outside the checkout,
`%LOCALAPPDATA%\Bark\build\<checkout hash>` (or `CARGO_TARGET_DIR`), and `apps/shell/dist/rune/release`
is a junction to its `release` folder ([`rune.ts`](../apps/shell/scripts/rune.ts)). Text is checked out
with LF line endings (`.gitattributes`), as oxfmt writes it. A page's sized popup (`window.open` with a
size, a sign-in) is a window of its own the main window owns, with its opener, on Windows, and a tab on
Linux. Chromium shows a page's JavaScript dialogs itself there. The cookie store's key (`cookie-key.ts`)
is sealed for the user by DPAPI on Windows and the Secret Service on Linux, in `cookie-store.key` in the
profile; with Chromium alone the store is not used, and Chromium keeps its own cookies.
`bun run dev --smoke` uses a temporary profile, starts a widget, loads a loopback page, checks
its title, favicon and viewport, moves it between windows and checks image decoding. On Windows it also
seals and opens a secret with DPAPI and checks that the cookie store's key keeps across two launches. It needs a graphical session, which can be Xvfb on Linux.

Workspace profiles live under `%APPDATA%\Bark Rune` or `$XDG_CONFIG_HOME/Bark Rune`
(default `~/.config/Bark Rune`). `BARK_PROFILE_DIR` overrides either location.

After building on the target OS, run `bun apps/shell/scripts/pack-desktop.ts`. It packs the shell
`bun run build` compiled ahead of time (`bark-shell`: Bun's runtime and the shell's machine code in one
executable), which `Bark.exe` or `/opt/bark/bark-shell` starts. Linux needs dpkg-deb. Windows needs Inno Setup 6 on PATH or
`ISCC` set to the compiler path. Packages land in `apps/shell/dist`. Installed builds
use the profile name `Bark` and register as candidates for HTTP and HTTPS. A second
launch with a web URL delivers it to the running profile.

These are unsigned development packages. There is no Windows or Linux release feed or
automatic installer update yet. Both platforms use Chromium only and opaque overlays.
Sharing uses an application chooser on Linux and email on Windows. The desktop helpers
and keyrings depend on the user's session. Smoke tests do not cover those interactive
flows, the system default association or installer upgrades.

## Platform boundary

The [shared host](../apps/shell/src/rune/Rune.ts) consumes a
[RunePlatform](../apps/shell/src/rune/Platform.ts) Effect service. The entry points supply
its layer. The profile lock spans native process restarts. Each run gets a fresh native bridge
and engine transports. The [desktop entry point](../apps/shell/src/desktop/main.ts) selects
Chromium. Native child window placement, stacking and focus live in
[bark-desktop](../apps/shell/native/desktop/src/lib.rs). Both Rune and Chromium use that
library without importing each other's window implementations.

## Ownership

- Bark owns tabs, profiles, permissions, window roles and shortcut behavior. It uses
  [service contracts](../packages/engine/src/Engine.ts) and publishes state through
  [the protocol](../packages/protocol/src/state.ts). A page engine never chooses an action for a key.
- The [Effect UI components](../apps/ui/src/App.ts) consume that state. [Rune](../apps/ui/src/rune)
  draws them and returns input. Each UI surface has an explicit role, independent of creation order.
  Only in-process UI documents can send UI messages and request profile resources.
- An engine's identity is data: `EngineName` (`"Chromium" | "WebKit"`, in
  [`@bark/engine`](../packages/engine/src/Engine.ts)) names it in site rules, in `EngineTrial` and, in
  lower case, as its tag on the native line (`"engine": "webkit"`).
- Every engine is the same kind of thing. Its adapter is a
  [`NativeEngine`](../apps/shell/src/engine/portable/native.ts) that carries its name, its page
  capabilities, its `EngineHooks` and the fields it adds to everything sent to it, and knows nothing of
  any other engine. The [WebKit adapter](../apps/shell/src/engine/webkit/bridge.ts) translates errors and
  manages its credential helper; the [Chromium adapter](../apps/shell/src/engine/chromium/engine.ts) adds
  the folder Chromium keeps its data in (`root`).
- The platform declares its engines, in one place and in order: the first is the browser's engine. The
  [macOS entry point](../apps/shell/src/macos/main.ts) provides `[chromium, webKit]`,
  or `[webKit]` with `BARK_ENGINE=webkit` or without the framework in `Frameworks` beside the native
  binary's folder ([`macos/engines.ts`](../apps/shell/src/macos/engines.ts)). [`Rune.ts`](../apps/shell/src/rune/Rune.ts)
  imports no adapter.
- The [native line](../apps/shell/src/engine/portable/native.ts) (`nativeLine`) has one table of serials and
  a channel per engine (`pages(engine, root)`), each a `PageTransport` whose commands and requests carry the
  engine's tag and fields and which hears only lines with that tag. The host's windows, UI and desktop are
  the untagged lines (`ChromeTransport`). Nothing is routed by an id.
- The [portable host](../apps/shell/src/engine/portable/platform.ts) handles view lifetimes, readiness and
  sessions. `portableEngine` makes every engine's layer over its own line, with pages of its own and ids
  from the host's one count (`views.ts`), and `engines(list)` composes them: one engine is the browser's
  `Engine`, with no `EngineTrial`; two are Chromium then WebKit, composed by
  [`hybrid.ts`](../apps/shell/src/engine/hybrid.ts). Any other list fails as the browser starts.
- [Swift composition](../apps/shell/native/macos/Compose.swift) builds an `EnginePages` router from the
  engines the build has (`#if CHROMIUM`), each a [page host](../apps/shell/native/macos/Host.swift) under
  its tag, given an `EngineLine` that tags everything its pages say. The build compiles the desktop, Rune,
  WebKit and Chromium as separate Swift modules. The desktop routes commands and stacks opaque views.
  [Rune](../apps/ui/native/rune/Window.swift) implements `RendererHost`. It receives a predicate
  for accessibility traversal and has no access to the page engines' commands or the desktop module.

## From a tab action to the window

Each profile has a [sidebar store](../packages/browser-state/src/store.ts). Dispatching an action produces
a new sidebar state and tells the shell which files changed. The shell owns the live pages, group metadata,
storage and clocks. The [view reconciler](../apps/shell/src/view-reconciler.ts) uses the current selection
and split to place native views. It keeps a hidden page attached during a snapshot and cancels that
pending detach if the user selects the page again.

The [UI publisher](../apps/shell/src/ui-updates.ts) compares the current browser state with the last
state sent to each UI document. A new document receives a snapshot. Later updates carry changed fields,
changed tab rows and, when rows move, appear or disappear, an ordered list of tab IDs. Each document
tracks its own revision independently of the store. A missing revision or invalid set of IDs makes
[the UI bridge](../apps/ui/src/ShellBridge.ts) request a fresh snapshot for that document.

## Native Effect UI on macOS

Run `bun run dev` with Bun 1.5 or later, a current Rust toolchain and the Xcode command line tools.
`bun run dev:rune` is an explicit alias. Use `bun run build` followed by `bun run start` to reuse a
build. The launcher accepts an HTTP or HTTPS address. A fresh profile starts with the native [intro and onboarding](intro.md). Press ⌘T to open the palette, ⌘L to change
location and ⌘S to toggle the sidebar.

Runs from the workspace store settings and tabs in `~/Library/Application Support/Bark Rune`, the
installed app in `~/Library/Application Support/Bark` (the Electron app's folder, whose files it reads:
[Updates](updates.md#from-the-electron-bark)), and either in `BARK_PROFILE_DIR` when it is set. One process at a time can open that directory. On macOS 14 and later each
persistent profile uses its own WebKit website data store. Older systems keep website data in memory.
`bun run dev --smoke` starts a local check page and discards its temporary profile on quit.

[Rune](https://github.com/anomalyco/rune) draws the shell with Metal. The [mount](../apps/ui/src/rune/Shell.ts)
runs the Effect UI [App](../apps/ui/src/App.ts). Its [host](../apps/ui/src/rune/Host.ts)
uses the HTML vocabulary as a tree of named parts, keeps handlers in Node and sends only changed
elements and removed IDs to Rust. The host rejects inline CSS. The [Rune build](../apps/shell/scripts/rune.ts)
rejects imports of stylesheets and Effect UI's DOM host.

The [native styles](../apps/ui/src/rune/Styles.ts) use Bark's [style language](../packages/mod-ui/src/style.ts).
Add a recipe for a named part there. The shared resolver expands spacing and font tokens. The active theme supplies color roles.
The shell adds geometry for individual edges, window drag regions, hover and press feedback.
The [theme](../apps/ui/src/theme.ts) supplies ink, accent and backdrop colors. The
[SVGs](../apps/ui/src/glyphs) are embedded into the native binary at build time. Rune has no stylesheet
parser.

The [native host](../apps/ui/native/rune/src/main.rs) lays out favorites, profiles, folders and tabs.
Long Today lists use virtual rows. Rune handles hover, focus, editing and drag capture locally.
Menu anchors and drop positions come from the drawn rectangles. A theme edit updates a shared palette.
The [backdrop](../apps/ui/native/rune/src/backdrop.rs) keeps the gradient and noise tile separate, so
moving the grain dial changes opacity without regenerating either texture. The tile stays at the same
scale while the window resizes.

The [AppKit adapter](../apps/shell/native/macos/AppHost.swift) stacks website views with
[embedded Rune views](../apps/ui/native/rune/Surface.swift). Each overlay, Little Arc toolbar and
detached command gets a [document](../apps/ui/src/rune/Document.ts) with its own Effect UI subscriptions,
key handlers and Metal layer. The [panel recipes](../apps/ui/src/rune/Panels.ts) position popovers
from Rune's hit rectangles. WebKit draws website content including the live page inside a Little Arc
or Peek window.
[Native toasts](../apps/ui/native/rune/Toast.swift) sit above the page, pass clicks
through, announce their text to assistive technology and respect Reduce Motion.

- Press ⌃⌥⌘N on an HTTP or HTTPS page to open it in Little Arc. Choose Open in Bark, press ⌘O or use
  the green window button to move its page into the main window.
- A pinned tab's link to another site that opens in a new tab appears in Peek. WebKit supplies the
  configuration for [sized popup windows](../apps/shell/native/webkit/Popups.swift) so the page can maintain
  its opener relationship.
- Press ⌘+ or ⌘− to zoom. Repeated zoom changes update the number in place. Opening a popover
  dismisses the readout immediately.

The Rune development executable opens Desktop & Dock for the default browser step. macOS requires
a registered browser app to appear in that picker. The development executable cannot register itself.

### Native mods and motion

Each mounted mod runs its bundle in a separate process using
[JavaScriptCore](../apps/ui/native/rune/Widget.swift) on macOS and
[QuickJS](../apps/shell/native/widget/src/main.rs) on Windows and Linux.
Both load the [same globals](../apps/ui/native/rune/widget-prelude.js) and Effect UI adapter.
Its [Effect UI adapter](../packages/mod-ui/src/rune.ts) sends control trees to the
[widget host](../apps/ui/src/rune/Widgets.ts). The host checks IDs, nesting, size and message rate.
It assigns native IDs and binds state writes to the mounting profile and installation. Rune clips each
widget to its allotted space and resolves Bark styles against the current theme. These surfaces use no
iframe or stylesheet. JavaScript has no DOM, Node or network bindings. The helper is a separate process
without an additional macOS App Sandbox entitlement.

The trial supports the Bark kit and the eight Tessera controls exposed by the mod SDK. Custom DOM
mounts, CSS, browser APIs and some control variants such as custom badge imagery have no native
equivalent yet.

The native side reads the icon a page declares once it has loaded, and its `/favicon.ico` when it
declares none, with a request that carries no cookies ([`PageEngine.swift`](../apps/shell/native/webkit/PageEngine.swift)).
The shell passes a small PNG through the [profile resource bridge](../apps/ui/src/rune/Pictures.ts).
A page with no icon says so, and the tab drops the icon of the page it left. Rune uses a monogram when
the site has no icon or the browser cannot read it. The same bridge supplies saved page snapshots and file
thumbnails. App icons ship with the native renderer.

A WebKit page [downloads](downloads.md) what its server sends as an attachment or in a kind it cannot
show, and a link with the `download` attribute. The native side holds each one until the shell says
where it goes, so a file the person has yet to be asked about writes nothing. It arrives as
`<name>.part` beside its place and takes its name once it is whole
([`portable/downloads.ts`](../apps/shell/src/engine/portable/downloads.ts)). A download the shell starts
itself (Retry) goes to the address out of sight in the profile's store, as a tab would, so the site
gets its cookies. The macOS desktop handles file dragging and Dock progress.

Bark builds window shortcuts and the [macOS menu bar](../apps/shell/src/macos/app-menu.ts)
from the [action registry](../packages/protocol/src/actions.ts). The [native menu](../apps/shell/native/macos/Menu.swift)
sends choices to Bark, which handles them for the focused window.
AppKit matches only the keys registered for that window.

### Keyboard shortcuts

A key pressed while a page has the keyboard reaches Bark twice: before the page and, if the page left it
alone, after. Before the page, the AppKit keyboard monitor takes only ⌘Q, ⌘H and ⌘M (run by the menu, as
macOS would), the numbered keys and the window's Prefer Bark shortcuts; everything else goes to the page.
A key the page did not use comes back from its engine, and Bark runs the shortcut then (`afterPage` in
[AppHost.swift](../apps/shell/native/macos/AppHost.swift)): Chromium hands it to CEF's `OnKeyEvent`
([macos.rs](../apps/shell/native/chromium/src/macos.rs)), and WebKit sends it to the page's view a second time, as a
key equivalent or a key down, known by when and what was pressed (`PageWebView` in
[Pages.swift](../apps/shell/native/webkit/Pages.swift)). A Use Both key goes to the page
and says so (`ShortcutToPage`); if it does not come back within half a second, the page kept it, and the
shell offers the window the next press (`offerShortcut`), taken before the page while the toast shows. On
Windows and Linux, CEF's `on_pre_key_event` and `on_key_event` are the two places
([desktop.rs](../apps/shell/native/chromium/src/desktop.rs), `bark_desktop::shortcut_at`). While Settings
records keys (`recordKeys`), the window sends every ⌘ or ⌃ chord, Escape and Delete to the shell and runs
none. ⌃'s release after a ⌃ shortcut (`ControlReleased`) lets the tab switcher go.

Embedded editors send marked text and selections through Rune's
input method support. A display link advances the sidebar and page together, starting a reversal
from the current position. Reduce Motion applies the final position immediately.

[Rune transitions](../apps/ui/native/rune/src/motion.rs) give each surface the origin, travel and
timing the retired web stylesheet gave it: springs are fitted to its curves, and an anchored panel opens about the
`pivot` its layout names. A patch lands at once unless it moves something that should travel, and the
decision is taken once per frame, so a still patch cannot stop a surface that opened in the same frame.
Tabs glide when their arrangement changes, which the app marks with the `tabs` view transition, and
folders fold in place. Profile panes follow horizontal wheel input and settle on release. Reduce Motion
keeps the fades and drops the travel. Progress, toggle and menu animations run in Rune without
per-frame JavaScript updates.

### Pages in WebKit

A page's Back and Forward list is WebKit's. A swipe, the page's own `history.back()` and a page restored
from WebKit's cache move along it without the shell asking, and `pushState`, `replaceState` and a
fragment change it with no word to the navigation delegate. The [native side](../apps/shell/native/webkit/Pages.swift)
compares the list with what it last saw (`Trail`) and says of every commit and every move within a
document whether it added an entry, rewrote the current one or moved by a number of entries. The
[view](../apps/shell/src/engine/portable/view.ts) applies that step to its own history, so Back,
Forward, the address and each entry's title stay right. Where the shell itself sent the page, the entry
it named wins. A load that WebKit ends without telling the delegate (a cached page restored mid-load, a
stopped load) is ended from `isLoading`, so no tab spins for ever.

- A tab that closes, or that Memory Saver puts to sleep, leaves its `interactionState` with the native
  side (64 pages at most, in memory). The entry it showed carries a token for it, and restoring that
  history gives the page back its list and scroll position, and what WebKit saved of its forms. Nothing
  of this is written to disk: after a restart a tab reloads its address.
- Zoom belongs to the site, as in Chromium: every page of a host in a profile has the size the last one
  was given, in each tab, and a profile that is not private keeps the sizes in `site-zoom.json`
  ([`zoom.ts`](../apps/shell/src/engine/portable/zoom.ts)). Pinch to zoom and smart magnify are on.
- Two-finger swipes go back and forward.
- The user agent is Safari's, with the installed Safari's version, since sites turn features off for a
  WebKit that names no browser.
- `window.close()` closes the tab where WebKit allows a page to close itself, and never the window.
- Developer Tools opens WebKit's inspector in the window, and "Inspect Element" is in the page's menu.
  Safari's Develop menu lists the pages under Bark too.
- View Page Source opens a `view-source:` tab: the page fetched again with the profile's cookies and
  shown as numbered lines (`SourcePages` in [`PageEngine.swift`](../apps/shell/native/webkit/PageEngine.swift)).
  Only the shell can send a page there.
- Camera, microphone and location are asked of the site's settings, or its tab's prompt, as on Chromium
  ([`questions.ts`](../apps/shell/src/engine/portable/questions.ts)). macOS gives them only to an app
  whose bundle says why it uses them, so the bare executable refuses them without asking.
- Picture in Picture is WebKit's own player, from the menu, ⌥⌘P, and as a tab playing a video is left.
  Protected media plays through FairPlay, with WebKit's own defaults.
- A link another app opens while Bark is the default browser, and a web page on disk opened with Bark,
  arrive as Apple events and open in a Little Arc. Rune hears the link (`open_url` in
  [`main.rs`](../apps/ui/native/rune/src/main.rs)): it takes away any other handler of links once its
  windows have started. The web page is `Links` in [`Desktop.swift`](../apps/shell/native/macos/Desktop.swift).
  Make Default Browser asks the system from
  an app bundle, and opens the settings from the bare executable.
- The app icon chosen in Settings shows in the Dock (`dock-icons`, rendered beside the bundle).
- The top bar takes its colour from the page's top strip, a snapshot of it (`captureTop`), and a
  Favorite's ring its colour from the site's icon, which ImageIO decodes (`pixels` in
  [`Desktop.swift`](../apps/shell/native/macos/Desktop.swift)).
- A page's renderer that crashes, or that WebKit ends for its memory, is said as `Engine.processesGone`
  (its reason from `_webView:webContentProcessDidTerminateWithReason:`), and the tab offers to reload.
- A mod's commands for the page's menu (`contextMenu` in its manifest) are added to WebKit's own menu,
  under Bark mods, where what they are for is under the pointer: a link, an image or a selection
  (`PageMenus` in [`PageEngine.swift`](../apps/shell/native/webkit/PageEngine.swift), `Session.setPageMenu`).
  WebKit's menu opens with no time to ask the shell, so each profile's items wait in the native process.
- A link that launches Bark reaches the shell from the app's launcher
  ([`launcher.swift`](../apps/shell/native/launcher.swift)): those it heard before the shell started in
  `BARK_LAUNCH_LINKS`, and any after down the shell's standard input, until the window's process takes
  over as Bark.
- A load that fails shows Bark's error page under Chromium's name for the failure
  ([`errors.ts`](../apps/shell/src/engine/webkit/errors.ts)). A stopped load shows nothing.

### Pages in Chromium

Bark builds Chromium into the native process through the [Chromium Embedded Framework](https://github.com/chromiumembedded/cef)
(CEF 158, by the [`cef`](https://crates.io/crates/cef) crate). The first build downloads it into
`apps/shell/dist/rune/cef` (about 150 MB, 500 MB unpacked), and [the build](../apps/shell/scripts/rune.ts)
puts the framework in `dist/rune/Frameworks`, as an app bundle has it. Chromium is the Rune crate's default
feature, and `.cargo/config.toml` keeps every Cargo run's download in that one folder, which CI caches.
`BARK_CHROMIUM=0` builds WebKit alone (`--no-default-features`), and its smoke run checks WebKit alone.

Chromium is an engine as WebKit is ([Add an engine](#add-an-engine)), in pieces of its own:

- [`BarkChromium`](../apps/shell/native/chromium/Pages.swift), a Swift module, is its `PageHost`:
  each page is a container view that the desktop stacks, rounds, hides and focuses as it does a
  `WKWebView`, with Chromium's own view filling it. A build with Chromium adds it to the engines of
  `EnginePages` ([`Compose.swift`](../apps/shell/native/macos/Compose.swift)) under `"chromium"`, beside
  `WebKitPages` under `"webkit"`, and a command goes to the engine whose tag it carries. Rune's `isPage`
  covers the container, which is an accessibility element of role group, so a reader stops at it.
- [`bark-chromium`](../apps/shell/native/chromium/src/lib.rs), a Rust crate, holds CEF. The Rune binary
  links it behind its `chromium` feature and calls only `child` (in a workspace build Chromium's helper
  processes run from the same executable, `--type=…`, unsandboxed), `install` once the window is up, and
  `shutdown` through `rune::fast_exit`. In Bark.app they run sandboxed from `bark-rune Helper.app` and its
  variants ([`helper`](../apps/shell/native/chromium/helper/src/main.rs); [What is in
  Bark.app](releasing.md#what-is-in-barkapp)).
  It reaches the window only through the `@_cdecl` functions of `BarkChromium`, and Rune has no access to
  its commands. `NSApp` is given `CefAppProtocol`'s methods at runtime, since the class is winit's.
- The icon fetcher and the check of what the app says it uses a permission for are in `BarkHost`
  ([`Icons.swift`](../apps/shell/native/macos/Icons.swift)), so each engine's module uses them without
  importing the other.
- The [Chromium adapter](../apps/shell/src/engine/chromium/engine.ts) is its `NativeEngine` and
  `EngineHooks`, and stamps the folder its data is in (`root`). The
  [macOS entry point](../apps/shell/src/macos/main.ts) lists Chromium first when the framework is in
  `Frameworks` beside the native binary's folder (`dist/rune/Frameworks` in the workspace,
  `Contents/Frameworks` in the app), unless `BARK_ENGINE=webkit`.

The browser does not know which engine a page is in. The host (windows, UI, desktop) is one, and each
engine is an engine layer over its own channel of the line, made by the same `portableEngine`
([`platform.ts`](../apps/shell/src/engine/portable/platform.ts)). With both engines, `engines` gives them to
[`hybrid.ts`](../apps/shell/src/engine/hybrid.ts), which names them `ChromiumEngine` and `WebKitEngine` and
composes the two (`hybridEngine`, which knows no line). Chromium is the browser's `Engine`, and WebKit the
other engine of `EngineTrial`, so each site opens in the engine its rule names
([`site-engines.ts`](../apps/shell/src/site-engines.ts)). Streaming sites whose DRM plays at full quality
only through FairPlay open in WebKit, and a tab whose Widevine fails in a Chromium page asks whether to
open it there ([Protected media in WebKit](media.md#protected-media-in-webkit)). Moving a site to the other engine moves its tab with it, and carries
the site's cookies along. What concerns a profile's data (clearing it, its certificates, a mod's page menu)
reaches both, and a site's zoom is the profile's in either: both engines' sessions of a profile share one map
of sizes (`SiteZoomStore`), which goes once the last of them closes. With one engine there is no
`EngineTrial`: site rules have nothing to choose between, and every site opens in that engine. A rule that
names an engine the platform lacks resolves to the browser's engine (`engineOf`).

`nativeLayers` is the one factory: it takes the chrome, where the host keeps things and the engines in
order, and puts them under the browser. The Rune host and the tests both use it. The tests run memory
engines on one native line (`memoryNative`), so commands, answers, tags, serials and downloads cross it as
JSON lines, as the native process's do ([`test-browser.ts`](../apps/shell/src/engine/portable/test-browser.ts),
`engines: ["Chromium", "WebKit"]`, `["Chromium"]` or `["WebKit"]`).

The engines share the native process's one line ([`native.ts`](../apps/shell/src/engine/portable/native.ts)):

- Every command and request on an engine's channel carries its tag (`"engine": "chromium"`,
  `"engine": "webkit"`) and its fields (Chromium's `root`); every line an engine's pages say carries the
  tag too. An untagged line is the host's, and a line that names an engine never speaks for a window or
  the UI.
- Requests are answered under their serial from one table, and an answer counts only from a line of
  whoever was asked, so no answer can settle another engine's request or the host's.
- Every page's id comes from the host's one count, shared with the windows and the UI, so the host's
  `stack` has one id for each page, whichever engine's. A download's id is each engine's own (CEF's
  `item.id()` for Chromium, and one Chromium refuses counts from 2³¹), told apart by the tag. Questions are
  numbered by each engine, each answered on the channel that asked it, and an answer counts only if it
  names the page that asked (`answerPage` in WebKit too).
- The desktop gives a command that carries a tag to `EnginePages` before it looks at anything else about
  it (`command` in [`AppHost.swift`](../apps/shell/native/macos/AppHost.swift)), which routes it by the tag
  alone; an untagged command is no page's.

Natively, CEF runs in Rune's run loop with an external message pump.

- Each profile has its own request context: on disk under `Chromium/<store>` in the profile folder for
  a persistent profile, and in memory for a private one.
- Back and Forward are Chromium's, and each commit and move within a document says how it stepped along
  them, as WebKit's do.
- A script's value, an isolated world and a picture of the page go through the DevTools protocol, which
  the browser process speaks without code of Bark's in the renderer. Each message's answer is waited for
  by the browser it went to; when that browser's agent detaches, what it owed is taken at once and failed,
  so an agent that replaces it keeps its own answers. An isolated world is kept only for the document it
  was made in. Agent control speaks the same protocol to the page, in the session of the frame it means,
  and hears the page's events while it drives it ([Agents](agents.md#on-the-rune-app)).
- Titles, Find, zoom, muting, printing, Developer Tools, crashes and links opened in a new tab reach the
  shell. A plain link pressed with ⌘ (a tab behind), ⇧⌘ (a tab in front), ⇧ (a window) or the middle
  button (`OnOpenURLFromTab`), and a window the page opens with no size, opens where it was asked, and the
  page stays where it is. A window it opens with a size or `popup` (a sign-in) is made by CEF in a window
  of its own beside the browser's, keeping its opener
  ([`popups.rs`](../apps/shell/native/chromium/src/popups.rs)). An element shown full screen fills the
  window (`FullScreen`), and the tab's sound is its media elements'
  ([`sound-page.ts`](../apps/shell/src/engine/chromium/sound-page.ts)). `view-source:` pages are
  Chromium's own.
- A page's `alert`, `confirm`, `prompt` and the question before it leaves are sheets over its window, one
  at a time and only while the page shows (`PageDialogs`, in `BarkHost`'s
  [`Dialogs.swift`](../apps/shell/native/macos/Dialogs.swift), which WebKit's pages use too). A smoke run
  answers each with its first button. A page's icon is found as a WebKit page's is: the page says where its icons may be, and Swift
  fetches the first that is a picture (`fetchIcon`), SVG too. A search in a window that is not key is
  stepped to its first match, which Chromium otherwise leaves unmarked. A session's cookies are read and
  set for carrying a sign-in between engines.
- Downloads, signing in to a server, untrusted certificates, links for other apps, and the camera,
  microphone and location are asked of the shell as a WebKit page asks them
  ([`questions.ts`](../apps/shell/src/engine/portable/questions.ts),
  [`downloads.ts`](../apps/shell/src/engine/portable/downloads.ts)). Each engine has its own downloads
  and questions, so nothing is answered twice. A download cancelled before Chromium was told where it
  goes ends at once; one cancelled once placed is cancelled as soon as Chromium gives what cancels it. A download the shell starts goes to Chromium while the
  session has a Chromium page open, and to WebKit otherwise. What else a site asks of Chromium
  (notifications, the clipboard, MIDI, the screen) is refused. Chromium's own sign-in prompt is off
  (`disable-chrome-login-prompt`), since CEF asks the shell only without it.
- Clearing a site's data or the cache goes through the DevTools protocol of a browser of the profile,
  which clears it for the whole profile: an open page, or, with none open, a sweeper made for it in no
  window and closed once it is done. Clearing the profile's data clears each origin the profile knows,
  and removes the profile's folder whole when Chromium has not opened it in this process. Clearing the
  cache is apart, and leaves the data. A site's cookies are found, then each deleted on its own, and the
  clearing goes on once Chromium has said every deletion is done.
- Chromium's calls to Google are switched off where a switch does it: background networking, component
  updates, sync, translation, optimization hints, Media Router, and autofill's server.

What Chromium pages do not do yet, and what the next stages bring, is in
[Chromium in Rune](rune-chromium.md).

Bark combines the page capabilities with those of the desktop and UI. The same list controls
the palette, shortcuts and settings. WebKit supplies a page inspector and an
[automation driver](../apps/shell/src/engine/webkit/devtools.ts), and Chromium
[its own protocol](../apps/shell/src/engine/chromium/devtools.ts). Rune has no UI inspector.
An engine without a driver disables agent control. WebKit does not offer site notifications
through this adapter. The installed app uses the [macOS updater](../apps/shell/src/macos/Updater.ts).

The window's opacity (Settings ▸ Appearance) is `Live`. Rune's window is always made clear, and the
window draws its theme as a wash at the chosen opacity (`windowOpacity` on the `app` part,
[`main.rs`](../apps/ui/native/rune/src/main.rs)), with a veil of the scheme's paper behind the
sidebar's text. Below solid, [`AppHost.swift`](../apps/shell/native/macos/AppHost.swift) puts the sidebar
material (`NSVisualEffectView`, behind window) under Rune's Metal layer, so the desktop shows through
blurred. Pages, the intro and onboarding stay opaque.

WebKit has no public API for the following, which are done by names it keeps to itself. Each is asked
for with `responds(to:)` first, so a system update that drops one costs the feature and not a crash:

| Private name                                                     | Used for                                                                           | Without it                                                                                           |
| ---------------------------------------------------------------- | ---------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `_setPageMuted:`, `_mediaMutedState`                             | Muting a tab                                                                       | The page plays whatever the tab says                                                                 |
| `_isPlayingAudio` (observed)                                     | The tab's sound indicator                                                          | A playing tab reads as silent                                                                        |
| `_setDrawsBackground:` (as `drawsBackground`)                    | Showing Bark's backdrop under a page that has painted nothing                      | The page is white until it paints                                                                    |
| `_webView:contextMenuDidCreateDownload:`                         | "Download Linked File" in WebKit's menu                                            | That download has nowhere to go and is dropped                                                       |
| `_isUserInitiated` (on a navigation action)                      | Telling a person's ⌘-click, or an embedded page's app link, from the page's script | A script's ⌘-click opens a tab (a few a second at most), and an embedded page may ask to open an app |
| `_inspector` (`show`), `_setDeveloperExtrasEnabled:`             | Developer Tools, and "Inspect Element" in the page's menu                          | Bark says to inspect the page from Safari's Develop menu                                             |
| `_setAllowsPictureInPictureMediaPlayback:`                       | Picture in Picture                                                                 | The video stays in its page                                                                          |
| `_webProcessIdentifier`                                          | The process a page draws in, to weigh its memory for Memory Saver                  | Memory Saver takes each page to hold 80 MiB                                                          |
| `_webView:webContentProcessDidTerminateWithReason:`              | Why a page's process went (its memory, its processor, a crash)                     | Every page's process that went reads as a crash                                                      |
| `_webView:requestGeolocationPermissionForFrame:decisionHandler:` | Asking about the location before macOS 27, which has a public delegate for it      | A page is refused the location                                                                       |

The page menu also finds WebKit's "Open Link in New Window" items by their identifiers
(`WKMenuItemIdentifier…`). If those change, the menu stays WebKit's own.

### Checking Rune

Run these from the repository root after installing dependencies. The default suite needs no native
build, window or network. A file filter selects a group and `-t` matches test names.

```sh
bun run test:play
bun run test:play Preferences -t "custom search"
bun run test:rune
bun run test:rune rune/Flows
bun run test:rune Flows -t "switches profiles"
bun run test:rune Styles -t "start page"
```

Start with [Effect UI Play](../CONTRIBUTING.md#testing-browser-interactions) for interactions.
`test:rune` includes the Play suite and all other tests under `apps/ui/src`. Use the Rune
fixtures when you need the renderer's input handling, patches or native screenshots.

For a single layout or overlay, seed [documentFixture](../apps/ui/src/rune/fixture.ts) with the
state you want. For a user flow, add a `*.test.ts` file under `apps/ui/src/rune`. Each
[runeFlow](../apps/ui/src/rune/flow.ts) gets a temporary profile, Bark's browser, a memory page
engine and the Rune shell and overlay. Commands and state updates cross the portable IPC boundary.
The memory engine simulates navigation and does not execute page JavaScript. Onboarding is skipped
unless you pass `{ firstRun: true }`. Use `{ pins: 2 }` to start with two pinned tabs.

```ts
import { expect, it } from "vitest"
import { Effect } from "effect"
import { runeFlow, waitForPatch } from "./flow.ts"

it("applies Graphite from the theme editor", () =>
	runeFlow(({ action, click, browser, control, capture }) =>
		Effect.gen(function* () {
			action("EditTheme")
			yield* click("Graphite")
			yield* waitForPatch(() => expect(browser.state().themeId).toBe("graphite"))
			yield* control("Edit Theme: Graphite")
			capture("graphite")
		}),
	))
```

Use `click`, `fill` and `press` for overlay controls and `clickShell` for sidebar labels. For lower-level
input and assertions, inspect `shell.nodes` and `overlay.nodes`, then use `shell.input` or
`overlay.doc.input`. Wait for a rendered change before taking a capture. See
[Flows.test.ts](../apps/ui/src/rune/Flows.test.ts) for profile, theme and navigation examples.

On macOS, build the renderer once and rebuild after native changes. Set `BARK_RUNE_CAPTURE` to an
absolute directory to write a PNG and a Rune layout tree for each surface at each named capture.
Use a distinct name per checkpoint. Captures are opt-in and do not include WebKit page pixels.

```sh
bun run dev:rune --build-only
BARK_RUNE_CAPTURE=/tmp/bark-theme bun run test:rune Flows -t "switches presets"
bun apps/ui/src/rune/gestures.ts
```

The gesture replay runs native layout and hit testing offscreen. The default tests send events to
Rune controls by ID. They do not measure display timing or verify macOS event delivery.

#### Native integration

- `bun run test:rune:native` runs headless (see [Headless runs](../README.md#headless-runs)): its window is
  ordered in but clear and out of reach, and every press is an event made in the process. The test switches tabs,
  checks toast animation keys and interruption, opens the palette and popovers, edits grain and theme,
  and exercises Little Arc, Peek and a script-opened window against a local site. It also replays
  [native input](../apps/ui/src/rune/gestures.ts) for drag and drop, resizing, menus and swipes.
  It checks tab cycling, Find, sidebar reversal, favicon delivery, a download from the page and one
  the shell starts ([`trial/downloads.ts`](../apps/shell/src/engine/trial/downloads.ts)), and a Japanese
  input composition.
  Focus exercises all six mod surfaces. [Weather](../apps/ui/src/rune/widgets.play.ts) checks toggle
  state across feed updates, stale clicks and malformed widget isolation. Rust tests sample drawn
  rectangles and opacity at 144 Hz, including reversals and Reduce Motion.
- The smoke run replays pointer input against a copy of the current Rune tree (`BARK_RUNE_INPUT=offscreen`,
  the default). It still runs the AppKit and WebKit surfaces, and presses on pages, but misses AppKit's
  routing of the mouse to Metal: `BARK_RUNE_INPUT=appkit bun run dev --smoke` sends the sidebar's presses
  through AppKit too, headless as well. `bun run dev --smoke --visible` shows the window to watch a run.
- `bun run dev --smoke` checks each engine the build has on a profile and check site of its own
  ([`trial/launcher.ts`](../apps/shell/src/engine/trial/launcher.ts), from `macos/engines.ts`): each run
  makes its engine the browser's, with the platform's engines after it, so Chromium's runs with WebKit for
  the sites whose rule says so, and WebKit's runs WebKit alone. The engines take turns so offscreen replays have
  the GPU to themselves. Runs started together in one checkout build one at a time (`dist/rune/.build-lock`)
  and then run side by side. Each line says which engine it is of (`[chromium]`, `[webkit]`).
  `BARK_SMOKE_ENGINES=webkit` or `=chromium` runs one. A popup's opener and a page's media sound are
  checked in both; Find selecting its match and Web Audio heard in WebKit alone, and an element's full
  screen filling the window in Chromium alone, when Chromium grants it to the window (see [Chromium in Rune](rune-chromium.md)); clearing a search
  is checked in Chromium by a search for the same words starting again where the first did. A page's
  dialogs are checked headless too, since a clear window takes a sheet. A press on a page
  (`testClick`) names the engine of the page pressed, and says it was pressed (`Pressed`) as the host's
  monitor does for a person's, which a window's own `sendEvent` passes by: a ⇧-click opens Peek, and the
  same click said by the page alone opens nothing. On screen, a run that is stopped or times out ends
  the trial, failed, without starting the next engine's.
- `BARK_RUNE_MOTION_RUNS=4 bun run dev --smoke` alternates keyboard skips and full playback
  on a temporary profile, with a pointer skip during each onboarding replay. It also measures
  the overlay, popovers, Little Arc and mod surfaces. The report separates
  frame submission time, time spent acquiring a Metal drawable and actual presentation intervals.
  A long interval exceeds 1.5 refresh periods while animating. Check the presented count as well.
  A hidden or replaced surface may have submissions with no presentation timestamp. Core Animation
  handles the replay fade, eye reveal, palette dismissal and toasts independently of Rune.
- `bun run bench:rune --offscreen` runs the [benchmark](../apps/ui/src/rune/bench.ts) at 144 Hz
  with a 2880 × 1800 render target. It times 100 shared state changes through both Focus helpers
  up to the two UI patches. It then scrolls through 1,000 synthetic tabs with Focus mounted in the
  sidebar and toolbar and replays pointer motion
  over the theme editor and Little Arc. These runs use fixed trees and exclude the state round trip.
  The final run changes selection, width and grain together for 360 submissions. Watch the 6.94 ms budget, intervals longer
  than 1.5 periods and revisions missing from the next submission. Coalescing skips an intermediate
  state. The offscreen clock measures CPU work and submission timing, excluding display presentation.
- `bun run bench:rune` adds a visible window at the display's refresh rate. After ten warmups per
  workload it measures 100 selections, 60 resizes and 50 grain edits. The acknowledgment includes
  both pipe crossings and the wait for Rune to submit a frame. It excludes browser state production,
  website rendering, physical input and scanout.

## USB security keys and passkeys

WebKit pages get a USB security key prompt for registration and sign-in on top-level HTTPS pages. Choose **Use USB Security Key**, then follow the prompts to insert the key, enter its PIN
if requested and touch it. **Other Options** continues with the engine's own provider when the site
allows one. Platform-only requests, conditional autofill, iframes and unsupported extensions go
straight to the engine. This helper supports USB, including passkeys stored on a FIDO2 key. NFC and
synced password managers depend on WebKit.

[The helper](../apps/shell/native/security-key/src/main.rs) uses Mozilla's `authenticator` crate.
It checks the relying party against the engine's origin and the public suffix list, constructs the
client data, and collects the PIN in a native secure field. The PIN stays in the helper. Install Rust
with Cargo to build it. The release build includes `bark-security-key` beside
`bark-shell`. Without the helper, WebKit handles WebAuthn itself.

To connect another engine, install [the page script](../apps/shell/src/engine/webauthn/page.ts) at
document start when `securityKeysAvailable` is true. Give each tab its own
[securityKeys()](../apps/shell/src/engine/webauthn/host.ts). Forward the script's string to
`request(origin, message)` and return its reply only to that document. Obtain the origin from the
engine's trusted frame metadata. Only accept foreground main frames with valid HTTPS certificates.
An empty message aborts a pending request. Call `cancel()` on navigation, renderer loss and disposal.
The WebKit adapter uses a separate reply channel and never exposes the UI bridge.

Run `cargo test --locked --manifest-path apps/shell/native/security-key/Cargo.toml --target-dir apps/shell/dist/keys`
on macOS for the native checks. To check a physical key, use a test account with a backup sign-in
method. Register a USB key, sign out and sign back in with the same key. Also cancel the PIN prompt and
retry.

## Test a host

- `bun run check:engine` checks layer imports, including type-only dependencies and re-exports,
  and builds the sidebar store without a host. CI runs it on Linux.
- `bun run test:once` checks delayed creation, failed creation, closure, crashes, history restoration,
  UI message isolation and private profile retirement without a native app.
- `bun run test:rune:native` runs the Rune smoke test, the native input replays and the Rust tests (see
  [Checking Rune](#checking-rune)).

## Add a host

Start with [the contracts](../packages/engine/src/Engine.ts) and
[the shared runtime](../apps/shell/src/runtime.ts). A development entry point supplies four services.

- `Engine` owns profile sessions, web pages, capabilities and optional automation. Map Bark's profile
  IDs to native storage inside the adapter. Release session handlers and preloads when its scope ends.
- `UiHost` loads Bark's built UI and handles its messages. Assign each document its role
  (`main`, `overlay`, `little` or `mod`). Keep the bridge away from ordinary pages and subframes.
- `WindowHost` owns native windows, view stacking, focus and layout.
- [`Desktop`](../packages/engine/src/Desktop.ts) supplies platform services such as paths and dialogs.

Compose them with `developmentBrowser(url).pipe(Layer.provideMerge(platform))`, as
[the shared Rune host](../apps/shell/src/rune/Rune.ts) does. Supply updates and incoming links at launch.

A host declares which engines it has, in one place and in order: the first is the browser's engine, and
the only other list is Chromium then WebKit, the pair `EngineTrial` is made for. Its entry point passes
the adapters, as [`macos/main.ts`](../apps/shell/src/macos/main.ts) passes `[chromium, webKit]` or
`[webKit]`, and nothing past the entry point knows one engine from another. A Windows host with Chromium
alone would pass `[chromium]`: its entry point hands its host `{ engines: [chromium] }`, as macOS's hands
`runRune` its list, and the host gives each engine a channel of its line and puts them under the browser
with `nativeLayers`. Its native side routes the one engine it has, under `"chromium"`. The browser has no
`EngineTrial`, so every site opens in Chromium whatever its rule says.

`nativeLayers` takes the host's `ChromeTransport`, its `PortableHost` (profile folder, persistence and
view ID step) and the engines, each a `PlatformEngine` (its name, its hooks and its `PageTransport`). On a
native process the line gives each engine its channel (`nativeLine().pages(engine, root)`); the
`ChromeTransport` carries UI, window and desktop commands, untagged. UI messages and requests for profile
resources stay in process and go only to chrome subscribers. The
[isolation test](../apps/shell/src/engine/portable/views.test.ts) uses two independent transports and
creates the overlay before the main UI. For a host that carries its chrome and its one engine's pages on a
single trusted transport, `portablePlatform` passes it as both.

To add a desktop, supply its window and desktop services and report capabilities independently of the
platform name. Test each combination with
[the browser contracts](../apps/shell/src/engine/portable/platform.test.ts), and each list of engines with
`withBrowser`'s `engines` ([`hybrid.test.ts`](../apps/shell/src/engine/hybrid.test.ts)), and run native
smoke tests on the target system.

For an asynchronous host, see [the portable adapter](../apps/shell/src/engine/portable/platform.ts)
and its [in-memory transport](../apps/shell/src/engine/portable/memory.ts). Allocate a view ID immediately,
acknowledge it with `Ready` or `Failed`, and deliver events in order. The adapter buffers commands
until readiness and discards queued work on close.

### Add an engine

Use [WebKit](../apps/shell/src/engine/webkit/) and [Chromium](#pages-in-chromium) as working examples. An
engine is self-contained: it knows nothing of the other engines a platform has, or of hybrid. Keep the
existing browser, UI and desktop services.

1. **Name it.** Add its name to `EngineName` in [`@bark/engine`](../packages/engine/src/Engine.ts); its tag
   on the line is the name in lower case. If it is to pair with another in one window, `EngineTrial` and
   `engines` must learn that pair: today the only pair is Chromium then WebKit.
2. **Connect the pages.** Implement [`NativeEngine`](../apps/shell/src/engine/portable/native.ts) in a new
   adapter folder: its `name`, the page features it supports, whether it keeps hidden pages alive, and the
   `fields` it adds to everything sent to it. Its `connect` hears its own extra lines and sends through a
   channel that tags what it says. The [process adapter](../apps/shell/src/engine/portable/process.ts) owns
   the child process, matches requests to replies and reports its exit. Deliver events in order.
3. **Describe the engine.** Provide [`EngineHooks`](../apps/shell/src/engine/portable/platform.ts)
   for profile storage IDs, runtime versions, extensions, Widevine and process reports.
   Omit unsupported hooks. See [WebKit's hooks](../apps/shell/src/engine/webkit/engine.ts).
4. **Connect the window.** On macOS, implement [`PageHost`](../apps/shell/native/macos/Host.swift)
   in a separate Swift module, as [`WebKitPages`](../apps/shell/native/webkit/Pages.swift) does, taking the
   `EngineLine` it says everything on. [The macOS host](../apps/shell/native/macos/AppHost.swift) stacks the
   supplied views alongside its UI. Register the module in the
   [native build](../apps/shell/native/macos/build.sh) and add it under its tag to the engines
   [Compose.swift](../apps/shell/native/macos/Compose.swift) gives `EnginePages`.
5. **List it.** Add the adapter to the platform's list in its entry point
   ([`macos/main.ts`](../apps/shell/src/macos/main.ts)), and to the engines the build has
   ([`macos/engines.ts`](../apps/shell/src/macos/engines.ts)), which the smoke launcher runs. Test it with
   `withBrowser`'s `engines`, through the same `nativeLayers` over memory engines (`memoryNative`).

## Tab lifecycle

The shell [plans background work](../apps/shell/src/tab-lifecycle.ts) across all profiles once a minute.
`Desktop.memory` supplies physical and available bytes (on Rune, the Mac's memory less what Activity
Monitor counts as used, sampled at most every ten seconds in [`Desktop.swift`](../apps/shell/native/macos/Desktop.swift)). A host without readings gets the 8 GiB policy
with no pressure adjustment. With Memory Saver at Balanced, the normal target is about 1.5 live pages
per GiB, with a minimum of six and a maximum of 48. Protected pages count toward the target. Recently
viewed pages get five minutes of grace. Even within budget, unused pages sleep after 30, 60 or 120
minutes depending on RAM. Maximum halves the target (at least four), sleeps unused pages after 30
minutes with two minutes of grace, and handles four pages per pass. Off sets no target and no delay.
When available memory falls, in every mode, the planner shortens those delays and raises the limit
from two pages per pass to four or six.

Pages are put to sleep in the order Firefox's tab unloader uses (`sleepOrder`): each page's rank by
how long ago it was shown is added to its rank by memory, and the lowest total goes first.
`Page.processId` and `Desktop.processMemory` give a page's memory, an even share of its renderer's
working set when pages share one (on Rune, the footprint of the WebKit process the page draws in). A host that cannot measure a page is taken to hold 80 MiB, as Chrome
assumes.

`Page.inUse` asks the page itself, through a probe the [media script](../apps/shell/src/engine/activity-page.ts)
installs in the main frame, which of the uses in `PageUse` it has: typed text (trusted input and change
events on the field that still holds a changed value), its own `onbeforeunload` (a listener added with
`addEventListener` does not count, as in Chrome's discard rules), a connected `RTCPeerConnection` (made by
that name or `webkitRTCPeerConnection`), live
capture tracks, an open device, or Picture in Picture. The shell adds what it knows itself (driven,
closing, loading, playing, developer tools, notification permission) to make each tab's `awake`
reasons. `planTabLifecycle` never sleeps a tab with reasons and resumes a frozen one. Its own
`onbeforeunload` and notification permission, which a site can set and never clear, give way under memory
pressure and once the tab has gone unshown for four hours (`holding`, `SOFT_AWAKE_LIMIT`); typed text,
calls, capture and what the browser sees never do. A probe that says in use or takes longer than two
seconds (`PageSilent`) is a refusal (`refusal`), which `refusedAt` holds off for `REFUSAL_BACKOFF` (ten
minutes); showing the tab clears it. A probe that fails (`ScriptFailed`: the renderer went, or the script
threw) answers nothing in use, and the page may sleep.

`Page.close` takes how to close: `"Now"` drops the page, `"Unload"` runs its unload handlers first (and
answers any leave question Leave), and `"Ask"` runs `beforeunload` and lets the page ask
(`PageHandlers.beforeUnload`, an Effect that resolves to whether to leave). A portable host that can do
this declares `asksToLeave`: the shell sends `tryClose`, the host emits `Leave` with a serial when the
page asks and `Close` when the page agrees, and the shell answers `leave`. Chromium on macOS declares it, where Bark answers Chromium's dialogs (`BarkDialogs`); elsewhere Chromium closes pages as before and shows its own questions. On CEF, `tryClose` is
`close_browser(0)`, and `on_before_unload_dialog` turns the page's question into `Leave` instead of the
sheet. A page that does not close within five seconds of `dispose` with `unload` is closed by force.
The shell gives the page three seconds after the user's answer. Quit runs the same path for every live
page (`letPagesGo` in [`quit.ts`](../apps/shell/src/quit.ts)) after the downloads question, and waits
for a tab that was already closing; answering Stay to any page calls the quit off. Meanwhile the page
guard answers the quit `"Later"` (`Desktop.guardQuit`), so a quit the host holds (a logout, a restart or
the Dock's Quit, held for at most five seconds in `AppHost.swift`) stays held while pages go without
asking, and is answered yes once they are gone. A page that asks "Leave this site?", or one already asking
as the quit begins, lets the host's quit go first (`Desktop.releaseQuit`, as the downloads question does),
so the question never has a deadline under it; Leave then quits Bark itself, and Stay keeps it. A page that closes
while its question waits has the question withdrawn (`Leave` ends with the page).

A CEF browser that is downloading a file when its tab closes is parked: it loads `about:blank`, stays out
of the window (its view hidden, not torn down, which would end the browser), and closes when the download ends or Bark quits, so the download keeps reporting progress
and its file is renamed from `.part` when it completes.

CEF reports a renderer that stops responding through `on_render_process_unresponsive`. The host emits
`Unresponsive` and keeps the callback; the shell asks Wait or Kill Page and answers with `hang`
(`Page.answerHang`), and `Responsive` withdraws the question. Chromium treats a page with any DevTools
client attached as paused at a breakpoint and does not report it (`ShouldIgnoreUnresponsiveRenderer`).
Bark's CDP session for the media script is such a client, so the [Chromium patch](../chromium/patches)
adds `DevToolsAgentHostClient::MayPauseRenderer`, which `CefDevToolsController` answers false. It takes
effect with the next CEF build; an open DevTools window still suppresses the question.

WebKit's `dispose` hides a view that is in, entering or leaving full screen and waits up to five
seconds for it to settle before removing it (`FullscreenClose`), because removing a DRM view mid
transition crashes WebKit; a full screen one is first asked to close its media presentations, and its
window is not restacked meanwhile (`holdsStack`). On macOS 15, `closeAllMediaPresentations` keeps no reference to its completion
block, so Bark passes a block that lives for the whole process.

Hosts may provide `Page.freezing` if
they can safely suspend a background page in place and resume it synchronously. A frozen page still
counts toward the live budget. Sleeping releases the page and keeps its history, independent of the
profile's Archive deadline.
