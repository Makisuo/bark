# Split View

As in Arc, two to four tabs can sit side by side in the page's place. **⌃⇧=** (Split View with New Tab,
in the Tabs menu and the palette) opens the palette to pick what goes beside the page: type an address or a
search for a new tab, or pick an open tab. You can also right-click a tab for **Open in Split View**.
These commands add a pane at the end of the split.

Drag the divider to resize the panes. Double-click it to even them out. Each pane has a minimum size
of 220 pt. When the split has too little room for that, as with four stacked panes in a short window,
the minimum drops to half an even share (`paneMinimum`) so the dividers still move.

A split occupies one sidebar row with its tabs side by side. Drag the row to move the split or drag
a single tab out of the row to separate it. **Separate Split View** (the Tabs menu, the palette or a
tab's menu) makes them rows of their own again; closing a pane closes that tab only.

- **Drag another tab from the sidebar onto a single page** to carry its last saved snapshot under the pointer. Private
  tabs and pages without a snapshot show their title. The sidebar's own row stops at the page's edge, as
  the page would cover it. Move to the left or right edge for side-by-side
  panes, or to the top or bottom to stack them. Anywhere else a line at the page's foot says to move to an
  edge, or why the tab cannot split: a Favorite, or the tab on screen itself. The current page makes room and the card shows where
  the new pane will open. Release to split, or pull back to the middle and release to cancel. The first
  40 pt beside a docked sidebar stay clear. A brief pause before previewing the left edge lets you
  cross it on your way to another side.
- **Drag into an existing split** to add a pane in a gap or in the outer fifth of a pane along the
  split: the panes make room for it as you hold it there, and the page carried, smaller over a split, is
  let into the new pane. Drop in the middle to replace that pane and
  return its tab to the sidebar. Dragging one of the split's own tabs moves it or swaps two panes. The
  preview names the action and outlines the destination. The same brief pause at the left edge lets you
  reach the first pane. A split keeps its direction and holds up to four tabs.
- **Links**: ⌥-click a web link in a page to open it in a new pane at the end of the split, as Arc's
  ⌥-click does, focused. The link script in Bark's isolated world (`apps/shell/src/engine/link-page.ts`)
  takes the click from the engine, which would download it, and the shell answers it only after a
  person's ⌥ press on the page; in a Favorite or a full split the click opens a tab in front instead
  (`linkClickOf`).
- **Dropped links**: a link dragged onto a page from outside it and let go within 60 of the page's own
  pixels of its edge splits there (Arc takes no link over the page). On a lone page the nearest edge
  decides. In a split it opens a pane beside its own, on the side of the half it was let go
  in, and the split keeps its direction. A link only ever opens a pane, never replaces one. Anywhere else
  the page keeps it, so it still drops into a text field, and a drop into a text field or editable content
  stays the page's even at the edge. A link dragged within the page (a click on a nav link that slips, a
  draggable card) stays the page's, a dropped file is the page's, and so is a second link let go within a
  second of the last. The window opens at most one dropped link a second, whichever page drops it.
- **Who says a link was dropped**: a script in Bark's isolated world (`apps/shell/src/engine/split-link-page.ts`,
  installed by `isolated-page.ts`) in the page's main frame. The page's own scripts can neither reach its
  line to the shell nor make the trusted drops it takes, and both hosts hear `splitLink` from that world
  alone, from the main frame, never from the page's own line.
- **Where a drop cannot split**, the page keeps it, as it would without Split View. The script takes
  nothing until the shell tells it it may, with an event on the page's window, and the shell tells only a
  tab on screen whose split has room, with nothing (a menu, the palette) over the page and no page full
  screen, and tells it again after each navigation. So a Favorite, a split of four, a tab off screen,
  Peek, Little Arc, the Side Panel and any frame keep their drops.
- **Orientation**: a split's panes sit side by side or stacked top to bottom. **Flip Split View** (the
  Tabs menu and the palette, which name it "Flip to Vertical Split View" or "Flip to Horizontal Split
  View") turns one into the other; the dividers then lie across the page and drag up and down.
- **Expand Current Split** (the Tabs menu and the palette) gives the focused pane everything the others
  leave them at 220 pt, as Arc's does. It is kept as the split's shares, so there is nothing to undo: a
  second Expand changes nothing, expanding another pane swaps them, and dragging a divider or
  double-clicking it takes the split out of it.
- **Keys**: ⌃⇧1 to ⌃⇧4 focus the split's first to fourth pane, its page taking the keyboard, and ⌃⇧−
  (**Close Split View Pane**) closes the focused pane's tab while the split keeps the others. A Pinned
  tab stays pinned and only leaves the split. Either way its neighbour takes the focus, and the split
  stays on screen. Flip, Separate and Expand have no keys until you give them some in Settings ▸ Shortcuts. These
  keys are Bark's only while a split is on screen (`shortcutsFor`); with none, the page gets them. On
  Windows and Linux ⌃⇧ is Ctrl+Shift, and these come before a shortcut Bark otherwise has on the same
  keys: Ctrl+Shift+2 focuses the second pane of a split, and takes a screenshot with none on screen.
- **Dismissing Split View with New Tab**: Arc's ⌃⇧= opens an empty pane with its command bar, and Esc
  closes both. Bark opens no pane until something is picked, so Esc (or a click away) leaves the page as
  it was, with no empty pane behind.
- **Swap Panes**: a split tab's menu in the sidebar swaps it with the other pane (in a split of two) or
  offers **Swap With** the others. The places keep their sizes, so a 70 | 30 split swapped is still
  70 | 30 with the pages the other way round.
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
  split does; a Today split goes with Clear. Each tab saves its split's orientation with its share, so a
  stacked split comes back stacked (a file saved before splits could stack has none, and its splits come
  back side by side). Importing from Arc brings its pinned split views over as splits
  ([Importing](importing.md#importing-from-arc)).

The shell keeps each profile's splits and lays the panes out (`splitBounds` in `apps/shell/src/layout.ts`,
from `paneSpans` in `packages/protocol/src/split.ts`, which the UI's divider and ring use too). The pure
rules (Expand's shares, Swap, the minimum) live in `split.ts` with their tests, and the sidebar's state
keeps the orientation through every change to a split (`packages/browser-state/src/store.ts`). Dropping on
the page works through the overlay's view: while a tab is dragged the shell lays it over the page alone, not
the sidebar, with an edge on each side to drop on (`SplitDrop.ts`), and takes it away when the drag ends.
Where a new pane would open, the shell's panes and the UI's behind them both leave room for it
(`roomForDrop`). The overlay's window is opaque on Windows and Linux, so it is cut to what the drag shows
(`desktop_overlay.rs`), and the pages stay in sight round it. On Windows the page carried has a small
window of its own, drawn once, which the native host moves with the pointer without asking the shell
(`carry.rs`); the overlay takes it over as it is let into a pane.
