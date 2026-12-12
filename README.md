# Bark

[![CI](https://github.com/Makisuo/bark/actions/workflows/ci.yaml/badge.svg)](https://github.com/Makisuo/bark/actions/workflows/ci.yaml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

A Chromium browser in the spirit of Arc: a vertical sidebar of tabs, built on Electron with its UI in
[Effect UI](https://github.com/Effect-TS/ui).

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
- **Chrome extensions** from the Chrome Web Store. [Extension support](docs/extensions.md) lists which
  were tried and what is still missing.
- **[Importing](docs/importing.md)** tabs, sign-ins and extensions from Arc, and bookmarks and history
  from Chrome and its kind.
- **[Agents](docs/agents.md)**: a control API, the `bark` CLI and an MCP server, so agents browse in tabs
  of their own while you watch.

## Download

| Platform             | Download                                                                                                                                                                                                                                   |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| macOS, Apple Silicon | [Bark-mac-arm64.dmg](https://github.com/Makisuo/bark-releases/releases/latest/download/Bark-mac-arm64.dmg)                                                                                                                                 |
| macOS, Intel         | [Bark-mac-x64.dmg](https://github.com/Makisuo/bark-releases/releases/latest/download/Bark-mac-x64.dmg)                                                                                                                                     |
| Windows, x64         | [Bark-windows-x64.exe](https://github.com/Makisuo/bark-releases/releases/latest/download/Bark-windows-x64.exe)                                                                                                                             |
| Linux, x64           | [Bark-linux-x64.AppImage](https://github.com/Makisuo/bark-releases/releases/latest/download/Bark-linux-x64.AppImage) or [Bark-linux-x64.deb](https://github.com/Makisuo/bark-releases/releases/latest/download/Bark-linux-x64.deb)         |
| Linux, ARM64         | [Bark-linux-arm64.AppImage](https://github.com/Makisuo/bark-releases/releases/latest/download/Bark-linux-arm64.AppImage) or [Bark-linux-arm64.deb](https://github.com/Makisuo/bark-releases/releases/latest/download/Bark-linux-arm64.deb) |

Every release, with its notes, checksums and system requirements, is on
[bark-releases](https://github.com/Makisuo/bark-releases/releases), which installed copies update from. See
[barkbrowser.com](https://barkbrowser.com) for more. Report bugs and ask for features on
[bark-releases](https://github.com/Makisuo/bark-releases/issues/new/choose).

## Quick start

You need [Bun](https://bun.sh) 1.2.14 or later. Build the UI and the shell, then start Bark:

```sh
bun install
cd apps/ui && bun run build
cd ../shell && bun run build && bun run start
```

The first start downloads the Electron binary. To work on the UI with hot reload, run `bun run dev` from
the root instead: Turbo starts the UI's Vite server on port 5199 and the shell pointed at it (along with
the landing page and the events Worker's dev servers).

See [Swapping browser engines](docs/engines.md) for the host contracts and how to run the engine tests.

This README is the front page for working in this repo. How the browser behaves, feature by feature, is
in [`docs/`](docs) (see [Docs](#docs) below), and `CLAUDE.md` has the conventions code here follows. To
send a change, see [CONTRIBUTING.md](CONTRIBUTING.md).

## Layout

- `packages/engine` defines the contracts for pages, sessions, windows, UI views and desktop services.
- `apps/shell` owns browser behavior and selects a host at startup. The production Electron host supplies
  a `WebContentsView` per tab, persistent sessions, Chrome extensions, the Chrome Web Store and the app menu.
- `apps/ui` is the browser's own UI: an Effect UI page in a full-window view under the active tab. It
  draws the sidebar and gets the browser's state from the shell over IPC. Its views (the sidebar, the
  overlay, a Little Arc's toolbar) stay on the UI's own document: they cannot be navigated elsewhere, a
  link dropped on them does not load there, they open no windows, and the shell takes commands only from
  that document in their top frame.
- `packages/protocol` is what the two say to each other: `BrowserState`, `ShellCommand`, `UiRequest`,
  as Schemas both sides decode with.
- `packages/control` is the agent control API (`ControlRpcs`, an Effect `RpcGroup`) and where a running
  Bark's socket is found.
- `apps/cli` is `bark`, the command line and MCP server for agents.
- `apps/web` is the landing page: one Effect UI page, rendered to HTML when it is built.
- `apps/events` is the Cloudflare Worker (`events.barkbrowser.com`) that filters and forwards anonymous
  usage and errors to Maple.
- `apps/bench` is the performance and screenshot benchmark harness (`bun run bench`).
- `assets/brand` holds the Bark mark and app icon (see [its README](assets/brand/README.md) for the palette).
- `release-repo/` holds the files of the public [bark-releases](https://github.com/Makisuo/bark-releases)
  repo (its README, license and security policy), kept here and copied over when they change.
- `patches/` holds the patches Bun applies to dependencies on install (`patchedDependencies` in
  `package.json`).
- `scripts/` holds the release, Mac packaging and app icon scripts, and the oxlint plugins the lint runs.

## Developing

The [Quick start](#quick-start) builds and runs Bark. To load the UI from its dev server instead, run
`bun run dev` in `apps/ui`, then `bun run dev` in `apps/shell`, which builds the shell and starts it with
`BARK_UI_URL=http://localhost:5199`.

Environment variables for development:

- `BARK_PROFILE_DIR`: use this directory as the profile (cookies, extensions) instead of the real one.
- `BARK_EXTENSIONS`: Chrome Web Store ids to install at startup if missing, comma separated.
- `BARK_UI_URL`: load the UI from a dev server instead of `apps/ui/dist` (not in a packaged Bark).
- `BARK_WINDOW`: `background` shows the window without focus, `hidden` never shows it (for `bark launch`).
- `BARK_CONTROL=0` or `1`: turn agent control off or on for this launch, whatever Settings says.
- `BARK_DRAWN_BUTTONS=1`: on macOS, draw the window's buttons as on Linux and Windows, with the traffic lights
  hidden, to try Settings ▸ General ▸ Show window buttons (not in a packaged Bark).
- `BARK_UPDATE_URL`: read updates from this feed instead of the latest release's (a packaged Bark only, and
  only a feed on this machine: `localhost`, `127.0.0.1` or `[::1]`).
- `BARK_UPDATES=0`: turn updates off.
- `BARK_TELEMETRY=0` or `1`: force anonymous telemetry (including the daily count) off or on.
- `BARK_EVENTS_URL`: send telemetry to this endpoint instead of `https://events.barkbrowser.com`.

Pass `--remote-debugging-port=9333` to drive the UI, the tabs and extension workers over the DevTools
protocol.

## Checks

`bun run typecheck` (Effect's patched tsrs, with Effect diagnostics), `bun run lint` (oxlint with
anti-slop and test-slop, by way of Maple), `bun run format`, `bun run test:once`, `bun run knip`.

`bun run format:check` checks the formatting without changing anything, and `bun run bench` measures the
browser (see [Benchmarks](docs/benchmarks.md)).

## Releases

Releases are built by the **Release** workflow on GitHub (`bun run release <version>` starts it) and
published to the public [bark-releases](https://github.com/Makisuo/bark-releases) repo, whose latest
release every installed Bark updates from. How to cut one, sign it, pack the Mac app without releasing and
try an update is in [docs/releasing.md](docs/releasing.md).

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
- [The command palette and history](docs/palette.md): the palette, inline completion, history, clearing
  browsing data and reopening closed tabs.
- [The site controls and find in page](docs/site-controls.md): the popover, permission prompts, sign-ins,
  error pages, and the find bar.
- [Downloads](docs/downloads.md): the bucket, quarantine, and asking before risky files and quitting.
- [Media](docs/media.md): the sidebar's player and Picture in Picture.
- [Boosts](docs/boosts.md): changing a site for yourself, and what agents may do with boosts.
- [Themes](docs/themes.md): the theme editor.
- [Importing](docs/importing.md): bringing tabs, sign-ins and extensions from Arc, and bookmarks and
  history from Chrome and its kind.
- [Agents](docs/agents.md): the control API, the `bark` CLI and MCP server, and what agents must ask for.
- [The intro](docs/intro.md): the first-launch animation and the onboarding.
- [Updates](docs/updates.md): how Bark updates itself.
- [Feedback](docs/feedback.md): the feedback sheet, and how reports become GitHub issues.
- [Usage data](docs/privacy-and-telemetry.md): what is sent, when the user is asked, and the events proxy.
- [Releasing](docs/releasing.md): the Release workflow, signing, dry runs, and the Mac installer.
- [The landing page](docs/site.md): `apps/web`, its screenshots, privacy page and deploy.
- [Benchmarks](docs/benchmarks.md): `bun run bench` and its scenarios.
- [Extension support](docs/extensions.md): which Chrome extensions were tried and what is still missing.

## License

Bark is [MIT licensed](LICENSE). It bundles Chromium, Electron and other open-source software under their own
licenses. Security problems go to the maintainers privately: see [SECURITY.md](SECURITY.md).
