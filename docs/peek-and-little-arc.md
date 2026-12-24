# Peek and Little Arc

As in Arc, a link from a Favorite or Pinned tab that opens a new tab (`target=_blank`, or `window.open`
without window features) opens in **Peek** instead, on another site or its own: the page floats in a card
over the tab, under a dim. Escape, a press outside the card or ⌘W closes it; **Open in Tab** (⌘O) keeps the
page, history and all, as a Today tab, and a ⌘-click on it loads the page in the Favorite or Pinned tab Peek
came from instead. A blank page a script fills in later, ⌘-clicks, popups and tabs an agent drives open as
they always did. The page is a view of its own over the overlay view, which draws the card's frame. A page in Peek
whose renderer crashes would leave the card blank, so it becomes a Today tab instead, which says it
crashed, with Reload. Where WebKit shares the window with Chromium (macOS beta builds), Peek's page opens
in the engine its site does, as a tab would ([Engines](engines.md)), and its site's cookies are synced with
the profile's cookie store before it loads ([Updates](updates.md)). Escape in a WebKit page closes Peek too, though the page sees the key as
well: WebKit cannot hold a key back from the page, as Chromium can.

**Back to the link's tab.** A Today tab a link opened (a new-tab link, or a page kept from Peek) remembers
the tab the link was in. Once its page has nothing behind it, Back closes it and shows that tab again, as in
Arc, and the Back button stays lit for it. That tab is shown first, so no other wakes in between, and a page with
a draft still asks "Leave this site?" as for ⌘W: Stay keeps it, Leave goes back to the link's tab. Only while that tab is open in the same profile: a tab moved to
another profile is a new tab there, so nothing leads across profiles or into or out of the Private one. A
Pinned tab, a Favorite and a tab in Split View keep Back to their page's own history.

⌥⌘N opens a new Little Arc, as in Arc: the command bar opens to say where, and Enter opens the address or
search in a Little Arc of its own, or goes to an open tab picked from the list. A Little Arc opens in the profile
shown before the Private one, so ⌥⌘N does nothing while the Private profile is on screen.

Links from other apps open in **Little Arc** unless **Air Traffic Control** says otherwise, as in Arc. Settings ▸
General ▸ Air Traffic Control keeps routes, checked from the top: each matches a link that **Contains** its text or
**Is equal to** it (host and path; the query, fragment and a trailing slash don't count), with case, the scheme and
a leading `www.` ignored on both sides, and the host read as the address has it: a user name and password, a default
port and a trailing dot don't count (`meet.google.com@evil.example` is `evil.example`'s), and an international host
matches typed either way (`münchen.de` or `xn--mnchen-3ya.de`). A route opens its link in a tab in the most recent
profile, in a profile it names (which comes on screen), or in a Little Arc. The first route that matches wins; a link
no route matches opens where **Links from other apps open in** says: a Little Arc, or a new tab in the most recent
profile. Bark starts with Arc's own route, `meet.google.com` to a tab, so a call gets a full window. An address typed
in a new tab goes through the routes too, as Arc's ⌘T does, and moves only for a route to another profile; a search
never does, typed or picked in the palette (an engine's suggestion, a site search), though its address names the
site searched for (`linear.app pricing`). A link is matched as the URL parser reads it:
`https://evil.example\@meet.google.com` is evil.example's.

A tab, not a Little Arc, that a link from another app or a typed address opened is watched for redirects: until its
first page loads and for 2 seconds after (`LINK_REDIRECT_GRACE_MS`), 10 seconds at most from when it opened
(`LINK_REDIRECT_LIMIT_MS`). A redirect on the way (a mail tracker's, `google.com/url?q=…`) to an address a route
sends to another profile opens there anew and the tab goes, the window following a tab in front, and a toast saying
"New Tab Created in Work" for one behind. The watch ends at once on a person's press or key in the page, a form sent
there (said by Bark's link script, `link-page.ts`), an address typed into the tab, Back, Forward or a reload
(a swipe too), and a load that failed: what the tab does then is the person's.
A tab a redirect was moved to is not watched again, so one link moves at most once, and two routes that send each
other's redirects back cannot pass a page between profiles. The address moved goes into the history of the profile
it opened in, not the first. A page cannot change profiles, so the other loads the address again: a link that works
only once (a sign-in link sent by mail) may be spent by the first load, and a page a form posted to by script is
loaded again without its form. A route never names the Private profile: Settings doesn't offer it, a route or
default that names it is not kept, a link from another app never opens there, and what is typed there stays there.
The rules are pure (`@bark/protocol`'s `link-routes.ts`); the routes are kept in `link-routes.json`, for every
profile.

A Little Arc is a small window of its own, in the profile on screen, which comes forward alone, leaving the
main window where it was, with
Back, Forward, Reload, the page's title, Copy Link and **Open in Bark**, which moves the page into the
main window as a Today tab; so do ⌘O and making the window big (its green button, or a double-click on its
title bar). ⌘W, ⌘R, ⌘[ and ⇧⌘C act on its page, and a copied link (⇧⌘C, ⌥⇧⌘C or Copy Link) is said in the
toolbar for a moment, in place of the title; any other shortcut brings the main window forward. Links arrive from macOS (`open-url`, while Bark is the default browser, and `open-file` for a web
page on disk it opens with Bark, such as `open page.html`), from the command line
(`bun run dev https://example.com`) and from a second launch, which hands them to the running Bark. The
link that launches Bark is caught before the app is ready (`apps/shell/src/links.ts`). Windows hands a link
over on the command line too, after `--`, so a link can never pass for one of Chromium's switches.

**Back to the app.** On macOS, as in Arc, a Little Arc opened from another app gives the focus back to that
app as it closes, so the person is where they clicked the link: by its close button, ⌘W, its page closing
itself, or the archive. Only that app comes forward, and Bark's other windows stay where they are. It gives
nothing back when:

- the page was kept: Open in Bark, ⌘O, the green button, or Open in, to any profile;
- another window of Bark's took the keyboard from the Little Arc, the main one or another Little Arc, even if
  the person came back to it since, or one has it as the Little Arc closes (a page's popup);
- Bark opened the Little Arc itself (⌥⌘N, a link in a page, Bark's own links), or the link came while the
  person was in Bark;
- the person is in another app as it closes, which is how the archive finds most, or has been in one other
  than the link's since, or that app quit;
- the link came from an app with no Dock icon, which may have no window left to go back to.

Each of several Little Arcs keeps its own app. A link that opens as a tab gives nothing back. The host notes
the app in front as the link comes in, by its process and when that started, and hands it over with the link
(`from`, `links.ts`). The shell says when the focus goes back (`LittleArcWindow.source`,
`HostWindow.giveFocusBack`), and the host checks what only it knows and does it
([`SourceApp.swift`](../apps/shell/native/macos/SourceApp.swift)). A headless run never activates an app. On
Windows and Linux closing a Little Arc leaves the focus to the system. A link that launches Bark opens once
the main window is shown, so its Little Arc is in front of it.

Its ⌄ beside Open in Bark, or ⇧⌘O, opens **Open in**, a menu over the page's top right corner, as in Arc:
"Search Spaces…" over a row for each profile but Private, the Little Arc's own first, then the rest in the
sidebar's order (`littleMoveRows`). Typing keeps the rows whose name has it, or says No results; the arrows
move the highlight, Enter or a click moves the page, and Escape, a click on the page or the window going
behind another closes the menu. Its own profile takes the page as it is, as Open in Bark does. Another
profile cannot take a page that holds its own profile's cookies, so it loads the link anew in a Today tab
there and comes on screen: the link the Little Arc opened when its redirects ended on another site, since a
sign-in's redirect would mean nothing to the other profile, and otherwise the page shown, as the page moved
itself on or the person went on from the link (`littleMoveAddress`).

A site in a Little Arc that asks for a permission still at Ask (the camera, the location, the local network)
is asked in the same card as a tab's, over the page under its toolbar, whose buttons still work; Escape in
the page dismisses it, and a crash refuses what the page asked ([The permission prompt](site-controls.md)). A command line tool's sign-in, which opens in a Little Arc by default, often
needs **Local network** to hand the tool its answer on `127.0.0.1`.

A person's click in the page's top frame on a link that asks for a tab in front (target=_blank) loads in the
Little Arc itself, as does a ⇧-click, and a ⌘-click opens a tab behind in the main window. What a script
opens (`window.open` for a sign-in, a payment's check, "continue in a new tab") keeps the Little Arc's page,
which may be waiting on it, and opens in the main window, as does any link from an iframe. A Little Arc left
alone is archived after 6 hours, as in Arc, or the 1 or 12 Settings offers (not in a Private profile), with
its page kept in the Archive. The one with the keyboard never is, nor one whose page plays sound or a video;
a page in the middle of something (typed text, its own `onbeforeunload`, a call) is asked first, as a Today
tab's is, and kept, then asked again 10 minutes on.

**Make Bark the Default Browser** (File menu or the palette) registers Bark for http and https; macOS asks
to confirm. A packaged app declares both schemes in its `Info.plist`. The development executable cannot register
itself, so Bark opens Desktop & Dock instead.

Windows lets no app make itself the default browser, so there it goes another way. The installer
(`apps/shell/native/desktop/bark.iss`) says Bark is a browser in the registry, for the user alone: the
`BarkURL` ProgID its links open with, its `Capabilities`, and a line in `RegisteredApplications`. Uninstalling
Bark takes them away again. Bark then opens Settings ▸ Default apps (`ms-settings:defaultapps`), where the
user picks it for web links; Settings and the onboarding say so before the button is pressed. Bark is the
default when the user's choice for both http and https is `BarkURL`. On Linux it runs
`xdg-settings set default-web-browser bark.desktop`, the `.desktop` file the package installs. Bark looks
again at whether it is the default each time the window has the focus back.

## The link preview and modified clicks

As in Arc, the link under the pointer shows in a capsule at the bottom left of the page it is over: its
address without `https://` and without the slash that ends its path, in a dark shade of the space's colour
(its first colour's hue at HSL lightness 0.065, or near-black for a grey space). Holding a key says what a
click will do instead, the whole address bright and the rest dim:

| Keys       | Says                             | A click                                            |
| ---------- | -------------------------------- | -------------------------------------------------- |
| ⇧ (and ⌥⇧) | Open … in Peek                   | floats the page in Peek over the tab, from any tab |
| ⌥          | Open … in Split View             | opens it beside the tab in Split View              |
| ⌘          | Open … in a new tab              | opens a tab behind, as the engine does             |
| ⇧⌘         | Open … in a new tab and focus it | opens a tab in front                               |
| ⌥⌘         | Open … in a Little Arc           | opens it in a Little Arc                           |

⌃ makes any click the page's menu, so it says nothing. Where a tab has no place for the click, Bark still
answers it, with a tab in front, and says so ("Open … in a new tab and focus it"): ⇧ in the Private
profile, which has neither Peek nor Little Arc (there ⌥⌘ is Split View), and ⌥ over a Favorite, which is
never in a split, or in a split that has all four of its tabs. A Favorite's or Pinned tab's new-tab links
float in Peek, so over one ⇧⌘ says Peek. Only web links (http and https) are named; a `mailto:` link
shows as it is, and links inside a shadow root or an SVG are found too. The capsule hides while anything is
over the page (the command bar, Peek, a menu), while a toast is in the overlay's view, and when another tab
is shown. A ⇧, ⌥ or ⌥⌘ click in Peek, a Little Arc or a side panel opens a tab, as their links that open
tabs do. A click a tab off screen reports is ignored: the pointer cannot be over it.

When scrolling moves links past the pointer, Bark clears the previous preview and waits until the same
link has been under the pointer for 80 ms. A mouse press or a change of modifier keys shows the current
link immediately.

The keys follow the frame with the keyboard, and every move of the pointer: with the pointer still over a
link in another split pane or in an iframe, a key pressed shows on the capsule at the next move.

A script each engine runs before the page's own (`apps/shell/src/engine/link-page.ts`) tells the shell which link is under the pointer and the keys held, on `bark:link`. It runs in Bark's isolated
world (`apps/shell/src/engine/isolated-page.ts`): WebKit's content world `bark-isolated`, whose `barkIsolated`
handler is that world's alone, and Chromium's world of that name, whose `__barkIsolated` binding is given to
it alone (`Runtime.addBinding` with `executionContextName`). The page's own scripts see the same DOM but can
neither call that line nor make the trusted events the script reads; the native hosts take `link` only from
it, never from the page's world, and Chromium's only from a context it said was that world's. WebKit runs it
in every frame. Chromium runs it in the frames of the page's own process: a cross-origin iframe that
Chromium puts in a process of its own has none of it, so its links show no capsule and its clicks stay the
engine's. It is the place for any other script whose word the shell must trust.

The script also takes the ⇧, ⌥ and ⌥⌘ clicks the page left alone (Chromium would open a window for a ⇧-click
and download a ⌥-click's link) and hands them to the shell, which answers them as above. It takes only a
mouse's trusted click whose press it saw on the same link, held the same, within a second: a link activated
from the keyboard (⇧-Enter), a pen's or a finger's tap, a key pressed or let go between press and click, and
a press held longer stay the engine's, as do ⌘-clicks and ⇧ and ⌥ clicks in text being edited, where they
place the selection.

Behind that, the shell answers a click only after a person's press on that page, which the native host says
and no script can (`Pressed`, a page's `MouseDown`): on macOS an AppKit monitor of the left and middle buttons
finds the page under the pointer, for WebKit's pages and Chromium's alike (`AppHost.swift`); on Windows a mouse
hook of the thread Chromium's windows are on, and on Linux XInput 2's raw presses, find the page whose
container holds the window pressed (`apps/shell/native/desktop`). The press says the keys held, and the
click must come within two seconds of it, held the same: one press answers one click. Where the system
can't say presses (an X server without XInput 2.1), Chromium's pages go without the link script, so their
clicks stay the engine's and no capsule shows. Every press on a tab's page also closes an extension's popup
and gives that pane the focus, as a press in a split pane does. Then the shell answers only the keys the
script takes (⇧, ⌥, ⌥⌘, never ⌃), only a web address, only from a tab on screen with nothing over it (or
from Peek, a Little Arc or a side panel while it is the one shown), and at most one a second from a page.
A click of a person's press that the shell doesn't answer, too slow on a busy page or too soon after
another, is opened as the engine would have opened it, since the script took it from the engine
(`linkDefaultOf`): ⌥ downloads the link, ⌥⌘ opens a tab behind, and ⇧ a tab in front, Bark having no
other windows. A click with no press behind it, held as it is, opens nothing. A hovered address shows only
as the URL parser writes it: an international host in punycode, bidi and unprintable marks escaped, and
none longer than 2048 characters. On macOS the host draws the capsule beside its toasts
(`apps/ui/native/rune/LinkPreview.swift`), taking no pointer, so the link under it stays the page's; other
hosts draw it in the overlay's view, fitted just around it.
