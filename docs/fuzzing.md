# Fuzzing

Two fuzzers make random sequences of what a person, a page and the host do, and check after every step
that nothing a shipped bug once broke is broken. Both are seeded: a seed takes the same steps again.

## The model fuzzer

`apps/ui/src/fuzz/` runs the real browser (`apps/shell/src/browser.ts`) with its App and Overlay mounted
in Effect UI's test browser, over the memory engines: Chromium pages on one, WebKit pages, windows and the
shell on the other, joined as the hybrid engine joins them. It runs at unit-test speed, about 300
sequences of 30 steps in 9 seconds.

A run is a render policy and an array of `Action`s (`fuzz/actions.ts`), made by Effect's `Arbitrary` from
the schema. The render policy is Effect UI's `TestHost.Flush`: when a render runs among the scheduler's
work (queued, first, last, or a seed), since a browser renders on its own clock and nothing may depend on
when. The steps:

- tabs opened in each zone, closed, selected, moved and dragged between zones, navigated (to hosts, or to
  any typed address), back and forward, reopened, split, duplicated, renamed, removed and crashed;
- ~40 of the window's shortcuts, and every one of the browser's actions (`ActionId`) except those that
  leave the app (print, DevTools, installers, imports, updates);
- the palette, typing in it, Enter and Escape; the new-tab menu, the site controls, the tab menu, Settings,
  Find (with text), and Peek;
- presses on any control of either document, picked among the shown, enabled buttons, links, menu items,
  options, switches and fields by Effect UI's role queries (`ClickUi`), and keys pressed in either
  document with ⇧ and ⌘ (`KeyUi`): a monkey that reaches whatever the UI draws, not only what a step names;
- what a page says on its own: titles, icons, failures, hangs, sound, in-page navigation, `window.close`,
  permission, sign-in, certificate and external-app prompts, downloads, presses;
- the window resized (down to its minimum), full screen, minimized, key and resigning; the sidebar dragged
  to any width or hidden by the drag;
- the documents hidden or offline (Effect UI's `Query.Visibility` and `Connectivity`);
- a new profile and switching between profiles, a site switched to the other engine;
- cookies set and deleted in either engine's jar, time passing, and the Mac asleep for hours or a month
  (`sleepThrough`).

Typed text (the palette, Find, addresses, titles, names) is drawn from a list that starts plain and goes on
to what breaks parsers and layouts: blank, very long, `javascript:`, `data:`, bare schemes, IP and IPv6
hosts, other scripts, right-to-left, emoji sequences, control characters, a lone surrogate, markup.

After every step (`fuzz/model.ts`):

- there is one active tab among the tabs, no tab twice, and the page in the window is the active tab's:
  shown, with an area, and no other tab's page is in the window except its split's panes; the host's
  stack is the window's views;
- Escape closes what covers the page (a menu first, when one is over another overlay), and Escape in
  Peek's page closes Peek, whichever engine the page is in;
- an overlay that takes the keyboard has it, and when it closes the keyboard is back in the active page;
- a menu is placed inside the window;
- a WebKit page goes to a site with every cookie Chromium has for it, and a cookie WebKit sets reaches
  Chromium's jar after the sync settles, in every profile;
- the browser's state encodes, goes through JSON and decodes to the same state;
- the sidebar marks the active tab current, once a profile;
- every address the shell sends an engine parses as a URL;
- a Today tab closed for good lets its page go in its engine;
- in both documents: every shown control, dialog, menu and listbox has an accessible name; no two elements
  share an id; `aria-labelledby`, `aria-describedby`, `aria-activedescendant` and `aria-owns` name ids
  that are there; no button or link sits inside another; no text or label reads `undefined`, `NaN` or
  `[object Object]`; and the palette's field is there while the state says the palette is open;
- nothing logged an error, and Effect UI's test host saw no crash or query problem;
- at the end of the run, every instance either document mounted replays from Effect UI's message log
  (`Story.fromLog`) to the same Models, Commands and events: an `update` that read the clock, a random
  number or anything outside its Model is caught.

A failure is shrunk to its fewest steps and printed with a line that replays it:

```sh
bun run fuzz                                   # the CI seeds (1, 2, 3) and one new seed, logged
BARK_FUZZ_SEED=1234 bun run fuzz               # one seed
BARK_FUZZ_SEED=1234 BARK_FUZZ_RUNS=300 BARK_FUZZ_STEPS=60 bun run fuzz
BARK_FUZZ_STEPS=60 BARK_FUZZ_REPLAY='[0,"1",1129,…]' bun run fuzz # the exact failure a report printed
bun run fuzz:long                              # 1500 sequences of 60 steps, as at night
BARK_FUZZ_TRACE=1 BARK_FUZZ_REPLAY='…' bun run fuzz # the browser after each step, to read a repro by
```

A replay's token counts from sequences of at most `BARK_FUZZ_STEPS` steps, so it is only the same failure with
the same limit, which the report prints: one from a night's run (60) replayed without it takes other steps, and
most often passes.

A step ends once the disk has answered all it asked for (`fuzz/disk.ts`). Profiles are kept in memory, but a new
one's directory is still made, and its extensions looked for, on the real disk, whose answer comes in real time
and not the test's: a check made before it saw another browser than one made after, and a seed gave two results.
The browser must also have gone on from the answers: its fibers' turns are counted, so a step waits for them
however slow the machine is.

The window's own Close button is left out of the presses (it quits, as ⌘Q does), and a Private profile's
pages are hidden from the model as they are from agents (`contentsOf`), so its checks on those pages are
looser.

`apps/shell/src/extension-popup.property.test.ts` checks the extension popup's placement the same way:
any content size, popup size, alignment and button, measured or not, puts the popup inside the window and
below the button.

## The host fuzzer

`bun run dev --fuzz` builds and runs the real Rune host as the smoke run does, headless and offscreen, and
after the first launch takes random steps in each engine (`apps/shell/src/engine/trial/fuzz.ts`): tabs
opened in front and behind, closed and selected by shortcut, the pointer moved over the page and the
shell, a key typed into the page, a page scrolled and captured, the palette opened with ⌘T and closed
with Escape, a site switched to the other engine, and a popup opened from the page. A key into the page,
the tab shortcuts (`⌘1`…`⌘9`, `⌃⇥`, `⌃⇧⇥`) and Escape in the palette are typed as a person types them
(`testKey`): queued with AppKit, so Bark's shortcuts, the menu and the views meet each on its way to
whatever has the keyboard.

It checks that the host stays alive with no crash report from it or its helpers, that the window draws the
tab in front (`testDrawn`), that a page scrolled while being captured is drawn scrolled, that a key
reaches the focused page, that hover reaches Rune, and that nothing covers the page at rest. A step can
land after it returns: a queued key, a shortcut the browser takes on the host's next turn, a tab closed
once its page agrees. So before checking, the fuzzer queues a marker behind the keys it typed and waits
for AppKit to hand it on (`testKeysHandled`), and it reads the tab in front again at each look rather
than once. Every step is logged; a failure prints the seed, the last steps and the line that takes them
again.

```sh
bun run dev --fuzz                       # a new seed, logged, a minute in each engine
bun run dev --fuzz --seed 7 --minutes 5
bun run dev --fuzz --seed 7 --steps 70   # the same steps, stopping after 70
BARK_SMOKE_ENGINES=chromium bun run dev --fuzz --seed 7
BARK_FUZZ_ONLY=OpenBehind,SelectByShortcut bun run dev --fuzz --seed 7   # only some steps
BARK_CEF_FRAMEWORK=/path/to/Chromium\ Embedded\ Framework.framework bun run dev --fuzz
```

It only uses the host's in-process test ops, never system events, and never shows a window. AppKit hands a
queued key to the window that is key, as it does a person's. On a CI runner Bark's window is. Started from
a terminal behind other apps it is not, and there the fuzzer takes those two steps without checking where
the key went (`window not key` in its log), and closes the palette by the browser. The scripted smoke's
key check (`checkPageKeys`) has no such fallback and fails there, on a build that passes it in CI.

## In CI

- `bun run test:once` runs the model fuzzer: seeds 1, 2 and 3 and one new seed it logs, 60 sequences of
  30 steps each, about 4 seconds.
- The Rune workflow fuzzes the host for a minute after the smoke run, in WebKit with seed 713966262, and
  then takes again the seeds that once found the tab in front undrawn (below).
- The Fuzz workflow (nightly, or by hand with a seed and minutes) runs `bun run fuzz:long` and the host on
  both engines for ten minutes each.

## What it has found and missed

Caught again from past bugs, each reverted or simulated:

- the extension popup placed below the window (before c67c7f30): the property test, in its first case;
- Escape in a WebKit page in Peek leaving Peek open (44f2c8ed): the model fuzzer at night, in sequence 1130
  of seed 1, shrunk to three steps; the per-change seeds do not reach Peek;
- WebKit going to a site without Chromium's cookies (no sync before navigation): the model fuzzer at
  night, in sequence 1330 of seed 1, shrunk to five steps;
- the CEF build that crashed on pointer moves (cef-158.0.7-bark.1): the host fuzzer, at its first move;
- the CEF build that hid a tab's view made in the background (cef-158.0.7-bark.2): the host fuzzer, at
  step 11 of seed 1 with only background tabs and switching.

Found on cef-158.0.7-bark.3:

- With seed 1 the host fuzzer crashed Chromium within twenty steps, after a popup: a script opened a
  window in a tab whose first page had not yet come. When a frame cannot take a navigation (a new tab's
  first page outruns its renderer, or the renderer has gone), Chromium swaps in the page's frame before
  its document commits (an early swap), and that frame has no `RuntimeFeatureStateDocumentData`, which
  opening a window `CHECK`s for (`SetOriginDependentStateOfNewFrame`). `early-rfh-swap-runtime-features.patch` gives the
  swapped-in frame the default until its document commits. Whether a new tab's first frame is live
  before its navigation starts is a race, so the smoke run (`checkEarlyPopup`) opens a window from twelve
  new tabs waiting on `/slow`; on a build without the fix it crashed in each of three runs. A tab whose
  renderer has gone always takes the early swap, but DevTools holds a page's scripts from a navigation's
  start to its end, so Bark's own scripts cannot reach that frame.
- Looking for that route found another crash: any Chromium tab whose renderer went (a crash, the system
  ending it for memory, `chrome://kill`) took Bark with it. Chrome puts a sad tab in the tab's
  `BrowserView`, which a tab in CEF's window has none of, and its `CHECK` is not fatal before M162, so it
  went on to use the null view (`sad_tab_controller.cc`). The patch leaves the sad tab out; Bark shows the
  crash with Reload in its place. The smoke run ends a tab's renderer with `chrome://kill` and reloads it
  (`checkRendererGone`), which crashes bark.3 every time.
- The tab in front not drawn (`BARK_FUZZ_ONLY=OpenBehind,SelectByShortcut,NextTab,Wait` at step 25 of
  seed 1; step 70 of seed 1 with `Popup`, `Palette` and `SwitchEngine` left out; seed 1853754014 at step
  172 in WebKit; seed 713966262 with real keys) was the fuzzer's: it read the tab in front before the step's
  shortcut or close had landed, then waited for a page that was no longer in front to be drawn. The
  window drew the tab that was. The check now waits for the step and reads the tab each time (above).

The memory engines also dropped WebKit's cookie changes before the fuzzer found it (`memory-native.ts`).

Found when the model fuzzer took on presses anywhere, page events, every action and the document checks:

- The palette and the Archive named a result that was not there as their field's active option
  (`aria-activedescendant="palette-result-0"` with no results), from SplitView's palette in one step.
- A typed `https://` (a scheme and nothing more) went to the engine as the address `https://`, which is
  no URL; and a host in another script (`münchen.de`) was searched for rather than opened (`address.ts`).
- Duplicate Tab, Copy URL and Copy Markdown URL read the page's address, which is empty for a page just
  woken or reopened that has not committed: a Pinned tab closed and kept, then duplicated, opened a tab to
  `""`. They read the tab's own address now.
- Renaming the current tab in the sidebar took `aria-current` off its row.

Found by the nights of 17 to 24 December 2026:

- A page whose title is only white space (`<title>&nbsp;</title>`) gave its Favorite's tile, and its row and
  palette result, no name: seeds 328542800, 1675390118, 1636490710 and 754606931. Such a title is now none
  (`titleFrom`), and the page's address names it.
- "The palette is open but its field is not in the overlay's document" (seed 912927480) was the fuzzer's: New
  Profile run as an action opened the palette whenever the disk had made the profile's directory, sometimes in
  the last frame before the check. The next frame drew the field. Steps wait for the disk now (above).
- "The page did not scroll" (seeds 1233954921, 1836623219, 192341825, 1548093542 and 1456263992, in Chromium):
  Bark makes a tab's page at once but sends it to its address only once its site's cookies and storage are in,
  and until then the page said it was not loading. The fuzzer put its bands in the empty document, and the
  site's own took their place. So did an agent's wait for a load end at once. The page is loading from the start
  now (`Page.expectLoad`). A fast Mac hardly ever shows it; a check site that answers up to 1.5 seconds late did
  within a minute.
- "No such page" and "Page closed" from a scrolled page's picture (seeds 1985122970 and 61996730) were the host
  fuzzer's: a site's switch to the other engine changes the tab's page only once its storage was read and its
  `unload` ran, and the next step took the old page, which then went. The step waits for the switch now, and
  fails when it never comes.
- "Operation timed out after '4s'" from all five seeds at once (24 December) was the fuzzer's. Later sequences
  are longer, and the seeds took turns in one thread, so a sequence's four seconds were spent on the other
  seeds' steps too. The seeds run one after another now.
- "Escape left the SiteControls open (now TabSwitcher)" (sequence 2936 of seed 1) was the fuzzer's: Escape
  closed Site Controls, and the tab switcher, whose panel comes a moment after ⌃⇥, came in its place.
- "Escape left the Palette open (now Palette)" (sequence 1167 of seed 362598849) was the fuzzer's: Tab on the
  palette's empty field narrows it to the actions, and Escape leaves that before the next one closes the palette.
  The check now asks for just that.

Not yet fuzzed: extension popups in the real host, drags, downloads, permission prompts and sign-ins,
and anything that needs a shown window.
