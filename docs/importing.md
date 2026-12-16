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
- Arc's Favorites as Favorites in the profile on screen, and each chosen space's pinned tabs as Pinned in a
  profile of its own (`spaceHomes` in `apps/shell/src/arc.ts`): a space matching an existing profile's name
  joins it, the first unmatched space goes into the profile on screen, and each remaining space creates a
  new profile carrying its Arc name, emoji and theme. Tabs keep their folders (nested ones too), collapsed
  by default as in Arc, after what is already pinned; URLs a profile already has are skipped, and a folder
  none of whose tabs came over is not made. Cookies (and extensions, where they run) are installed into every target profile.
  Arc's live folders are left out.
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
- Arc's split views come over as splits ([Split View](split-view.md)), in Pinned where Arc pinned them
  and in the folder they were in: their tabs in Arc's pane order, at the widths Arc kept for them
  (`itemWidthFactors`; Arc keeps only the first pane's on a split never resized, and the others share
  what it leaves; even widths when what it kept can't be read), none under a tenth of the width
  (`splitSizes` in `apps/shell/src/arc.ts`). Bark's splits sit side by side, so a split Arc stacked top to
  bottom comes over side by side, and one with more than four panes keeps its first four, the rest pinned
  after it. A page open in two panes of one split comes twice, as Arc shows it. A pane already in the
  profile stays where it is and the rest make the split; a split left with one tab is that tab, and one Arc
  kept with none is left out. Which pane had the focus in Arc is not kept: the import does not change the
  tab on screen.
- A pinned tab comes over when it is a web page, a `file:` page or an extension's page
  (`keepsImportedAddress` in `apps/shell/src/arc.ts`), read as the URL parser reads it. Every other address
  stays behind: what went with Arc (a `blob:` or `filesystem:` address, Arc's own `arc:` pages, which open as
  nothing in Bark), and what would run as a page Bark never chose to load (`data:`, `javascript:`,
  `view-source:`, `chrome:` and `devtools:` pages, Bark's own `bark:` ones).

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
  left out. Their icons come from the browser's `Favicons`. They are read from both of the profile's
  bookmark files (`BOOKMARK_FILES`): `Bookmarks`, and `AccountBookmarks`, where Chrome keeps the bookmarks
  of a profile signed in to a Google account while `Bookmarks` stays empty. A bookmark file that is there
  but cannot be read is not counted as none: the sheet shows the Bookmarks card greyed out with why.
- **History** joins the profile's own (`mergeHistory` in `packages/protocol/src/history.ts`), so the
  palette suggests and completes the sites the user visits from the first day: the 5,000 pages visited
  last, each with its visit count. A page Bark knows keeps its title, and takes the later visit and the
  higher count of the two. The profile's keyword engines (`Web Data`) come with it, as site search
  keywords (`docs/palette.md`).

Importing again adds only what is new: bookmarks go in the folders an earlier import made, and the history
merges to the same thing. Chrome keeps `History` and `Favicons` as SQLite databases it locks while it runs,
so each is copied to a temporary folder and read there with `node:sqlite`, then the copy goes. Passwords,
cookies and extensions are not brought over.
