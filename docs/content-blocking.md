# Ad and tracker blocking

Bark blocks requests to ad and tracker domains on both engines, as Cra does. It is on from the first launch
(`BLOCKING_ON_BY_DEFAULT` in `apps/shell/src/blocking/content-blocking.ts`). Settings ▸ Privacy ▸ Ads and
trackers turns it off for every site, and a site's controls pause it for that site alone.

## What it blocks

A request is blocked when its host, or a domain above it, is on a list, unless an exception (`@@||host^`)
allows it. Pages always load: only what a page asks for from another site is blocked. A request to a
listed domain from a page under the same listed domain is the site's own and loads. So `ads.example` can
use its own scripts while every other site is stopped from loading them (`verdictOf` in
`blocking/filters.ts`).

Bark ships one list in the app (`blocking/bundled-list.ts`): about 22,500 domains from
[AdAway's hosts file](https://github.com/AdAway/adaway.github.io) and
[Anudeep's ad servers](https://github.com/anudeepND/blacklist). Both are pinned to a commit, and
`bun scripts/blocklist.ts` makes the file again. Their licences and attribution are in
`apps/shell/src/blocking/NOTICE.md`. The bundled list is domains only, so it gives pages no script.

Settings ▸ Privacy can also download larger lists from their publishers: EasyList, EasyPrivacy,
uBlock filters and uBlock filters – Quick fixes (`blocking/subscriptions.ts`). Each is off until turned on,
and turning one on downloads it. Bark downloads a list again when its copy is a day old at launch (ten
seconds after), or a week old while it runs, checking every six hours. **Update Now** downloads them all
at once. A list that cannot be downloaded keeps the copy Bark has, and Settings says so. Copies are kept
in `content-blocking/lists/` in the app's data, and the settings are in `content-blocking.json`.

The parser (`parseFilterList`) reads hosts files, plain domain lists, and Adblock Plus and uBlock Origin
filters:

- `||host^` and `||host^$third-party` block, and `@@||host^` allows.
- `##selector` hides elements, everywhere or on the sites named before it. `#@#` shows them again on a
  site, or everywhere when it names none, overriding a site's own `##` for the same selector.
- `##+js(name, …)` runs a scriptlet.
- `#?#`, `:has-text(…)`, `:upward(…)`, `:matches-css(…)`, `:xpath(…)`, `:remove()` and `:style(…)` are
  procedural rules. `:style` gives the element the rule's declarations instead of hiding it, and several rules on one
  element all apply. A rule whose selector the engine cannot read is skipped alone.
- `!#if` blocks, with `!#else`, `!`, `&&`, `||` and brackets, are read as uBlock Origin reads them on
  desktop Chromium: `env_chromium`, `ext_ublock` and `cap_user_stylesheet` hold, and nothing else does.
- A hosts file's `## Heading` and `#### ####` lines are comments; `###id` hides an id.

Rules it cannot honour (path patterns, most `$` options, regular expressions) are skipped and counted.

## How each engine blocks

The shell gives the engine the merged rules (`Engine.setContentRules`): the blocked and allowed domains,
the hosts where blocking is paused, and the script every page runs at the start. It does this at launch and
again on every change.

- **Chromium.** The crate checks each request in CEF's resource request handler (`OnBeforeResourceLoad`,
  `native/chromium/src/blocking.rs`), with the same rules as `verdictOf`, and cancels it. It skips main
  frames, so a page itself is never blocked. It tells the shell of each blocked request (`Blocked`), so
  the site's controls count them. It needs no patch to CEF.
- **WebKit.** The shell compiles the rules into `WKContentRuleList` JSON (`engine/webkit/content-rules.ts`). Each
  list has at most 70,000 rules, and every split list ends with all the exceptions
  (`ignore-previous-rules`). Each list is named by a hash of its rules and kept compiled in WebKit's own
  store, so Bark compiles a list once and looks it up at each launch after. Lists no longer used are
  removed. A page whose site is paused gets no lists. WebKit does not say what a content blocker stopped,
  so a WebKit site's controls say blocking is on without a count.

Cosmetic rules, scriptlets and procedural rules run in one script that both engines add to every frame
from the start of the document (`blocking/page-script.ts`). It is written after Cra's `scriptlets.js` and
`procedural.js` (MIT). A frame whose own site or top site is paused does nothing. With only the bundled
list there are no such rules, and pages are given no script.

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
- **A new Chromium tab's first page.** Chromium adds the page script over DevTools, which answers only once
  the tab's first page has a renderer. So on that first page the script runs as soon as it is added, after
  the page's own first scripts: hiding, procedural rules and `set-constant` still apply, but scriptlets that
  wrap a function (`json-prune`, `no-setTimeout-if`, `abort-on-property-read`, …) miss the calls made before
  it. Every later page in the tab runs it at document start. The media script has the same gap.

## Site controls

While blocking is on, the site's controls have **Block trackers** first under Settings. On Chromium it
counts what the tab's page blocked; the count starts again when the tab goes to a new document. Turning it
off pauses blocking on the site's host for every tab, and keeps that in `content-blocking.json`. The page
then loads again, so what was blocked loads. Turning it on again blocks it again.

## Checks

- `blocking/filters.test.ts`, `engine/webkit/content-rules.test.ts` and `blocking/subscriptions.test.ts` test the parser, the
  matcher, the WebKit lists and when lists are due.
- `blocking/content-blocking.test.ts` runs the browser on the memory engine. It covers the rules Chromium
  is given, the count per tab, pausing a site, and turning blocking and a downloaded list on and off.
- `cargo test blocking` in `native/chromium` checks that the crate decides as the shell does.
- The Play tests `SiteControls.play.test.ts` and `SettingsJourneys.play.test.ts` cover the site toggle and
  its count, and Settings ▸ Privacy.
- The smoke run (`BARK_RUNE_INPUT=offscreen bun run dev --smoke`) checks it on each engine's real pages.
  The check site's blocking page, on `bark-blocking.localhost`, loads a script from `bark-tracker.localhost`.
  A smoke run adds that host to the list, with one page rule of each kind for the page's own site
  (`TRIAL_RULES` in `blocking/content-blocking.ts`). The page reports what came of its elements and scripts
  (`BLOCKING_PAGE_RESULTS` in `engine/trial/check.ts`). With blocking on, the script is blocked and the page
  rules apply. With the site paused, both load as written. Resuming blocks them again
  (`checkContentBlocking` in `engine/trial/pages.ts`).
