# Split View

As in Arc, two to four tabs can sit side by side in the page's place. **⌃⇧=** (Split View with New Tab,
in the Tabs menu and the palette) opens the palette to pick what goes beside the page: type an address or a
search for a new tab, or pick an open tab. Or drag a tab from the sidebar onto the left or right edge of the
page, where the pane it would take lights up, or right-click it for **Open in Split View**. Drag the
divider between two panes to resize them (double-click it to even them out). A split is one row in the
sidebar, its tabs side by side; dragging the row moves the split, and dragging one of its tabs elsewhere
(or onto the page's edge) takes that tab out of it. **Separate Split View** (the Tabs menu, the palette or a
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
  split does; a Today split goes with Clear. Importing from Arc brings its pinned split views over as splits
  ([Importing](importing.md#importing-from-arc)).

The shell keeps each profile's splits and lays the panes out (`splitBounds` in `apps/shell/src/layout.ts`,
from `paneSpans` in `packages/protocol/src/split.ts`, which the UI's divider and ring use too). Dropping on
the page works through the overlay's view: while a tab is dragged the shell lays it over the page alone, not
the sidebar, with an edge on each side to drop on (`SplitDrop.ts`), and takes it away when the drag ends.
