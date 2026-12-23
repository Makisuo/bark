# Bark mods

A mod is a Bark extension described by one JSON manifest. It can put live information in the sidebar,
add shortcuts to the command palette and change a site like a [boost](boosts.md). Bark keeps the
manifest and its enabled state in the current profile. The Private profile has no mods.

## Bark Store

Enter `bark://store` in the address bar, search for **Bark Store** in the command palette or open
**Settings → Extensions → Bark Store**. The store is a collection of first-party mods bundled with
Bark. Browsing it makes no network requests. Catalog changes ship with Bark releases. Installed mods
keep their local copies, including any edits.

![Bark Store with a selection of built-in mods](images/bark-store.webp)

Select a mod to review what it does and which site or feed it uses. Choose **Add mod** to install it
in the current profile. **Review or edit manifest** shows the exact JSON first. A checkmark takes you
to your installed copy. Under **Installed**, you can switch a mod off, edit it or remove it.

| Mod                  | What it adds                                                                                                                                   |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Rome weather         | Temperature and wind in the sidebar from Open-Meteo every 30 minutes. To pick a different city, edit the name and coordinates in the manifest. |
| Hacker News          | Three front-page stories below the pins every 15 minutes and a command to open Hacker News.                                                    |
| Focus tracker        | A shared counter that remembers progress in this profile across restarts, including in Little Arc and pop-out windows.                         |
| Hide sponsored slots | CSS to hide common ad containers. Their network requests can still go through.                                                                 |
| Clean print          | A print stylesheet that hides navigation, sidebars and footers, including when saving as PDF.                                                  |
| File links           | An expandable list of up to 100 unique document, archive and media links present when a page opens.                                            |
| Drive shortcuts      | Three commands for Google Drive, recent files and starred files. These open web pages.                                                         |
| External links       | An arrow beside links to other hosts. Hover over the arrow to check the destination.                                                           |
| Reading width        | A narrower column and extra line spacing for article text.                                                                                     |

Site mods start with the active tab’s domain. Check or change it before adding the mod. It applies to
that domain and subdomains. File links and External links run JavaScript in the page. Changing a
script reloads a matching active page. Reload other open pages to clear an old script's changes.

## Custom mods and agents

Choose **Custom mod** to paste JSON. Saving with an existing ID replaces that mod in place and keeps
its switch setting. Changing the ID creates another mod.

To use an agent, enable agent control in **Settings → Agents** and connect with `bark mcp --caps manage`.
Try asking it to “Add a sidebar mod above my pins with the temperature and wind in Lisbon. Use
Open-Meteo and refresh every 30 minutes.” An agent can read installed manifests with `mod_list`,
submit a complete replacement with `mod_save({ manifest, enabled? })` and remove one with
`mod_delete({ id })`. Bark asks before an agent saves or deletes a mod. Review the feed address,
site access and any code before allowing it. The dialog shows the first 3,000 characters of a
custom UI bundle and its full length. **Allow Until Stopped** lets agents keep updating that mod
without asking until you press Stop. Bark asks again when an update reaches further: another
content host, new page JavaScript, another feed URL, custom UI for the first time or a different
state lifetime. Deleting a mod always asks.

The same operations are available on the command line. From the repository root, try the two
[weather](../apps/ui/src/mods/weather.json) and [news](../apps/ui/src/mods/news.json) examples.

```sh
bark mod apps/ui/src/mods/weather.json
bark mod apps/ui/src/mods/news.json
bark mods --json
bark mod apps/ui/src/mods/news.json --state off
bark unmod news.hacker
```

## Use 1Password

The 1Password shortcut is separate from the Bark Store, and works in Chromium tabs, where Bark runs
[Chrome extensions](extensions.md). Open **Settings → Extensions → Chrome → Add shortcut…** and choose **Add mod**.
If the official extension is missing, choose **Install 1Password** in the sidebar and review the
extension permissions. If it's already in this profile, the button reads **Open 1Password**.
You can also search for 1Password in the palette and select the result under **Bark mods**.

The mod adds controls. The official extension owns its account setup, vault, desktop connection and
autofill. Disabling or removing the mod leaves the extension installed. Use **Settings → Extensions → Chrome**
to remove the extension itself. If you want to connect a Mac desktop app, review
[1Password's instructions for additional browsers](https://support.1password.com/additional-browsers/)
and the trust implications first.

The entire provider manifest fits in four fields.

```json
{ "manifestVersion": 1, "id": "onepassword", "name": "1Password", "provider": "1password" }
```

Bark reserves this provider and resolves it through the current engine. On Chromium it uses
[1Password in the Chrome Web Store](https://chromewebstore.google.com/detail/aeblfdkhhhdcdjpifhhbdiojplfjncoa).
An engine without a provider shows it as unavailable. The manifest cannot supply a different
extension ID, popup, script, feed or link. Saving it through an agent adds the controls only.
Installation and launch are separate user actions.

## Write a manifest

Use version 1, a stable lowercase ID starting with a letter (letters, digits, dots and hyphens,
up to 64 characters), a name and at least one contribution. The example below combines three. A mod can also declare [custom UI](#one-bundle-several-views).

```json
{
	"manifestVersion": 1,
	"id": "reading",
	"name": "Reading",
	"sidebar": {
		"position": "abovePins",
		"rows": [{ "text": "Reading list", "url": "https://example.org/reading" }]
	},
	"commands": [{ "title": "Open reading list", "url": "https://example.org/reading" }],
	"content": {
		"host": "example.org",
		"css": "article { max-width: 68ch; margin-inline: auto; }",
		"js": "document.querySelectorAll('details.notes').forEach(note => { note.open = true })"
	}
}
```

- **sidebar** places one to six text rows `abovePins` (default) or `belowPins`. Each can open an HTTPS
  link in a new tab. Text is plain and limited to 240 characters. Add `source` to refresh it.
  Set `widget` to render a custom component in place of the rows.
- **commands** adds up to six named HTTPS links. Type a title in the command palette and select
  the match under **Bark mods**. The palette keeps its ordinary Enter behavior.
- **content** applies CSS and/or JavaScript to one host and its subdomains, in matching frames.
  Use the lowercase host without `www.`, a scheme, port or path. The closest site boost runs first,
  followed by each matching mod in install order. CSS updates immediately. JavaScript runs once per
  document at DOM ready, in the page's own world. Changing the scripts reloads the affected foreground
  page. Background pages pick up the change on their next load. CSS and JS allow 3,000 characters each.

## Custom Effect UI widgets

Install **Focus tracker** in the Bark Store to try an interactive widget. Its [TypeScript source](../packages/mod-ui/examples/focus/widget.ts)
is a regular Effect UI component. It owns its model, messages, updates and view.

<img src="images/mod-widget.webp" width="260" alt="The Focus tracker in Bark with two sessions logged out of four">

Click the toolbar counter to log a session or its arrow to open **Track focus sessions**.
You can also search the palette for **pomodoro**. The top-right pop-out button opens a separate
window. In **Settings → Extensions → Installed**, turn individual views on or off. If you have an
older local copy, import the updated manifest to replace it.

<img src="images/mod-command.webp" width="640" alt="Focus tracker in the command palette with its Actions menu open">

<img src="images/mod-window.webp" width="380" alt="The same count in a detached window">

### Build and share

With Bun and the repository dependencies installed, copy an example directory and edit its
`mod.json` and `widget.ts`. Choose a new ID so your copy can coexist with the original.
The packer also accepts an entry point outside the checkout. For editor types in a separate
project, link the local [@bark/mod-ui package](../packages/mod-ui) as a file dependency.

```sh
bun run mod:pack packages/mod-ui/examples/focus/widget.ts
bark mod packages/mod-ui/examples/focus/bark.focus.bark.json
```

The first command bundles the entry and its local imports into `ui.source` (or `sidebar.widget.source` for the original sidebar format) and
writes one shareable `<id>.bark.json` beside the entry. The second asks Bark to install it.
You can also paste the resulting JSON into **Settings → Extensions → Custom mod**.
An agent can submit the same manifest with `mod_save`. Rebuild and install with the same ID
to update the views. Bark loads the new code immediately after approval.

To iterate, add `--watch`. The packer rebuilds and installs on every change in the entry's
directory, including `mod.json`, until you press Ctrl+C. Choose **Allow Until Stopped** on the
first approval and later builds load without asking. A failed build or refusal is reported and the
next save tries again. `bark mod <file> --watch` does the same for a plain JSON manifest.

```sh
bun run mod:pack packages/mod-ui/examples/focus/widget.ts --watch
```

Each update reloads every view of the mod, so a component's own model starts over. Values in
[shared state](#actions-and-shared-state) carry over.

```json
{
	"manifestVersion": 1,
	"id": "example.hello",
	"name": "Welcome",
	"sidebar": { "position": "abovePins", "widget": { "height": 52 } }
}
```

This is the input `mod.json`. Save the following component beside it as `widget.ts`.

```ts
import { Html, Mod, Schema, UiSchema, kit } from "@bark/mod-ui"

const Message = UiSchema.TaggedEnum({ Changed: {} })
const Welcome = Html.component({
	name: "Welcome",
	model: Schema.Struct({ quiet: Schema.Boolean }),
	message: Message,
}).make({
	init: () => ({ quiet: false }),
	update: { Changed: ($) => $.evolve({ quiet: !$.model.quiet }) },
	view: (h, { quiet }) => {
		const ui = kit(h)
		return ui.row.children(
			h.output.children(quiet ? "Quiet" : "Available"),
			ui.spacer,
			ui.toggle("Quiet mode", quiet, Message.Changed()),
		)
	},
})

Mod.view(Welcome).pipe(Mod.run)
```

### One bundle, several views

Open the [Focus tracker manifest](../packages/mod-ui/examples/focus/mod.json) and its
[entry point](../packages/mod-ui/examples/focus/widget.ts) together. The manifest declares where the
mod can appear. The entry point chooses which component to mount in each place. A mod may declare
just one view. Give each command a stable, unique ID.

| Manifest field              | What the user gets                                                                                                                                                                                                  |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ui.sidebar.height`         | A component above the pins. Set `sidebar.position` to `belowPins` to move it.                                                                                                                                       |
| `ui.toolbar.width`          | A compact control next to the address in all three bar layouts. The adjacent arrow opens the first command.                                                                                                         |
| `ui.littleArc.width`        | A control in Little Arc. Its expand button opens the first command in a separate window.                                                                                                                            |
| `ui.newTab.height`          | A view inside the empty New Tab palette. Typing hides it. The address field keeps focus.                                                                                                                            |
| `ui.commands`               | Up to six searchable commands with an `id`, `title`, `height` and up to eight optional `keywords`.                                                                                                                  |
| `ui.commands[].contextMenu` | A **Bark mods** submenu entry that opens the command in its own window. Choose `page`, `selection`, `link` or `image`. Bark matches the context locally. The mod gets no page address, selected text or target URL. |

Compact controls are 28 pixels tall and 28–112 pixels wide. Other views request 48–360 pixels of height.
Commands appear under **Bark mods** in search results. They never take over the default search action.
The split picker excludes them. A pop-out can be resized, and opening it again focuses the existing
window for that profile and command.

For a single component, mount it once with `Mod.view(Welcome).pipe(Mod.run)`. Bark runs the
bundle in a separate frame for every visible surface. To vary the layout, declare `props: Mod.Route`
in the component definition and pass `Mod.route` as the second argument to `Mod.view`. In the view,
read `h.props.surface` and `h.props.command`. The latter is empty outside command and window views.

For different components, use `Mod.routes`. Only the selected layer starts. A detached window
uses its command's view unless you give it a `windows` override. A missing route fails with
`MissingView`, which includes the surface and command.

```ts
import { Mod } from "@bark/mod-ui"
import { Counter, Sessions, Summary } from "./views.ts"

Mod.routes({
	sidebar: Mod.view(Summary),
	toolbar: Mod.view(Counter),
	littleArc: Mod.view(Counter),
	newTab: Mod.view(Summary),
	commands: { sessions: Mod.view(Sessions) },
	windows: { sessions: Mod.view(Summary) },
}).pipe(Mod.run)
```

### Actions and shared state

Use `ui.actions(primary, more)` on a command view. Each action takes a label, an Effect UI message
and an optional disabled flag. Enter invokes the primary action when focus is on the view itself.
⌘K (Ctrl+K on Windows and Linux) opens Actions. Arrow keys move between enabled actions.
Escape closes Actions first, then goes back to the palette and restores the search.

```ts
ui.actions({ label: "Log session", message: Message.Log() }, [
	{ label: "Reset", message: Message.Reset(), disabled: sessions === 0 },
])
```

Keep view-specific state in each component model. For data that all views share, declare one
`Mod.state(schema, initial)` per mod. Use a `Schema.Struct` for several fields. The Focus tracker
uses the same constraint for storage, component props, the model and messages.

```ts
const Count = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4 }))
const Sessions = Mod.state(Count, 0)
```

`Sessions.get` reads the current value as an Effect. `Sessions.changes` is a Stream that replays
the latest value and skips feed refreshes with unchanged state. Missing or incompatible data
decodes to the initial value. `Sessions.set(count)` returns an Effect that encodes the value
and sends it to Bark. Its typed `StateError` gives the reason for a failed write.

| Reason        | Meaning                                       |
| ------------- | --------------------------------------------- |
| `Invalid`     | The schema could not encode the value.        |
| `TooLarge`    | The encoded JSON exceeds 4,096 characters.    |
| `Unavailable` | The frame could not send the message to Bark. |

For Effect UI, `subscribe` maps the stream to messages and `write` creates a command. Choose
a message for failed writes. A successful send only means the message was posted. Use the
subscription to display the value Bark broadcasts to all views. Each write replaces the previous
value and Bark can combine rapid writes.

```ts
// Inside Focus.make
subscriptions: () => [Sessions.subscribe((count) => Message.Received({ count }))],
update: {
	Received: ($, { count }) => $.evolve({ sessions: count, failed: false }),
	SetCount: ($, { count }) => $.run(Sessions.write(count, () => Message.WriteFailed())),
	WriteFailed: ($) => $.evolve({ failed: true }),
},
```

Pass an Effect for props to start with the correct count on the first frame. Provide
`Sessions.layer` for the write command. The [complete example](../packages/mod-ui/examples/focus/widget.ts)
declares `props: Schema.Struct({ route: Mod.Route, initial: Count })`.

```ts
Mod.view(Focus, Effect.all({ route: Mod.route, initial: Sessions.get })).pipe(
	Layer.provide(Sessions.layer),
	Mod.run,
)
```

### Remembering state across restarts

Set `ui.state` to `"profile"` in the input manifest to keep shared state. The same
`Mod.state` API works with either lifetime. Here is a minimal manifest for a persistent counter.

```json
{
	"manifestVersion": 1,
	"id": "example.counter",
	"name": "Counter",
	"ui": { "state": "profile", "toolbar": { "width": 52 } }
}
```

| Mode                   | Lifetime                                                                                                                                                                    |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `"session"` or omitted | In memory until the mod is disabled, removed or Bark quits. Same-ID replacements that stay in session mode keep it.                                                         |
| `"profile"`            | Survives restarts, disabling and re-enabling, and same-ID replacements that also declare `"profile"`. Removal or switching back to session mode clears the installed value. |

Profile state starts fresh when you first opt in. Bark batches writes and flushes pending changes
on a normal quit. A crash can lose recent changes. Updates can read the previous version’s state,
so review replacement code and keep the schema compatible or handle older values in your codec.
Incompatible values fall back to the initial value. The Focus tracker opts in. To update an older
installation, import its [new bundle](../packages/mod-ui/examples/focus/bark.focus.bark.json).

State lives in the profile’s local `mods.json` and may remain in recovery backups. Keep secrets
out of mod state. The manifest, exported bundle and agent mod listing omit the saved value.
Private profiles skip mods. Little Arc and detached windows stay with the profile that opened them.

Both modes use the same `Mod.stateLimit` of 4,096 UTF-16 code units, measured with `.length` on
the encoded JSON, including quotes and escapes. Bark sends this value with browser state to its
windows, so a large payload would add copying and parsing work to unrelated updates. Store small
values like settings, progress or a selected ID. Keep large feed results out of shared state.

Bark saves the enabled switch and hidden views in the profile independently of the state mode.
Hiding **Commands** removes both URL shortcuts and interactive commands from the palette,
removes context-menu entries and closes detached views.

### Compose a Tessera screen

The [weather widget](../packages/mod-ui/examples/weather/widget.ts) uses the same
[Tessera](https://github.com/MapleTechLabs/tessera) primitives as Hazel. Import
`UI` from `@bark/mod-ui`, define a component with `UI.component`, and mount it with
`Mod.screen(Weather).pipe(Mod.run)`. A screen accepts plain props or an Effect that
loads them. Use it in any `Mod.routes` slot, including the toolbar and named commands.

```ts
view: (h, { temperature, fahrenheit }) =>
	h.stack
		.density("compact")
		.children(
			h.text.role("display").numeric().children(temperature),
			h.divider,
			h.toggle
				.annotate(UI.Presentation, "adaptive")
				.label("Fahrenheit")
				.checked(fahrenheit)
				.on("change", Message.ChangedUnits()),
		)
```

Bark includes `stack`, `spacer`, `divider`, `text`, `badge`, `progress`, `button` and
`toggle`. Use `h.stack.axis("horizontal")` for a row. The host supplies the CSS,
live colors and a bundled Tabler glyph for every typed icon name. Keep a label
on an icon-only button so screen readers can announce its action.

```ts
h.button.label("Search").icon("search").iconOnly().on("press", Message.Search())
```

An adaptive switch keeps Bark's styling in both the web and Rune widget hosts. Neither host
offers a system switch, so requiring system presentation fails when the control renders.

For a portable component, use `const compact = UI.subset(["button", "text"])` and
`compact(options).make(...)` in place of `UI.component(options).make(...)`.
The declared list is the set of builders the component requires. `Mod.screen`
accepts subsets of Bark's controls and rejects components that declare additional
builders, including the unrestricted Tessera vocabulary. The [widget controls](../packages/mod-ui/src/controls.ts)
compose boxes, text, images and pressables. The web frame renders those parts in the DOM.
On Rune, an isolated helper sends the parts and their events to the native host, which supplies the
theme and icon artwork.

### Compose an HTML view

Import Effect and Effect UI through `@bark/mod-ui` so Bark supplies its bundled runtime.
`Mod.view` returns a layer. Its second argument can be plain props or an Effect that loads them.
Use `Layer.provide` to supply your own services. `Mod.run` supplies `Mod.Host`, launches the layer
and interrupts it when the frame closes. You can also use `BrowserHost.mount` with the exported
`root`. The optional `kit(h)` builders accept the same attributes, events and children as `h`.

| Use           | Primitives                                                      |
| ------------- | --------------------------------------------------------------- |
| Layout        | `stack`, `row`, `spacer`, `divider`, `card`                     |
| Text          | `title`, `caption`, `badge`                                     |
| Controls      | `button`, `primary`, `field`, `toggle(label, checked, message)` |
| Command views | `list`, `item`, `shortcut`, `actions(primary, more)`            |
| Toolbars      | `compact`                                                       |
| Feedback      | `progress(label, fraction)` with a fraction from 0 to 1         |

### Portable styles

Use `styled` on any Effect UI HTML builder or kit control. It keeps the builder’s event and
message types. The same style definitions drive Bark’s mod headers, toolbar and kit defaults.

```ts
import { Style, styled } from "@bark/mod-ui"

const reading = Style.make({ font: "display", foreground: "text" })

// Inside view
styled(h.div, { layout: "row", gap: "xs" }).children(
	styled(h.strong, reading).children("23°"),
	styled(h.span, { font: "caption", foreground: "muted" }).children("Rome"),
)
```

A style is a plain value checked by an Effect Schema. Spread a reusable style to override
individual fields, as in `styled(ui.button, { ...reading, font: "label" })`. Apply it once per
element. Another call to `styled` or `.style()` replaces the element’s inline style.

| Field                      | Values                                                                                   |
| -------------------------- | ---------------------------------------------------------------------------------------- |
| `font`                     | `display`, `metric`, `heading`, `body`, `label`, `caption`, `small`                      |
| `foreground`, `background` | `text`, `muted`, `accent`, `key`, `field`, `card`, `line`, `palette`, `hover`, `pressed` |
| `layout`                   | `row` or `column`                                                                        |
| `gap`, `padding`, `radius` | `xs`, `sm`, `md`, `lg`, `xl` (4, 6, 8, 12, 16 units), or a nonnegative finite number     |
| `width`, `height`          | Nonnegative finite numbers in logical units                                              |
| `expand`                   | Boolean. Use `true` for controls that share the remaining space in a row.                |

The [shared resolver](../packages/mod-ui/src/style.ts) turns typography and spacing into numbers.
Theme colors stay symbolic so the host can follow a window’s appearance. The HTML renderer uses
CSS pixels. The [SwiftUI adapter](../packages/mod-ui/native/BarkStyle.swift) uses points and
maps weight 550 to medium. On macOS, `bun run mod:check-swiftui` compiles the adapter and renders
sample styles from TypeScript offscreen. This checks style portability only. Bark still runs
widget components, events and commands in the isolated HTML frame. HTML-specific CSS remains
available through `.style()` for effects outside the portable set.

### Feed updates

For live data, add a [feed](#live-data) and `rows` to the same sidebar. `Mod.snapshot` reads the
current snapshot as an Effect. Use `Subscription.make` with `Mod.updates.pipe(Stream.map(...))`
to map initial data and refreshes to messages. Each snapshot contains projected `rows`, `status`
and the raw `shared` JSON string or `null`. Use `Mod.state` for typed access. Bark keeps the name, refresh
button and failure indicator outside the frame. The [weather example](../packages/mod-ui/examples/weather/widget.ts)
mixes custom temperature typography with a themed switch. The unit choice survives feed updates.

Existing bundles can keep using `render`, `defineMod`, `data`, `watchData` and `share`.
Those helpers still expose decoded, untyped shared values.

### Trust and limits

Widgets execute JavaScript. Review the source and install code you trust. A widget can draw arbitrary
controls, read input inside its frame and consume CPU. Never enter passwords into one.
Bark isolates the frame from its own document and IPC bridge. The frame policy blocks direct fetches,
remote scripts, popups and form submissions. Bundle dependencies inline and keep the script within
32,768 characters. Site scripts and ordinary palette links remain separate manifest contributions.

Bark owns navigation, window creation and the command header. Each frame has a dedicated message port
that can send a shared value or request Back from a command. It has no shell command API.
The SDK ships with this repository. The isolated widget runtime pins the Effect UI build
used by Tessera independently of the browser UI. The runtime includes Tessera under
[its own license](https://github.com/MapleTechLabs/tessera/blob/v0.3.0/LICENSE).

## Live data

The following `sidebar` reads the first headline and its link from a JSON response.

```json
{
	"source": {
		"url": "https://hn.algolia.com/api/v1/search?tags=front_page&hitsPerPage=1",
		"minutes": 15
	},
	"rows": [{ "text": "{hits.0.title}", "url": "{hits.0.url}" }]
}
```

Use dots to walk object keys and zero-based array indices. Text may combine several fields.
A missing field skips its row. A missing or invalid link leaves the text readable. The feed can
supply text, numbers, booleans and HTTPS links. Only the installed manifest can supply code.

Bark reads the fixed URL on install, enable and launch, then every 5–1,440 minutes as configured,
including for profiles in the background. Click the refresh icon to retry early. A failed refresh
keeps the previous rows marked **Out of date**. Disabling or removing the mod stops requests.
The feed uses a public IPv4 address over HTTPS, without browser cookies or redirects, with a
12-second timeout and a 512 KiB response limit. The manifest, switch and view preferences are saved in
`mods.json`. Keep secrets out of manifests and URLs. Agents with access can read them.

## Porting a Chrome extension

Start with the behavior you want to keep. Move a site's DOM operations and styles into `content`,
replace popup links with `commands` or sidebar rows, and express periodic reads of public JSON
through `sidebar.source`. Bark handles the UI and refresh schedule. The shell uses the shared
`Frame` interface for page access. The manifest contains no Electron-specific entry points.

Version 1 has no Chrome API shim, isolated extension worker, native messaging, vault or privileged
autofill. Page scripts share the site's environment and should never handle passwords or tokens.
For a password manager, see the [1Password provider](#use-1password).
