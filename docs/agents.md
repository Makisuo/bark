# Agents: the `bark` CLI and MCP server

Agents can do anything in Bark that a person can, in any tab, including tabs in the background, but for
the Private profile's, which they cannot see (see [Profiles](profiles.md)). Bark
serves `ControlRpcs` (`packages/control`) on a Unix socket only its user can open, and writes where to
`control.json` in the profile. A socket that would be too long for the profile goes in a directory of its
own under the temp directory, which Bark refuses to listen in unless it is the user's own, not a link, and
private to them. On Windows it is a named pipe whose name ends in a random part, new for each launch, that
only `control.json` says. Agent control is off until it is turned on in Settings ▸ Agents (or **Allow or
Stop Agent Control** in the View menu or the palette), which opens the socket; turning it off closes it.
`agent.json` keeps the choice; `BARK_CONTROL=0` or `=1` turns it off or on for one launch without saving.
When no Bark answers, `bark` says to turn agent control on; `bark launch` with it off opens Bark in front
and says the same instead of waiting.

**Getting `bark`.** Bark carries it, in `Bark.app/Contents/Resources/bark`. **Install Command Line Tool…**
(the View menu or the palette) links it to `/usr/local/bin/bark`, asking for an administrator's password
when that folder is not yours to write, and offers to copy the command that gives Claude Code Bark's tools:
`claude mcp add bark -- bark mcp`. Bark must be in Applications first, not run from its disk image. In this
workspace, run it from source (`bun apps/cli/src/main.ts`) or build it (`bun run build` in `apps/cli`, to
`dist/bark`). It has Bark's version, from `apps/shell/package.json`.

```sh
bark open example.com
bark snapshot -i                                # - button "Sign in" [ref=e12]
bark click @e12
bark fill @e3 "hello" --submit
bark fill-form @e3=Ada @e5=true @e7=Large      # many fields in one call
bark screenshot --tab 7 -o page.png             # a background tab, without switching to it
bark screenshots example.com -d mobile,ipad,laptop,desktop --full -o shots/
bark run task.js                                # a script against bark.<request>(…); --reference
bark mcp                                        # MCP on stdio: claude mcp add bark -- bark mcp
bark mcp --code                                 # code mode: only run_code and screenshot_devices
```

`bark --help` lists every command; each request in `ControlRpcs` has one, and `bark mcp` offers the same
requests as tools (`--caps manage,eval` or `all` for more than the core ones; an unknown name is an error).
`bark launch` starts Bark and waits for its socket (`--window background` by default, or `hidden`): the
app `--app` or `BARK_APP` names, else the app that `bark` came with, else this workspace's build, else
`/Applications/Bark.app`.

- **MCP tools** answer in short text, not JSON with a schema: a page's status is one line
  (`"Title" — url (tab 4) · navigated`), a request that returns nothing says `ok`, `state` lists only the
  tabs, their groups and who is connected, and a failure reads `StaleRef: …`. Each tool carries MCP's
  read-only, destructive, idempotent and open-world hints, from `COMMANDS`; closing tabs or groups,
  clearing site data and uninstalling extensions are the destructive ones.
- **Your own tabs**: an agent should open its tabs with `tab_open` (`background: true`) and pass their ids.
  A tool called without a tab acts on the tab that MCP session last opened or acted on, not on whatever
  the user is looking at; once that tab is gone, a read falls back to the active tab and anything else
  fails. The CLI acts on `--tab`, else the tab it last opened or acted on in that profile (kept in
  `cli-last-tab`), else the active tab.
- **Devices**: `screenshot_devices` (`bark screenshots`) pictures a page on several devices at once:
  `mobile`, `mobile-small`, `mobile-landscape`, `tablet`, `tablet-landscape`, `laptop`, `desktop`,
  `desktop-wide` (also `iphone`, `ipad`, `macbook`), or sizes of your own. Each renders in a hidden
  offscreen window of the tab's session (so signed in) that emulates the device's viewport, pixel ratio,
  touch and user agent before the page loads; they run side by side, about 400 ms for four. JPEG by
  default at one image pixel per CSS pixel, or PNG or WebP; full pages are cut at `maxHeight`, or at 16384 image pixels, the most Chromium draws in one frame.
- **Code mode**: `run_code` (`bark run`, `bark mcp --code`) runs an agent's script with
  `bark.<request>(payload)` for every request, so opening, grouping and picturing twenty tabs is one call.
  The script runs in Bark in a hidden sandboxed renderer whose own network is refused; each call is the
  agent's request, logged and asked about like any other. Pictures in what it returns come back as
  images. The MCP tool's description carries the API as TypeScript, made from the requests' schemas.
- **Groups**: `group_create` and friends put tabs in a named, coloured group the sidebar draws as one
  block, which collapses or closes from its header; `tab_open --group` opens straight into one.

- **Refs** come from a snapshot and name one element of one page. They are never reused in a tab, so a ref
  from before a navigation fails with `StaleRef` instead of naming another element.
- **Pages are read and acted on** from an isolated world and the tab's own DevTools protocol client, so no
  debugging port is opened. A tab an agent acts on keeps rendering in the background.
- **Frames**: a snapshot shows what is in every iframe, cross-origin and out-of-process ones too, indented
  under it, with refs that work like any other. `text` and `wait --text` read the main frame only.
- **Asking first**: running JavaScript (`eval`), uploading files, typing into password or card fields
  (however the typing gets there), clearing a site's data, granting a site a permission, downloads a
  driven tab starts, installing or removing extensions, making, changing or deleting a boost and opening
  a password manager's popup ask the user in a dialog (Deny, Allow Once, Allow Until Stopped; unanswered,
  it is refused after a minute). JavaScript (`eval`, and a boost whose JavaScript changes) and uploads ask
  every time, without Allow Until Stopped, since allowing one script or file says nothing of the next, and
  a boost for a sensitive site asks about the site too.
  Agents open only http, https and about:blank.
- **Sensitive sites**: banks, payments, password managers and account security pages ask first before an
  agent goes there or acts there, in a frame too. The list is in `apps/shell/src/control/sites.ts`;
  `agent-sites.json` in the profile adds sites (`{"ask": ["intranet.example.com"]}`) or lets agents in
  (`{"allow": ["paypal.com"]}`).
- **Seeing it**: the sidebar shows while an agent is connected or still has tabs, marks those tabs, and
  has Stop, which disconnects every agent. Every request is logged to `agent-log.ndjson` in the profile.
- **Extension popups**: `bark popup <extension id>` opens an extension's toolbar popup over the active
  tab, as clicking its button does, and gives the popup an id that every page command takes as `--tab`
  (`bark --tab p6 snapshot -i`). `bark popups` lists the open ones, including those the user opened, and
  `bark close-popup p6` closes one. A popup an agent works in stays open when it loses focus, until the
  agent closes it, leaves it alone for ten minutes or the user presses Stop.
- **JavaScript dialogs** (`alert`, `confirm`, `prompt`) a click opens are reported in its status and
  answered with `bark dialog accept|dismiss`.
