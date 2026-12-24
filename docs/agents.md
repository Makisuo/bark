# Agents: the `bark` CLI and MCP server

Agents can do anything in Bark that a person can, in any tab, including tabs in the background, but for
the Private profile's, which they cannot see (see [Profiles](profiles.md)). Bark
serves `ControlRpcs` (`packages/control`) on a Unix socket only its user can open, and writes where to
`control.json` in the profile. A socket that would be too long for the profile goes in a directory of its
own under the temp directory, which Bark refuses to listen in unless it is the user's own, not a link, and
private to them. On Windows it is a named pipe whose name ends in a random part, new for each launch, that
only `control.json` says. Agent control is off until it is turned on in Settings ▸ Agents (or **Turn On Agent
Control** in the View menu or the palette), which opens the socket; turning it off closes it.
`agent.json` keeps the choice; `BARK_CONTROL=0` or `=1` turns it off or on for one launch without saving.
When no Bark answers, `bark` says to turn agent control on; `bark launch` with it off opens Bark in front
and says the same instead of waiting.

**Getting `bark`.** The app carries it in `Bark.app/Contents/Resources/bark`. On macOS, **Install
Command Line Tool…** (the View menu or the palette) links it to `/usr/local/bin/bark`, asking for an administrator's password when that
folder is not yours to write, and offers to copy the command that gives Claude Code Bark's tools:
`claude mcp add bark -- bark mcp`. Bark must be in Applications first, not run from its disk image. In this
workspace, run it from source (`bun apps/cli/src/main.ts`) or build it (`bun run build` in `apps/cli`, to
`dist/bark`). It has Bark's version, from `apps/shell/package.json`.

```sh
bark open example.com
bark snapshot -i                                # - button "Sign in" [ref=e12]
bark snapshot -i -o before.txt
bark click @e12
bark snapshot -i --diff before.txt              # compare with the same snapshot flags
bark fill @e3 "hello" --submit
bark fill-form @e3=Ada @e5=true @e7=Large      # many fields in one call
bark screenshot --tab 7 -o page.png             # a background tab, without switching to it
bark screenshots example.com -d mobile,ipad,laptop,desktop --full -o shots/
bark shot example.com -o launch.png             # a picture to post: framed, on a background, shadowed
bark shot example.com -d iphone -c story -b aurora --overlay palm
bark theme --name Dusk --colors "#ffb59a,#8f7bd9" --texture Silk
bark theme-preview --colors "#cfe8f5" --shader rings.wgsl -o rings.png
bark run task.js                                # a script against bark.<request>(…); --reference
bark skills --ref commands                      # MCP names alongside their CLI commands
bark mcp                                        # MCP on stdio: claude mcp add bark -- bark mcp
bark mcp --code                                 # code mode: run_code and the two picture tools
```

`bark skills` prints a short guide for the installed version. Use `--ref code` for the scripting API or
`--full` for the guide and both references. With `snapshot --diff`, a second `-o before.txt` updates the
baseline after reading it. JSON output includes the current snapshot and the diff.

`bark --help` lists every command; each request in `ControlRpcs` has one, and `bark mcp` offers the same
requests as tools (`--caps manage,eval` or `all` for more than the core ones; an unknown name is an error).
`bark launch` starts Bark and waits for its socket (`--window background` by default, or `hidden`): the
app `--app` or `BARK_APP` names, else the app that `bark` came with, else this workspace's build, else
`/Applications/Bark.app`.

- **MCP tools** answer in short text, not JSON with a schema: a page's status is one line
  (`"Title" — url (tab 4) · navigated`), a request that returns nothing says `ok`, `state` lists only the
  tabs, their groups, the profiles and who is connected, and a failure reads `StaleRef: …`. Each tool carries MCP's
  read-only, destructive, idempotent and open-world hints, from `COMMANDS`; closing tabs or groups,
  clearing site data and uninstalling extensions are the destructive ones.
- **Your own tabs**: an agent should open its tabs with `tab_open` (`background: true`) and pass their ids.
  A tool called without a tab acts on the tab that MCP session last opened or acted on, not on whatever
  the user is looking at; once that tab is gone, a read falls back to the active tab and anything else
  fails. The CLI acts on `--tab`, else the tab it last opened or acted on in that profile (kept in
  `cli-last-tab`), else the active tab.
- **Another profile's sign-ins**: `tab_open` with `profile` (`bark open --in Work`) opens the tab in that
  profile, by its name or its id from `state`, instead of the one on screen. With `background` it stays
  behind, and the user keeps the profile they are in; without it, Bark switches to that profile. `state`
  lists the tabs of the profile on screen, so keep the id `tab_open` gives. The Private profile cannot be
  named, and `--profile` is something else: the directory of the Bark to drive.
- **Devices**: `screenshot_devices` (`bark screenshots`) pictures a page on several devices at once:
  `mobile`, `mobile-small`, `mobile-landscape`, `tablet`, `tablet-landscape`, `laptop`, `desktop`,
  `desktop-wide` (also `iphone`, `ipad`, `macbook`), or sizes of your own. Each renders in a hidden
  offscreen window of the tab's session (so signed in) that emulates the device's viewport, pixel ratio,
  touch and user agent before the page loads; they run side by side, about 600 ms for four on the Rune
  app (each device about 450 ms; Chromium took about 400 ms for all four). JPEG by default at one image
  pixel per CSS pixel, or PNG; WebP only where the engine writes it, which WebKit does not. Full pages are
  cut at `maxHeight`, or at 16384 image pixels.
- **Styled shots**: `screenshot_styled` (`bark shot`) makes a picture to post rather than one to read: the
  shot in a frame, on a background, shadowed, on a canvas the size the place it is going shows best. With no
  options it is the tab in a browser window, with the page's host in its address bar and the bar in the
  colour of the page's top edge, on a mesh made from the page's own colours, softly shadowed, 1600×900 at
  two image pixels to the pixel. What it pictures is the tab as it is (`--full`, or `--ref` for one
  element), a URL rendered for it on a device (`bark shot example.com -d iphone`, the `screenshot_devices`
  presets or `1280x800`, in the tab's session), or a picture of your own (`--image app.png`, a simulator's
  screenshot say). It is drawn by Bark itself, in a hidden offscreen window like a device's: the picture is
  one HTML page whose policy allows its own styles and data images and nothing else, so neither a page's
  title nor a background an agent wrote loads or runs anything. As an MCP tool the pictures go in and out
  as files: `image` and `backgroundImage` are paths (a file of at most 20 MB), the result is saved to
  `output` (a `.png`, `.jpg` or `.webp`, else a temp file) and the tool answers with that path and a small
  JPEG to look at. A script (`run_code`) passes and gets bytes, and an agent is shown the preview of a shot
  its script returns, not the picture. A full page rendered on a device is cut at 6000 CSS pixels, or at
  16384 image pixels, and the answer says when it was. Everything else is how it looks:
    - `--canvas`: `twitter`, `linkedin`, `og`, `instagram`, `instagram-portrait`, `story`, `product-hunt`,
      `dribbble`, `youtube`, `github`, `auto` (wraps the shot) or `WIDTHxHEIGHT`.
    - `--background`: `auto`, `transparent`, sixteen meshes and tones (`aurora`, `sunset`, `ocean`, `candy`,
      `peach`, `mint`, `lavender`, `sky`, `ember`, `forest`, `midnight`, `graphite`, `ink`, `paper`, `snow`,
      `sand`), four patterns (`grid`, `grid-light`, `dots`, `dots-dark`), or any CSS colour or gradient;
      `--background-image` with `--background-blur` for a picture; `--noise` for film grain.
    - `--frame`: `browser`, `window`, `phone`, `tablet`, `laptop` or `none` (`auto` picks a browser for a
      page, a phone or tablet for a mobile device, none for an element or an image), `--theme light|dark`,
      `--title`. A page on a phone is shown under a status bar; a picture of a phone's screen already has one.
      The devices are built in space and lit as in a studio, bright or dark by the background they are
      in front of: brushed metal that shows the room, black glass, a phone's buttons and port, a laptop's
      keys with their legends, its speakers and trackpad, each with its shadow on what it stands on.
    - `--border glass|solid` and `--radius` (not on a device, which has its own edge and corners),
      `--shadow soft|hug|deep|hard|glow|none` with `--shadow-strength`.
    - `--padding`, `--fit contain|width|height`, `--zoom`, `--position` (an edge or corner), `--offset-x`,
      `--offset-y`: a shot larger than its room bleeds off the side opposite the one it is held to, so
      `--full --fit width --position top` is a long page rising out of the bottom of the canvas.
    - `--tilt left|right|up|down|iso-left|iso-right` and `--rotate`; a turned shot is fitted by its outline.
      A window or a picture is turned as a card is; a laptop is walked round, and always seen from a
      little above. With `--zoom` and `--position` a tilt is a close-up: `--tilt iso-left --zoom 230`.
    - `--lens`: the shot taken through a lens, which is what makes it read as a photograph. What is at
      the focused depth is sharp and the rest falls out of focus by how far off it is, a real blur and
      not a filter, and what is furthest back fades a little into the background. Every lens leaves
      darker corners, a glow round what is bright (more of it in a dark scene), a pixel of colour
      fringing toward the corners, and grain.
      `portrait` is gentle; `macro` is close in, with hard perspective and a thin slice in focus; `wide`
      is closer still with nearly all of it sharp; `tele` is flat and from far off. `auto` (the default)
      is `portrait` for a tilted shot or a laptop and `none` otherwise. `--focus` 0 to 100 is where
      along the shot is sharp, from its nearest edge to its furthest; `--lens-strength` is how much, 0
      to 200.
    - A window facing the eye is drawn by the page alone. Anything tilted, any device and anything seen
      through a lens is drawn in 3D on the graphics card (`apps/shell/src/control/shot/stage`, three.js,
      built into `dist/shot-stage.js`), and takes a second or two.
    - `--overlay`: light and shadow cast over the whole picture, drawn rather than photographed: sun through
      a `window` or `blinds`, soft `stripes` or hard `beams` of it, the shadow of a `palm`, a `branch`,
      a hedge's `foliage` or a tree's `canopy`, `dapple` (spots of sun come down through leaves), a
      `spotlight` from a corner, or a `vignette`. `--overlay-mode shade` (the default) darkens what is in
      shadow; `light` leaves the shadow alone and brightens what the sun reaches instead, as a screen
      blend does. `--overlay-strength` is how much, 0 to 200.
    - `--scale` 1 to 3, `--format png|jpeg|webp` (or what `--output`'s extension says), `--quality`. A shot
      is only saved under a picture's name: `-o notes.txt` is refused, not written over.
- **Code mode**: `run_code` (`bark run`, `bark mcp --code`) runs an agent's script with
  `bark.<request>(payload)` for every request, so opening, grouping and picturing twenty tabs is one call.
  The script runs in Bark in a hidden page of its own, in memory, that loads nothing; each call is the
  agent's request, logged and asked about like any other. Pictures in what it returns come back as
  images. The MCP tool's description carries the API as TypeScript, made from the requests' schemas.
- **Themes**: an agent can design the window's [theme](themes.md). `theme_preview` (`bark theme-preview`) answers
  with pictures of a window in a design, light and dark, without keeping it; `theme_save` (`bark theme`) keeps it and
  shows it. A design is one to three colours, and if it likes a texture, grain, intensity, a light or dark mode, or
  a shader of its own in WGSL, which `theme_preview`'s description says how to write; a mistake in one comes back
  with its line. With an `id` they start from that theme. `theme_list`, `theme_select` (`bark wear`) and
  `theme_delete` (`bark untheme`) do as they say. It may change and delete the themes agents made since Bark started;
  one of the user's it asks about first, and Bark's own never change.
- **Groups**: `group_create` and friends put tabs in a named, coloured group the sidebar draws as one
  block, which collapses or closes from its header; `tab_open --group` opens straight into one.

- **Refs** come from a snapshot and name one element of one page. They are never reused in a tab, so a ref
  from before a navigation fails with `StaleRef` instead of naming another element.
- **Pages are read and acted on** from an isolated world and the tab's own DevTools protocol client, so no
  debugging port is opened. A tab an agent acts on keeps rendering in the background. On the Rune app
  that client is Chromium's own protocol in a Chromium tab, and WebKit's equivalents of the commands
  agent control sends in a WebKit tab (see [below](#on-the-rune-app)).
- **Frames**: a snapshot shows what is in every iframe, cross-origin and out-of-process ones too, indented
  under it, with refs that work like any other. `text` and `wait --text` read the main frame only.
- **Asking first**: running JavaScript (`eval`), uploading files, typing into password or card fields
  (however the typing gets there), clearing a site's data, granting a site a permission, downloads a
  driven tab starts, installing or removing extensions, making, changing or deleting a boost, changing or
  deleting a theme the user made, and opening
  a password manager's popup or reading its logs ask the user in a dialog (Deny, Allow Once, Allow Until
  Stopped; unanswered, it is refused after a minute). JavaScript (`eval`, and a boost whose JavaScript changes) and uploads ask
  every time, without Allow Until Stopped, since allowing one script or file says nothing of the next, and
  a boost for a sensitive site asks about the site too.
  Agents open only http, https and about:blank.
- **Sensitive sites**: banks, payments, password managers and account security pages ask first before an
  agent goes there or acts there, in a frame too. The list is in `apps/shell/src/control/sites.ts`;
  `agent-sites.json` in the profile adds sites (`{"ask": ["intranet.example.com"]}`) or lets agents in
  (`{"allow": ["paypal.com"]}`).
- **Seeing it**: the sidebar shows while an agent is connected or still has tabs, marks those tabs, and
  has Stop, which disconnects every agent. Every request is logged to `agent-log.ndjson` in the profile.
- **[Bark mods](mods.md)** let an agent add live sidebar rows, palette links and site changes.
  Use `bark mcp --caps manage` for `mod_list`, `mod_save` and `mod_delete`. Each save or removal asks first. Allow Until Stopped covers later saves of the same mod that reach no further.
- **Extension popups**: `bark popup <extension id>` opens an extension's toolbar popup over the active
  tab, as clicking its button does, and gives the popup an id that every page command takes as `--tab`
  (`bark --tab p6 snapshot -i`). `bark popups` lists the open ones, including those the user opened, and
  `bark close-popup p6` closes one. A popup an agent works in stays open when it loses focus, until the
  agent closes it, leaves it alone for ten minutes or the user presses Stop.
- **Extension logs** (not on the Rune app yet, where the list is always empty): `bark extension-logs <extension id>` prints what the extension logged since Bark
  started, in its service worker, its own pages and the content scripts it put in pages, the newest 2000
  kept; `--level warning` leaves out the chatter and `-f` follows along. The MCP tool `extension_logs`
  takes `since`, the last `seq` it was given, to read what came after. A password manager's logs ask first.
- **JavaScript dialogs** (`alert`, `confirm`, `prompt`) a click opens are reported in its status and
  answered with `bark dialog accept|dismiss`.

## On the Rune app

The Rune app serves agents as the Electron app did, through the same control server
(`apps/shell/src/control`), in a tab of either engine.

**A Chromium tab** speaks the DevTools protocol itself. Each command agent control sends goes down the
native line to `bark-chromium` (`apps/shell/src/engine/chromium/devtools.ts`, natively `agent` in
`apps/shell/native/chromium/src/lib.rs`), which hands it to the page's own DevTools agent
(`send_dev_tools_message`), in the session of the frame it is for, and sends Chromium's answer back.
While an agent drives the tab, the page's protocol events come back too (`Protocol` on the line), with
their sessions, so out-of-process frames attach as they did in the Electron build. The page's DevTools
agent is the one the shell's own requests use (scripts, snapshots, the media player): letting go turns
off what agent control turned on in it (its frames' sessions, focus emulation) rather than detaching.
A JavaScript dialog waits for `bark dialog` instead of showing as a sheet, and is answered through the
callback CEF holds for it, until the agent lets go, when it shows. Input, screenshots of a background
tab, `--full` and `upload` are Chromium's own.

**A WebKit tab** has no such protocol, so the commands are done with what WebKit has instead
(`apps/shell/src/engine/webkit/devtools.ts`, natively `apps/shell/native/webkit/Agent.swift`):

- The page script runs in a `WKContentWorld` of Bark's own, in each frame through WebKit's frame tree,
  so snapshots reach cross-origin frames as they did.
- Clicks, keys and scrolling are `NSEvent`s sent to the page's view itself, and typing is an input
  method's text: the page sees them as trusted, in a tab in the background too.
- Screenshots are `takeSnapshot`s. A full page, or an element below the fold, makes the view as tall as
  it needs for a moment and puts it back, scrolled where it was, as Chromium's `captureBeyondViewport`
  does; a page with `100vh` sections lays out at that height while it is pictured.
- A JavaScript dialog in a tab an agent drives waits for `bark dialog` instead of showing on the
  window, until the agent lets go of the tab.
- `upload` stages the files and clicks the input: its file panel is given them instead of opening.
- Pictures are PNG or JPEG: asking for WebP fails, saying so.

Devices, styled shots and `run_code` render in pages agent control makes for itself, which are WebKit's
in either case (Chromium makes none: `automates` in `transport.ts`), in a hidden window off the screen.
WebKit has no touch emulation, so a phone or tablet's page is told it has touch (`ontouchstart`,
`maxTouchPoints`, `matchMedia` for a coarse pointer); CSS `@media (pointer: coarse)` still sees the Mac's
pointer. A build with Chromium alone drives its tabs, and says those three are unavailable.

Timings measured on an M5 Max against a local page, through the CLI, in a WebKit tab: `snapshot -i` about 130 ms, a screenshot of a
background tab about 170 ms (a full page about 270 ms), four devices about 600 ms, a flat styled shot
about half a second and one on a 3D device about two seconds. In a Chromium tab a screenshot takes about
170 ms, and two devices about 500 ms.
