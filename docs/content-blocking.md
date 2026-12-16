# Ad and tracker blocking

Bark blocks requests to ad and tracker domains on both engines. It is on from the first launch
(`BLOCKING_ON_BY_DEFAULT` in `apps/shell/src/blocking/content-blocking.ts`). Settings ▸ Privacy ▸ Ads and
trackers turns it off for every site, and a site's controls pause it for that site alone.

## What it blocks

A request is blocked when its host, or a domain above it, is on a list, unless an exception allows it.
Pages always load: only what a page asks for from another site is blocked. A request to a
listed domain from a page under the same listed domain is the site's own and loads. So `ads.example` can
use its own scripts while every other site is stopped from loading them (`verdictOf` in
`blocking/filters.ts`).

Bark ships one list in the app (`blocking/bundled-list.ts`): about 22,500 domains from
[AdAway's hosts file](https://github.com/AdAway/adaway.github.io) and
[Anudeep's ad servers](https://github.com/anudeepND/blacklist). Both are pinned to a commit, and
`bun scripts/blocklist.ts` makes the file again. Their licences and attribution are in
`apps/shell/src/blocking/NOTICE.md`, which the app carries as `Resources/NOTICE-blocking.md`. The
bundled list is domains only, so it gives pages no script.

Settings ▸ Privacy can also download larger lists from their publishers: EasyList, EasyPrivacy,
uBlock filters and uBlock filters – Quick fixes (`blocking/subscriptions.ts`). Each is off until turned on,
and turning one on downloads it. Bark downloads a list again when its copy is a day old at launch (ten
seconds after), or a week old while it runs, checking every six hours. **Update Now** downloads them all
at once. A download goes over HTTPS only, and Bark follows its redirects itself (at most five), checking each
address before asking for it. It stops reading past 20 MB. It is taken only if it
reads as a list: not a web page, with at least one rule, and with a list's header (`[Adblock …]` or
`! Title:`) or 1,000 rules. A list that cannot be downloaded, or whose download is no list, keeps the copy
Bark has, and Settings says it failed. Copies are read a second after launch, off its way. Until then the engines have the bundled list,
marked provisional (`ContentRules.provisional`), so WebKit keeps the lists it compiled for all of them
and does not compile them again when the copies' rules follow. The rules that follow keep the provisional
lists too, so the next launch finds both written and compiled. Copies are kept
in `content-blocking/lists/` in the app's data, and the settings are in `content-blocking.json`.

The parser (`parseFilterList`) reads hosts files, plain domain lists, and Adblock Plus and uBlock Origin
filters:

- `||host^` and `||host^$third-party` block, and `@@||host^` allows. A file-like name in a hosts file
  (`_chartbeat.js`) is no domain and is skipped.
- `@@` exceptions with an address pattern (`@@||host/path^`, `*`, `|`), with `$domain=` naming the
  sites they hold on (`~site` for one they don't), let those requests through. `$third-party` is taken
  as holding always, as Bark blocks only what a page loads from another site; that is close, not exact, as
  Bark counts a request as the page's own by the listed domain, not the registrable one. Bark does not tell
  a request's kind or party apart, so an exception narrowed to one (`$script`, `$xmlhttprequest`,
  `$object`, `$popup`, `$~third-party`, `$1p`, …) holds for every kind when its address or the sites it
  names keep it narrow (`@@||ads.example/v1/player$xmlhttprequest,domain=example.com`). One with no sites
  must name a host and a path on it: one for a whole host (`@@||ads.example^$popup`,
  `@@||ads.example/*$script`) or for every address (`@@*$script`, `@@|http$image`) would let it all through
  everywhere, so it is skipped. An exception with an option Bark does not know (`$csp`, `$removeparam`, …), or written as a
  regular expression, is skipped too.
- `@@||site^$document` exempts the site's pages from everything; `$elemhide` from hiding, and
  `$generichide` from the rules for every site.
- `##selector` hides elements, everywhere or on the sites named before it. `#@#` shows them again on a
  site, or everywhere when it names none, overriding a site's own `##` for the same selector.
- `##+js(name, …)` runs a scriptlet.
- `#?#`, `:has-text(…)`, `:upward(…)`, `:matches-css(…)`, `:xpath(…)`, `:remove()` and `:style(…)` are
  procedural rules. `:style` gives the element the rule's declarations instead of hiding it, and several rules on one
  element all apply. A rule whose selector the engine cannot read is skipped alone.
- `!#if` blocks, with `!#else`, `!`, `&&`, `||` and brackets, are read for each engine as uBlock Origin
  reads them there: `env_chromium` holds on Chromium and `env_safari` on WebKit, with `ext_ublock` and
  `cap_user_stylesheet` on both, and nothing else does. A hiding rule or scriptlet that only one engine
  reads goes to that engine's pages alone. Network rules are read as on Chromium, for both.
- `:has-text(…)` and other procedural steps need a selector before them (`.card:has-text(…)`); a bare one
  would test every element and is skipped.
- A hosts file's `## Heading` and `#### ####` lines are comments; `###id` hides an id.

Rules it cannot honour (blocking path patterns, most `$` options, regular expressions) are skipped and
counted.

## How each engine blocks

The shell gives the engine the merged rules (`Engine.setContentRules`): the blocked and allowed domains,
the exceptions, the sites each profile paused, and the two scripts pages run at the start. It does this at
launch and again on every change. When only the paused sites changed, it sends those alone
(`blockingPaused`), so no list or script is sent, compiled or added again.

- **Chromium.** Each profile's request context has a handler (`BarkContext` in `native/chromium/src/lib.rs`)
  that the crate checks every request in, a page's and a Service Worker's or shared worker's alike, with
  the same rules as `verdictOf` (`native/chromium/src/blocking.rs`). It cancels a blocked request before it
  leaves (`OnBeforeResourceLoad`), and sends a redirect to a blocked address nowhere
  (`OnResourceRedirect` makes it `data:,`, which Chromium refuses to redirect to). Every page has both
  scripts, made for the sites its profile paused: each checks first whether its document's page (the top
  one's, by the frame's ancestors' origins) is on a paused site, and does nothing if so. The sites stay in
  the script's own scope, out of the page's reach. A page's scripts are made again only when the scripts
  or its profile's paused sites change, and the reload pausing asks for waits for them; a navigation is
  never held. A worker's request is judged by the worker's origin. It skips main frames, so a
  page itself is never blocked, and a browser extension's own pages. It tells the shell of each request a
  page had blocked (`Blocked`), so the site's controls count them. It needs no patch to CEF.
- **WebKit.** The shell compiles the rules into `WKContentRuleList` JSON (`engine/webkit/content-rules.ts`). Each
  list has at most 70,000 rules, and every split list ends with all the exceptions
  (`ignore-previous-rules`). Each list is named by a hash of its rules and kept compiled in WebKit's own
  store, so Bark compiles a list once and looks it up at each launch after. Lists no longer used are
  removed. Exceptions with a pattern become `ignore-previous-rules` with `if-domain` or `unless-domain`.
  A page whose site is paused in its tab's profile gets no lists and no scripts. WebKit does not say what
  a content blocker stopped, so a WebKit site's controls say blocking is on without a count.

Cosmetic rules, scriptlets and procedural rules run in two scripts that both engines add to every frame
from the start of the document (`blocking/page-script.ts`):

- **Scriptlets** run in the page's own world, as they change what its scripts see. The script carries
  only the sites that have scriptlets, and runs those of the frame's own site.
- **Hiding and procedural rules** run in a world of Bark's (a `WKContentWorld` on WebKit, a DevTools
  `worldName` on Chromium), so the page's scripts cannot read its rules. The rules for every site are one
  stylesheet, made once per document; a site's own come from an index looked up by host, so a frame reads
  only its own.

Neither script carries the sites paused: an engine gives a paused site's pages no scripts. On WebKit Bark
takes out only its own scripts when they change, so a browser extension's content scripts stay
(`_removeUserScript:`, or every script and then Bark's own again where WebKit has no such call). With only
the bundled list there are no such rules, and pages are given no script.

The scriptlets it knows:

- `set-constant`
- `abort-on-property-read`
- `abort-on-property-write`
- `abort-current-script`
- `json-prune`
- `no-setTimeout-if`
- `no-setInterval-if`
- `addEventListener-defuser`
- `no-fetch-if`
- `remove-attr`
- `remove-class`

It also accepts their uBlock aliases. Others are skipped. A scriptlet that wraps a function (`JSON.parse`,
`setTimeout`, `fetch`, `addEventListener`) wraps the one already there, so two rules of a kind both apply.
Rules on properties of one object the page has not made yet (`a.b` and `a.c`) wait for it together. Trusted
Types scriptlets and `replace-node-text` are not ported.

### Where the engines differ

- **First party.** WebKit counts a load as first-party by its registrable domain (`load-type: third-party`).
  Chromium and the shell count a page as first-party only when it is under the listed domain. So a listed
  tracker subdomain of the page's own site (`metrics.news.example` on `www.news.example`) is blocked on
  Chromium and loads on WebKit.
- **Popup windows.** A WebKit popup window keeps the lists its opener had when it opened.
- **WebSockets.** Neither engine's check covers a WebSocket (`ws:`, `wss:`): CEF asks the request handler
  nothing of one, and the WebKit lists do not name the scheme.
- **What a page can see.** The hiding stylesheet is adopted into the document (`adoptedStyleSheets`), so
  the page can see that a sheet is there and what it hides, though not the rules for other sites.
- **A site.** A pause covers the site's registrable domain and its subdomains, as Bark guesses it without
  the public suffix list (`siteOf` in `link-sites.ts`): `news.example.co.uk` is right, but a host under a
  suffix it does not know pauses on its last two labels.
- **A new Chromium tab's first page.** Chromium adds the page script over DevTools, which answers only once
  the tab's first page has a renderer. So on that first page the script runs as soon as it is added, after
  the page's own first scripts: hiding, procedural rules and `set-constant` still apply, but scriptlets that
  wrap a function (`json-prune`, `no-setTimeout-if`, `abort-on-property-read`, …) miss the calls made before
  it. Every later page in the tab runs it at document start. The media script has the same gap.

## Site controls

While blocking is on, the site's controls have **Block trackers** first under Settings. On Chromium it
counts what the tab's page blocked; the count starts again when the tab goes to a new document. Turning it
off pauses blocking on the site, its subdomains with it, for every tab in the profile. A profile's pauses
are kept in `content-blocking.json`; a Private window's are kept in memory alone and go when it does. The page
then loads again, so what was blocked loads. Turning it on again blocks it again.

## Checks

- `blocking/filters.test.ts`, `engine/webkit/content-rules.test.ts` and `blocking/subscriptions.test.ts` test the parser, the
  matcher, the WebKit lists and when lists are due.
- `blocking/content-blocking.test.ts` runs the browser on the memory engine. It covers the rules Chromium
  is given, the count per tab, pausing a site per profile (a Private one's never written, and forgotten
  when its window closes), that a pause sends the paused sites alone, the provisional rules at launch, a
  download that is no list, and turning blocking and a downloaded list on and off. A fake network checks
  that a download is refused in the clear at any redirect, past five redirects, and past 20 MB.
- `cargo test blocking` in `native/chromium` checks that the crate decides as the shell does, exceptions
  and per-profile pauses included, and that a profile's request context gives every request, a worker's
  too, the blocking handler. CI runs it (`rune.yaml`).
- The Play tests `SiteControls.play.test.ts` and `SettingsJourneys.play.test.ts` cover the site toggle and
  its count, and Settings ▸ Privacy.
- The smoke run (`BARK_RUNE_INPUT=offscreen bun run dev --smoke`) checks it on each engine's real pages.
  The check site's blocking page, on `bark-blocking.localhost`, loads a script from `bark-tracker.localhost`.
  A smoke run adds that host to the list, with one page rule of each kind for the page's own site
  (`TRIAL_RULES` in `blocking/content-blocking.ts`). The page reports what came of its elements and scripts
  (`BLOCKING_PAGE_RESULTS` in `engine/trial/check.ts`). It also loads a script through a redirect to the
  tracker, and its Service Worker fetches the tracker; a page that cannot register its worker fails the
  check. It goes from another site through a redirect to the paused one, and checks that page ran no
  blocking scripts. With blocking on, the scripts and the fetch are
  blocked and the page rules apply. With the site paused, both load as written. Resuming blocks them again
  (`checkContentBlocking` in `engine/trial/pages.ts`).
