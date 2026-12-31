# Chrome extensions

Install once from the Chrome Web Store in Settings → Extensions → Chrome, or with the store's own
"Add to Chrome" button in a Chromium tab. Bark owns the
profile’s installed list and supplies packages to each runtime. On macOS 15.4 and later, Bark also runs **Dark
Reader** and **uBlock Origin Lite** on WebKit pages of persistent profiles, including WebKit-only builds.
Settings shows each installed package and its availability in every engine. The address bar,
site controls and command palette offer actions only when the selected tab’s engine can run
them. Pinning survives engine switches. For a Chromium-only extension, switch the site to
Chromium using Bark’s site engine control.

Bark's own [ad and tracker blocking](content-blocking.md) works on both engines, with or without
extensions.

See the [compatibility lab](extension-lab.md) for the top 100 Chrome extensions, per-feature
results, and instructions to rerun the probes.

## Running the same package in two engines

- **One installation.** The [profile catalog](../apps/shell/src/content/extension-packages.ts) supplies enabled folders after
  checking their canonical path, manifest version and public key against the installed ID.
  The store download is signature-checked at install time. The WebKit adapter takes only the
  supported IDs. There is no second download, copied source tree or code injected into websites
  to imitate Chrome APIs. Private WebKit pages and offscreen agent pages don’t participate.
- **Two runtimes.** `content/profile-extensions.ts` routes tabs, toolbar actions, popups and badges
  to the selected page’s engine. Each runtime sees only its own tabs. Changing engines closes a
  tab in one runtime and opens it in the other. A failed WebKit load leaves Chromium available.
- **WebKit.** `native/webkit/Extensions.swift` attaches a profile’s `WKWebExtensionController`
  to its tab configurations. The context uses the store ID and the extension’s own resources.
  Extension workers and documents use the same WebKit browser identifier as tabs.
  Site grants cover required hosts and the web matches of declared JavaScript and CSS groups
  covered by the installation prompt. WebKit applies each group's exclusions during injection.
  Site grants apply to the context, so other granted APIs can also see those sites. Optional sites
  and external messaging origins alone grant no access. A toolbar click
  performs the native action on the selected tab. The host does not open extra install tabs,
  options tabs or arbitrary windows on behalf of the secondary worker. Native messaging, side
  panels and optional permission prompts aren’t implemented on WebKit.
- **Startup.** Bark starts workers as the profile loads and keeps the contexts when its last
  WebKit tab closes. An explicit background load failure or a five-second startup timeout
  unloads the failed context so remaining extensions can start. Chromium stays available.
  Reopening a tab reuses the loaded rules. WebKit can finish starting a
  worker before compiling its network rules. On cold profiles, uBlock Origin Lite blocked
  a test request after about five seconds in one run. In a later offscreen test on a busy
  machine it still let the request through at 37 seconds and blocked it at 62 seconds. **Early requests can get through.** The status in
  Settings describes the runtime, without guaranteeing that filtering is ready.
- **Settings.** Extension storage is separate in each engine. As a convenience, Bark follows the
  global on/off switch in Dark Reader’s popup and sends that setting to its other worker via a
  short-lived extension document. It leaves an automated receiver alone. This depends on Dark
  Reader’s popup markup and message format. Existing settings, per-site choices, account data
  and uBlock Origin Lite rules are never copied. Removing an extension unloads it in WebKit
  and requests deletion of its WebExtension storage before discarding the package. WebKit
  can retain compiled rules and internal metadata on disk.

## Chromium

Bark uses CEF 160 (Chromium 160.0.8195.82). The sections below describe the Chromium runtime.

## What CEF has

CEF removed its own extension API (`CefRequestContext::LoadExtension`, `cef_extension.h`) when it went
to Chrome's runtime. Its headers and the `cef` crate have nothing for extensions now. Chrome's own
extension system still runs inside it, once per Chrome profile (a request context with a `cache_path`):
it loads extensions, runs their service workers and content scripts, and keeps them across launches.
Nothing in CEF reaches it, so Bark goes through Chrome's own pages.

Every Bark page is a CEF browser inside a view of Bark's window. On macOS a browser given a parent view
is always Alloy-style (`cef_types_mac.h`), and Chrome's extension system treats an Alloy browser as half
a tab:

- Content scripts run in it, `declarativeNetRequest` rules apply to it, and an extension's messages
  from it carry a tab id (`sender.tab.id`). `tabs.get`, `tabs.update` and `tabs.sendMessage` work with
  that id.
- It is in no window (`windowId` -1). `tabs.query`, `windows.*` and the tab events
  (`tabs.onActivated`, `onUpdated`, `onCreated`) never see it.
- Chrome's UI for extensions is a Chrome window's: its toolbar, its popups, its install prompt, its
  context menu items and its side panel. An Alloy browser has none of it, and Alloy pages refuse
  `chrome://extensions`.

The DevTools protocol's `Extensions` domain (`loadUnpacked`, `uninstall`, `triggerAction`) only runs on
the browser target, which a page's session cannot reach, and it loads into the default profile only.

## How Bark runs them

`apps/shell/native/chromium/src/extensions.rs` keeps one hidden Chrome-style browser per profile, open on
`chrome://extensions` (a top-level window at -10000,-10000, `hidden`). Its page has
`chrome.developerPrivate` and `chrome.management`, which list, load, turn on or off and remove
extensions. `developerPrivate.loadUnpacked` asks for a folder with a file dialog, which the keeper
answers itself (`on_file_dialog`). The shell asks with `op: "extensions"` and one of `list`, `load`,
`remove` or `enable`. A profile without extensions makes no keeper.

`apps/shell/src/engine/chromium/extensions.ts` implements the Chromium runtime. Bark manages the package files.

- **Installing from the Chrome Web Store.** The shell downloads the package from the store's update
  service, reads the CRX (`content/crx.ts`) and checks its signatures as Chrome does for the store (every
  proof holds, the developer's RSA key makes the id, and the store's own ECDSA key signed it; CRX2 is
  refused), shows the person what it asks for (`approveInstall`), unpacks it
  into `<profile>/Extensions/<id>/<version>_0` with the store's public key in the manifest's `key`, and
  loads that folder. The key keeps the store's id, which native messaging hosts and the sites that
  talk to an extension know it by. The store's signatures (`_metadata/`) are left out, as Chrome
  refuses them in an unpacked folder. Settings installs by id or store address; the Arc import installs
  Arc's store extensions this way.
- **The store's "Add to Chrome" button.** Once Chrome's part of the button has run, its installer
  downloads the package from the update service through the download manager, from the store's tab, and
  installs the file once it is whole. CEF hands that download to Bark as any other, and Chrome's install
  would keep the extension out of Bark's list, so Bark cancels it (`webStoreInstallOf` in
  `content/extension-packages.ts`) and installs the extension the store page is about as Settings does,
  asking first, into the profile of the tab: a Private profile's goes in `Private Extensions/<id>/`. It is
  never in Downloads, and a failure is told in a message, as the store page has nothing of Bark's to show
  it. Chrome asks its own question first, then Bark its own. Chrome's installer is told its download was
  cancelled, whatever the person answers, and the store page leaves its button busy until it is reloaded.
  A click for an extension Bark already has, or is still asking about, does nothing more. Only a download
  Chrome's installer asked for counts, which the host tells by its request's referrer: the store, which no
  other site's page can name (`asks_to_install` in `native/chromium/src/downloads.rs`). The tab's address
  is not enough, as another site can start a download and then send its tab to the store. A link to the
  update service, anywhere, downloads a `.crx` file, and so does the button in a window the store's page
  was opened in as a popup.
- **Starting.** Chrome remembers what it loaded. As a profile starts, the shell loads any folder in
  its `Extensions` that Chrome lost, and the lender's for the Private profile.
- **Listing and removing.** Bark reads names and versions from validated package folders.
  It leaves disabled packages out and asks each runtime to unload a removed package before
  discarding its folder. Borrowed packages are read-only.
- **Toolbar buttons and popups.** A click opens the extension's popup page in a Chromium view of the
  profile that the browser puts over its window, hanging from the button, sized to its content
  within Chrome's 25–800 by 25–600, and follows it while it shows (measured every 200 ms), so a popup
  that draws after it loads, as Proton Pass's does, is not cut off. It closes on a press in a page, another tab, another profile, a
  second click of its button or `window.close()`. Before its own scripts run, the popup is given
  `tabs.query`, `windows.getCurrent` and `windows.getLastFocused` answered from Bark's tabs
  (`popup-script.ts`), with the tab it was opened over active. An extension that declares `activeTab`
  is also told that tab's address and title, as Chrome's grant would show them; one that does not is
  told only what `tabs.get` gives it, as in Chrome.
- **Tab ids.** CEF does not say which id Chrome's extensions know a Bark tab by. Bark's own small
  extension (`tab-ids.ts`) is written into each profile with extensions and left out of the list. As a
  popup opens, Bark gives each tab's page a fresh random token; the extension's content script hands it
  to its service worker, and Chrome tells the worker which tab sent it. The popup asks the worker which
  tab each token came from. The id never comes from the page itself: a page can keep its token back and
  have no id, but cannot take another site's tab's, whose token it never sees.
- **Tabs an extension opens.** `tabs.create`, `windows.create`, `runtime.openOptionsPage` and a welcome
  page on install open in the keeper's hidden window. The keeper sends each address to the shell, which
  opens it as a tab of Bark's, and closes Chrome's.
- **Native messaging.** Chrome looks for host manifests in `NativeMessagingHosts` in its user data
  folder, which is Bark's `Chromium` folder. As extensions start, and as one is installed or removed,
  the shell copies there the manifests in Chrome's, Chromium's, Arc's, Brave's and Edge's folders that
  name an extension the person installed in Bark (`allowed_origins`), so a host an app installed for
  them starts for the same extension in Bark. One naming none is not copied, and a copy whose extension
  has gone is removed.

## With Bark's build of CEF

`scripts/build-cef.sh` builds CEF with Bark's patches (`chromium/patches`). With them a page Bark makes
Chrome style with a parent view is no Alloy browser but a tab of a real Chrome window: each Bark window
has a Chrome `Browser` of its own per profile, whose window is Bark's (`bark_browser_window.mm`), with
none of Chrome's UI. Bark still owns the window, the tabs and their order; Chrome is told which tab
shows and which window has the key. `tabs.rs` finds the patch's functions in the framework, and with
stock CEF everything above runs as before.

- **Tabs and windows.** Bark's tabs are in `tabs.query`, `windows.*` and the tab events, with the ids
  the extensions see in `sender.tab.id`. A tab moved to another window moves to that window's `Browser`.
- **Clicks.** A button's click is Chrome's (`ExtensionActionRunner::RunAction`): the extension is given
  the tab (`activeTab`), and told of the click (`action.onClicked`) or its popup, as `action.setPopup`
  last set it, opens in Bark's popup view. A button that asks for its side panel
  (`sidePanel.setPanelBehavior({ openPanelOnActionClick: true })`) docks the page its manifest names
  (`side_panel.default_path`) at the right of the tabs, and closes it on the next click.
- **Badges.** What a button shows over the selected tab (`action.setBadgeText` and its colour) is read
  from Chrome as the tab changes and as the extension changes it, and drawn on its button. So are the icon
  and the words it set there (`action.setIcon`, `action.setTitle`).
- **The button's own menu.** A right-click on a button opens Bark's menu for the extension
  ([`extension-menu.ts`](../apps/shell/src/extension-menu.ts)): its store page, its options, Pin or
  Unpin, Manage Extensions… and Remove from Bark…. What the extension itself adds to that menu
  (`contextMenus` with the `action` context) is not in it.
- **Listing, loading, removing, turning on or off.** Asked of the profile itself
  (`bark_cef_extensions`), so there is no keeper window, whose `chrome://extensions` tab extensions
  would see.
- **Tabs an extension opens.** Chrome makes them in the Bark window's `Browser`; the shell is sent each
  address (`StrayClient`) and opens it as a tab of Bark's, in front. The extension was told Chrome's tab,
  which closes: an extension that keeps the id it made (`tabs.create`'s answer) loses track of it.
- **Popups and side panels** are no tabs: an extension's popup or panel page stays Alloy style, outside
  `tabs.query`, where the tab beside it is the active one of the current window. A side panel is told
  `tabs.getCurrent` is no tab, as in Chrome (`side-panel-script.ts`).
- **A page made before it is in a window** is a tab of the profile's Bark window last made key, or, with
  none yet, of a `Browser` of no window, whose tabs the first window's `Browser` takes.

Checked in a dev run of the Rune app on the patched framework (arm64): an `action.onClicked` extension
heard its click with the tab, `scripting.executeScript` ran in it through `activeTab` alone, its
`tabs.query` and `windows.getAll` saw one window with Bark's tabs and no keeper, its badge text and colour
reached the button, and its `tabs.create` opened as a Bark tab. uBlock Origin Lite's popup opened through
Chrome's click, showing `example.com` without `popup-script.ts`, and its badge showed its count. Still to
check by hand: 1Password's popup (an agent is not let open a password manager) and moving a tab between
two Bark windows.

An extension's `contextMenus` items are in the page's menu, and it hears which was picked and in which tab.

The keys an extension's manifest asks for its button (`commands._execute_action`) click it,
pinned or not, while the tab's engine runs the extension, and the palette shows them beside it. A Bark action on
the same keys keeps them, and so does the extension installed first; keys without ⌘ or ⌃, those with an arrow or
Delete, and the ⌃ letters macOS edits text with (⌃A, ⌃E, ⌃K…) are left to typing. The keys close the palette, a
menu, a panel or the find bar first, leave a site's permission prompt open, and do nothing over what holds
something of the person's: the first launch, an import, Settings.

Still missing with the patch: the rest of `chrome.sidePanel` (`open`, and a page or an on/off set with
`setOptions`), an extension's other keyboard `commands`, changing its keys, and the
button's own menu.

## Checked

In an isolated hybrid profile on macOS 26.7.3, the native Rune host loaded Dark Reader 4.9.135 and
uBlock Origin Lite 2026.1214.1444 from the same package paths in both engines. After warmup, a local
fixture’s `/pogoadkit.js` request was blocked in both. Switching Dark Reader off in its WebKit popup
turned both pages white, and switching it on in Chromium darkened both. The WebKit uBlock popup
identified the fixture host. Closing and reopening the last WebKit tab retained blocking. Fresh
navigations in both engines after removal loaded the script and stayed white.

In a dev run of the Rune app (CEF 158.0.7):

- uBlock Origin Lite (`ddkjiahejlhfcafbddmgiahcphecmpfh`) installed from the store, with its store id,
  and was enabled after a restart. Its rules blocked `pagead2.googlesyndication.com` in a Bark tab while
  `example.com` loaded. Its welcome page opened as a Bark tab.
- Its popup opened at 273 by 223, showed `example.org`, filtering mode "optimal" and its controls, and
  its `tabs.query({ active: true, currentWindow: true })` gave the Bark tab's id and address.
- An unpacked extension in the profile's `Extensions` folder loaded as the profile started, and its
  `runtime.sendNativeMessage` reached a test host through a manifest in `Chromium/NativeMessagingHosts`
  and got its answer back.

## Updates

Chrome does not update an extension loaded from a folder, so Bark does
([`extension-packages.ts`](../apps/shell/src/content/extension-packages.ts)). Ten minutes after it starts, and
every five hours from then on, it asks the Chrome Web Store which of the profile's extensions have a newer
version, and installs each while its popup and side panel are closed. A version that asks for more than the one the person
agreed to waits for them: "Update" or "Not Now", which is asked again after a restart. An extension borrowed
from another profile is updated in its own.

## Logs

`bark extension-logs <id>` prints what an extension logged in its own pages and in its content scripts since
Bark started ([`extension-logs.ts`](../apps/shell/src/engine/chromium/extension-logs.ts)). Its service worker's
console is not there: Chromium gives that only to developer tools attached to the worker, which keep it from
ever stopping. Hearing it otherwise needs a change to Bark's build of CEF.

## Limitations of stock CEF

- **A button without a popup.** `action.onClicked` is sent by Chrome's toolbar, and there is no API to
  send it; such a button says so when clicked. So do the extension's own toolbar menu and its keyboard
  shortcuts (`commands`) but the button's.
- **`activeTab`.** Bark's button grants nothing. A popup that declares it is told the active tab's address and title, but
  an extension that scripts the page or reads its contents through `activeTab` alone is refused, unless
  it has host permission for the site.
- **What Chrome draws.** Badges, `action.setIcon`, `action.setPopup` (the manifest's popup is shown),
  `contextMenus` items, the side panel (`chrome.sidePanel`), Chrome's own install prompt for the Web
  Store's "Add to Chrome" button and Chrome's extension error log. Bark lists no menu items and no side
  panels for Chromium.
- **`tabs.query` outside a popup.** A service worker that queries tabs sees only the keeper's hidden
  page; tab events never fire for Bark's tabs. Extensions that track tabs from their worker (tab
  managers, session savers) do not work.
- **Hosts that check the browser.** Some native hosts accept only browsers they know by their code
  signature (1Password's does); those refuse Bark's Chromium.
- **A tab loaded before its profile's extensions.** It has no id for a popup until it loads again.
