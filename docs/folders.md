# Folders and live folders

## Folders

As in Arc, Pinned tabs can sit in folders, and folders in folders, in any order with the tabs. Make one
with **New Folder** (⌥⌘N, the plus menu, the Tabs menu or the palette), which goes at the top of Pinned; with
**Add to New Folder** in a tab's menu, which takes the tab's place; or by dropping one tab on the middle of
another, which folds the two into a folder where the second one was. A new folder's name is selected to
type over: Enter keeps it, Escape keeps the old one. Double-click a folder, or right-click it and choose
Rename Folder…, to rename it later.

Click a folder's row to collapse or expand it: what it holds folds away under its header, and the rows
below follow it, rather than gliding past. A collapsed folder still shows its tab that is open, as Arc's
does. Drag tabs into a folder by dropping them on its row (they go first) or between the tabs in it, and out by dropping them anywhere else. The top half of a folder's row, when it is first in Pinned or in
its folder, drops before it, and the profile's name above Pinned drops at the very top; drag a folder's row to move it
with all it holds, into another folder too. A tab's menu also has **Move to Folder** and **Remove from
Folder**. A folder's menu has Rename, Collapse or Expand, New Folder Inside, **Remove Folder, Keep Tabs**
(its tabs and folders take its place) and **Delete Folder and Its Tabs**. Pinning a tab with ⌘D puts it at
the end of Pinned, outside any folder.

The shell keeps each profile's Pinned section as a tree (`apps/shell/src/pinned.ts`); the sidebar's flat
order of tabs follows it, and the UI gets each Pinned tab's folder and each folder's place among its
parent's children, and builds the tree back (`apps/ui/src/pinned.ts`). Folders are saved with the Pinned
tabs in `sidebar.json`: each folder (`{"kind": "Folder", "id", "name", "collapsed"}`) comes before what it
holds, and every tab or folder inside one names it in `folder`. A file from before folders reads as it did.

## Live folders

As in Arc, a live folder sits above the Pinned tabs and fills itself. **New Pull Requests Folder** (the
plus menu, the Tabs menu or the palette) adds one listing your open pull requests on GitHub: review
requests first (their glyph in the accent), then your own (green; drafts dimmed). Click one to open it,
or go to the tab already on it; click the header to collapse it, right-click for Refresh and Remove.
It is read at launch, every three minutes, and when the window comes back after a minute away.
It signs in as the GitHub CLI does: `GH_TOKEN` or `GITHUB_TOKEN`, else `gh auth token`. Without one
the folder shows a key, which looks again and otherwise says to run `gh auth login`. The folders are
kept per profile in `live-folders.json`; their items are not saved.
