# Importing

## Importing from Arc

File → Import from Arc… (or the palette) opens a sheet over the page, in the same overlay view. It reads
Arc's sidebar (`StorableSidebar.json`), its Archive (`StorableArchiveItems.json`) and its Chromium profile (`User Data/Default`) without changing
anything in Arc. On a Mac they are in `~/Library/Application Support/Arc`. Arc for Windows is a packaged
app, so there they are in its package's folder, `%LOCALAPPDATA%\Packages\TheBrowserCompany.Arc_…\LocalCache\Local\Arc`,
or in `%LOCALAPPDATA%\Arc` for some installs (`arcDirectoriesOf` in `apps/shell/src/places.ts`); its file
can hold an empty container before the one with the library, which the reading passes over. Then it brings
over what is ticked, in this order:

- Cookies first, so the tabs open signed in, on a Mac. Arc encrypts them as Chrome does on macOS; the key
  comes from the "Arc Safe Storage" Keychain item, which macOS asks before giving out. Partitioned cookies
  are skipped. On Windows Arc's sign-ins are not offered: their key is not Bark's to read.
- Extensions Arc installed from the Chrome Web Store, installed again from there into Bark.
  Chromium runs them all and WebKit runs a [supported subset](extensions.md). A host without Chromium
  (`Extensions` in `HostFeature`) lists none and leaves Arc's extensions where they are.
- Each chosen space gets the Favorites of its Arc profile and its own pinned tabs. Two spaces sharing
  an Arc profile get separate copies of the same Favorites. A space with only Favorites can come over
  too. Picking Favorites alone, or reading an older file without space profiles, puts the Favorites in
  the profile on screen. Favorites take precedence over pinned tabs with the same URL.
- A space matching an existing profile's name joins it. The first unmatched space uses the profile on
  screen if it is still free. Each remaining space creates a profile with its Arc name, emoji or triangle
  symbol and theme. Tabs keep their folders (nested ones too), collapsed
  by default as in Arc, after what is already pinned; URLs a profile already has are skipped, and a folder
  none of whose tabs came over is not made. Arc's live folders are left out.
- Each chosen space's Today tabs as Today tabs of the same profile, asleep, after the profile's own and in
  Arc's order. A space with only Today tabs can be chosen too. A Today tab whose address the profile
  already has (its pinned tabs included) is skipped, and so is one whose address is in the profile's
  Archive, so a tab archived since an earlier import stays archived. A Today split comes over as a split.
  Their time before the Archive counts from the import, not from when Arc last showed them.
- Arc's Archive, ticked by itself under "Also from Arc": the newest 10,000 of its archived tabs
  (`ARC_ARCHIVE_LIMIT`), each into the Archive of the profile its space went to (`archiveHomes` in
  `apps/shell/src/arc.ts`), with when Arc archived it, so they sit among the profile's own by date. Only
  the tabs Arc's Clear button swept away count as cleared; the rest, archived by Arc or by hand, count as
  archived. A tab of a space left unticked stays in Arc; one of a space Arc no longer has, of a Little Arc
  window, or whose place Arc did not say, goes to the profile on screen. An entry dated before 2001 or
  after now (give or take a day), or whose address is longer than 8,192 characters, is left out; titles
  are cut at 1,000 characters, and an archived tab's icon over 8 KB is dropped (a pinned or Today tab's
  over 32 KB, as a site's touch icon can be 16 KB).
- The import never lets a profile's own archived tabs go for Arc's. Bark's Archive keeps 500 tabs a
  profile ([The Archive](archive.md)): Arc's fill only the room left, newest first, and an address the
  profile has archived is kept as its own (`importable` in `apps/shell/src/archive.ts`). The sheet counts
  the archived tabs that would land that way if every space came over. The Archive is read again when the
  import starts.
- Arc's split views keep their pane order and direction in [Split View](split-view.md). A stacked
  split (`layoutOrientation` set to `vertical`) stays stacked. A missing or unknown direction opens
  side by side. Pinned splits stay in their folders. Bark reads pane sizes from `itemWidthFactors`.
  If Arc saved only the first pane’s share, the others divide the remaining space evenly. Unreadable
  sizes give equal shares, and each pane gets at least a tenth of the space. The first four panes
  stay together and any further tabs follow the split. A page open in two panes of one split
  comes twice. A pane already in the profile stays where it is. The remaining panes form a split,
  a lone tab comes over on its own, and an empty split is skipped. Importing leaves the tab on
  screen in place, regardless of which pane had focus in Arc.
- A pinned tab comes over when it is a web page, a `file:` page or an extension's page
  (`keepsImportedAddress` in `apps/shell/src/arc.ts`), read as the URL parser reads it. Every other address
  stays behind: what went with Arc (a `blob:` or `filesystem:` address, Arc's own `arc:` pages, which open as
  nothing in Bark), and what would run as a page Bark never chose to load (`data:`, `javascript:`,
  `view-source:`, `chrome:` and `devtools:` pages, Bark's own `bark:` ones).

Favorites and sign-ins follow Arc profile assignments: a space on an Arc profile of its own (Work, say) is
signed in with that profile's cookies and never with another's (`bringCookies` in
`apps/shell/src/arc-import.ts`). When that profile isn't on this Mac, as for a space Arc synced from another
one, the space comes over signed out and the sheet says so. Extensions still come from Arc's Default profile.
Both go to the destinations of spaces with pinned or Today tabs, or to the current profile, from Default,
when importing neither. A newly created Favorites-only profile receives neither.

The import keeps running if the sheet is closed; opening it again shows its progress.

## Importing from Chrome or Firefox

Most people come from Chrome, so File → Import Bookmarks and History… (or the palette, Settings ▸
General, or the plus menu) opens a sheet like Arc's for [Firefox](#firefox), Chrome and the browsers built like it: Chrome, Edge,
Brave, Vivaldi, Dia (on a Mac) and Chromium, and Arc's own Chromium profile for its history. The shell looks where each
keeps its profiles on macOS, Windows and Linux (`chromiumHomesOf` in `apps/shell/src/places.ts`, the
Flatpak and Snap folders on Linux too), lists each profile `Local State` names that has bookmarks or a
history, and the user picks one, with its bookmarks, its history or both. Nothing in the browser changes.

- **Bookmarks** become Pinned tabs, asleep as Arc's do, in one folder named after the browser ("Imported
  from Chrome"), collapsed, at the end of Pinned: what is on the bookmarks bar at its top, as the bar shows
  them, and Other Bookmarks and Mobile Bookmarks as folders in it, with the bookmarks' own folders inside,
  each collapsed as Arc's come over (`placeBookmarks` in `apps/shell/src/chromium.ts`). Favorites are left as they are. Each address comes
  once, an address the profile has a tab on already is skipped, and a bookmarklet or a `chrome:` page is
  left out. Their icons come from the browser's `Favicons`. They are read from both of the profile's
  bookmark files (`BOOKMARK_FILES`): `Bookmarks`, and `AccountBookmarks`, where Chrome keeps the bookmarks
  of a profile signed in to a Google account while `Bookmarks` stays empty. A bookmark file that is there
  but cannot be read is not counted as none: the sheet shows the Bookmarks card greyed out with why.
- **History** brings individual visits from the selected Chromium profile into the active Bark profile's
  visit journal. Pick Arc here for its history. Bark matches the source browser, profile directory, visit
  ID, address and microsecond timestamp. Two visits to one page stay separate. A URL without any surviving
  visit rows contributes its last known time. The palette suggests and completes the 5,000 pages visited
  last from the first day; View History (⌘Y on Mac) searches the whole journal. Hidden and internal entries
  require Include hidden. Only web links can be opened from this list. The profile's keyword engines
  (`Web Data`) come with it, as site search keywords (`docs/palette.md`).

Importing again adds only what is new: bookmarks go in the folders an earlier import made, and the history
merges to the same thing. Chrome keeps `History` and `Favicons` as SQLite databases it locks while it runs,
so each is copied to a temporary folder and read there with `node:sqlite`, then the copy goes. Passwords,
cookies and extensions are not brought over.

### Firefox

Firefox's profiles are those its `profiles.ini` names (`firefoxHomesOf` in `apps/shell/src/places.ts`), the one
it opens with first. Its bookmarks and visits are in `places.sqlite` and its icons in `favicons.sqlite`, read from
copies too (`apps/shell/src/firefox.ts`). They come over as Chrome's do: the bookmarks toolbar at the top of
"Imported from Firefox", and Bookmarks Menu, Other Bookmarks and Mobile Bookmarks as folders in it. Tags and
saved searches are left out, and so are its search keywords.
