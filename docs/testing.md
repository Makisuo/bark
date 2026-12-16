# Keeping fixes fixed

Three checks keep a regression from reaching people a second time. They are Bark's versions of the ones
[Cra](https://github.com/VictorKildahl/cra) runs: a lock on the tests that prove a fix, a table of every
way a page reaches its browser, and invariants that every trial run must still meet at its end.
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
comments and whitespace left out. [`scripts/promises.ts`](../scripts/promises.ts) fails, in CI and in
`bun run check:promises`, when any of these happens without the lock regenerated:

- a tagged test changes, is renamed, is deleted or loses its tag,
- a new tagged test appears,
- a tagged test is skipped (`.skip`, `.todo`, `.only`, `.skipIf`, `.runIf`, `.fails`),
- a tag names nothing it can pin.

When a fix's behaviour is meant to change, run `bun run check:promises --update`, and say in the commit
which issue's behaviour changes and why. Without the lock, a fix's test can be rewritten to match a
regression and every suite stays green. Cra's #155 came back to its reporter that way.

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

The `runs` column says whether the trial checks the callback in a window no one sees (`hidden`: a
headless smoke run, as CI and agents run it, or `BARK_WINDOW=hidden`) or only in a window on screen
(`visible`). Rows with no trial check say
`-`. [`scripts/page-features.ts`](../scripts/page-features.ts) fails, in CI and in
`bun run check:page-features`, when:

- an implemented callback has no row,
- a row's test is not there, or its trial check is not run,
- a row gives no reason, or its `runs` doesn't fit what covers it.

`bun scripts/page-features.ts --list` prints every callback the engines implement.

The trial checks in [`trial/features.ts`](../apps/shell/src/engine/trial/features.ts) cover what Cra's
users found broken and Bark's trial did not check yet:

- `checkFileUpload` chooses a file for an `<input type=file>` as agent control does
  (`DOM.setFileInputFiles`). The page reads it and uploads it to the check site in a form.
- `checkPermissionPrompts` has a page ask for the camera and refuses it in Bark's prompt. The page must hear
  `NotAllowedError`. It also checks that `Notification.requestPermission` answers denied without asking
  anything.
- `checkLeavePage` closes a tab whose page asks before it is left (`beforeunload`). The page's handler must
  run, and the tab must still close.

`alert`, `confirm` and `prompt` were checked already, in `checkPages` and `checkAgent`.

### Known gaps

Every `gap:` row is one. These are the ones the new checks met, left for the changes that own them:

- **The camera prompt in the smoke build.** The smoke run's `bark-rune` is a bare executable with no
  `Info.plist`, so it has no `NSCameraUsageDescription`. Without one macOS refuses the camera whatever the
  person answers, so Bark refuses the page before asking (`described` in `Icons.swift`), on screen or
  hidden. `checkPermissionPrompts` says so and goes on; in a window no one sees WebKit may not answer at all. A
  Mac with no camera, such as a CI runner, is still checked: the page is refused (Chromium says `NotFoundError`, WebKit `OverconstrainedError`) with nothing asked. The
  prompt itself is covered by a unit test for Chromium only.
- **"Leave this page?"** A tab's close disposes its page at once: `close` in `portable/view.ts` drops its
  `askFirst`, so Chromium's `on_before_unload_dialog` never runs and the sheet never shows. The page's own
  handler does run, which `checkLeavePage` checks, with the tab still closing.
- **`window.print()`** isn't implemented for WebKit (`_webView:printFrame:…`). In Chromium it opens CEF's own
  panel, which needs a visible window and a person.
- **"Page Unresponsive"** (`on_render_process_unresponsive`) isn't implemented.
- **WebKit's `beforeunload`.** WebKit has no public delegate for it, so a WebKit tab closes without asking
  and the page's handler never runs. `checkLeavePage` still requires the tab to close, and says the rest
  wasn't checked.
- **Notifications** are refused without asking, in both engines.

## Scenario invariants

The smoke run (`bun run dev --smoke`) checks five things for each engine once its checks end, whatever the
checks did ([`trial/invariants.ts`](../apps/shell/src/engine/trial/invariants.ts), judged by the launcher):

1. Bark is still running, and macOS wrote no new crash report for any of its processes
   (`~/Library/Logs/DiagnosticReports`).
2. No line of its log has `fault` or `error` in it, apart from Chromium's own known lines (`KNOWN_LINES` in
   [`trial/launcher.ts`](../apps/shell/src/engine/trial/launcher.ts), each with why).
3. Neither main thread, the shell's or the native host's, stalled past the budget once the checks started.
   The shell's is watched by how late its ticks come. The native host's is timed by a request every 100 ms
   that it answers on its main thread (`testDrawn`). A run stops watching once its checks end.
4. Once the checks' tabs have closed and `BARK_TRIAL_HELPERS_MS` has passed, Bark's helper processes (every
   process the run started, and theirs) are as many as when the first page was in. Chromium's audio and
   video-capture services are left out (`LASTING_HELPERS`): a page starts them, and Chromium keeps them
   for the next. So is one renderer more than at the start, which is Chromium's spare
   (`SpareRenderProcessHostManager`): it keeps a renderer warm for the next navigation. WebKit's own processes belong to launchd, not to Bark, and aren't counted. A run that
   breaks this names the helpers left over, with Chromium's kind for each (`renderer`, `utility …`).
5. Bark quits within `BARK_TRIAL_QUIT_MS`, with exit code 0 and no signal.

| Budget                      | Default | What                                                     |
| --------------------------- | ------- | -------------------------------------------------------- |
| `BARK_TRIAL_STALL_MS`       | 1500    | the longest a main thread may be blocked, in ms          |
| `BARK_TRIAL_HELPERS_MS`     | 5000    | how long the helpers have to go after the tabs close     |
| `BARK_TRIAL_EXTRA_HELPERS`  | 0       | how many more helpers than at the start may be left      |
| `BARK_TRIAL_QUIT_MS`        | 20000   | how long the quit may take                               |
| `BARK_TRIAL_BUDGETS=report` | off     | a stall past its budget is said but doesn't fail the run |

CI runs with `BARK_TRIAL_BUDGETS=report`: a runner VM measures stalls differently from a Mac, so judge them
on a Mac. Everything else fails CI too. Each run ends with a line such as
`[chromium] Invariants: stalls …; helpers 9 then 9; quit in 1200 ms`.
