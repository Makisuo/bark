# Profiles

Each profile has its own session (cookies, history, extensions, site permissions), its own Favorites,
Pinned and Today tabs, a name and icon, and its own theme, which fills the window while it is on screen.
Its tabs keep running while another profile is showing. Swipe two fingers sideways over the sidebar to
slide between profiles, as in Arc: the panes follow the fingers, the next profile's theme fades in with
its pane, and the swipe lands as the fingers lift, on the next profile or back where it started
(`apps/ui/src/swipe.ts` decides which, from how far it went and how fast). A mouse wheel turned sideways,
or with Shift held, over the sidebar goes to the next or previous profile as Arc's does: more than one line
of quick notches (each within 50 ms of the last) switches once, and the wheel then rests for 0.25 s, so a
flick goes one profile and no further (`apps/ui/src/space-switch.ts`). ⌥⌘← and ⌥⌘→, the Profiles menu
and the icons in the bottom bar switch too.

### Moving tabs between profiles

A tab goes to another profile from its menu's **Move to Profile ▸** (several picked tabs: **Move to ▸**), by
dropping it on that profile's icon in the bottom bar, which lights as the tab comes over it, or by holding it
at the sidebar's left or right edge while dragging: after half a second the previous or next profile slides
in, and then the one after it for each half second more, so the tab can be dropped anywhere in its list. A
profile's sign-ins and site data are its own and a page cannot take them along, so Bark asks first, every
time: **Move** opens the page there, signed in as that profile is, and closes it here (⇧⌘T does not bring it
back); **Cancel** leaves it where it was. Picked tabs go together. What does not come along is said in the
question: a tab in Split View goes without the tabs beside it, and a name given in Bark or a folder stays
behind (a tab lands in Today, a Pinned tab or Favorite too, or in Pinned where it was dropped). A tab let go
on the edge before the next profile has slid in stays where it was. Nothing goes into or out of the Private
profile.
Double-click a profile's name at the top of its pane, or press F2 or ⌘Return on it, to rename it or change
its icon (a single click or Return collapses its Pinned tabs, see [The sidebar](sidebar.md#collapsing-pinned)),
and the active profile's icon to edit its theme; right-click either for the profile's menu (name and icon,
theme, delete). The plus by the icons turns into a cross and opens a menu above it, as in Arc's: New Profile (in the next preset theme no profile has), Edit Theme…, Import from Arc…, Import Bookmarks and History… and New Tab; the arrow keys and Enter work in it, and the plus, Escape or a press outside closes it. The
list is `profiles.json`; the default profile keeps its files where they always were, and every other one
lives in `profiles/<id>/` with a partition of its own. Themes are shared by every profile (`themes.json`).

**New Private Profile** (⇧⌘N, the File and Profiles menus, the plus menu or the palette) is Bark's private window: a
profile in the same window, after the others, that keeps nothing. Its session is a partition without
`persist:`, so Chromium holds its cookies, storage and cache in memory alone, and each Private profile is a
new, empty one. It loads the extensions of the profile shown before it, only reading their folder (they are
not updated in it), and the Chrome Web Store and Settings add more to `Private Extensions/<id>/`, which goes
when it closes, or at the next launch if Bark quit or crashed with it open. It wears the Private theme, near-black
whatever the system's appearance, with a hat-and-glasses icon, a header that says nothing is kept, and
"Search Privately" in the palette; it is not renamed, given an icon or another theme. Swiping, ⌥⌘← and ⌥⌘→
and ⌃1 to ⌃9 reach it like any other profile. ⇧⌘N again goes back to it, as there is one at most. **Close
Private Profile** (its menu, the Profiles menu or the palette) closes its tabs, Peek and Little Arcs, clears
its session's data though it was only in memory, and puts the profile shown before it back on screen;
quitting does the same, and the next launch has no Private profile. Closing its last tab leaves it open.

Nothing of it is written but the extensions added in it (`apps/shell/src/private.ts`). It is never in `profiles.json`, which names the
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

Each regular profile tracks unsaved changes to its sidebar, closed tabs and browsing history separately.
Title and icon changes can wait up to ten seconds before a save. A structural tab change schedules a
save within a second. If a write fails, Bark retries with increasing delays up to 30 seconds. On close,
it tries to write the latest state synchronously while pages can still report their history.

When a Favorite or Pinned tab is removed or moves to Today, Bark also keeps a copy of the Favorites,
Pinned tabs and folders from before the first removal in that batch. The profile's
`pinned-recovery.json` uses the sidebar format and excludes Today tabs and navigation histories.
It is for manual recovery. With Bark closed, back up `sidebar.json` before copying any missing entries
and their parent folders from the recovery file. The next batch of removals can replace this copy.
