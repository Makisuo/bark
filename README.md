# Bark

A Chromium browser in the spirit of Arc: a vertical sidebar of tabs, built on Electron with its UI in
[Effect UI](https://github.com/Effect-TS/ui).

## Layout

- `apps/shell` is Electron's main process. It owns the window, the tabs (one `WebContentsView` each),
  the persistent session, Chrome extensions (`electron-chrome-extensions`) and the Chrome Web Store
  (`electron-chrome-web-store`), and the app menu, whose accelerators are the keyboard shortcuts.
- `apps/ui` is the browser's own UI: an Effect UI page in a full-window view under the active tab. It
  draws the sidebar and gets the browser's state from the shell over IPC. Its views (the sidebar, the
  overlay, a Little Arc's toolbar) stay on the UI's own document: they cannot be navigated elsewhere, a
  link dropped on them does not load there, they open no windows, and the shell takes commands only from
  that document in their top frame.
- `packages/protocol` is what the two say to each other: `BrowserState`, `ShellCommand`, `UiRequest`,
  as Schemas both sides decode with.
- `packages/control` is the agent control API (`ControlRpcs`, an Effect `RpcGroup`) and where a running
  Bark's socket is found.
- `apps/cli` is `bark`, the command line and MCP server for agents.
- `apps/web` is the landing page: one Effect UI page, rendered to HTML when it is built.
- `assets/brand` holds the Bark mark and app icon (see its README for the palette).

## The sidebar

As in Arc: Favorites (an icon grid) and Pinned tabs sit above the divider and are saved to `sidebar.json`
in the profile; Today tabs below it are saved there too, open newest first, and go to the Archive when cleared or left unseen. Drag tabs between the three, or
right-click one for its menu. Drag the sidebar's edge to resize it (double-click for the default width).
Shortcuts: ⌘S slides the sidebar away, ⌘D pins or unpins the tab, ⇧⌘C copies its URL (⌥⇧⌘C as a
Markdown link) and says so in a toast at the page's foot, ⇧⌘2 copies a screenshot of it, ⌘1 to ⌘8 go to the
tab at that place (⌘9 to the last), and ⌃1 to ⌃9 to the profile at that place. As in Arc and Chrome, ⇧⌘R
reloads without the cache, ⌘+, ⌘- and ⌘0 zoom, ⌥⌘U views the page’s source and ⌘P prints. ⌘/ (or Help ▸ Keyboard Shortcuts) lists them all, searchable.

## Settings

**Settings…** (⌘, or the Bark menu) opens a sheet over the page with its sections down the side: General
(default browser, where the address bar goes, the sidebar, the search engine, how long Today tabs wait for the Archive, whether ⌘Q
asks before quitting, import from Arc and from Chrome and its kind), Appearance (light, dark or auto, and the active profile's theme), Profiles (rename, switch, and
each one's menu for its icon, colour and delete), Extensions (open the Chrome Web Store, paste a store link
or id to install it, add a popular one in a click, pin or remove what is installed), Privacy (clear browsing data), Agents (agent control, connected agents, the `bark` command) and About (version, updates,
help). It keeps no settings of its own: each control sends the command its menu item or the sidebar
already sends (installing is `InstallExtension`, which reports how it goes in `extensionInstall`), so it always shows what `BrowserState` says (`apps/ui/src/Settings.ts`).

Installing an extension asks first, as Chrome does, whether it comes from the Web Store's Add button or
from Settings: "Add “Dark Reader”?", with what it can do in Chrome's words (read and change your data on
all websites or on the sites it names, read your browsing history, manage your downloads, …) and Add
Extension or Cancel. The lines come from its manifest's permissions, host permissions and where its content
scripts run (`apps/shell/src/extension-manifest.ts`); a permission Chrome installs without a word says
nothing, and one Bark has no words for is named as it is. Settings downloads the extension before asking
and deletes it again on Cancel. The store's button asks through `electron-chrome-web-store`'s
`beforeInstall`. Extensions an agent installs (it asks in its own dialog), Arc's that an import brings
over and `BARK_EXTENSIONS` are not asked about again.

## The address bar

Navigation and the address sit in one of two places, switched with View ▸ Switch Address Bar Layout (or
Move Address Bar in the palette) and kept in `layout.json`:

- **On top of the page**, as in Dia: a bar that reads as one card with the page, drawn in the
  colour along the page's top edge. The shell reads a thin strip of the page's top (`View.captureTop`,
  `page-color.ts`) after it loads or moves within itself, and once a second for the tabs on screen; with no
  one colour there, the bar keeps a neutral one. The address shows the site and the page's title, and under
  the pointer opens into a field across the bar with the whole URL, copy link and the site controls. It
  stays when the sidebar slides away, standing in past the traffic lights.
- **At the top of the sidebar**, as in Arc (the default): the window's buttons and navigation in its top row, and the
  address as a pill under them.

With no tab on screen, the page's place is a blank tab with a field that opens the palette, and Reopen
Closed Tab when there is one.

What is typed that is not an address is searched for with the engine chosen in Settings ▸ General: Google
until another is picked, or DuckDuckGo, Bing, Brave Search, Kagi, Ecosia, Perplexity, or an http or https
address of one's own with `%s` where the search goes. It is kept in `layout.json`, and the palette, the
address bar and agents' `open` all search with it (`packages/protocol/src/address.ts`). Script typed or
pasted as an address (`javascript:`, however its letters are broken up by tabs or line breaks) never
runs: it is searched for as text. Nor is a page drawn from the address itself: a `data:` URL opens only as
a picture, sound, video, plain text or a PDF, and one holding a page (HTML, XHTML, SVG, XML) is searched
for, since a pasted one could pass for any site with an address that says nothing of where it came from.

A page whose host's untrusted certificate the user chose to visit anyway says so before the address, in
either place, as a red **Not Secure**, and the site controls' footer says Not Secure too, for every page of
that host until Bark quits.

As in Arc, a tab only has a page while it is needed. Favorites and Pinned tabs come back asleep at launch
(and arrive asleep from an import), as their URL, title and icon, and load when first selected. A tab left
unseen for an hour goes back to sleep, keeping its history, unless it is playing sound, has developer tools
open, or is what a profile shows. The shell sends the UI the browser's state at most once a frame, and
serves inline (`data:`) icons at short `bark-icon:` URLs instead of sending them every time. It keeps up to
a thousand of them (8 MB), letting the least recently shown go first but never one the state last sent
shows; one seen again comes back at the same URL (`apps/shell/src/favicons.ts`).

## The Archive

As in Arc, Today tabs are not kept forever. A Today tab left unseen for 12 hours goes to the profile's
Archive, asleep or not, unless it is playing sound, has developer tools open, is driven by an agent, or is
what a profile shows. Clear Today sends its tabs there too. How long a tab may go unseen is chosen per
profile, in the Archive itself: 12 hours (Arc's default), 24 hours, 7 days or 30 days. The time counts
while the Mac sleeps, and the tabs are checked once a minute. Favorites and Pinned tabs are never archived.

**Archive** (the Tab menu or the palette) opens it over the page, newest first: type to search titles and
addresses, click a tab or press Enter to open it again as a Today tab (which takes it out of the Archive),
and use the cross to forget one. The palette lists the archived tabs that match what is typed under
Archive, leaving out any whose address is open again. Each profile keeps its own in `archive.json`, with
the tab's URL, title, icon and when it was archived, up to 500 tabs (the oldest go first, and an address
archived again moves to the top rather than being kept twice). Blank pages are let go, not archived. Today tabs are kept across launches and updates in
`sidebar.json`, asleep like Favorites and Pinned tabs, with when each was last seen, so the time a tab
has left before the Archive carries over a relaunch.

## Across launches

Quitting, relaunching or updating brings the window back as it was: every tab, Favorite, Pinned and
Today, in its place, with its groups, splits and folders, and the tab on screen shown again. Each tab
comes back asleep and wakes where it was, with up to 50 pages of Back and Forward either side (their
addresses and titles, not form or scroll state). The tabs ⇧⌘T can bring back are kept too, in
`closed-tabs.json`. The Private profile does not come back: nothing of it was kept (see Profiles).

## Folders

As in Arc, Pinned tabs can sit in folders, and folders in folders, in any order with the tabs. Make one
with **New Folder** (⌥⌘N, the plus menu, the Tab menu or the palette), which goes at the top of Pinned; with
**Add to New Folder** in a tab's menu, which takes the tab's place; or by dropping one tab on the middle of
another, which folds the two into a folder where the second one was. A new folder's name is selected to
type over: Enter keeps it, Escape keeps the old one. Double-click a folder, or right-click it and choose
Rename Folder…, to rename it later.

Click a folder's row to collapse or expand it; a collapsed folder still shows its tab that is open, as Arc's does. Drag tabs into a folder by dropping them on its row (they go
first) or between the tabs in it, and out by dropping them anywhere else; drag a folder's row to move it
with all it holds, into another folder too. A tab's menu also has **Move to Folder** and **Remove from
Folder**. A folder's menu has Rename, Collapse or Expand, New Folder Inside, **Remove Folder, Keep Tabs**
(its tabs and folders take its place) and **Delete Folder and Its Tabs**. Pinning a tab with ⌘D puts it at
the end of Pinned, outside any folder.

The shell keeps each profile's Pinned section as a tree (`apps/shell/src/pinned.ts`); the sidebar's flat
order of tabs follows it, and the UI gets each Pinned tab's folder and each folder's place among its
parent's children, and builds the tree back (`apps/ui/src/pinned.ts`). Folders are saved with the Pinned
tabs in `sidebar.json`: each folder (`{"kind": "Folder", "id", "name", "collapsed"}`) comes before what it
holds, and every tab or folder inside one names it in `folder`. A file from before folders reads as it did.

## Split View

As in Arc, two to four tabs can sit side by side in the page's place. **⌃⇧=** (Split View with New Tab,
in the Tab menu and the palette) opens the palette to pick what goes beside the page: type an address or a
search for a new tab, or pick an open tab. Or drag a tab from the sidebar onto the left or right edge of the
page, where the pane it would take lights up, or right-click it for **Open in Split View**. Drag the
divider between two panes to resize them (double-click it to even them out). A split is one row in the
sidebar, its tabs side by side; dragging the row moves the split, and dragging one of its tabs elsewhere
(or onto the page's edge) takes that tab out of it. **Separate Split View** (the Tab menu, the palette or a
tab's menu) makes them rows of their own again; closing a pane closes that tab only.

- **The focused pane** is the active tab: the address bar, the site controls, the shortcuts and every
  action act on it, and the sidebar shows it lifted in the split's row. A click in a pane focuses it (the
  shell hears the page's mouse-down and focus), and a ring in the gap round it shows which one it is.
  Ctrl+Tab steps through the split's panes before moving on.
- **On and off screen**: selecting any of a split's tabs brings the whole split back, focused on that tab;
  selecting a tab outside it shows that tab alone. The panes that leave the screen do what a tab left does:
  a video playing in one floats in Picture in Picture. The sidebar's media player counts every pane on
  screen as on screen, and the find bar hangs over the focused pane, which it searches.
- **Full screen**: a pane's own full screen (a video's button) fills the window over the other panes, and
  leaving it puts the split back.
- **Sleeping**: every pane of the split a profile shows counts as on screen, so none of them sleeps.
- **Where splits live**: in Pinned (in a folder too) or Today. Favorites stay out of splits, since their
  grid has no row for one; making a split's tab a Favorite takes it out of the split. A split moves as one
  into a folder or a zone, whichever of its tabs was moved, and a tab an agent adds to a group leaves its
  split. A Pinned split is saved with
  `sidebar.json` (each tab carries its split's id and its share of the width) and comes back as one, as a Today
  split does; a Today split goes with Clear.

The shell keeps each profile's splits and lays the panes out (`splitBounds` in `apps/shell/src/layout.ts`,
from `paneSpans` in `packages/protocol/src/split.ts`, which the UI's divider and ring use too). Dropping on
the page works through the overlay's view: while a tab is dragged the shell lays it over the page alone, not
the sidebar, with an edge on each side to drop on (`SplitDrop.ts`), and takes it away when the drag ends.

## Live folders

As in Arc, a live folder sits above the Pinned tabs and fills itself. **New Pull Requests Folder** (the
plus menu, the Tab menu or the palette) adds one listing your open pull requests on GitHub: review
requests first (their glyph in the accent), then your own (green; drafts dimmed). Click one to open it,
or go to the tab already on it; click the header to collapse it, right-click for Refresh and Remove.
It is read at launch, every three minutes, and when the window comes back after a minute away.
It signs in as the GitHub CLI does: `GH_TOKEN` or `GITHUB_TOKEN`, else `gh auth token`. Without one
the folder shows a key, which looks again and otherwise says to run `gh auth login`. The folders are
kept per profile in `live-folders.json`; their items are not saved.

## Peek and Little Arc

As in Arc, a link from a Favorite or Pinned tab that opens a new tab on another site opens in **Peek**
instead: the page floats in a card over the tab, under a dim. Escape, a press outside the card or ⌘W closes
it; **Open in Tab** (⌘O) keeps the page, history and all, as a Today tab. Links within the same site
(subdomains count: `mail.google.com` and `docs.google.com` are one site), ⌘-clicks, popups and tabs an agent
drives open as they always did. The page is a view of its own over the overlay view, which draws the card's frame. A page in Peek
whose renderer crashes would leave the card blank, so it becomes a Today tab instead, which says it
crashed, with Reload.

Links from other apps open in **Little Arc**: a small window of its own, in the profile on screen, with
Back, Forward, Reload, the page's title, Copy Link and **Open in Bark**, which moves the page into the
main window as a Today tab; so do ⌘O and making the window big (its green button, or a double-click on its
title bar). ⌘W, ⌘R, ⌘[ and ⇧⌘C act on its page, and a copied link (⇧⌘C, ⌥⇧⌘C or Copy Link) is said in the
toolbar for a moment, in place of the title; any other shortcut brings the main window forward. Links arrive from macOS (`open-url`, while Bark is the default browser), from the command line
(`bunx electron . https://example.com`) and from a second launch, which hands them to the running Bark. The
link that launches Bark is caught before the app is ready (`apps/shell/src/links.ts`). Windows hands a link
over on the command line too, after `--`, so a link can never pass for one of Chromium's switches.

**Make Bark the Default Browser** (File menu or the palette) registers Bark for http and https; macOS asks
to confirm. The released app declares both schemes in its `Info.plist` (`scripts/pack-mac.sh`). Run as
`electron .`, it registers Electron's own bundle instead, so try it with a built Bark.app.

Windows lets no app make itself the default browser, so there it goes another way
(`apps/shell/src/default-browser.ts`). Bark says it is a browser in the registry, for the user alone: a
`StartMenuInternet` entry with its `Capabilities`, the `BarkURL` ProgID its links open with, and a line in
`RegisteredApplications`. The installer writes these (`scripts/installer.nsh`) and takes them away again
when Bark is uninstalled; Bark writes them again before it asks, with `reg import`, so a copy from the zip,
or one moved since, points at where it is now. Then it opens Settings ▸ Default apps at its own page
(`ms-settings:defaultapps?registeredAppUser=Bark`), where the user picks it for web links; Settings and the
onboarding say so before the button is pressed. Whether Bark is the default is read from the user's choice
for https, again each time the window has the focus back. On Linux it also runs
`xdg-settings set default-web-browser bark.desktop`, the `.desktop` file the packages install (or the one
in `CHROME_DESKTOP`), since the desktop's web browser is what most apps open links with.

## Profiles

Each profile has its own session (cookies, history, extensions, site permissions), its own Favorites,
Pinned and Today tabs, a name and icon, and its own theme, which fills the window while it is on screen.
Its tabs keep running while another profile is showing. Swipe two fingers sideways over the sidebar to
slide between profiles, as in Arc: the panes follow the fingers, the next profile's theme fades in with
its pane, and the swipe lands as the fingers lift, on the next profile or back where it started
(`apps/ui/src/swipe.ts` decides which, from how far it went and how fast). ⌥⌘← and ⌥⌘→ switch too, as do
the icons in the bottom bar. Click a profile's name at the top of its pane to rename it or change its icon,
and the active profile's icon to edit its theme; right-click either for the profile's menu (name and icon,
theme, delete). The plus by the icons turns into a cross and opens a menu above it, as in Arc's: New Profile (in the next preset theme no profile has), Edit Theme…, Import from Arc…, Import Bookmarks and History… and New Tab; the arrow keys and Enter work in it, and the plus, Escape or a press outside closes it. The
list is `profiles.json`; the default profile keeps its files where they always were, and every other one
lives in `profiles/<id>/` with a partition of its own. Themes are shared by every profile (`themes.json`).

**New Private Profile** (⇧⌘N, the File menu, the plus menu or the palette) is Bark's private window: a
profile in the same window, after the others, that keeps nothing. Its session is a partition without
`persist:`, so Chromium holds its cookies, storage and cache in memory alone, and each Private profile is a
new, empty one. It loads no extensions and has no Chrome Web Store. It wears the Private theme, near-black
whatever the system's appearance, with a hat-and-glasses icon, a header that says nothing is kept, and
"Search Privately" in the palette; it is not renamed, given an icon or another theme. Swiping, ⌥⌘← and ⌥⌘→
and ⌃1 to ⌃9 reach it like any other profile. ⇧⌘N again goes back to it, as there is one at most. **Close
Private Profile** (its menu, the Profile menu or the palette) closes its tabs, Peek and Little Arcs, clears
its session's data though it was only in memory, and puts the profile shown before it back on screen;
quitting does the same, and the next launch has no Private profile. Closing its last tab leaves it open.

Nothing of it is written (`apps/shell/src/private.ts`). It is never in `profiles.json`, which names the
profile before it as the active one while it is on screen, nor in `themes.json`. Its tabs and closed tabs
stay in memory (⇧⌘T works while it is open), and it keeps no history, not even for the palette. Its Today
tabs are let go rather than archived, and it has no Archive, live folders or theme editor. Its site
permissions and boosts last as long as it does; its pages leave no snapshot to wake to. Its downloads are
in the bucket while it is open but never in `downloads.json`, and leave the list when it closes; the files
stay in Downloads, as Chrome's do. A screenshot taken in it is the same. Its tabs cannot be moved to
another profile, nor another's to it, and a link from another app opens in the profile before it. Its
directory, `profiles/private-<id>/`, is sealed in `Storage` before it starts: anything asked to be written,
appended or made inside it is refused and logged, so a write the browser forgot to skip lands nowhere.
Agents see it by name alone, with no tabs: while it is on screen they see no active tab, site or overlay,
and they cannot open a tab, run an action or use extensions or boosts there; its tabs, groups, downloads and
Little Arcs are left out of `state` and `watch`. What is done in it is not counted in usage data.

Every file in the profile is written whole or not at all (`apps/shell/src/storage.ts`): to a hidden file
beside it, flushed to disk, then renamed over it, one write at a time, so a crash or a full disk leaves the
old file or the new one and an older write never lands after a newer one, not even the one made at once
as the browser quits. Each write of a JSON file keeps the version it replaces as `<name>.bak`. Reading one
back, a file Bark cannot read at all is kept beside it as `<name>.corrupt-<time>` and its `.bak` is used
instead when that can be read; without one, it starts over as on a first launch (but for `telemetry.json`,
which then counts as off). A file that is a list (the tabs, closed tabs, Archive, history, profiles, live
folders, boosts and downloads) is read entry by entry: an entry this Bark cannot read, one a later Bark
wrote say, is left out and the rest are kept, with the file as it was kept beside it once
(`apps/shell/src/recovery.ts`). Each of these is logged by the file's name alone.

## The command palette

⌘T (new tab) and ⌘L (this tab), or a click on the address or New Tab, open the palette: a URL or
search, the open tabs, pages you visited before, and every browser action, fuzzy-matched. It is a
transparent view of its own over the window, loaded from the UI's build with `?view=palette`. The actions
are defined once in `packages/protocol/src/actions.ts`, which the app menu and the palette both use.

As in Chrome and Arc, an address being typed completes inline to the site visited most that starts with
it (or, once a `/` is typed, the page), counting each page's visits in the history and the open tabs:
Enter goes there, Tab or → at the end takes the completion to keep typing, and deleting turns it off until
the next character. The completion is the first result, with what was typed alone below it.

## History and closed tabs

Each profile keeps its browsing history in `history.json`: every web page (`http:` and `https:`) it
visited, once each, with its title, icon and last visit, newest first, up to a thousand. A page that
rewrites its address in place (`history.replaceState`, as a map or a video's time does) stays one entry. Typing in the palette
finds them under History, below the open tabs, leaving out pages a tab is already on. The history is not
part of `BrowserState`, which agents read too: the shell sends it on a channel of its own
(`Channel.history`) to the palette's view alone, while the palette is open and only when it changed. It is
written at most every two seconds, and at once when the browser quits. Inline (`data:`) icons are not
kept.

**Clear Browsing Data…** (⇧⌘⌫, the Bark menu or the palette) opens Settings ▸ Privacy, which clears the
active profile's browsing: its history from the last hour, today, the last 7 days or all time; cookies and
every site's storage, and the cache, which Chromium keeps no dates for and so are cleared whole whatever
the range (the extensions' own storage stays); and the downloads list from that range, keeping the files.
With All Time, clearing the history also forgets the closed tabs and each tab's Back and Forward. It asks
once more, naming what goes, before it clears.

⇧⌘T (Reopen Closed Tab, in the File menu and the palette) brings back the profile's last closed tab, as in
Arc: in its zone and at its place there, with Back and Forward as they were, restored as a sleeping tab
wakes (`navigationHistory.restore`). Each profile remembers its last 25 closed tabs while the browser
runs; they are not saved across launches. Tabs agents close, tabs moved to another profile and Today
tabs archived for being left unseen are left out; cleared ones are not.

## The site controls

The sliders button in the address bar opens a popover over the page, in the same overlay view as the
palette: share, copy link, screenshot (to the clipboard and Downloads) and developer tools; the extensions,
each with a pin that decides whether its button also shows in the address bar (`extensions.json` in the
profile); and the site's camera, microphone, location, notifications and Apps, opening links in other
apps on the computer (Ask, Allowed or Blocked per origin, in `site-permissions.json`), sound and zoom.

When a site asks for one of those that is still Ask, Bark holds the request and asks, as Arc does: a card
hangs from the address bar (at the page's top left while it is in the hidden sidebar) with Block, Allow Once and
Allow. Allow and Block are saved for the origin in `site-permissions.json`; Allow Once lasts until the page
navigates or closes; Escape or a press outside refuses just that request, and the page is not asked for it
again until it navigates, so a page that asks again whenever it is refused cannot keep the prompt up. The
page keeps the keyboard, and the answers take a click only half a second after a request appears, so a
click meant for something else cannot answer it. A frame asks for its own origin, and the card names the page it is in; a frame that has
left the page by the time it is answered is refused. A tab's requests are asked one after another, a
request from a tab in the background waits until the tab is shown, and a request whose tab closes, sleeps,
crashes or navigates away is refused. A page that is not a tab (a popup window) or has no origin (`file:`) is refused what is still Ask.
Electron can only answer a site's permission _check_ yes or no, so until it is allowed a permission at Ask
reads as not granted (`Notification.permission` is `"denied"`), and a site has to request it to be asked.

A site that follows a link for another app (`zoommtg:`, `vscode:`, `mailto:`) asks the same way, and the
card names the app the system would open it in (or the kind of link, when it names none). Allow and Block
are kept for the origin, whichever app it opens next. Links that run code, open a file or have been used
to attack Windows (`file:`, `javascript:`, `ms-msdt:`, `search-ms:` and the like) never open, and a page
cannot open a tab on a file, a script, a `data:` page or the browser's own pages either. Everything else a
site can ask Chromium for is refused without a word, as Chrome refuses what it has no prompt for
(reading the clipboard, MIDI, idle detection, window placement, storage access), except what Chrome
grants anyway: full screen, locking the pointer or the keyboard, writing to the clipboard, protected
video, and what a chooser asks about (screen sharing, devices, a file picked to save to). An extension's
own pages may read the clipboard when its manifest asks to (`clipboardRead`). The lists are in
`apps/shell/src/permissions.ts`.

A server or proxy that asks to sign in (HTTP authentication) gets the same card, with a username and a
password, before any permission prompt and with the keyboard: Enter signs in, Escape or a press outside
cancels. A tab in the background is asked when it is shown, and one that closes, sleeps or crashes cancels.
Sharing the screen uses macOS's own picker (macOS 15 and later), and otherwise a menu of the screens and
windows; WebHID, WebUSB, Web Serial and Web Bluetooth offer the devices found in a menu, and dismissing it
connects none. A page whose certificate is not trusted asks whether to go back or visit anyway, and a
certificate visited anyway is trusted for its host until Bark quits, which shows as Not Secure (see the
address bar); a site that asks for a client
certificate gets the one chosen, or none.

A page that could not load (offline, a name that does not resolve, a refused connection) or whose renderer
crashed is blank in Electron; Bark takes it off the screen and draws why in its place, in a split's pane
too, with Try Again or Reload. A page on screen that stops responding asks, as Chrome does, whether to
wait for it or reload it (which ends its stuck renderer first), and the question goes by itself if the page
answers again. Closing a tab lets its page ask "Leave this site?" first (a page that does not
answer within a second closes anyway), and leaving or reloading a page asks the same. Right-clicking a
misspelled word offers Chromium's guesses and Learn Spelling.

Both overlays animate in and out. Closing one gives the page the keyboard at once, and the overlay's view
stays over the page while the UI plays the exit (about 150ms); the UI then sends `FinishedOverlayExit` and
the shell takes the view away. An overlay opened again during its exit turns around where it is.

## Find in page

⌘F (Edit → Find, or Find… in the palette) opens a find bar over the active tab's top right corner, as in
Arc. It highlights what is typed as you type and says where you are among the matches ("3 of 12").
Enter and ⇧Enter, its arrows, or ⌘G and ⇧⌘G from anywhere step to the next or previous match, wrapping
around. Escape or its cross closes it: the highlights go, and the match it was on stays selected. ⌘F again
while it is open puts the keyboard back in its field. The field keeps its text, so the next ⌘F searches
for it again. The bar closes when another tab is shown or the page navigates away. Hovering the
downloads button does not peek while the bar is open, since the peek would take the bar's place.

It is Chromium's own find (`webContents.findInPage`, with the counts from `found-in-page`), drawn in the
overlay view (`FindBar.ts`). Unlike the other overlays it is not modal: while it is open the shell shrinks
the overlay's view to the bar and its shadow (`findBounds` in `apps/shell/src/layout.ts`), so the page
keeps taking clicks and scrolls around it. The view covers the window again once the bar's exit is over.

## Downloads

As in Arc, a download goes straight to Downloads, with no dialog, and into the bucket at the sidebar's
foot (`apps/shell/src/downloads.ts`), which remembers the last 100 in `downloads.json`. As in Safari and
Chrome, a finished file is marked as from the internet, so the system looks at it before it first runs:
the `com.apple.quarantine` attribute on macOS, which Gatekeeper reads, and the `Zone.Identifier` stream
on Windows (`apps/shell/src/quarantine.ts`). Electron marks nothing itself. A kind of file that runs code
(an installer, an app, a script or a shortcut: `.dmg`, `.pkg`, `.sh`, `.command`, `.exe`, `.msi` and the
like, but not archives) waits, paused, while Bark asks whether to keep it, Discard being the default, and
Bark asks again before it opens one. A download that waits for an answer (this one, or one from a tab an
agent drives) arrives as `Unconfirmed <id>.crdownload`, as Chrome's does, since a small file can arrive
whole before anyone answers: kept, it takes its own name; discarded, it is deleted.

A download that was cancelled or cut off (by a dropped connection, or by quitting) has Retry in the
bucket and in its menu, which downloads it again in the profile it came from and puts it back at the
top. Quitting with downloads in progress cancels them, so Bark asks first ("2 downloads are in progress.
Quit anyway?"), however the quit came: ⌘Q, the Dock, closing the window, logging out or Restart to
Update, and even when Settings says ⌘Q need not ask. Only a quit on a signal (`kill`, Ctrl+C) does not
ask.

## Media

As in Arc, while a tab other than the one on screen plays audio or video, a player sits at the sidebar's
foot: the media's artwork, title and site, with play and pause, previous and next track, and mute. Click
the artwork or the title to go to the tab. It shows the tab heard most recently, one still playing before
one that was paused, and stays for a paused tab until the tab loads another page, sleeps or closes. A tab
row whose page is making sound shows a speaker; click it to mute the tab (a muted tab keeps a crossed-out
speaker to unmute it). A tab left while it plays a video with sound floats the video in Picture in
Picture, and takes it back on return. So does Bark itself: switching to another app, minimizing or hiding
the window floats the video on screen, and coming back to the window takes it back.

The title, artist and artwork come from the page's Media Session when it sets one, and otherwise the
player shows the tab's title and icon. A preload each tab's page runs, in its top frame (`apps/shell/src/media-preload.ts`),
watches the session from inside the page and reports it to the shell (`MediaReport`); the player's buttons
call the handlers the page gave the session. Without a handler, play and pause act on the page's media
elements that make sound (a muted clip looping in a header is left alone); previous and next need the
page's own, so they are dimmed without one. Artwork shows only from `http(s)` URLs. Media playing in a frame
of another site (a YouTube player embedded in an article) reports nothing, so the player shows the tab,
and plays and pauses the media in every frame.

## Boosts

As in Arc, a boost is what you change about a site for yourself. Each profile keeps its own in
`boosts.json`. A boost is for one site, a host without `www.`, and covers its subdomains; where two
match, the closer one wins. The site controls' **Boost** section makes one (Boost example.com) and
edits it:

- **Font**, **Colours** (Original, Dark, Grey, Sepia) and **Tint** (a colour washed over the page) are
  chips that apply at once. Dark inverts the page and turns pictures and video back.
- **Zap** closes the popover and lets you click elements on the page to hide them for good, one after
  another, until Escape or the page navigates. Each one is saved as a CSS selector, and turns the boost on
  (the first zap on a site makes one).
  The round button by Zap shows the zapped elements again.
- **Code** opens the boost's CSS and JavaScript in the popover. The JavaScript runs in the page's own
  world, once per document, in every frame of the site (a cross-site iframe gets its own site's boost), as
  an async function whose errors go to the page's console. Saving a change to the JavaScript reloads the
  page on screen, since JavaScript that already ran cannot be taken back. **Delete Boost** is there too.
- The switch by the heading turns the boost off without deleting it: nothing of it applies until it is
  turned back on, and picking a chip turns it on again.

The CSS goes on as a constructed style sheet (`adoptedStyleSheets`), which a site's Content Security
Policy does not block, when a frame commits its document and again when the document is ready. Edits
restyle every open page of the site at once. `apps/shell/src/boosts.ts` makes the CSS and the scripts.
The JavaScript only runs from boosts you wrote or allowed: agents can list boosts (`boost_list`), and
making, changing or deleting one (`boost_save`, `boost_delete`) asks you first, showing all of its CSS and
JavaScript (an agent's may be 3000 characters each). New JavaScript is asked about every time, even
after Allow Until Stopped. A boost cannot be for a bare top-level domain (`com`) or a shared suffix
(`co.uk`, `github.io`), which would cover every site under it. Ports and schemes are not told apart: a
`localhost` boost is on every local server. `@import` in a boost's CSS is ignored, and shadow roots are
not styled. Zap picks in the page's top frame only.

## Themes

As in Arc, a theme is one to three colours (more blend as a gradient), an intensity (how much of the
desktop shows through), film grain, and Light, Dark or Auto, which follows the system. Click the Bark mark
at the sidebar's foot, or run Edit Theme…, for the editor, a popover over the page in the overlay view: drag the handles on the colour pad, add or drop
colours with `+` and `−`, and pick a theme below. Edits to a preset save a copy. **Import from Arc** reads
Arc's `StorableSidebar.json` (where it is, see below) and adds each Arc space's theme, named after the
space; without Arc on the computer, pick that file copied from another one. Themes are saved to `themes.json` in
the profile.

## Importing from Arc

File → Import from Arc… (or the palette) opens a sheet over the page, in the same overlay view. It reads
Arc's sidebar (`StorableSidebar.json`) and its Chromium profile (`User Data/Default`) without changing
anything in Arc. On a Mac they are in `~/Library/Application Support/Arc`. Arc for Windows is a packaged
app, so there they are in its package's folder, `%LOCALAPPDATA%\Packages\TheBrowserCompany.Arc_…\LocalCache\Local\Arc`,
or in `%LOCALAPPDATA%\Arc` for some installs (`arcDirectoriesOf` in `apps/shell/src/places.ts`); its file
can hold an empty container before the one with the library, which the reading passes over. Then it brings
over what is ticked, in this order:

- Cookies first, so the tabs open signed in, on a Mac. Arc encrypts them as Chrome does on macOS; the key
  comes from the "Arc Safe Storage" Keychain item, which macOS asks before giving out. Partitioned cookies
  are skipped. On Windows Arc's sign-ins are not offered: their key is not Bark's to read.
- Extensions Arc installed from the Chrome Web Store, installed again from there.
- Arc's Favorites as Favorites and each chosen space's pinned tabs as Pinned in the profile on screen, in
  folders as they were in Arc (nested ones too), after what is already pinned. URLs it already has are
  skipped, and a folder none of whose tabs came over is not made. Arc's live folders are left out.

The import keeps running if the sheet is closed; opening it again shows its progress.

## Importing from Chrome

Most people come from Chrome, so File → Import Bookmarks and History… (or the palette, Settings ▸
General, or the plus menu) opens a sheet like Arc's for Chrome and the browsers built like it: Chrome, Edge,
Brave, Vivaldi and Chromium, and Arc's own Chromium profile for its history. The shell looks where each
keeps its profiles on macOS, Windows and Linux (`chromiumHomesOf` in `apps/shell/src/places.ts`, the
Flatpak and Snap folders on Linux too), lists each profile `Local State` names that has bookmarks or a
history, and the user picks one, with its bookmarks, its history or both. Nothing in the browser changes.

- **Bookmarks** become Pinned tabs, asleep as Arc's do, in one folder named after the browser ("Imported
  from Chrome"), collapsed, at the end of Pinned: what is on the bookmarks bar at its top, as the bar shows
  them, and Other Bookmarks and Mobile Bookmarks as folders in it, with the bookmarks' own folders inside
  (`placeBookmarks` in `apps/shell/src/chromium.ts`). Favorites are left as they are. Each address comes
  once, an address the profile has a tab on already is skipped, and a bookmarklet or a `chrome:` page is
  left out. Their icons come from the browser's `Favicons`.
- **History** joins the profile's own (`mergeHistory` in `packages/protocol/src/history.ts`), so the
  palette suggests and completes the sites the user visits from the first day: the 1,000 pages visited
  last, each with its visit count. A page Bark knows keeps its title, and takes the later visit and the
  higher count of the two.

Importing again adds only what is new: bookmarks go in the folders an earlier import made, and the history
merges to the same thing. Chrome keeps `History` and `Favicons` as SQLite databases it locks while it runs,
so each is copied to a temporary folder and read there with `node:sqlite`, then the copy goes. Passwords,
cookies and extensions are not brought over.

## Agents: the `bark` CLI and MCP server

Agents can do anything in Bark that a person can, in any tab, including tabs in the background, but for
the Private profile's, which they cannot see (see Profiles). Bark
serves `ControlRpcs` (`packages/control`) on a Unix socket only its user can open, and writes where to
`control.json` in the profile. A socket that would be too long for the profile goes in a directory of its
own under the temp directory, which Bark refuses to listen in unless it is the user's own, not a link, and
private to them. On Windows it is a named pipe whose name ends in a random part, new for each launch, that
only `control.json` says. Agent control is off until it is turned on in Settings ▸ Agents (or **Allow or
Stop Agent Control** in the View menu or the palette), which opens the socket; turning it off closes it.
`agent.json` keeps the choice; `BARK_CONTROL=0` or `=1` turns it off or on for one launch without saving.
When no Bark answers, `bark` says to turn agent control on; `bark launch` with it off opens Bark in front
and says the same instead of waiting.

**Getting `bark`.** Bark carries it, in `Bark.app/Contents/Resources/bark`. **Install Command Line Tool…**
(the View menu or the palette) links it to `/usr/local/bin/bark`, asking for an administrator's password
when that folder is not yours to write, and offers to copy the command that gives Claude Code Bark's tools:
`claude mcp add bark -- bark mcp`. Bark must be in Applications first, not run from its disk image. In this
workspace, run it from source (`bun apps/cli/src/main.ts`) or build it (`bun run build` in `apps/cli`, to
`dist/bark`). It has Bark's version, from `apps/shell/package.json`.

```sh
bark open example.com
bark snapshot -i                                # - button "Sign in" [ref=e12]
bark click @e12
bark fill @e3 "hello" --submit
bark fill-form @e3=Ada @e5=true @e7=Large      # many fields in one call
bark screenshot --tab 7 -o page.png             # a background tab, without switching to it
bark screenshots example.com -d mobile,ipad,laptop,desktop --full -o shots/
bark run task.js                                # a script against bark.<request>(…); --reference
bark mcp                                        # MCP on stdio: claude mcp add bark -- bark mcp
bark mcp --code                                 # code mode: only run_code and screenshot_devices
```

`bark --help` lists every command; each request in `ControlRpcs` has one, and `bark mcp` offers the same
requests as tools (`--caps manage,eval` or `all` for more than the core ones; an unknown name is an error).
`bark launch` starts Bark and waits for its socket (`--window background` by default, or `hidden`): the
app `--app` or `BARK_APP` names, else the app that `bark` came with, else this workspace's build, else
`/Applications/Bark.app`.

- **MCP tools** answer in short text, not JSON with a schema: a page's status is one line
  (`"Title" — url (tab 4) · navigated`), a request that returns nothing says `ok`, `state` lists only the
  tabs, their groups and who is connected, and a failure reads `StaleRef: …`. Each tool carries MCP's
  read-only, destructive, idempotent and open-world hints, from `COMMANDS`; closing tabs or groups,
  clearing site data and uninstalling extensions are the destructive ones.
- **Your own tabs**: an agent should open its tabs with `tab_open` (`background: true`) and pass their ids.
  A tool called without a tab acts on the tab that MCP session last opened or acted on, not on whatever
  the user is looking at; once that tab is gone, a read falls back to the active tab and anything else
  fails. The CLI acts on `--tab`, else the tab it last opened or acted on in that profile (kept in
  `cli-last-tab`), else the active tab.
- **Devices**: `screenshot_devices` (`bark screenshots`) pictures a page on several devices at once:
  `mobile`, `mobile-small`, `mobile-landscape`, `tablet`, `tablet-landscape`, `laptop`, `desktop`,
  `desktop-wide` (also `iphone`, `ipad`, `macbook`), or sizes of your own. Each renders in a hidden
  offscreen window of the tab's session (so signed in) that emulates the device's viewport, pixel ratio,
  touch and user agent before the page loads; they run side by side, about 400 ms for four. JPEG by
  default at one image pixel per CSS pixel, or PNG or WebP; full pages are cut at `maxHeight`, or at 16384 image pixels, the most Chromium draws in one frame.
- **Code mode**: `run_code` (`bark run`, `bark mcp --code`) runs an agent's script with
  `bark.<request>(payload)` for every request, so opening, grouping and picturing twenty tabs is one call.
  The script runs in Bark in a hidden sandboxed renderer whose own network is refused; each call is the
  agent's request, logged and asked about like any other. Pictures in what it returns come back as
  images. The MCP tool's description carries the API as TypeScript, made from the requests' schemas.
- **Groups**: `group_create` and friends put tabs in a named, coloured group the sidebar draws as one
  block, which collapses or closes from its header; `tab_open --group` opens straight into one.

- **Refs** come from a snapshot and name one element of one page. They are never reused in a tab, so a ref
  from before a navigation fails with `StaleRef` instead of naming another element.
- **Pages are read and acted on** from an isolated world and the tab's own DevTools protocol client, so no
  debugging port is opened. A tab an agent acts on keeps rendering in the background.
- **Frames**: a snapshot shows what is in every iframe, cross-origin and out-of-process ones too, indented
  under it, with refs that work like any other. `text` and `wait --text` read the main frame only.
- **Asking first**: running JavaScript (`eval`), uploading files, typing into password or card fields
  (however the typing gets there), clearing a site's data, granting a site a permission, downloads a
  driven tab starts, installing or removing extensions, making, changing or deleting a boost and opening
  a password manager's popup ask the user in a dialog (Deny, Allow Once, Allow Until Stopped; unanswered,
  it is refused after a minute). JavaScript (`eval`, and a boost whose JavaScript changes) and uploads ask
  every time, without Allow Until Stopped, since allowing one script or file says nothing of the next, and
  a boost for a sensitive site asks about the site too.
  Agents open only http, https and about:blank.
- **Sensitive sites**: banks, payments, password managers and account security pages ask first before an
  agent goes there or acts there, in a frame too. The list is in `apps/shell/src/control/sites.ts`;
  `agent-sites.json` in the profile adds sites (`{"ask": ["intranet.example.com"]}`) or lets agents in
  (`{"allow": ["paypal.com"]}`).
- **Seeing it**: the sidebar shows while an agent is connected or still has tabs, marks those tabs, and
  has Stop, which disconnects every agent. Every request is logged to `agent-log.ndjson` in the profile.
- **Extension popups**: `bark popup <extension id>` opens an extension's toolbar popup over the active
  tab, as clicking its button does, and gives the popup an id that every page command takes as `--tab`
  (`bark --tab p6 snapshot -i`). `bark popups` lists the open ones, including those the user opened, and
  `bark close-popup p6` closes one. A popup an agent works in stays open when it loses focus, until the
  agent closes it, leaves it alone for ten minutes or the user presses Stop.
- **JavaScript dialogs** (`alert`, `confirm`, `prompt`) a click opens are reported in its status and
  answered with `bark dialog accept|dismiss`.

## The intro

As Arc did, Bark opens with an animation and a sound the first time it launches: on grainy paper the mark
is put together in ink (a dot, its counter, its stem), colour floods in behind it, and then the window opens
through the mark's counter onto the browser, the cover crumbling away in grain. Its paper and ink are light
or dark as the window is. A click or any key skips it, and **Help > Replay Intro** (or Replay Intro in the
command palette) shows it again. It is drawn in the overlay view (`Intro.ts`), and `intro.json` in the
profile directory records that it has played.

### The onboarding

On that first launch the window does not open straight away. As Arc's did, the intro goes on into a few
steps on the same paper: the dog steps up out of the way and each step shows under it, one thing to decide
at a time, with Return for its main button and **Not Now** to pass it by.

- **Welcome to Bark**, which also asks whether to share anonymous usage (see Usage data below): it says
  what is sent and what never is, with a switch, on until it is turned off, and **What Bark shares**, which
  opens the privacy policy (`barkbrowser.com/privacy`) in a Little Arc over the steps. The switch, as it
  stands, is the answer once the user goes on from the step; nothing is sent before then.
- **Bring Arc with you**, on a Mac that has Arc with something in it: its tabs (Favorites and every
  space's pinned tabs), its sign-ins and its extensions, each to tick or leave. It is the import sheet's
  import in three ticks, and File → Import from Arc… still has every space and extension to choose from
  later. The import carries on behind the steps after it, and behind the browser.
- **Bring your bookmarks**, on a computer with Chrome or its kind: the profile to bring, when there are a
  few, and its bookmarks and history, each to tick or leave, as the sheet has them.
- **Make it yours**: the themes, with the browser drawn in small in the one picked. The paper turns dark
  under a dark theme, as the window it opens onto will be.
- **Open links in Bark**, unless Bark is the default browser already: Make Bark the Default Browser,
  which macOS asks to confirm. On Windows it says first that Settings is where Bark is chosen.

After the last step the dog comes back to the middle, and the window opens through its eye as it does
after the intro alone. Nothing is asked twice: like the intro, the onboarding is marked seen as it
starts, and every step is a thing the browser also has a menu item for. **Help > Welcome to Bark…** (or
the command palette) shows it again; **Replay Intro** plays the intro without it.

The shell says the intro has steps after it (`Overlay.Intro.onboarding`) and reads Arc and looks for
Chrome while the dog is built, into the same `BrowserState.arcImport` and `BrowserState.chromiumImport`
the sheets show. `Intro.ts` draws the cover and the dog,
`Onboarding.ts` the steps, and `onboarding-steps.ts` says which of them a launch has.

Before the dog is built, the cover holds still for a moment and everything after it is rehearsed under
it: the build, the opening and every step are drawn once at an opacity no screen shows. The first time a
Mac draws a kind of thing, its GPU first builds what it draws it with, and holds every frame while it
does; a first launch is the first time for all of it. Rehearsed, that happens while nothing moves, and
the cover waits for its frames to come evenly again (four seconds at most) before the first beat. What
moves on a step only slides and fades, and what can be pressed keeps a layer of its own, so the
compositor runs a step without the page's main thread.

The sound is `apps/ui/public/intro.mp3`: ["Startup sound computer"](https://freesound.org/people/xkeril/sounds/827123/)
by xkeril, from Freesound, which its author put in the public domain (CC0). The animation is timed to its
notes: the beats (`INTRO_BEATS` in `introBeats.ts`) are defined once, and the animation's CSS takes its
timing from them.

## Updates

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

## Usage data

A release sends anonymous usage data to [Maple](https://maple.dev) (`apps/shell/src/telemetry.ts`), under a
random id for the install kept in `telemetry.json`:

Nothing is sent until the user has chosen. A first launch asks on the onboarding's welcome, and what Bark
records until then (what the install runs on, its install or update, the launch, the commands used) is held,
at most two hundred events, and sent once the user goes on with sharing on, or dropped if they turned it
off; spans and logs from before then are not sent at all (`consent.ts`). The choice is kept in
`telemetry.json` as `asked`; a `telemetry.json` from before there was a question has none, and that
install keeps the choice it had. A first launch closed before it answers stays unasked, sends nothing, and
is not asked again: Settings ▸ Privacy answers it.

- **Usage events.** Which features are used (`action_used` from the menu or the UI, `command_used` for the
  sidebar's and Settings' controls), how the browser looks at launch (`app_launched`: counts of profiles,
  tabs by zone, folders and extensions, and where the address bar is), installs and updates, agents
  connecting, and a process crashing or being killed (`process_gone`: its kind, such as `Renderer` or
  `GPU`, and why, such as `crashed` or `oom`, never the page it showed). With them, on the install's person in Maple, what it runs on: Bark's, Electron's and
  Chromium's versions, the platform, the chip's architecture and the system's version. `usage.ts` decides what is sent, and never sends a page's address or title, a name, an
  extension's id or anything typed.
- **Spans and logs.** The shell's own spans (`Browser.startProfile`, `Arc.readLibrary`…) and its warnings
  and errors, with their stacks, so a failure on someone's Mac can be seen. An exception or rejection
  nothing caught is logged as an error too, the first 20 of a run (`failures.ts`). A failure to start is
  not sent: Bark says so in a dialog, writes what happened to `startup-error.log` in its logs folder
  (`~/Library/Logs/Bark` on a Mac) and quits, rather than running on with no window. Every string in them is
  scrubbed before it leaves (`scrub.ts`): Bark's own folders read `<userData>` and `<app>`, any other path
  where a user's things are reads `…`, an address keeps only its scheme (and its host when it is one of
  Bark's own), and IP addresses, failed hosts and emails are replaced. Attributes about the machine
  (host name, process) and a request's query and headers are left out. Metrics are not sent.

A native crash leaves a minidump in the profile's `Crashpad` folder (`crashReporter`, which uploads
nothing); only the `process_gone` event says one happened.

Settings ▸ Privacy ▸ Share anonymous usage turns all of it off at once, what is still waiting to be sent
included, and Privacy policy beside it opens the policy; a `telemetry.json` that cannot be read counts as
asked and off. Run as `electron .`, nothing is sent unless
`BARK_TELEMETRY=1`; `BARK_TELEMETRY=0` never sends.

Bark carries no Maple key. It posts to `events.barkbrowser.com`, a Cloudflare Worker (`apps/events`) that
takes only `POST` to `/v1/events`, `/v1/traces` and `/v1/logs`, caps each body at 1 MB as it reads it,
limits each address to 120 a minute, keeps no request logs and posts on to Maple's EU ingest with the key
it keeps as a secret. It forwards only what reads as Bark's (`apps/events/src/bark.ts`): events Bark sends,
from an install's random id, with only their own attributes, and spans and logs of the `bark` service. A
new event or attribute is named there too, or it never reaches Maple. `bun run deploy` there publishes it, and `bunx wrangler secret put MAPLE_INGEST_KEY`
sets the key. `BARK_EVENTS_URL` points Bark at another one, such as `bun run dev` there.

## Running it

```sh
bun install
cd apps/ui && bunx vite build          # or `bun run dev` in apps/ui, then BARK_UI_URL=http://localhost:5199
cd ../shell && bun run build && bunx electron .
```

Environment variables for development:

- `BARK_PROFILE_DIR`: use this directory as the profile (cookies, extensions) instead of the real one.
- `BARK_EXTENSIONS`: Chrome Web Store ids to install at startup if missing, comma separated.
- `BARK_UI_URL`: load the UI from a dev server instead of `apps/ui/dist` (not in a packaged Bark).
- `BARK_WINDOW`: `background` shows the window without focus, `hidden` never shows it (for `bark launch`).
- `BARK_CONTROL=0` or `1`: turn agent control off or on for this launch, whatever Settings says.
- `BARK_UPDATE_URL`: read updates from this feed instead of the latest release's (a packaged Bark only, and
  only a feed on this machine: `localhost`, `127.0.0.1` or `[::1]`).
- `BARK_UPDATES=0`: turn updates off.

Pass `--remote-debugging-port=9333` to drive the UI, the tabs and extension workers over the DevTools
protocol.

### Releasing

Release from GitHub, with the **Release** workflow: `BARK_RELEASE_NOTES_FILE=notes.md bun run release 0.1.2`
starts it (`scripts/release.sh`, after checking the version is new and newer than the latest release's), as
do Actions ▸ Release ▸ Run workflow and `gh workflow run release.yaml -f version=0.1.2 -f notes="$(cat notes.md)"`.
It commits the version to `main` and tags `v0.1.2`, packs the Mac app for Apple Silicon and Intel on macOS
runners (`scripts/pack-mac.sh`) and the Windows and Linux builds (`.github/workflows/desktop-builds.yaml`,
`apps/shell/scripts/package.ts`), and publishes them all as one release on
[bark-releases](https://github.com/Makisuo/bark-releases), only once every platform's build and update feed
is there: the release becomes the latest one, whose feeds every installed Bark reads. This repo is private,
so its commits stay out of the release notes: write what changed in Markdown. Then deploy barkbrowser.com,
whose downloads link to that release, with `bun run deploy` in `apps/web` (signed in to Wrangler). The
secrets it needs are listed at the top of `.github/workflows/release.yaml`. If a later job fails, fix it and
run the workflow again for the same version: it finds the tag it pushed and builds that, rather than bumping
again.

Beside each file named for its version, a release carries the installers under names without it, which
`https://github.com/Makisuo/bark-releases/releases/latest/download/<name>` always serves from the latest
release: `Bark-mac-arm64.dmg`, `Bark-mac-x64.dmg`, `Bark-windows-x64.exe`, `Bark-linux-x64.AppImage`,
`Bark-linux-arm64.AppImage`, `Bark-linux-x64.deb` and `Bark-linux-arm64.deb`. `SHA256SUMS` lists the SHA-256
of every file. Once a release has them, `ASSET_NAMES` in
`apps/web/src/release.ts` becomes `Stable` and the site links to the latest release without being built
again.

On the Mac, the app's code is packed into `app.asar` (the haptics helper and the Picture in Picture addon
beside it, unpacked), Electron's fuses are flipped (`apps/shell/scripts/fuses.ts`: no `ELECTRON_RUN_AS_NODE`,
`NODE_OPTIONS` or `--inspect`, only the `app.asar` whose hash the signed Info.plist carries, and cookies
encrypted on disk), and then it is signed with the Developer ID Application identity and the hardened
runtime, notarized and stapled. The Windows and Linux builds get the same asar and fuses from
electron-builder. The app carries the `bark` command line tool, signed on its own with the JIT entitlements
its Bun runtime needs (`apps/cli/entitlements.plist`) and skipped by the app's signing, which would sign it
again without them. The Windows build is signed with Azure Trusted Signing when its secrets are set, and
then installs only updates signed by the same publisher; without them it is released unsigned, with a
warning on the run.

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

### The installer

`apps/shell/scripts/dmg/make-dmg.sh <Bark.app> <out.dmg>` packs a built and signed Bark.app into a disk
image dressed like the intro: grainy paper with its colour in the corners and an ink arrow from Bark to
Applications. The background is `background.html` next to it, rendered at 1x and 2x with Google Chrome. It
uses the intro's light paper, since Finder draws the icons' names in black over a background image.

## The landing page

`apps/web` is Bark's landing page. It opens and closes on a dark stage with one ribbon of light across it,
in the colours the intro floods in with, under film grain (`src/ribbon.svg`); between the two it is paper
and ink, light or dark as the system is. It is one Effect UI component (`src/Page.ts`).
`bun run build` in `apps/web` builds it with Vite and then renders it into `dist/index.html`
(`scripts/prerender.ts`, with `HtmlServer.renderToHtml`), so the words and the head are in the HTML as it
arrives, and `src/main.ts` hydrates it. `dist/` is the whole site, with relative paths, for any static
host. `bun run dev` in `apps/web` serves it at `http://localhost:5198`, mounted in the browser instead.

The browser on the page is the browser, photographed: the window in the hero, in each theme the swatches
under it offer, and the pieces of it on the cards (an agent's group in the sidebar, the Stop bar, the
question Bark asks before an agent types into a password field). `bun run shots` in `apps/web` takes the
pictures again (`scripts/shots`), after `apps/ui` and `apps/shell` are built: it starts this workspace's
Bark in a profile of its own, on made-up `.example` sites it serves itself, opens a tab as a person does,
connects as an agent that opens three tabs in a group, and takes the window's picture with macOS's
`screencapture`, light and dark. The window comes forward for the half minute that takes. It needs a
screen that draws two pixels a point, `cwebp` (`brew install webp`) and `swift`, and writes WebP to
`public/shots` and the pieces' sizes to `src/shots.json`, which are committed. Take them again when the
sidebar's look changes.

Nothing on the page moves unless the reader makes it. The download button goes to the release of the
version in `apps/shell/package.json` (`src/release.ts`), so the site is built again after a release (see
Releasing for names that would make that unnecessary). The Mac's disk image is for Apple silicon, so the
button says "Download for Apple silicon" until the visitor's Mac says which chip it has: Chromium names
its architecture when asked, and other browsers name the graphics card WebGL draws with, which on Apple
silicon is the chip (`macChipOf` in `src/downloads.ts`). On an Intel Mac the button says "Apple silicon
only for now", and the download section says why, with the disk image anyway in case the guess is wrong.
Safari hides the card, so there the label stays honest rather than guessing.

`/privacy` is the privacy policy (`src/Privacy.ts`): what Bark keeps on the computer, what it sends if the
user lets it and where that goes, written from the shell's `usage.ts`, `telemetry.ts`, `scrub.ts` and
`consent.ts`, and the events proxy, so it changes when they do. The app's welcome and Settings ▸ Privacy
open it. It is rendered into `dist/privacy.html` with the styles and without the script, as nothing on it
is touched; the footer links it, the changelog (the releases) and support (the releases repo's issues).
`public/` also has `robots.txt`, `sitemap.xml` and the PNG icons for what does not take `favicon.svg`,
drawn from `assets/brand` by `scripts/icons.sh`.

It is served from Cloudflare at [barkbrowser.com](https://barkbrowser.com/), as static assets with no
Worker code in front (`apps/web/wrangler.jsonc`). `bun run deploy` in `apps/web` builds it and publishes
it, with Wrangler signed in to the account the domain is in (`wrangler login`, or `CLOUDFLARE_API_TOKEN`
and `CLOUDFLARE_ACCOUNT_ID`). `public/_headers` sets how long the built files and the pictures are kept,
and `public/og.jpg` is the hero at 1200 by 630, the picture a link to the page is shared with.

## Benchmarks

`bun run bench` builds Bark and measures what people do all day, each scenario in a fresh profile on a
local test site (`apps/bench`):

- **tab-switching**: 12 open tabs, clicked through every 150 ms and as fast as each shows, and Ctrl-Tab
  held down.
- **many-tabs**: 10 Favorites and 150 Pinned tabs asleep and 40 Today tabs open: how long the sidebar
  takes to come up after launch, opening those 40, sitting idle, clicking between them, waking sleeping
  ones, and scrolling the sidebar.
- **thousand-tabs**: the same with 1000 tabs, an Arc import's worth: 20 Favorites and 930 Pinned asleep,
  and 50 Today tabs open.
- **profile-switching**: 4 profiles of 30 Pinned and 5 open tabs each, stepped through with ⌥⌘→ and ⌥⌘←,
  by clicking their icons, and with the keys held down.

The bar is 120 fps. A phase passes when Chromium dropped none of the UI's frames (its own count, from the
compositor's `PipelineReporter` in a trace) and the main process was never busy for longer than a frame
(8.3 ms, from how late a 2 ms timer in it runs). Each phase also reports frames drawn late (without the
UI's change, which shows a frame later), frames the UI's main thread missed (`requestAnimationFrame`), and
how long each step took to show (the clicked row drawn selected, the page told it is visible, and the
page's next frame), and how many states the shell sent the UI and how big the last one is.

Bark is driven the way a person drives it: clicks are real mouse events on the UI's view and keys go in as
the UI's own commands, never over the agent socket, whose tabs keep rendering in the background. The
window is brought forward and kept on top while it runs, since macOS draws nothing for a covered window.
A locked screen draws nothing either: Bark keeps rendering then (`--disable-backgrounding-occluded-windows`),
but at Chromium's own pace, and a page's first frame on screen waits about a second, so the bench says so
and its numbers are only good for comparing with another locked run.

```sh
bun run bench                                   # every scenario
bun run bench tab-switching profile-switching   # some
bun run bench --out before.json                 # save the results…
bun run bench --baseline before.json            # …and show how a later run moved from them
bun run bench many-tabs --trace traces/         # a Chromium trace per phase, for ui.perfetto.dev
bun run bench many-tabs --profile profiles/     # CPU profiles of the UI and the main process per phase
```

`--no-build` runs the build already in `apps/shell/dist` and `apps/ui/dist`.

## Checks

`bun run typecheck` (Effect's patched tsrs, with Effect diagnostics), `bun run lint` (oxlint with
anti-slop and test-slop, from Hazel and Maple), `bun run format`, `bun run test:once`, `bun run knip`.

## Extension support (Electron 45.5, electron-chrome-extensions 4.10)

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

Still missing, for any extension that calls them: `chrome.storage.managed` (Grammarly waits on it and
carries on), and `contextMenus.update` and `extension.isAllowedFileSchemeAccess`, which log that they are
not implemented yet.
