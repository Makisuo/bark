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

## Bark mods without Chrome extensions

Run `bun run bench:mods --pairs 60 --out mods.json` from the repository root. The default is 30
pairs. The command builds Bark and starts a temporary profile. It checks that no Chrome extensions
are installed, saves five site mods through the UI bridge, and visits a local fixture with 200
ordinary links and several test elements. No accounts, vendor extensions or companion apps are used.

The workload selection follows the [ChromeExtensions.org user ranking](https://www.chromeextensions.org/top/)
on December 11, 2026, including desktop companions. Each row tests one narrow behaviour. The last
column is outside the test and needs further work for a replacement.

| Reference                                                                                          | Observable result in Bark                                                                | Remaining work                                                             |
| -------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| [Adobe Acrobat](https://www.chromeextensions.org/adobe-acrobat/)                                   | Generate a one-page PDF from a heading and check its contents and cross-reference offset | Full document rendering, editing and signing                               |
| [McAfee WebAdvisor](https://www.chromeextensions.org/mcafee-webadvisor/)                           | Mark a fixed test hostname and cancel a synthetic click, leaving a second link alone     | Live reputation data and browser-level navigation protection               |
| [Application Launcher for Drive](https://www.chromeextensions.org/application-launcher-for-drive/) | Add a download link to a DOCX row and skip a JPEG row                                    | Drive authentication, file transfer and opening the associated desktop app |
| [Xunlei Download Assistant](https://www.chromeextensions.org/xun-lei-xia-zai-zhi-chi/)             | Collect and deduplicate archive and media links, preserving the query string             | Browser download interception, queuing and transfer                        |
| [AdBlock](https://www.chromeextensions.org/adblock/)                                               | Hide a sponsored image and keep the article visible                                      | Prevent the network request and apply filter lists across sites            |

The [fixture and manifests](../apps/bench/src/mod-fixture.ts) run on a synthetic site. Each mod runs
alone first. The harness also checks a different hostname and reloads the document on every trial.
A disabled mod's earlier JavaScript can otherwise leave changes on the previous page. The five digits
in each row of the JSON correspond to the table above in order. A one means the result was observed.
Image loading is recorded separately, so a hidden image that downloaded still counts as a download.

The two members of each pair run in alternating order. Times in milliseconds run from the navigation
command to Bark's first contentful paint notification. They include the browser and the measurement
bridge. The page checks its DOM 150 ms after load, independently of paint timing. These measurements
compare all five mods enabled against all five disabled on the same machine. They give no speed
comparison with the vendors' Chrome packages. A separate 1Password check records the provider's
availability without installing anything or opening a vault.
