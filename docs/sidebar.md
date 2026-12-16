# The sidebar and relaunching

## The sidebar

As in Arc: Favorites (an icon grid) and Pinned tabs sit above the divider and are saved to `sidebar.json`
in the profile; Today tabs below it are saved there too, open newest first, and go to the Archive when cleared or left unseen. Drag tabs between the three, or
right-click one for its menu. A Favorite or Pinned tab can be given its own name with **Rename Tab…** in
its menu (or by double-clicking a Pinned tab), shown in place of its page's title and saved with it in
`sidebar.json` (`name`); Enter keeps it, Escape the old one, and an empty name goes back to the page's
title, as does moving the tab to Today. Drag the sidebar's edge to resize it (double-click for the default width).

Favorites sit in a grid as Arc lays them out: as many columns, up to four, as keep a tile at least 47
points wide, then as few as need no more rows, so the rows come out even. Five go 3 + 2, seven 4 + 3, and
four in a narrow sidebar 2 × 2. A short last row starts at the left, and the icons are 16 points.

The list follows the open tab. When another row becomes the open one, by ⌘T, ⌘1 to ⌘9, the next or
previous tab or a click, the list scrolls just far enough to show the whole row, over about 0.22 seconds.
A row already in view never moves the list, nor does the open tab's row moving as its folder opens or
shuts. A tab you open behind the page (⌘-click, a middle click, Open Link in New Tab) is brought into view
the same way, and the tab you were on stays open; one an agent or an extension opens behind is not. While
you scroll the list, and for a moment after, it is left to you. A sidebar hidden and shown again brings in
only a row opened while it was away. While ⌘T's bar is open, the New Tab row is drawn as the open one, and
the tab on screen gets its fill back when the bar closes. A pinned folder that is shut keeps the open tab's
row under its header meanwhile.

### Picking several tabs

As in Arc, ⌘-click a Pinned or Today tab to pick it as well as the open one, and ⇧-click to pick every row
from the last one picked to it. ⌘-click a picked tab to let it go. Picked rows are lit, and they go
together: drag one and the others follow, in the sidebar's order, each with its split, into Today, Pinned
or a folder. Right-click one of them for their shared menu: **Copy Links** (one per line), **Open in
Split View** (while none is in a split and all are in Pinned or all in Today, and dimmed past four),
**Duplicate**, **Move to ▸** another profile, **New Folder with N Items** (in the first Pinned pick's
place, or at the top of Pinned) and
**Archive Tabs**, Pinned ones too. Escape or a plain click lets the picks go, as does going to another
profile; a tab that is closed, archived, moved away or put in a split leaves them by itself. Favorites
are not picked: ⌘-click one to open it.

Shortcuts: ⌘S slides the sidebar away, ⌘D pins or unpins the tab, ⇧⌘C copies its URL (⌥⇧⌘C as a
Markdown link) and says so in a toast at the page's foot, ⇧⌘2 copies a screenshot of it, ⌘1 to ⌘8 go to the
tab at that place (⌘9 to the last), and ⌃1 to ⌃9 to the profile at that place. As in Arc and Chrome, ⇧⌘R
reloads without the cache, ⌘+, ⌘- and ⌘0 zoom, ⌥⌘U views the page’s source and ⌘P prints. ⌘/ (or Help ▸ Keyboard Shortcuts) lists them all, searchable.

## Pinned tabs and their pages

As in Arc, a Favorite or Pinned tab remembers the page it was pinned to: its address, and the title and
icon it had there (`pin` in `sidebar.json`). A tab is pinned to the page it is on when it comes into
Favorites or Pinned; moved to Today, it lets the pin go. A tab saved before Bark kept pins is pinned to
the page it was saved on, and one imported from Arc to Arc's own pinned page (its `savedURL`). A pin that
redirects (a sign-in page, `example.com` to `www.example.com`) counts the page it lands on as home, but
takes its title and icon only from its own site (`www.` or not), so a sign-in page elsewhere does not
rename it; a pin that moves to another of its maker's hosts (`gmail.com` to `mail.google.com`) keeps the
name it was pinned with. A fragment (`#inbox`) is a place on the pinned page, not another page, and so is
the first route the app puts on its address within three seconds of loading it (`replaceState` or
`pushState` from `/` to `/home`); a move after that one is the person's, and is away. ⇧⌘T brings back a
removed Pinned tab still pinned to its page.

- **Away from its page.** Once a Pinned tab leaves its pinned page, its row shows the page's icon, a
  slash (4 × 15 pt, 30 % ink) and the title of the page it is on. The icon and slash are the way back:
  under the pointer they show the pinned page's icon and the row says "Back to Pinned URL" under its
  title. A click there goes back, as a new page, so Back returns to where it was. **Replace Pinned URL
  with Current** in its menu makes the page it is on its pinned page.
- **Close and Keep Pinned.** On the open Pinned tab, and on one away from its page, the close button is a
  **−** ("Close and Keep Pinned", with ⌘W on the open one). It unloads the tab and takes it back to its
  pinned page, title and icon too, with no Back. Closed while open, the tab used before it shows (a
  Favorite or Pinned tab that was closed is passed over), not the one next to it; with none left, no tab
  shows. ⌘W, Close Tab in its menu and a middle click do the same, and so does ⌘W on a Favorite. Only
  tabs that were on screen count as used: one opened in the background and never shown is passed over.
- **Archive.** On any other Pinned tab (in the background on its pinned page, loaded or not) the button is
  an **✕** ("Archive This Tab"): the tab goes to the [Archive](archive.md), out of Pinned.
- **Unpinning** stays its own act, as in Arc: **Unpin Tab** in its menu, ⌘D, or dragging it out of Pinned.
- **Sync.** [Bark Sync](sync.md) shares a Pinned tab as its pinned page, not the page it is on.

## Collapsing Pinned

As a click on a space's name does in Arc, a click on the profile's name above Pinned collapses its Pinned
tabs and folders under it, and another shows them again; a chevron at the name's end says which, while
the name is pointed at. The choice is kept per profile in `profiles.json`. Collapsed, only the open Pinned
tab stays listed under the name (with the other half of its split, if it is in one). Rename the profile or
change its icon with a double-click on its name, F2 or ⌘Return on it, or **Edit Name and Icon…** in its
menu; the name's tooltip says so. A click waits out a double-click (half a second, the interval the
native host pairs clicks within) before it folds anything, and clicks right after a double-click, or after
a second click the host did not pair, are let go until half a second passes with none, so renaming never
folds Pinned on the way. Return on the focused name folds it at once, and so does Space in the web host;
the native host presses the name on Space as a click does, so there it folds after the same half-second. A
profile with nothing pinned has nothing to fold (Return on its name renames it), and the Private profile's
name does not fold. A new folder opens collapsed Pinned, as it is named where it shows.

A collapsed name still takes a Today tab: held over it, or over the open tab under it, the name becomes a
36 pt band across the sidebar, and let go there the tab is pinned last, with the section left collapsed.

## Across launches

Quitting, relaunching or updating brings the window back as it was: every tab, Favorite, Pinned and
Today, in its place, with its groups, splits and folders, and the tab on screen shown again. Each tab
comes back asleep and wakes where it was, with up to 50 pages of Back and Forward either side (their
addresses and titles, not form or scroll state). The tabs ⇧⌘T can bring back are kept too, in
`closed-tabs.json`. The Private profile does not come back: nothing of it was kept (see [Profiles](profiles.md)).
