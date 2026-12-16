# Peek and Little Arc

As in Arc, a link from a Favorite or Pinned tab that opens a new tab on another site opens in **Peek**
instead: the page floats in a card over the tab, under a dim. Escape, a press outside the card or ⌘W closes
it; **Open in Tab** (⌘O) keeps the page, history and all, as a Today tab. Links within the same site
(subdomains count: `mail.google.com` and `docs.google.com` are one site), ⌘-clicks, popups and tabs an agent
drives open as they always did. The page is a view of its own over the overlay view, which draws the card's frame. A page in Peek
whose renderer crashes would leave the card blank, so it becomes a Today tab instead, which says it
crashed, with Reload. Where WebKit shares the window with Chromium (macOS beta builds), Peek's page opens
in the engine its site does, as a tab would ([Engines](engines.md)), and its site's cookies are synced with
the profile's cookie store before it loads ([Updates](updates.md)). Escape in a WebKit page closes Peek too, though the page sees the key as
well: WebKit cannot hold a key back from the page, as Chromium can.

⌥⌘N opens a new Little Arc, as in Arc: the command bar opens to say where, and Enter opens the address or
search in a Little Arc of its own, or goes to an open tab picked from the list. A Little Arc opens in the profile
shown before the Private one, so ⌥⌘N does nothing while the Private profile is on screen.

Links from other apps open in **Little Arc**: a small window of its own, in the profile on screen, with
Back, Forward, Reload, the page's title, Copy Link and **Open in Bark**, which moves the page into the
main window as a Today tab; so do ⌘O and making the window big (its green button, or a double-click on its
title bar). ⌘W, ⌘R, ⌘[ and ⇧⌘C act on its page, and a copied link (⇧⌘C, ⌥⇧⌘C or Copy Link) is said in the
toolbar for a moment, in place of the title; any other shortcut brings the main window forward. Links arrive from macOS (`open-url`, while Bark is the default browser, and `open-file` for a web
page on disk it opens with Bark, such as `open page.html`), from the command line
(`bunx electron . https://example.com`) and from a second launch, which hands them to the running Bark. The
link that launches Bark is caught before the app is ready (`apps/shell/src/links.ts`). Windows hands a link
over on the command line too, after `--`, so a link can never pass for one of Chromium's switches.

**Make Bark the Default Browser** (File menu or the palette) registers Bark for http and https; macOS asks
to confirm. A packaged app declares both schemes in its `Info.plist`. The development executable cannot register
itself, so Bark opens Desktop & Dock instead.

Windows lets no app make itself the default browser, so there it goes another way
(`apps/shell/src/default-browser.ts`). Bark says it is a browser in the registry, for the user alone: a
`StartMenuInternet` entry with its `Capabilities`, the `BarkURL` ProgID its links open with, and a line in
`RegisteredApplications`. The installer writes these (`scripts/installer.nsh`) and takes them away again
when Bark is uninstalled; Bark writes them again before it asks, with `reg import`, so a copy from the zip,
or one moved since, points at where it is now. Then it opens Settings ▸ Default apps at its own page
(`ms-settings:defaultapps?registeredAppUser=Bark`), where the user picks it for web links; Settings and the
onboarding say so before the button is pressed. Whether Bark is the default is read from the user's choice
for https, again each time the window has the focus back. On Linux it also runs
`xdg-settings set default-web-browser bark.desktop`, the `.desktop` file the packages install (or the one
in `CHROME_DESKTOP`), since the desktop's web browser is what most apps open links with.
