# Bark mods

A mod is a Bark extension described by one JSON manifest. It can put live information in the sidebar,
add shortcuts to the command palette and change a site like a [boost](boosts.md). Bark keeps the
manifest and its enabled state in the current profile. The Private profile has no mods.

## Bark Store

Enter `bark://store` in the address bar, search for **Bark Store** in the command palette or open
**Settings → Extensions → Bark Store**. The store is a collection of first-party mods bundled with
Bark. Browsing it makes no network requests. Catalog changes ship with Bark releases. Installed mods
keep their local copies, including any edits.

![Bark Store showing the eight built-in mods](images/bark-store.webp)

Select a mod to review what it does and which site or feed it uses. Choose **Add mod** to install it
in the current profile. **Review or edit manifest** shows the exact JSON first. A checkmark takes you
to your installed copy. Under **Installed**, you can switch a mod off, edit it or remove it.

| Mod                  | What it adds                                                                                                                                   |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Rome weather         | Temperature and wind in the sidebar from Open-Meteo every 30 minutes. To pick a different city, edit the name and coordinates in the manifest. |
| Hacker News          | Three front-page stories below the pins every 15 minutes and a command to open Hacker News.                                                    |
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
`mod_delete({ id })`. Bark asks every time an agent saves or deletes a mod. Review the feed address,
site access and any code before allowing it. Agent requests must fit a 6,000-character approval
dialog. For larger manifests use the editor in Settings.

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

The 1Password shortcut is separate from the Bark Store. Open **Settings → Extensions → Chrome → Add shortcut…** and choose **Add mod**.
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
up to 64 characters), a name and at least one of the three contributions below.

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
- **commands** adds up to six named HTTPS links. Type a title in the command palette and select
  the match under **Bark mods**. The palette keeps its ordinary Enter behavior.
- **content** applies CSS and/or JavaScript to one host and its subdomains, in matching frames.
  Use the lowercase host without `www.`, a scheme, port or path. The closest site boost runs first,
  followed by each matching mod in install order. CSS updates immediately. JavaScript runs once per
  document at DOM ready, in the page's own world. Changing the scripts reloads the affected foreground
  page. Background pages pick up the change on their next load. CSS and JS allow 3,000 characters each.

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
12-second timeout and a 512 KiB response limit. Only the manifest and switch setting are saved in
`mods.json`. Keep secrets out of manifests and URLs. Agents with access can read them.

## Porting a Chrome extension

Start with the behavior you want to keep. Move a site's DOM operations and styles into `content`,
replace popup links with `commands` or sidebar rows, and express periodic reads of public JSON
through `sidebar.source`. Bark handles the UI and refresh schedule. The shell uses the shared
`Frame` interface for page access. The manifest contains no Electron-specific entry points.

Version 1 has no Chrome API shim, isolated extension worker, native messaging, vault or privileged
autofill. Page scripts share the site's environment and should never handle passwords or tokens.
For a password manager, see the [1Password provider](#use-1password) and [extension support](extensions.md).
