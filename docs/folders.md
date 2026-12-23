# Folders and live folders

## Folders

As in Arc, Pinned tabs can sit in folders, and folders in folders, in any order with the tabs. Make one
with **New Folder** (the plus menu, the Tabs menu or the palette; it has no keys unless you give it some in Settings ▸ Shortcuts), which goes at the top of Pinned; with
**Add to New Folder** in a tab's menu, which takes the tab's place; or by dropping one tab on the middle of
another, which folds the two into a folder where the second one was. A new folder's name is selected to
type over: Enter keeps it, Escape keeps the old one. Double-click a folder, or right-click it and choose
Rename Folder…, to rename it later.

Click a folder's row to collapse or expand it: what it holds folds away under its header, and the rows
below follow it, rather than gliding past. A collapsed folder still shows its tab that is open, as Arc's
does. Drag tabs into a folder by dropping them on its row (they go first) or between the tabs in it, and out by dropping them anywhere else. The top half of a folder's row, when it is first in Pinned or in
its folder, drops before it, and the profile's name above Pinned drops at the very top; drag a folder's row to move it
with all it holds, into another folder too. A tab's menu also has **Move to Folder** and **Remove from
Folder**. A folder's menu has Rename, Collapse or Expand, New Folder Inside, **Copy Links** (the pages it
keeps, one a line, those in its folders too; pasted into the [palette](palette.md) they open as a folder
again), **Remove Folder, Keep Tabs** (its tabs and folders take its place, and the folders stay collapsed if it was) and **Delete Folder and Its Tabs**. Pinning a tab with ⌘D puts it at
the end of Pinned, outside any folder.

### Previewing a collapsed folder

Rest the pointer on a collapsed folder's row for 0.45 s and, as in Arc, a dark card fades in beside the
sidebar (90 ms, growing from 85% about the row): every tab the folder holds, those in its folders too, the one
shown most recently first, under a search field. The card leaves the keyboard where it was, so a pointer
resting on a folder while you type in the page never takes your keys: the field has the keyboard once the
pointer comes onto the card or presses the field, and gives it back when the card closes. Typing narrows the
rows by title or address ("No tabs matching that search 🤔" when none match). The first row is lit; the arrows
move the light, and Enter or a click opens that tab. Escape, a press outside, or the pointer leaving both the
row and the card closes it. The row stays itself under the card: a click there opens the folder, a
double-click renames it, and dragging it moves the folder, which closes the card. The preview is for the
pointer; from the keyboard, open the folder to see what it holds.

An open folder, or one with nothing in it, has no preview, and a click that shuts an open folder does not
bring one up. Passing over a row on the way elsewhere shows nothing, nor does resting on one while a tab is
dragged or renamed. The card goes as soon as its folder is opened, emptied or removed, however that came (the
folder's menu, ⌘W, sync), and lists the tabs put in or taken out of it, or shown, while it shows.

The card is 240 points wide, 4 right of the sidebar, centred on the folder's row and kept 18 inside the
window. It is 53 points plus 45 a row tall, up to 320, past which its rows scroll
(`apps/ui/src/folder-preview.ts`). The sidebar sends `OpenFolderPreview` with the row's place once the pointer
has rested there; the shell orders the folder's tabs by when each was last shown and opens the `FolderPreview`
overlay (`apps/ui/src/FolderPreview.ts`), which draws the card and stands in for the row under it to hear the
pointer; on macOS the overlay lets presses on the row through to the sidebar (`hitTest`'s `hole`,
`apps/ui/src/rune/Document.ts`), and only presses: the wheel stays with the overlay, so no other row scrolls
under the card. It opens without the keyboard; the card sends `TakeOverlayKeyboard` when the
pointer comes onto it.

The shell keeps each profile's Pinned section as a tree (`packages/browser-state/src/pinned.ts`); the sidebar's flat
order of tabs follows it, and the UI gets each Pinned tab's folder and each folder's place among its
parent's children, and builds the tree back (`apps/ui/src/pinned.ts`). Folders are saved with the Pinned
tabs in `sidebar.json`: each folder (`{"kind": "Folder", "id", "name", "collapsed"}`) comes before what it
holds, and every tab or folder inside one names it in `folder`. A file from before folders reads as it did.

## Live folders

As in Arc, a live folder sits above the Pinned tabs and fills itself. **New Pull Requests Folder** (the
plus menu, the Tabs menu or the palette) adds one listing your open pull requests on GitHub: review
requests first (their glyph in the accent), then your own (green; drafts dimmed; red when their checks fail,
which the row's tooltip says too). Click one to open it, or go to the tab already on it; click the header to
collapse it, right-click for Refresh and Remove.
It is read at launch, every three minutes, and when the window comes back after a minute away.
It signs in as the GitHub CLI does: `GH_TOKEN` or `GITHUB_TOKEN`, else `gh auth token`. Without one
the folder shows a key, which looks again and otherwise says to run `gh auth login`. The folders are
kept per profile in `live-folders.json`; their items are not saved.
