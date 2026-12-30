# Bark

[![CI](https://github.com/Makisuo/bark/actions/workflows/ci.yaml/badge.svg)](https://github.com/Makisuo/bark/actions/workflows/ci.yaml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Bark is a macOS browser in the spirit of Arc, with a vertical sidebar of tabs. Its shell is built with
[Effect UI](https://github.com/Effect-TS/ui) and drawn natively with Metal by
[Rune](https://github.com/anomalyco/rune); pages are Chromium's, through the Chromium Embedded Framework,
and WebKit's for sites that play their video through FairPlay.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="apps/web/public/shots/window-bark-dark.webp">
  <img alt="Bark's window: the sidebar with Favorites, Pinned tabs in a folder, a tab group an agent opened, and a notes page" src="apps/web/public/shots/window-bark-light.webp">
</picture>

## Features

- **The sidebar**, as in Arc: Favorites in an icon grid, Pinned tabs, and Today tabs that go to the
  [Archive](docs/archive.md) when left unseen. See [The sidebar](docs/sidebar.md).
- **[Folders and live folders](docs/folders.md)** in Pinned, including a folder of your pull requests.
- **[Split View](docs/split-view.md)**, two to four tabs side by side, and
  **[Peek and Little Arc](docs/peek-and-little-arc.md)** for links opened from Favorites and Pinned tabs.
- **[Profiles](docs/profiles.md)**, each with its own session, tabs and theme, and a Private profile.
- **[A command palette](docs/palette.md)** for addresses, open tabs, history and every browser action.
- **[Boosts](docs/boosts.md)** to change a site for yourself, and **[themes](docs/themes.md)** with a
  colour editor.
- **[Bark Store](docs/mods.md)** (`bark://store`) for live widgets, toolbar controls, palette commands and site
  changes. Choose a built-in mod, [ship a custom Effect UI component](docs/mods.md#custom-effect-ui-widgets)
  or ask your agent to make one.
- **[Importing](docs/importing.md)** tabs and sign-ins from Arc, and bookmarks and history from Chrome
  and its kind.
- **[Ad and tracker blocking](docs/content-blocking.md)** on both engines, with a count and a pause in
  each site's controls. EasyList and EasyPrivacy are on by default. The uBlock lists are opt-in.
- **[Chrome extensions](docs/extensions.md)** on Chromium pages: installed from the Chrome Web Store or
  from Arc, with toolbar popups, badges, context menus, native messaging and updates from the store. WebKit
  pages run none, and side panels are not there yet.
- **[Agents](docs/agents.md)**: a control API, the `bark` CLI and an MCP server, so agents browse in tabs
  of their own while you watch, in the Rune app's WebKit pages too.

## Download

Download Bark for Mac (Apple Silicon, macOS 13 or later) from
[bark-releases](https://github.com/Makisuo/bark-releases/releases), open the disk image and drag Bark to
Applications. It updates itself from then on ([Updates](docs/updates.md)). Coming from the Electron Bark,
your sidebar, profiles, themes and sign-ins carry over (macOS asks once to let Bark read the old
cookies' key), but what sites kept in their own storage does not. See [barkbrowser.com](https://barkbrowser.com)
for more. Report bugs and ask for features on
[bark-releases](https://github.com/Makisuo/bark-releases/issues/new/choose).

## Quick start

For [Windows and Linux development builds](docs/engines.md#development-on-windows-and-linux), see the Rune host guide.
On macOS, install [Bun](https://bun.sh) 1.5 or later (`bun upgrade --canary` until it is released), a
current Rust toolchain, the Xcode command line tools, and CMake and Ninja (`brew install cmake ninja`), which
build Chromium's C++ wrapper. Bun compiles the shell ahead of time into
`bark-shell`, which runs it in Bun's runtime: Bark needs no Node. From the repository root, run

```sh
bun install
bun run dev
```

This builds Rune and opens Bark. Use `bun run build` and then `bun run start` to launch
the compiled shell without rebuilding. Started from a terminal, Bark shows its window; started from no
terminal, as agents and scripts start it, it runs [headless](#headless-runs). First launch plays the intro and opens onboarding. Press ⌘T
and choose **Welcome to Bark…** to revisit it. You can also pass a URL, for example `bun run dev https://example.com/`. The profile lives in
`~/Library/Application Support/Bark Rune` when run from the workspace, and in `~/Library/Application Support/Bark` in the
installed app. Set `BARK_PROFILE_DIR` to choose another directory.

See [The Rune host](docs/engines.md) for how the host works and how to run its tests.

This README is the front page for working in this repo. How the browser behaves, feature by feature, is
in [`docs/`](docs) (see [Docs](#docs) below), and `CLAUDE.md` has the conventions code here follows. To
send a change, see [CONTRIBUTING.md](CONTRIBUTING.md).

## Layout

- `packages/engine` defines the contracts for pages, sessions, windows, UI views and desktop services.
- `packages/browser-state` owns the per-profile sidebar store. Its actions update tab order, selection,
  splits, pinned folders and recently closed tabs without needing a browser engine.
- `apps/shell` owns browser behavior. `src/macos/main.ts` pairs Rune with Chromium and WebKit pages
  (`src/engine/chromium`, `src/engine/webkit`), or WebKit alone. `src/engine/portable` handles view and
  session lifetimes for both native and test hosts.
- `apps/ui` contains the Effect UI components. `src/rune` projects their state and input into native
  surfaces in `native/rune`, the Rust and Swift host that draws them.
- `packages/protocol` defines the schemas the shell and UI use to exchange `BrowserUpdate`, `ShellCommand`
  and `UiRequest` messages. The UI reconstructs `BrowserState` from the updates.
- `packages/control` is the agent control API (`ControlRpcs`, an Effect `RpcGroup`) and where a running
  Bark's socket is found.
- `apps/cli` is `bark`, the command line and MCP server for agents.
- `apps/web` is the landing page: one Effect UI page, rendered to HTML when it is built.
- `apps/events` is the Cloudflare Worker (`events.barkbrowser.com`) that filters and forwards anonymous
  usage and errors to Maple.
- `assets/brand` holds the Bark mark and app icon (see [its README](assets/brand/README.md) for the palette).
- `release-repo/` holds the files of the public [bark-releases](https://github.com/Makisuo/bark-releases)
  repo (its README, license and security policy), kept here and copied over when they change.
- `scripts/` holds the app icon and mod scripts, and the oxlint plugins the lint runs.

## Developing

Run `bun run test:rune` for all headless UI tests, `bun run test:play` for Effect UI Play or
`bun run test:play Preferences -t "custom search"`
for one interaction. See [Checking Rune](docs/engines.md#checking-rune) for screenshots, fixtures
and macOS integration tests. Use `bun run bench:rune --offscreen`
to measure rendering at a simulated 144 Hz. `bun run bench:ui [tabs]` measures what the sidebar costs from a
state to the patch for the native side, and `bun run bench:shell [tabs] [visits]` the shell and the visit log
on an in-memory engine. Neither needs the native host, so both run on any platform.

### Headless runs

Smoke runs, tests and agents' runs are headless: Bark runs as an accessory app with no Dock icon, never
becomes the active app, and keeps every window it orders in clear and click-through, so nothing shows and
no one's typing or pointer goes to it, while it still draws as a shown window does. Its input is made in
the process, never posted to the system or the pointer, and it plays no sound and asks nothing of macOS
(`apps/shell/native/macos/Headless.swift`). Several smoke runs can share a checkout: each has its own
profile and check site, and their builds take turns.

- Headless by default: `bun run dev --smoke`, a run started from no terminal, or with `CLAUDECODE`,
  `CODEX_SANDBOX` or `CI` set. `bun run dev --headless` (`bun run start --headless`, `BARK_HEADLESS=1`)
  asks for it anywhere.
- Visible by default: `bun run dev` and `bun run start` from a terminal. `--visible` (`BARK_VISIBLE=1`) shows
  any run, a smoke run too, to watch it: `bun run dev --smoke --visible`.
- `bun run bench:rune` shows its window only from a terminal or with `--visible`; `--offscreen` never does.

Environment variables for development:

- `BARK_PROFILE_DIR`: use this directory as the profile instead of `~/Library/Application Support/Bark Rune` (`Bark` in the installed app).
- `BARK_WINDOW`: `background` shows the window without focus, `hidden` never orders it in, so its pages count
  as hidden (for `bark launch`). A run nobody should see is headless instead.
- `BARK_RUNE_INPUT`: how `bun run dev --smoke` sends its input to Rune: `offscreen` (the default) replays it
  against a copy of the Rune tree, `appkit` sends it to the window through AppKit, as events made in the
  process, which a headless window takes too.
- `BARK_UPDATE_URL`: read updates from a feed on this machine (`http://127.0.0.1:8000/RELEASES.json`), to
  try one; `BARK_UPDATES=0` turns updates off. Both only matter in the installed app.
- `BARK_TELEMETRY=0` or `1`: force anonymous telemetry (including the daily count) off or on.
- `BARK_EVENTS_URL`: send telemetry to this endpoint instead of `https://events.barkbrowser.com`.
- `BARK_CEF_FRAMEWORK`: run (and smoke test) against this Chromium Embedded Framework, a local build of
  Bark's patches, say (`out/Release_GN_arm64/Chromium Embedded Framework.framework` in the CEF checkout),
  instead of the Bark build `chromium/cef-build.json` names, which the app ships and runs use by default.
  `BARK_CEF=stock` runs the `cef` crate's stock framework.

## Checks

`bun run typecheck` (Effect's patched tsrs, with Effect diagnostics), `bun run lint` (oxlint with
anti-slop and test-slop, by way of Maple), `bun run format`, `bun run test:once`, `bun run knip`.

`bun run format:check` checks the formatting without changing anything, and `bun run check:engine` checks
layer imports and builds the sidebar store without a host. `bun run test:rune:native` and the Rust tests check the Rune host
(see [Checking Rune](docs/engines.md#checking-rune)).

## Releases

`scripts/release.sh <version> [--beta]` starts the Release workflow, which packs, signs and notarizes the
app for both arches and publishes it with its update feeds. `scripts/release.sh <version> --dry-run` packs a
signed, unnotarized app here. See [docs/releasing.md](docs/releasing.md).

## Docs

The browser's behaviour, one topic a file:

- [The sidebar and relaunching](docs/sidebar.md): Favorites, Pinned and Today, the shortcuts, and what
  comes back after a quit.
- [Settings](docs/settings.md): the Settings sheet and how installing an extension asks first.
- [The address bar](docs/address-bar.md): its two places, search engines, Not Secure, and sleeping tabs.
- [The Archive](docs/archive.md): where Today tabs go when left unseen.
- [Folders and live folders](docs/folders.md): folders in Pinned, and the pull requests folder.
- [Split View](docs/split-view.md): two to four tabs side by side.
- [Peek and Little Arc](docs/peek-and-little-arc.md): links in a card or a small window, and the default
  browser on each platform.
- [Profiles](docs/profiles.md): profiles, the Private profile, and how profile files are written and read.
- [Encrypted folder sync](docs/sync.md) across devices using a folder you choose.
- [The command palette and history](docs/palette.md): the palette, inline completion, history, clearing
  browsing data and reopening closed tabs.
- [Ad and tracker blocking](docs/content-blocking.md): the bundled and downloaded lists, how each engine
  blocks, and pausing it for a site.
- [The site controls and find in page](docs/site-controls.md): the popover, permission prompts, sign-ins,
  error pages, and the find bar.
- [Downloads](docs/downloads.md): the bucket, quarantine, and asking before risky files and quitting.
- [Media](docs/media.md): the sidebar's player and Picture in Picture.
- [Boosts](docs/boosts.md): changing a site for yourself, and what agents may do with boosts.
- [Themes](docs/themes.md): the theme editor.
- [Importing](docs/importing.md): bringing tabs and sign-ins from Arc, and bookmarks and history from
  Chrome and its kind.
- [Agents](docs/agents.md): the control API, the `bark` CLI and MCP server, and what agents must ask for.
- [The intro](docs/intro.md): the first-launch animation and the onboarding.
- [Updates](docs/updates.md): how Bark updates itself.
- [Feedback](docs/feedback.md): the feedback sheet, and how reports become GitHub issues.
- [Usage data](docs/privacy-and-telemetry.md): what is sent, when the user is asked, and the events proxy.
- [Releasing](docs/releasing.md): cutting a release, packing on a Mac, and what is in Bark.app.
- [The landing page](docs/site.md): `apps/web`, its screenshots, privacy page and deploy.
- [The Rune host](docs/engines.md): how Bark is drawn, its Chromium and WebKit pages, and how to check them.
- [Fuzzing](docs/fuzzing.md): random sequences against the browser and the real host, and replaying a seed.

## License

Bark is [MIT licensed](LICENSE). It bundles other open-source software under their own licenses. Security problems go to the maintainers privately: see [SECURITY.md](SECURITY.md).
