# Benchmarks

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
