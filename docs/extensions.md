# Extension support (Electron 45.5, electron-chrome-extensions 4.10)

For Bark’s own extension format, see [Bark mods](mods.md). The [1Password mod](mods.md#use-1password)
uses the official extension installed in the current profile. With version 8.12.48.25 in an isolated
profile, the sidebar, Settings and palette all opened or resumed setup. After a restart and 38 seconds
idle, the worker was running on activation and **Continue** reached **Start setup**. Electron logged
startup and runtime messaging warnings. Account sign-in, desktop pairing, passkeys and autofill remain
unverified.

Tried in a dev Bark on a fresh profile: each one installed, its service worker started with no errors at
launch, after a relaunch and when woken from idle, its content scripts ran on a page, and its toolbar popup
opened. The extensions in Settings' one-click list are the first six.

| Extension             | Worker    | Result                                                                       |
| --------------------- | --------- | ---------------------------------------------------------------------------- |
| uBlock Origin Lite    | ES module | Works: blocks trackers (static and dynamic rules), popup shows the site      |
| 1Password             | ES module | Works: worker runs, onboarding opens, content scripts run; sign-in untried   |
| Bitwarden             | classic   | Works: worker runs, popup opens, content scripts run; sign-in untried        |
| Dark Reader           | classic   | Works: darkens pages, popup opens                                            |
| Grammarly             | classic   | Works: worker runs, popup opens, content scripts run                         |
| React Developer Tools | classic   | Works: worker runs, popup opens, content scripts run; DevTools panel untried |
| Vimium                | ES module | Works: link hints come up (through its worker), popup opens                  |

uBlock Origin Lite and 1Password used to stop at their first top-level line that read an API
`electron-chrome-extensions` adds (`browser.commands`, `browser.windows`). That was not their ES module
workers: both take Chromium's own `browser` namespace when there is one, and the library adds its APIs to
`chrome` alone. The extensions' preload makes `browser` the same object as `chrome`
(`apps/shell/src/extension-preload.ts`), which starts them both.

Dashlane offered to fill nothing: it analyses a page's fields only in a tab it is told is active, by the
`sender.tab` of its content script's messages or by `tabs.onHighlighted`. Electron's `sender.tab` says
every tab is inactive and in window 0, and nothing fired `tabs.onHighlighted`. The same preload has
`sender.tab` say whether the tab is active and which window it is in, and fires `tabs.onHighlighted` with
`tabs.onActivated`, as Chrome does; `tabs.get` and `tabs.query` call the active tab, and only it,
highlighted and selected. `bark extension-logs <id>` shows what an extension's worker and content scripts
log (see [Agents](agents.md)).

1Password's popup could hang on "Loading…" with its accounts' icons. It talks to the 1Password app over
native messaging, and `electron-chrome-extensions` 4.10 read each chunk of the app's output as exactly one
message: a reply split across chunks failed to parse and was lost, a second message in the same chunk was
dropped, and messages it sent were sized in UTF-16 units instead of bytes. `patches/` (Bun's
`patchedDependencies`) frames both directions by their 4-byte length.

It also stayed on a loader when the 1Password app was not running. Chrome keeps an extension's service worker
running while it has a native port open; Electron stopped 1Password's after 30 idle seconds. An alarm then
woke it every minute, and it reconnected from scratch. A popup opened while the worker was starting lost its
request to launch the app, so nothing launched it until the app was opened by hand. Each worker also left its
`1Password-BrowserSupport` process running, hundreds a day. The same patch keeps a worker alive while it has a
native port open (`ServiceWorkerMain.startTask`), and closes a port's host when its worker stops or its page
goes away. It also closes a `runtime.sendNativeMessage` host once it has answered, and rejects the call if the
host exits without answering.

An extension that set its toolbar badge for a tab (say a mark on the tab it just acted on, from
`action.onClicked`) showed nothing there once it had also set a badge for all tabs, even an empty one: the
library's `<browser-action>` let the global badge text, colour, title and icon win over the tab's. The patch
puts the tab's values first, as Chrome does, and falls back to the global ones where the tab has none or
cleared its own, both on the button and in `action.getBadgeText`, `getTitle` and the other getters.

Still missing, for any extension that calls them: `chrome.storage.managed` (Grammarly waits on it and
carries on), and `contextMenus.update` and `extension.isAllowedFileSchemeAccess`, which log that they are
not implemented yet.

## Side panels

Neither Electron nor `electron-chrome-extensions` has `chrome.sidePanel`, so an extension built around one
would throw as its worker started, and its toolbar button, which has no popup, would do nothing. Bark
answers `chrome.sidePanel` itself for an extension with the `sidePanel` permission
(`apps/shell/src/side-panel-preload.ts`, which runs before the library freezes `chrome`, and
`apps/shell/src/engine/electron/side-panels.ts`): `setPanelBehavior`, `getPanelBehavior`, `setOptions`,
`getOptions`, `open`, `close` and `getLayout`.

The panel docks at the right of the tabs, in a card with the extension's icon, name and a close button,
and the tabs give it their room. A profile has one panel open at a time, as a Chrome window does: opening
another extension's replaces it, and switching profiles shows the other profile's. Links it opens in a new
tab open in its profile. Removing or turning off the extension closes it.

The toolbar button (or the Extensions menu item) opens and closes the panel when the extension asked for
that with `setPanelBehavior({ openPanelOnActionClick: true })`. What an extension sets is saved with the
profile (`side-panels.json` in its storage; a private window's is forgotten), as Chrome keeps it: Electron
fires neither `runtime.onInstalled` nor `runtime.onStartup`, where extensions usually set it. For the same
reason, the button of an extension that never set it, has a panel and does not listen to
`action.onClicked` opens its panel too, where Chrome's would do nothing.

Bark shares one fixed-width panel across tabs. It ignores per-tab options passed to
`setOptions({ tabId })`.

## Pinned extensions and the Extensions menu

Extensions can be pinned to the address bar from Site Controls or Settings ▸ Extensions ▸ Chrome (saved per profile
in `extensions.json`). As in Arc, the app menu's Extensions menu lists the profile on screen's extensions by
name, with their icons. Choosing one clicks its toolbar button, pinned or not: its popup opens at the top
right of the tab, or the extension hears `action.onClicked`. Under them, Add Chrome Extension… opens the Chrome Web
Store in a new tab and Bark Store & Extensions… opens Settings ▸ Extensions. Select **Chrome** there to manage Chrome extensions. The command palette has both of those
too, and typing `bark://extensions` or `chrome://extensions` in the address opens Settings ▸ Extensions as
well (`bark://settings` and `chrome://settings/…` open Settings). The menu changes when you switch profiles
or install or remove an extension.
