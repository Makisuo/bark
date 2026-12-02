# Bark

A Chromium browser in the spirit of Arc: a vertical sidebar of tabs, built on Electron with its UI in
[Effect UI](https://github.com/Effect-TS/ui).

## Layout

- `apps/shell` is Electron's main process. It owns the window, the tabs (one `WebContentsView` each),
  the persistent session, Chrome extensions (`electron-chrome-extensions`) and the Chrome Web Store
  (`electron-chrome-web-store`), and the app menu, whose accelerators are the keyboard shortcuts.
- `apps/ui` is the browser's own UI: an Effect UI page in a full-window view under the active tab. It
  draws the sidebar and gets the browser's state from the shell over IPC.
- `packages/protocol` is what the two say to each other: `BrowserState`, `ShellCommand`, `UiRequest`,
  as Schemas both sides decode with.
- `assets/brand` holds the Bark mark and app icon (see its README for the palette).

## The sidebar

As in Arc: Favorites (an icon grid) and Pinned tabs sit above the divider and are saved to `sidebar.json`
in the profile; Today tabs below it open newest first and go with Clear. Drag tabs between the three, or
right-click one for its menu. Drag the sidebar's edge to resize it (double-click for the default width).
Shortcuts: ⌘S slides the sidebar away, ⌘D pins or unpins the tab, ⇧⌘C copies its URL.

As in Arc, a tab only has a page while it is needed. Favorites and Pinned tabs come back asleep at launch
(and arrive asleep from an import), as their URL, title and icon, and load when first selected. A tab left
unseen for an hour goes back to sleep, keeping its history, unless it is playing sound, has developer tools
open, or is what a profile shows. The shell sends the UI the browser's state at most once a frame, and
serves inline (`data:`) icons at short `bark-icon:` URLs instead of sending them every time.

## Profiles

Each profile has its own session (cookies, history, extensions, site permissions), its own Favorites,
Pinned and Today tabs, a name and icon, and its own theme, which fills the window while it is on screen.
Its tabs keep running while another profile is showing. Swipe two fingers sideways over the sidebar to
slide between profiles, as in Arc: the panes follow the fingers, the next profile's theme fades in with
its pane, and the swipe lands as the fingers lift, on the next profile or back where it started
(`apps/ui/src/swipe.ts` decides which, from how far it went and how fast). ⌥⌘← and ⌥⌘→ switch too, as do
the icons in the bottom bar. Click a profile's name at the top of its pane to rename it or change its icon,
and the active profile's icon to edit its theme; right-click either for the profile's menu (name and icon,
theme, delete). The plus by the icons makes a new profile, in the next preset theme no profile has. The
list is `profiles.json`; the default profile keeps its files where they always were, and every other one
lives in `profiles/<id>/` with a partition of its own. Themes are shared by every profile (`themes.json`).

## The command palette

⌘T (new tab) and ⌘L (this tab), or a click on the sidebar's address or New Tab, open the palette: a URL or
search, the open tabs, and every browser action, fuzzy-matched. It is a transparent view of its own over
the window, loaded from the UI's build with `?view=palette`. The actions are defined once in
`packages/protocol/src/actions.ts`, which the app menu and the palette both use.

## The site controls

The sliders button in the address bar opens a popover over the page, in the same overlay view as the
palette: share, copy link, screenshot (to the clipboard and Downloads) and developer tools; the extensions,
each with a pin that decides whether its button also shows in the address bar (`extensions.json` in the
profile); and the site's camera, microphone, location and notifications (Ask, Allowed or Blocked per
origin, in `site-permissions.json`), sound and zoom. There is no permission prompt yet, so Ask grants as
Allowed does and only Blocked refuses.

Both overlays animate in and out. Closing one gives the page the keyboard at once, and the overlay's view
stays over the page while the UI plays the exit (about 150ms); the UI then sends `FinishedOverlayExit` and
the shell takes the view away. An overlay opened again during its exit turns around where it is.

## Themes

As in Arc, a theme is one to three colours (more blend as a gradient), an intensity (how much of the
desktop shows through), film grain, and Light, Dark or Auto, which follows the system. Click the Bark mark
at the sidebar's foot, or run Edit Theme…, for the editor, a popover over the page in the overlay view: drag the handles on the colour pad, add or drop
colours with `+` and `−`, and pick a theme below. Edits to a preset save a copy. **Import from Arc** reads
`~/Library/Application Support/Arc/StorableSidebar.json` and adds each Arc space's theme, named after the
space; without Arc on the Mac, pick that file copied from another one. Themes are saved to `themes.json` in
the profile.

## Importing from Arc

File → Import from Arc… (or the palette) opens a sheet over the page, in the same overlay view. It reads
Arc's sidebar (`StorableSidebar.json`) and its Chromium profile (`User Data/Default`) without changing
anything in Arc. Then it brings over what is ticked, in this order:

- Cookies first, so the tabs open signed in. Arc encrypts them as Chrome does on macOS; the key comes from
  the "Arc Safe Storage" Keychain item, which macOS asks before giving out. Partitioned cookies are skipped.
- Extensions Arc installed from the Chrome Web Store, installed again from there.
- Arc's Favorites as Favorites and each chosen space's pinned tabs, folders flattened, as Pinned in the
  profile on screen. URLs it already has are skipped.

The import keeps running if the sheet is closed; opening it again shows its progress.

## The intro

As Arc did, Bark opens with an animation and a sound the first time it launches: on grainy paper the mark
is put together in ink (a dot, its counter, its stem), colour floods in behind it, and then the window opens
through the mark's counter onto the browser, the cover crumbling away in grain. Its paper and ink are light
or dark as the window is. A click or any key skips it, and **Help > Replay Intro** (or Replay Intro in the
command palette) shows it again. It is drawn in the overlay view (`Intro.ts`), and `intro.json` in the
profile directory records that it has played.

The sound is not a file. `chime.ts` works it out as samples: a soft mallet note on each beat of the
animation, a pad that swells to the opening, and a small reverb. The beats (`INTRO_BEATS`) are defined once
there, and the animation's CSS takes its timing from them.

## Running it

```sh
bun install
cd apps/ui && bunx vite build          # or `bun run dev` in apps/ui, then BARK_UI_URL=http://localhost:5199
cd ../shell && bun run build && bunx electron .
```

Environment variables for development:

- `BARK_PROFILE_DIR`: use this directory as the profile (cookies, extensions) instead of the real one.
- `BARK_EXTENSIONS`: Chrome Web Store ids to install at startup if missing, comma separated.
- `BARK_UI_URL`: load the UI from a dev server instead of `apps/ui/dist`.

Pass `--remote-debugging-port=9333` to drive the UI, the tabs and extension workers over the DevTools
protocol.

## Checks

`bun run typecheck` (Effect's patched tsrs, with Effect diagnostics), `bun run lint` (oxlint with
anti-slop and test-slop, from Hazel and Maple), `bun run format`, `bun run test:once`, `bun run knip`.

## Extension support (baseline, Electron 45.5)

| Extension          | Worker    | Result                                              |
| ------------------ | --------- | --------------------------------------------------- |
| Dark Reader        | classic   | Works: installs, worker runs, button in the sidebar |
| Bitwarden          | classic   | Works: installs, worker runs, button in the sidebar |
| uBlock Origin Lite | ES module | Installs, worker fails: `chrome.commands` undefined |
| 1Password          | ES module | Installs, worker fails: `chrome.windows` undefined  |

Extensions whose MV3 service worker is an ES module (`"type": "module"`) fail at their first top-level
use of an API that `electron-chrome-extensions` adds (it injects them from a worker preload). The same
APIs are present in classic workers, and restarting a failed worker fails again.
