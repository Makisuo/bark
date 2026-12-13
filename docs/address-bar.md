# The address bar

Navigation and the address sit in one of these places, switched with View ▸ Switch Address Bar Layout (or
in Settings ▸ General, or from the palette) and kept in `layout.json`:

- **At the top of the sidebar**, as in Arc (the default on macOS): the window's buttons and navigation in its top row, and the
  address as a pill under them, with pinned extensions, copy link and the site controls always visible on
  the right so extensions stay still under the pointer, and a specular rim shine while the page loads.
- **On top of the page**, as in Dia: a bar that reads as one card with the page, drawn in the
  colour along the page's top edge. The shell reads a thin strip of the page's top (`View.captureTop`,
  `page-color.ts`) after it loads or moves within itself, and once a second for the tabs on screen; with no
  one colour there, the bar keeps a neutral one. The address shows the site and the page's title, and under
  the pointer opens into a field across the bar with the whole URL, copy link and the site controls. It
  stays when the sidebar slides away, standing in past the traffic lights.
- **Unified top bar** (Windows and Linux only, and the default there): a full-width strip across the top of the window in the
  theme's own colour (and acrylic translucency), so the top bar and sidebar frame the page together.
  The app menu leads it, as the macOS menu bar has it: File, Edit, View, Profiles, Tabs, Archive,
  Extensions, Window and Help, each opening the system's menu with its shortcuts, or one menu button
  holding them all when the window is too narrow for their names. Sidebar toggle and back/forward follow, a centred address pill in the middle with site controls,
  copy link and reload, and pinned extensions with the window's caption buttons on the right (unless
  Settings ▸ General ▸ Show window buttons is off, see [Settings](settings.md#window-buttons)); Favorites
  start flush with the page's top edge and hiding the sidebar leaves the bar steady.

Back and Forward are also ⌘[ and ⌘], and a mouse's back and forward buttons over a page, from any frame of
it. As in Chrome, a page that cancels the button's release (`preventDefault` on `mouseup`) keeps the button
for itself (`apps/shell/src/media-preload.ts`). On macOS a swipe to go back or forward does the same for the
active tab, as in Safari and Chrome: a trackpad set to swipe between pages with three fingers, or a mouse
whose buttons Logi Options+ sends as Back and Forward gestures (`SwipedHistory`).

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
(and arrive asleep from an import), as their URL, title and icon, and load when first selected.

Bark checks background tabs once a minute. The number of pages it keeps live depends on physical memory,
how much is still available, and **Memory Saver** in Settings ▸ General:

- **Off**: tabs sleep only when the computer runs low on memory, as in Firefox.
- **Balanced** (the default): about 1.5 live pages per GB of memory, and a tab unseen for an hour (two
  with 16 GB or more, half an hour with 4 GB) sleeps.
- **Maximum**: half as many live pages, and a tab sleeps after 30 minutes unseen.

When it has to choose, Bark puts to sleep first the tabs that hold the most memory and that you saw
least recently, weighing the two as Firefox does, so one heavy page goes before several light ones.
Under memory pressure, in any mode, it puts pages to sleep sooner. Selecting a sleeping tab restores its
history and shows the last snapshot while the page loads.

Every pane in a profile's current split stays awake, as do tabs an agent is driving. Bark also protects
pages when it detects playback, capture, Picture in Picture, open developer tools or unsaved edits.
A trusted edit keeps the document awake until navigation, even if the site saves it in place.
The check sends no form contents to the browser process.

The shell sends the UI the browser's state at most once a frame, and
serves inline (`data:`) icons at short `bark-icon:` URLs instead of sending them every time. It keeps up to
a thousand of them (8 MB), letting the least recently shown go first but never one the state last sent
shows; one seen again comes back at the same URL (`apps/shell/src/favicons.ts`).
