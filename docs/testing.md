# Keeping fixes fixed

Three checks keep a regression from reaching people a second time: a lock on the tests that prove a fix,
a table of every way a page reaches its browser, and invariants that every trial run must still meet at
its end.
[CONTRIBUTING.md](../CONTRIBUTING.md#rules-for-tests) has the rules the tests follow.

## Promises

A test that proves a closed issue's fix is tagged with the issue on the line right above it:

```ts
// promise: feedback#2
it("counts the bookmarks Chrome keeps in the signed-in account (AccountBookmarks), not only the local ones", async () => {
```

| Tag                      | Names                                                              |
| ------------------------ | ------------------------------------------------------------------ |
| `#12`                    | `Makisuo/bark-releases#12`, where Bark's users report bugs         |
| `feedback#2`             | `Makisuo/bark-feedback#2`, filed by Help ▸ Send Feedback…          |
| `bark#70`                | `Makisuo/bark#70`                                                  |
| `crash-closed-tab-twice` | a crash fixed without an issue: `crash-` and a few lowercase words |

The tag goes above an `it`, `test` or `describe` call, where the whole block is the promise, or above a
trial check (`export const checkSomething = Effect.fn(…)`). One line may name several issues.
[`tests/promises.lock`](../tests/promises.lock) records each tagged test with a hash of its code, with
comments and whitespace left out. The hash also takes in what the test depends on in its file:

- the declarations it reads (helpers, constants), and theirs in turn,
- the imports it reads, each with the module it comes from,
- the `beforeEach`, `afterEach`, `beforeAll` and `afterAll` hooks around it, at the top of the file or
  in a `describe` that holds it, and what they read,
- the fixture files any of these names. [`scripts/promises.ts`](../scripts/promises.ts) fails, in CI and in
  `bun run check:promises`, when any of these happens without the lock regenerated:

- a tagged test changes, is renamed, is deleted or loses its tag,
- a new tagged test appears,
- a tagged test is skipped (`.skip`, `.todo`, `.only`, `.skipIf`, `.runIf`, `.fails`),
- a tag names nothing it can pin.

When a fix's behaviour is meant to change, run `bun run check:promises --update`, and say in the commit
which issue's behaviour changes and why. Without the lock, a fix's test can be rewritten to match a
regression and every suite stays green, and the bug comes back to the person who reported it.

## Page features

[`tests/page-features.tsv`](../tests/page-features.tsv) has a row for every CEF handler callback Bark's
Chromium engine implements (`apps/shell/native/chromium/src/*.rs`), every WebKit delegate method its WebKit
engine implements (`apps/shell/native/webkit/*.swift`), and the callbacks either could implement and does
not yet. Each row names what covers the callback:

| Covered by             | Means                                                                   |
| ---------------------- | ----------------------------------------------------------------------- |
| `trial checkPages`     | a check of the trial run, which `apps/shell/src/rune/Rune.ts` must call |
| `smoke "what it logs"` | a step of the smoke run in `Rune.ts`, found by what it logs             |
| `play file::name`      | an Effect UI Play test                                                  |
| `rune file::name`      | a Rune flow                                                             |
| `unit file::name`      | a unit test                                                             |
| `gap: why`             | known to need a test, or behaviour another change adds                  |
| `n/a: why`             | nothing a page does reaches it, or nothing Bark shows                   |

A callback Bark could implement and doesn't yet says `gap: not implemented; why` (or `n/a: not
implemented; why`).

The `runs` column says how deep the check goes:

| `runs`    | Means                                                                                                                                   |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `hidden`  | the trial checks it in Bark as it runs, in a window no one sees: a headless smoke run, as CI and agents run it, or `BARK_WINDOW=hidden` |
| `visible` | the trial checks it only in a window on screen                                                                                          |
| `unit`    | only unit, Play or Rune tests cover it. They stand in for the engine, so it isn't checked in Bark                                       |
| `-`       | nothing checks it: a gap, or nothing to check                                                                                           |

[`scripts/page-features.ts`](../scripts/page-features.ts) fails, in CI and in
`bun run check:page-features`, when:

- an implemented callback has no row,
- a row names a callback its engine doesn't implement, without saying `not implemented` (a renamed
  method), or says `not implemented` of one it does,
- a row's test is not there, or never runs: skipped, in a skipped `describe`, or, for a trial check or a
  smoke step, reached in `Rune.ts` only under a condition that is always false, after a statement that
  always leaves its block, or in a function nothing calls,
- a row gives no reason, its `runs` doesn't fit what covers it, or it says `hidden` when every check it
  names runs only under a condition on how Bark is shown (`headless`, `BARK_WINDOW`, …).

It reads the code, not the run: that a test really drives the callback it names is the reviewer's to see.

`bun scripts/page-features.ts --list` prints every callback the engines implement.

The trial checks in [`trial/features.ts`](../apps/shell/src/engine/trial/features.ts) cover what pages
ask of a browser that people often find broken, and Bark's trial did not check yet:

- `checkFileUpload` chooses a file for an `<input type=file>` as agent control does
  (`DOM.setFileInputFiles`). The page reads it and uploads it to the check site in a form.
- `checkPermissionPrompts` has a page ask for the camera and refuses it in Bark's prompt. The page must hear
  `NotAllowedError`. Chromium's page then asks to show notifications, is allowed, and must follow the site
  controls as they block it and ask again; WebKit's must be answered denied without asking anything.
- `checkScreenSharing` has a Chromium page ask to share the screen, which must wait on Chrome's picker, and
  loads the page again under it. It runs on CI alone: macOS may ask the person at the Mac about the picker.
- `checkLeavePage` closes a tab whose page asks before it is left (`beforeunload`). The page's handler must
  run. Chromium's page asks "Leave this site?", which a smoke run's stand-in desktop answers Stay: the tab
  must outlast the close's deadline, then close once the page no longer asks. A WebKit tab must close.

`alert`, `confirm` and `prompt` were checked already, in `checkPages` and `checkAgent`.

### Known gaps

Every `gap:` row is one. These are the ones the new checks met, left for the changes that own them:

- **macOS's own question about the camera.** The smoke build says why it wants the camera, as Bark.app does:
  `apps/ui/native/rune/Info.plist` is linked into `bark-rune`. It also runs as its own app (`BARK_OWN_APP=1`,
  `OwnApp.swift`), so macOS asks Bark about the camera, not the app the run was started from. WebKit asks
  macOS before it calls Bark's delegate, and macOS asks the person, again for each new build. A headless run
  answers for macOS (`Headless.swift`), so nothing shows, WebKit goes on to Bark's prompt, and
  `checkPermissionPrompts` refuses it there in both engines. A run in a hidden window leaves macOS's question
  to the person, says so and goes on. A Mac with no camera, such as a CI runner, is still checked: the page
  is refused with nothing asked (Chromium says `NotFoundError`, WebKit `OverconstrainedError`).
- **`window.print()`** in Chromium opens CEF's own panel, which needs a visible window and a person.
  (`checkPrint` covers WebKit's, which a headless run prints to a file.)
- **"Page Unresponsive"** (`on_render_process_unresponsive`) isn't implemented.
- **WebKit's `beforeunload`.** WebKit has no public delegate for it, so a WebKit tab closes without asking
  and the page's handler never runs. `checkLeavePage` still requires the tab to close, and says the rest
  wasn't checked.
- **Notifications** are refused without asking in WebKit. In Chromium no check shows one, since the person's
  own Mac would show it.
- **What is shared of the screen**: choosing in Chrome's picker needs a person.

## Scenario invariants

The smoke run (`bun run dev --smoke`) checks seven things for each engine once its checks end, whatever the
checks did ([`trial/invariants.ts`](../apps/shell/src/engine/trial/invariants.ts), judged by the launcher):

1. Bark is still running, and macOS wrote no new crash report for any of its processes
   (`~/Library/Logs/DiagnosticReports`).
2. No line of its log has `fault` or `error` in it, apart from Chromium's own known lines (`KNOWN_LINES` in
   [`trial/launcher.ts`](../apps/shell/src/engine/trial/launcher.ts), each with why).
3. Neither main thread, the shell's or the native host's, stalled past the budget once the checks started.
   The shell's is watched by how late its ticks come. The native host's is timed by a request every 100 ms
   that it answers on its main thread (`testDrawn`). A run stops watching once its checks end.
4. Once the checks' tabs have closed, Bark's helper processes are back to what they were when the checks
   began, kind by kind. The helpers are every process the run started, and theirs, together with
   WebKit's web content processes. Those belong to launchd, so they are found by the process macOS holds
   responsible for them, which is Bark (it runs as its own app, `OwnApp.swift`).
    - **Kinds.** Each is counted on its own: `renderer`, `gpu-process`, `utility` by its service,
      `com.apple.WebKit.WebContent`. A GPU process kept can't hide behind a renderer gone.
    - **Spares.** One more renderer, or one more WebContent process, than at the start is allowed. That
      is the engine's spare, kept warm for the next page (Chromium's `SpareRenderProcessHostManager`).
    - **Left out.** Services a page starts and its engine keeps for the next aren't counted
      (`LASTING_HELPERS`): Chromium's audio and video-capture services, and WebKit's one networking and
      one GPU process.
    - **When.** The count at the start is taken once it holds still, so a helper still starting isn't
      taken for one left over. The count at the end is taken as soon as nothing is left over, or when
      `BARK_TRIAL_HELPERS_MS` runs out.
    - **Failing.** A run that breaks this names each kind left over, with its counts.
5. Bark quits within `BARK_TRIAL_QUIT_MS`, with exit code 0 and no signal.
6. A headless Bark was never made the active app. `Headless.swift` gives the keyboard back at once if it
   is, and logs the stack; the run counts those lines and fails.
7. A headless Bark's native process put up no window a person could see or click, and no app-modal one,
   which nobody could answer. `Headless.swift` makes every window clear and click-through as it is made,
   however AppKit or CEF orders it in, and hides and logs one that gets past that, with the stack that made
   it; the run fails on those lines. Bark's own questions, and a page's dialogs, are sheets.

| Budget                      | Default | What                                                                      |
| --------------------------- | ------- | ------------------------------------------------------------------------- |
| `BARK_TRIAL_STALL_MS`       | 1500    | the longest a main thread may be blocked, in ms                           |
| `BARK_TRIAL_HELPERS_MS`     | 5000    | how long the helpers have to settle, at the start and once the tabs close |
| `BARK_TRIAL_EXTRA_HELPERS`  | 0       | how many more helpers of each kind than at the start may be left          |
| `BARK_TRIAL_QUIT_MS`        | 20000   | how long the quit may take                                                |
| `BARK_TRIAL_BUDGETS=strict` | off     | a stall past its budget fails the run, rather than being said             |

Stalls are reported, not failed, unless `BARK_TRIAL_BUDGETS=strict`. A runner VM, or a Mac busy with other
work, stalls where a quiet Mac does not, so judge them on a quiet Mac with `strict`. Everything else fails
the run. Each run ends with a line such as
`[chromium] Invariants: stalls …; helpers 1 bark-rune gpu-process, 3 bark-rune renderer, …, then …; quit in 300 ms`.

### Waiting on processes

The helpers are other processes, which start and stop on their own time. Counting them is the one place a
check waits on the clock (CONTRIBUTING, "No sleeps"). The launcher counts every 250 ms and stops as soon as
the count settles, bounded by `BARK_TRIAL_HELPERS_MS`, never a fixed wait.
