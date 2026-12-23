# Ad and tracker blocking

Bark blocks requests to ad and tracker domains on both engines. It is on from the first launch
(`BLOCKING_ON_BY_DEFAULT` in `apps/shell/src/blocking/content-blocking.ts`). Settings ▸ Privacy ▸ Ads and
trackers turns it off for every site, and a site's controls pause it for that site alone.

## What it blocks

The bundled list blocks requests to a listed host and its subdomains. A listed site can load
its own resources, and top-level navigations always load. Downloaded lists can add exceptions,
hiding rules and scriptlets. On Chromium they can also block by URL path, resource type,
HTTP method and the initiating frame's site, including requests to the page's own host.

Bark ships one list in the app (`blocking/bundled-list.ts`): about 22,500 domains from
[AdAway's hosts file](https://github.com/AdAway/adaway.github.io) and
[Anudeep's ad servers](https://github.com/anudeepND/blacklist). Both are pinned to a commit, and
`bun scripts/blocklist.ts` makes the file again. Their licences and attribution are in
`apps/shell/src/blocking/NOTICE.md`, which the app carries as `Resources/NOTICE-blocking.md`. The
bundled list is domains only, so it gives pages no script.

Bark enables EasyList and EasyPrivacy by default on both engines. It keeps any saved selection,
including one with every list off. The two uBlock lists remain opt-in. Settings ▸ Privacy lets you
change these choices. Turning a list on downloads it from its publisher (`blocking/subscriptions.ts`).

With blocking on, Bark fetches missing or day-old lists about eleven seconds after launch.
While running, it checks every six hours for missing or week-old copies. **Update Now** refreshes
all enabled lists. A download goes over HTTPS only, and Bark follows its redirects itself (at most five), checking each
address before asking for it. It stops reading past 20 MB. It is taken only if it
reads as a list: not a web page, with at least one rule, and with a list's header (`[Adblock …]` or
`! Title:`) or 1,000 rules. A list that cannot be downloaded, or whose download is no list, keeps the copy
Bark has, and Settings says it failed. Copies are read a second after launch, off its way. Until then the engines have the bundled list,
marked provisional (`ContentRules.provisional`), so WebKit keeps the lists it compiled for all of them
and does not compile them again when the copies' rules follow. The rules that follow keep the provisional
lists too, so the next launch finds both written and compiled. Copies are kept
in `content-blocking/lists/` in the app's data, and the settings are in `content-blocking.json`.

The shared parser (`parseFilterList`) reads hosts files, plain domain lists, and Adblock Plus and
uBlock Origin filters. It selects conditional branches, keeps network lines for Chromium and builds
the following domain and exception rules for WebKit. Both engines use its page rules.

- `||host^` and `||host^$third-party` block, and `@@||host^` allows. A file-like name in a hosts file
  (`_chartbeat.js`) is no domain and is skipped.
- `@@` exceptions with an address pattern (`@@||host/path^`, `*`, `|`), with `$domain=` naming the
  sites they hold on (`~site` for one they don't), let those requests through. `$third-party` is taken
  as holding always because WebKit blocks only third-party requests. The shared parser does not
  distinguish resource types, so an exception narrowed to one (`$script`, `$xmlhttprequest`,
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

Settings shows the shared parser's rule counts. A line skipped by that parser can still match
in Chromium, including a path, regular expression or type-specific rule.

## How each engine blocks

The shell gives the engine the merged rules (`Engine.setContentRules`): the blocked and allowed domains,
the exceptions, the sites each profile paused, and the two scripts pages run at the start. It does this at
launch and again on every change. When only the paused sites changed, it sends those alone
(`blockingPaused`), so no list or script is sent, compiled or added again.

- **Chromium.** The Chromium adapter sends the bundled hosts, the enabled subscriptions' network
  lines, and whole-document exceptions to [Brave's adblock-rust](https://github.com/brave/adblock-rust)
  in [blocking.rs](../apps/shell/native/chromium/src/blocking.rs). The first client shares the compiled
  host rules with later clients. Large subscriptions compile together on a background thread.
  The bundled rules stay active at launch and the last compiled subscriptions stay active during
  refreshes. The subscription matcher can exempt a request
  blocked by the bundled matcher. Bark uses the block decision only. It does not substitute redirect
  resources, rewrite parameters or inject CSP headers.
  Each profile's request context (`BarkContext` in `native/chromium/src/handlers.rs`) checks page and
  worker requests before loading and again at redirects. The top-level page controls pauses, document
  exemptions and the bundled hosts' first-party policy. The initiating frame's origin determines
  subscription domain and third-party matches. Workers without a page use their own origin.
  The handler skips main frames, downloads and extension pages. It reports blocked page requests
  to the shell for the site counter. Pausing a site updates its profile's scripts before reload.
- **WebKit.** The shell compiles the rules into `WKContentRuleList` JSON (`engine/webkit/content-rules.ts`). Each
  list has at most 70,000 rules, and every split list ends with all the exceptions
  (`ignore-previous-rules`). Each list is named by a hash of its rules and kept compiled in WebKit's own
  store, so Bark compiles a list once and looks it up at each launch after. The bundled list is compiled
  ahead. The downloaded ones, which take a core for many seconds after each update, wait until a WebKit
  page is open (`pageOpened` in [`Blocking.swift`](../apps/shell/native/webkit/Blocking.swift)); that page
  has the bundled list's rules until they are ready. Lists no longer used are removed. Exceptions with a
  pattern become `ignore-previous-rules` with `if-domain` or `unless-domain`.
  A page whose site is paused in its tab's profile gets no lists and no scripts. WebKit does not say what
  a content blocker stopped, so a WebKit site's controls say blocking is on without a count.

Cosmetic rules, scriptlets and procedural rules run in two scripts that both engines add to the page and its
frames from the start of the document (`blocking/page-script.ts`):

- **Scriptlets** run in the page's own world, as they change what its scripts see. The script carries
  only the sites that have scriptlets, and runs those of the frame's own site.
- **Hiding and procedural rules** run in a world of Bark's (a `WKContentWorld` on WebKit, a DevTools
  `worldName` on Chromium), so the page's scripts cannot read its rules. The rules for every site are one
  stylesheet, made once per document. Each selector has its own rule so the engine can index it by class,
  ID or tag. A site’s own rules come from an index looked up by host, so a frame reads
  only its own. Procedural rules run once when the document is ready. Bark groups later text and
  element changes into 50 ms intervals and checks again after at most three intervals, even when the
  page keeps changing.

Chromium is given them over DevTools, which answers for a new tab only once the tab's first page has a
renderer. So `install_scripts` ([scripts.rs](../apps/shell/native/chromium/src/scripts.rs)) sends a new
tab all its scripts at once, waiting on no answer, before the tab is sent to its address. The first page
then runs them at document start, as every later one does, but for the cases under [Where the engines
differ](#where-the-engines-differ). The hiding script is about a megabyte with EasyList and EasyPrivacy
on. The browser process spends about 20 ms of its UI thread taking the message in (measured on Apple
Silicon), and a new tab's first request waits for that.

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
  For the bundled list Chromium counts a page as first-party only when it is under the listed domain. So a listed
  tracker subdomain of the page's own site (`metrics.news.example` on `www.news.example`) is blocked on
  Chromium and loads on WebKit. Subscription rules on Chromium use Brave’s domain resolver.
- **A new Chromium tab's first page with an opener policy.** A `Cross-Origin-Opener-Policy` header can move
  the page to another process as it commits, and Chromium moves DevTools there only after. When that is a
  new tab's first page, the page and media scripts run as soon as they arrive, after the page's own first
  scripts: hiding, procedural rules and `set-constant` still apply, but scriptlets that wrap a function
  (`json-prune`, `no-setTimeout-if`, `abort-on-property-read`, …) miss the calls made before them.
- **A change while a new Chromium tab waits for its first page.** The tab's scripts are already sent, so a
  site paused from another tab, or a list updated, reaches its second document. Requests follow the change at
  once.
- **Cross-site frames.** Chromium draws a frame from another site in a process of its own, which has none of
  the page's DevTools scripts: hiding rules, scriptlets and procedural rules do not apply in it. Its requests
  are checked like any other. WebKit runs the scripts in every frame.
- **Popup windows.** A WebKit popup window keeps the lists its opener had when it opened.
- **WebSockets.** Neither engine's check covers a WebSocket (`ws:`, `wss:`): CEF asks the request handler
  nothing of one, and the WebKit lists do not name the scheme.
- **What a page can see.** The hiding stylesheet is adopted into the document (`adoptedStyleSheets`), so
  the page can see that a sheet is there and what it hides, though not the rules for other sites.
- **A site.** A pause covers the site's registrable domain and its subdomains, as Bark guesses it without
  the public suffix list (`siteOf` in `link-sites.ts`): `news.example.co.uk` is right, but a host under a
  suffix it does not know pauses on its last two labels.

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
- `cargo test blocking` in `native/chromium` checks paths, resource types, request methods, frame origins,
  exceptions and per-profile pauses, and that a profile's request context gives every request, a worker's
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
  blocking scripts. With blocking on, the scripts and the fetch are blocked and the page rules apply, from
  the new tab's first script on. With the site paused, both load as written. Resuming blocks them again
  (`checkContentBlocking` in `engine/trial/pages.ts`). On Chromium the trial also checks
  `/ads/cbr.js$script` against a script and a fetch of the same URL on the page's own host.
