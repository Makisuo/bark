# The site controls and find in page

## The site controls

The sliders button in the address bar opens a popover over the page, in the same overlay view as the
palette: share, copy link, screenshot (to the clipboard and Downloads) and developer tools; the extensions,
each with a pin that decides whether its button also shows in the address bar (`extensions.json` in the
profile); and the site's camera, microphone, location, notifications, Apps, opening links in other
apps on the computer, and Local network (Ask, Allowed or Blocked per origin, in `site-permissions.json`), sound, Dark Mode,
the engine and zoom. The engine's row, where Chromium and WebKit share the window, is on while the tab's
page is WebKit's, and a press moves the site and the tab to the other engine; a site kept in WebKit after its
Widevine failed is taken back to Chromium here, and stays there ([Protected media in
WebKit](media.md#protected-media-in-webkit)).
While [ad and tracker blocking](content-blocking.md) is on, **Block trackers** comes first in its Settings:
it counts what a Chromium page blocked (a WebKit page shows only that it is on), and turning it off pauses
blocking on the site and loads the page again.
Its "…" opens the rest (clearing the site's data, resetting its permissions, actual size, reloading
without the cache, the page's source) as a menu over the popover. Like a tab's and a folder's menu in the
sidebar, it is Bark's own (`Menu.ts`), not the system's: the arrow keys, Home, End, Enter and Space move
through it and its submenus, a typed character jumps to the next row that starts with it (not yet in the
Rune shell, whose document hears only the named keys), and Escape, a press outside or the window losing
focus close it. A menu taller than the window scrolls, and follows the row the keys reach.

Screenshot tries both the clipboard and Downloads. The button and the keyboard shortcut report which
succeeded once both attempts finish. Only a saved file appears in Downloads. Closing the popover and
opening it again keeps a late result from changing the new button.

Dark Mode draws the site's pages dark, as Chrome's own dark mode for web contents does: Chromium darkens a
light page's colours and images itself, and leaves a page that is dark already as it is. A site is in one of
three states, and a press on the row moves it to the next:

- **Auto** (a site never set, and the row says "Auto (on)" or "Auto (off)"): dark while macOS is in Dark
  appearance and light in Light appearance, so the web follows the system as Bark's own theme can. Settings ▸
  Appearance ▸ **Darken sites in Dark appearance** (on by default, `darkenInDarkAppearance` in `layout.json`)
  turns that off, and then Auto is always light. Every page set to Auto is told again as the appearance or the
  switch changes, a page on its way somewhere for where it is going. At launch the tabs Bark restores wait
  (two seconds at most) for the window to say how the system looks, so an Auto site in Dark appearance does
  not start light.
- **On**: dark in both appearances.
- **Off**: light in both appearances.

From Auto, a press goes to the opposite of what Auto draws now (On in Light appearance, Off in Dark), then to
the other, then back to Auto. On and Off are kept for the site (its host without `www.`, as a
[boost](boosts.md) is) in `dark-sites.json` in the profile (`sites` for On, `light` for Off; a file from
before Off reads as its sites On), so every tab of the site follows at once and stays so after a restart; the
Private profile keeps them until it closes.
It is Chromium's `Emulation.setEmulatedMedia` (`prefers-color-scheme: dark`) paired with
`Emulation.setAutoDarkModeOverride`, set through each page's DevTools session. Telling the page it prefers dark
first lets a site with its own dark theme use it even when macOS is in Light appearance; Chromium's override
only backs off on its own for pages that declare `color-scheme: dark`, so Bark's isolated world (`dark-page.ts`)
inspects the page's real author styles (including `color-scheme`, CSS Color 4 spaces, gradients, Shadow DOM, dark
SPA wrappers, and full-viewport canvas apps) and only activates `Emulation.setAutoDarkModeOverride` when the
document draws a light surface, turning it off again if the page switches to dark. `bark-chromium` remembers the
last result per `(profile, origin)` for the session (wiped when a profile retires): known light origins darken
from their first frame, while known dark and uncached origins wait for `dark-page.ts` so natively dark pages
never flash double-darkened on load. A page is told before each load Bark sends it on (a new tab, a tab waking or
restored, Peek, a Little Arc, a site moved from WebKit), and again as each commit arrives; redundant emulation
calls are skipped so commits do not invalidate styles unnecessarily. While the override is active on a light
page, Bark also attaches to cross-process frames so embedded frames (such as 1Password's inline menus) match its
scheme; when a page already draws itself dark, those frames are left alone too. The row is the site's setting: a
page the call failed for (its renderer gone) is told again at its next load.

A site that opens in WebKit has the row from macOS 27.3, where the system's WebKit has Safari's Adaptive Dark
Mode: the page's own `WKPreferences` turn it on or off (`_setAXCustomColorModeEnabled:`), at once and with no
reload. WebKit chooses for itself what it darkens, and leaves alone a page that declares `color-scheme` or
already draws itself dark. Before 27.3 a WebKit page has no Dark Mode row, and neither does a page that is no
site's.

What stays light:

- **Windows a page opens** (an OAuth sign-in, a payment sheet). Chromium makes them itself, outside the
  shell's pages, and they are mostly another site's anyway; each draws as it draws itself.

When a site asks for one of those that is still Ask, Bark holds the request and asks, as Arc does: a card
hangs from the address bar (at the page's top left while it is in the hidden sidebar) with Block, Allow Once
and Allow. Allow and Block are saved for the origin in `site-permissions.json`; Allow Once lasts until the page
navigates or closes; Escape or a press outside refuses just that request, and the page is not asked for it
again until it navigates, so a page that asks again whenever it is refused cannot keep the prompt up. The
page keeps the keyboard, and the answers take a click only half a second after a request appears, so a
click meant for something else cannot answer it. A frame asks for its own origin, and the card names the page it is in; a frame that has
left the page by the time it is answered is refused. A tab's requests are asked one after another, a
request from a tab in the background waits until the tab is shown, and a request whose tab closes, sleeps,
crashes or navigates away is refused. A Little Arc's page asks the same card over the page, centred under
its toolbar, while its window is open: its requests are refused when it navigates or the window closes,
and **Open in Bark** takes any it still waits on to the tab it becomes, which asks them there. A page that
is neither a tab nor a Little Arc's (a popup window) or has no origin (`file:`) is refused what is still
Ask.

A site that follows a link for another app (`zoommtg:`, `vscode:`, `mailto:`) asks the same way, and the
card names the app the system would open it in (or the kind of link, when it names none). Allow and Block
are kept for the origin, whichever app it opens next.

A public site that reaches the computer itself (`127.0.0.1`, `localhost`) or a device on its network asks
for **Local network**, as Chrome asks under Local Network Access. This is how a command line tool's sign-in
often ends: the tool listens on `127.0.0.1` and the sign-in page sends it the answer with a `fetch` or a
frame, which Chromium holds until the site is allowed. A plain redirect or form to the tool's address is a
navigation and needs no permission. WebKit pages do not ask.

macOS has a permission of its own for the local network (System Settings ▸ Privacy & Security ▸ Local
Network), which it asks for the first time Bark opens an address there, one typed included. Without it no page
on the network loads, whatever a site is allowed here.

Bark's decisions are the only ones kept. Chromium would remember every answer given to its prompt and never
ask again, so Bark clears what Chromium kept for Local network, and the embargo it puts on a prompt ignored
often, at startup and after every answer (`forget_chromium_answers` in `native/chromium/src/lifecycle.rs`).
Chromium checks the local network on each request, so this takes nothing from a page already let through.
What it kept for Location is cleared only at startup: a page watching the location would stop once its grant
went, so a change to Location in the site controls reaches Chromium at the next start. Without this, a site
refused once would stay Blocked in Chromium while Bark still showed Ask.

Links that run code, open a file or have been used
to attack Windows (`file:`, `javascript:`, `ms-msdt:`, `search-ms:` and the like) never open, and a page
cannot open a tab on a file, a script, a `data:` page or the browser's own pages either. Everything else a
site can ask Chromium for is refused without a word, as Chrome refuses what it has no prompt for
(reading the clipboard, MIDI, idle detection, window placement, storage access), except what Chrome
grants anyway: full screen, locking the pointer or the keyboard, writing to the clipboard, protected
video, and what a chooser asks about (screen sharing, a file picked to save to). An extension's
own pages may read the clipboard when its manifest asks to (`clipboardRead`). The lists are in
`apps/shell/src/permissions.ts`.

A server or proxy that asks to sign in (HTTP authentication) gets the same card, with a username and a
password, before any permission prompt and with the keyboard: Enter signs in, Escape or a press outside
cancels. A tab in the background is asked when it is shown, and one that closes, sleeps or crashes cancels.
Sharing the screen uses macOS's own picker (macOS 15 and later), and otherwise a menu of the screens and
windows. A page that asks for a device (WebHID, WebUSB, Web Serial or Web Bluetooth) is given none, as if
its chooser had been dismissed: Chrome's chooser hangs from Chrome's own window, and opening it in Bark's
crashed the browser (`REFUSED_DEVICES` in `native/chromium/src/lifecycle.rs`). A page whose certificate is
not trusted asks whether to go back or visit anyway, and a certificate visited anyway is trusted for its
host until Bark quits, which shows as Not Secure (see the [address bar](address-bar.md)); a site that asks
for a client certificate gets the one chosen, or none.

A page that could not load (offline, a name that does not resolve, a refused connection) or whose renderer
crashed is taken off the screen, and Bark draws why in its place, in a split's pane too, with Try Again or
Reload. A page on screen that stops responding asks, as Chrome does, whether to wait for it or reload it
(which ends its stuck renderer first), and the question goes by itself if the page answers again. Closing a
tab lets its page ask "Leave this site?" first (a page that does not answer within a second closes anyway),
and leaving or reloading a page asks the same. Right-clicking a misspelled word offers Chromium's guesses and
Learn Spelling.

Both overlays animate in and out. Closing one gives the page the keyboard at once, and the overlay's view
stays over the page while the UI plays the exit (about 150ms); the UI then sends `FinishedOverlayExit` and
the shell takes the view away. An overlay opened again during its exit turns around where it is.

## Find in page

⌘F (Edit → Find, or Find… in the palette) opens a find bar over the active tab's top right corner, as in
Arc. It highlights what is typed as you type and says where you are among the matches ("3 of 12").
Enter and ⇧Enter, its arrows, or ⌘G and ⇧⌘G from anywhere step to the next or previous match, wrapping
around. Escape or its cross closes it: the highlights go, and the match it was on stays selected. ⌘F again
while it is open puts the keyboard back in its field. The field keeps its text, so the next ⌘F searches
for it again. The bar closes when another tab is shown or the page navigates away. Hovering the
downloads button does not peek while the bar is open, since the peek would take the bar's place.

It is the engine's own find (`apps/shell/src/browser/find.ts`), with the bar drawn in the overlay view
(`FindBar.ts`). Unlike the other overlays it is not modal: while it is open the shell shrinks
the overlay's view to the bar and its shadow (`findBounds` in `apps/shell/src/layout.ts`), so the page
keeps taking clicks and scrolls around it. The view covers the window again once the bar's exit is over.
