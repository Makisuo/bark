# Media

As in Arc, while a tab other than the one on screen plays audio or video, a player sits at the sidebar's
foot: the media's artwork, title and site, with play and pause, previous and next track, and mute. Click
the artwork or the title to go to the tab. It shows the tab heard most recently, one still playing before
one that was paused, and stays for a paused tab until the tab loads another page, sleeps or closes.

Only media a player is for makes one, as Chrome's media controls count it: a media
element longer than 5 seconds, or with no end (a stream), that has played with sound, or a Media Session
the page named. A muted clip looping in a header makes none until it is unmuted. A chat's
chime or a calendar's ding is shorter, and a game's Web Audio reports no media at all: they light the
tab's speaker but make no player, so nothing stays behind once they stop. A tab whose video is in
Picture in Picture has no player while it floats, and has it back when the video returns to the page.
The rule is `hasPlayer` in `apps/shell/src/now-playing.ts`. A tab
row whose page is making sound shows a speaker; click it to mute the tab (a muted tab keeps a crossed-out
speaker to unmute it). Mute Tab, in the palette and the View menu, does the same for the tab on screen, and
can be given a shortcut. A tab's own menu has it too, for one that has made no sound yet. A tab left for another tab while it plays a video with sound floats the video in
Picture in Picture, and takes it back on return. Switching profile, Arc's spaces, does not: the tab stays
playing in its profile, as it does when you go to another app.

Bark itself floats the video on screen only once its window is out of sight, as in Arc. When
another app becomes the active one, the shell asks the window server what of the window still shows
(`HostWindow.sight`, answered by `Sight.swift`) and decides in `picture-in-picture.ts`: the window is out of
sight when other apps' windows cover all of it but strips narrower than 12 points, or when it is off screen.
Only the display holding most of the window counts: with separate Spaces per display, macOS's default, a
window overhanging another display is drawn on its own display only. The Dock, Notification Centre, the menu bar and other overlays from the Dock's layer up cover nothing, nor
do Bark's own windows. So clicking the Finder on a second display, ⌘F's find bar, or a small window such as
Messages over Bark leaves the video in its page. The app taking over may order its window in front a
moment later, so the window is looked at again at 0.3, 0.8, 1.6, 3 and 5 seconds, and then every 5
seconds while a tab on screen plays, until it is the key window again: an app that shows its window late,
or one gone to later over Bark, covers it then. Another app becoming the active one, or the Space changing,
while Bark is not active starts the looks afresh. A look the window server does not answer within a second
is looked at again, and two unanswered in a row float the video. Minimizing the window floats the video; hiding Bark with ⌘H does not. Coming back to the
window takes the video back.

One video floats at a time, whichever engine plays it: when a tab's video goes into Picture in Picture, a
WebKit tab's floating video goes back into its page, and so does a Chromium tab's when the newcomer is
WebKit's (Chromium replaces its own). Chromium's floating player is left out of ⌘` and the Window menu, so
⌘` goes between Bark's windows past it.

The title, artist and artwork come from the page's Media Session when it sets one, and otherwise the
player shows the tab's title and icon. The icon is drawn at its own size on a tile of its colour, not
stretched to the artwork's, and it is also what shows when the artwork does not load. A script each engine runs in each tab's page before the page's own, in the page's world
(`apps/shell/src/engine/media-page.ts`, installed by `webkit/Pages.swift` and Chromium's `Runtime.addBinding`),
watches the session from inside the page and reports it from the top frame to the shell (`MediaReport`);
the player's buttons call the handlers the page gave the session (`mediaAction`, run as a click). Without a handler, play and pause act on the page's media
elements that make sound (a muted clip looping in a header is left alone); previous and next need the
page's own, so they are dimmed without one. Artwork shows only from `http(s)` URLs. Media playing in a frame
of another site (a YouTube player embedded in an article) says only whether it plays media a player is for
and whether its video floats (`FrameMedia`, on `bark:frame-media`), so the player shows the tab. The player's play and pause, for a page with no handler of its own, are run by the shell in each frame
itself, in a world of Bark's own apart from the page's (`Page.runInFrames`; a `WKContentWorld` on WebKit,
an isolated world a frame on Chromium): each frame pauses what of its media sounds, or plays again what it
paused, and the engine gives one answer a frame. The page cannot ask a frame inside it to pause or play,
nor learn what one did. Only the play runs as the person's click on Chromium, so a pause gives no ad's
frame the activation a popup needs; WebKit runs every script an app runs in a frame as a click. That world sees the frame's document, not the page's scripts, so a sound a frame
plays out of its document (`new Audio()`) is not paused there; the main frame's is, by the media script.
Each frame names itself, so an ad's frame with nothing to play takes
nothing from the player's, and a frame that goes away says so. A page whose renderer crashed has no player.
On Chromium the media script runs only in frames of the page's own process: a frame of another site,
isolated in a process of its own, says nothing, as it is heard nothing on Chromium either (its sound
comes from the same script), so such an embed makes no player there, and the player's pause and Pause
All Media do not reach it either: they run in the frames of the page's process. WebKit runs the script,
and the pause, in every frame.

**Pause All Media**, in the command bar and the View menu, pauses what plays in every tab Bark has loaded,
in every profile, and in the Little Arcs and Peek, through the page's own pause where it has one and in
each frame of the page the engine reaches (above; Arc has none). It pauses and never plays: nothing resumes later,
sleeping tabs are not woken to be paused, and no tab is selected. A toast says how many pages it paused,
counting each page once: one whose frames paused something, or that said it was playing media (its
player), whether or not its frames answer in two seconds. A game's Web Audio has nothing a pause reaches,
and counts as none. With none, it says that nothing is playing. Each frame is paused before the page's
own pause, so what the main frame plays is counted, a Little Arc's or Peek's too. As every toast, it does not show under
an overlay such as Peek, whose page is paused all the same. A song keeps its player however many short sounds the page plays after it: the page forgets
sounds past the last 16 it played, the short ones first.

Protected video uses DRM. Chromium pages play Widevine (`EngineCapabilities.widevine`): CEF ships no CDM,
so `bark-chromium` lets Chromium's component updater fetch Google's Widevine CDM, and nothing else, into
the Chromium folder's `WidevineCdm` on first launch, and register it on later ones; a page loaded before
it arrived may need loading again. CEF's builds decode no H.264 or AAC, so a site that streams only those
belongs in WebKit, and without castlabs' VMP signing Widevine plays at L3 and sites may lower its quality
([Stage 4](rune-chromium.md#stage-4-widevine-done-with-two-limits)). Sites that play through FairPlay
(Netflix, Disney+) open in WebKit pages (`site-engines.ts`).

## Protected media in WebKit

The big streaming services refuse a Chromium without Widevine's Verified Media Path, or play it at low
quality, and every one of them serves FairPlay to Safari. So with both engines in the window
([engines](engines.md#pages-in-chromium)), their players open in WebKit, which plays FairPlay, and a tab
whose Widevine fails in Chromium asks whether to open its page there. WebKit's pages say they are Safari
(`Version/<Safari's version> Safari/605.1.15`, `safariToken` in `PageEngine.swift`), since the services
choose their DRM by browser. The rules are in [`site-engines.ts`](../apps/shell/src/site-engines.ts).

- **The services' players** open in WebKit: `open.spotify.com`, `netflix.com`, `primevideo.com`,
  `disneyplus.com`, `max.com`, `hbomax.com`, `tv.apple.com`, `music.apple.com`, `hulu.com`, `peacocktv.com`,
  `paramountplus.com`, `listen.tidal.com`, `www.deezer.com`, `crunchyroll.com`, `hotstar.com`,
  `jiohotstar.com`, Tencent Video (`v.qq.com`), Joyn (`joyn.de`, `.at`, `.ch`), Rakuten TV (`rakuten.tv`),
  and SkyShowtime, NOW (`nowtv.com`), WOW (`wowtv.de`) and Showmax, which run on Sky's and Peacock's
  platforms. A host covers its subdomains, and a path is matched without regard to case. They are the players, not whole domains: other sites sign in with Spotify, Tidal and Deezer
  through `accounts.spotify.com`, `login.tidal.com` and `connect.deezer.com`, and a sign-in has to finish in
  the engine it started in. Amazon has path rules: Prime Video at `amazon.<store>/gp/video` and Amazon Music
  at `music.amazon.<store>`, for Amazon's twelve stores that serve them there, with or without the language
  Amazon puts before a path (`/-/en/gp/video`); Amazon's shop and its sign-in stay in Chromium. A choice is
  kept under the entry the page falls under (`max.com` for `play.max.com`, `amazon.com/gp/video` for Prime
  Video, so the shop is left alone), and otherwise under the site's host, where it holds for the host's
  subdomains too.
- **A link or a redirect to a listed service** takes a Chromium tab to WebKit too (`navigated` in
  [`engine-asks.ts`](../apps/shell/src/browser/engine-asks.ts)): once the page is at the service's address,
  WebKit loads it anew in the tab's place, with the site's cookies and the tab's Back. What a form's POST was
  answered with stays in Chromium, since its address alone does not load it again (`post` on the host's
  `Commit`), and so does a step of signing in or up, known by its address (`/gp/video/signup`,
  `/login`, `auth.max.com`: `isSignInStep`), which finishes where it started; the next page of the service
  goes to WebKit. A tab the person put in Chromium stays while on that site, as does a service they keep
  there, and a tab an agent drives, whose page would go from under it. Only listed services move a tab: a
  site the person chose for WebKit may be one other sites sign in through. A tab in WebKit stays in WebKit,
  wherever its links lead. A page in a Peek or a Little Arc stays in the engine it opened in.
- **A site whose Widevine fails** is offered WebKit. Every frame of a Chromium page runs a script before
  the page's own ([`widevine-page.ts`](../apps/shell/src/engine/chromium/widevine-page.ts), installed with
  the media player's), which wraps the page's Encrypted Media Extensions and tells only of the content
  decryption module failing a playback: keys of Widevine that a `<video>` or `<audio>` element was given
  (`setMediaKeys`), and then a licence the module refused (`MediaKeySession.update` rejected) before any
  licence worked in the frame, or every key of every open session of those keys `internal-error`. Nothing
  else counts, since WebKit would not fix it: a licence server that never answers, answers late, or refuses
  with a 403 or for the viewer's country (the page hands the module no licence); a session the page closes
  itself (another title, a preview cut short, SoundCloud trying the next track); an `update` refused other
  than as a `TypeError`, which is how Chromium tells of a response its module cannot read
  (`InvalidStateError` for a session closed already, `NotSupportedError`, `QuotaExceededError`), given no
  response or an empty one, or refused after a licence worked; `output-restricted` keys (HDCP, which WebKit
  cannot play either), and an HD session restricted beside a usable SD one; keys only asked for, as
  fingerprinting scripts do, or that no element plays. A player that hands the module a licence server's
  error body (a geo-block, an expired subscription, too many streams) is refused as a `TypeError` too, and
  asks: asking moves nothing, and the person says Not Now. A
  playback tells once, with the frame's origin, through the media player's binding (`widevine` there,
  `bark:widevine` to the shell). The wrappers are Proxies of the native functions, with their names,
  lengths and source text, and the page's own promise from `update` is left unhandled for the page.
- **Asking, not moving** (`widevineFailed` in `browser.ts`): any page can call the binding, so the shell
  decodes what it hears (`WidevineFailure`) and only ever asks. A word from a frame of another site than
  the tab's (the tab navigated meanwhile, or an embed), from a tab the person put in Chromium themselves
  (Open in Other Engine) while it is on that site, or about a site they keep in Chromium, asks nothing.
  Otherwise the tab asks, under the address like a permission prompt, once it is on screen (the focused
  tab, or a split pane beside it) and nothing else is over it: a tab in the background or under the find
  bar, a palette or a sheet waits, and the question is dropped when the tab leaves the site. "films.example
  couldn't play in Chromium. Open this page in WebKit?", that the page reloads so anything unsaved on it is
  lost, with **Always for films.example**, **Not Now** and **This Time**. The buttons are armed half a
  second after it shows, so a click a page lured to where the card appears answers nothing. A press outside
  the card, which may be a click meant for the page (Play, Retry) as the card came up under it, only closes
  it, and the next failure asks again; Not Now, or Escape, asks no more about the site in that profile
  until Bark restarts. Not Now and the card's words go by the site as Always keeps it (below). A frame is
  the tab's own site's by the wider registrable domain (`frameSiteOf`: `player.zdf.de` for `www.zdf.de`),
  but by its whole host under shared hosting, where a neighbour's frame is another person's.
- **What stays in Chromium**: WebKit pages run only the extensions Bark carries over to them, Dark Reader
  and uBlock Origin Lite, on macOS 15.4 or later, in a profile that keeps its data
  ([extensions](extensions.md)); the Private profile's WebKit pages run none. The question names the
  profile's extensions that will not run there ("1Password and Grammarly won't run there.", or the first
  two and how many more), and says nothing of extensions when all of them carry over.
- **This Time and Always**: the tab's page opens again in WebKit at its address, in its place, with the
  site's cookies, which both engines share through the profile's store (`content/compose.ts`), so it arrives signed
  in, and its media goes on from where it was (the last position the player reported, plus the time played
  since, sought once WebKit's page at the same address tells of its media; a page that goes elsewhere
  first, stays in Chromium with "Leave this site?", or closes, is sought nowhere). This Time keeps nothing.
  Always keeps the site in WebKit (`askedSiteOf`), by its registrable domain (`films.co.uk` for
  `player.films.co.uk`: the host's last two labels, or three under a country's second-level domain), or by
  its whole host where Bark cannot tell that domain is one site's: under shared hosting (`pages.dev`,
  `myshopify.com`, `amazonaws.com`, `blogspot.com` and its country forms such as `blogspot.co.uk`, and the
  like, listed in `site-engines.ts`; a shared-hosting domain's own page is offered This Time only, so the
  domain itself is never kept) and under a
  two-letter country domain whose second label is not one countries register under (`school.sch.uk`,
  `player.films.de`). With no public suffix list, a narrower key only asks again, where a wider one would
  move other people's sites. A listed service is kept under its entry. It is kept in the profile's own
  `site-engines.json`, of at most 500 sites, where those Always kept go before those chosen by hand (the
  file lists them under `asked`), and the choice just made always stays; other tabs of the site go to WebKit when Bark
  opens their page again (woken, or an address typed). The choice is the profile's: another profile still
  asks, and the Private profile keeps nothing, so it offers This Time only. So does a mixed site (below),
  and a page of a site that already opens in WebKit but is in Chromium (a tab open before its site was
  kept there, or a link or a server's redirect to a site the person chose for WebKit, which moves no tab),
  whose rule stays as it was. A tab that closes before it is
  answered, or a page that keeps itself with "Leave this site?", moves nothing. The default profile's
  choices start from the file Bark kept for every profile before (`site-engines.json` in its data folder),
  which is read and no longer written.
- **Taking it back**: Site Controls' WebKit row is on while the tab's page is WebKit's. A press moves the
  site and the tab to the other engine, and a site moved to Chromium is kept there: its Widevine failing
  asks no more. Turned on again, the site is back in WebKit; a listed service turned back on is listed
  again rather than chosen. A tab that is not in its site's engine is taken to it instead. The site's
  switch is in Settings ▸ General too.
- **Mixed sites**: YouTube (without `music.youtube.com`) and Fandango at Home (`athome.fandango.com`) have
  bought and rented films among ordinary videos, and keeping them whole in WebKit would take every page's
  extensions for a few films. Their Widevine failing offers This Time only.

**Not seen:** a player frame from another site. It runs in another renderer process, and the script goes in
through the page's own DevTools session (`Page.addScriptToEvaluateOnNewDocument` in
`apps/shell/native/chromium`), which does not reach it; that needs the session to attach to such frames, or
the script to be injected from the renderer. A player frame of the page's own site runs the script, and its
failure counts for its page.

Tested by the rules' table tests (`site-engines.test.ts`), the script on a stand-in of the Encrypted Media
Extensions (`widevine-page.test.ts`), Play tests of the question, its answers, the profiles, a tab in the
background or under an overlay, and a word from another site (`WidevineHandoff.play.test.ts`), Play tests of
links that lead to a listed service (`StreamingLinks.play.test.ts`), and the
smoke run (`checkWidevineHandoff`, with Bun 1.5 or later as `bun run dev` needs), whose check site has a
Clear Key player (`CHECK_WIDEVINE` in [`check.ts`](../apps/shell/src/engine/trial/check.ts)) that the run
watches as Widevine (`BARK_WIDEVINE_KEY_SYSTEMS=org.w3.clearkey`, read only in the smoke run): a player that
gives up asks nothing, its licence refused in Chromium asks, answered Always the tab reopens in WebKit, and
the switch takes it back. No real DRM and no account are needed. Whether a real service that is not listed
is asked about and then plays needs an account, and is checked by hand. That check must also confirm what a
real Widevine licence refusal rejects `update` with: the rule counts only a `TypeError`, as Chromium gives
for Clear Key, and if Widevine's module rejects with a `DOMException` instead, nothing asks.
