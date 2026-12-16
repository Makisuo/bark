# Contributing to Bark

Thanks for wanting to help. Bark is a Chromium browser in the spirit of Arc, built on Electron with its UI in
[Effect UI](https://github.com/Effect-TS/ui).

## Bugs and ideas

Report bugs and ask for features on [bark-releases](https://github.com/Makisuo/bark-releases/issues/new/choose),
where Bark's users do, or from Bark itself with Help ▸ Send Feedback…. Issues here are for the code: a
problem building Bark, a bug you have tracked down to a line, or a change you would like to discuss before
making it.

Found a security problem? Don't open an issue: report it privately, as [SECURITY.md](SECURITY.md) explains.

## Making a change

1. Read the [README](README.md) for the layout and how to run the browser, and [CLAUDE.md](CLAUDE.md) for the
   conventions the code follows (it is written for coding agents, but holds for people too). How each feature
   behaves is in [`docs/`](docs); change the doc with the behaviour.
2. For anything bigger than a fix, open an issue first so we can agree on the shape before you build it.
3. Before opening a pull request, run the checks CI runs:

    ```sh
    bun run typecheck
    bun run lint
    bun run format:check
    bun run test:once
    bun run knip
    bun run check:promises
    bun run check:page-features
    ```

4. Keep a pull request to one change, and say in it what it changes for someone using Bark and how you tried
   it.

## Testing browser interactions

Run `bun run test:play` for the Effect UI Play suite. Add a file filter or a test name to run
one interaction, e.g. `bun run test:play Preferences -t "custom search"`. While editing, use
`bun run test:play:watch Preferences -t "custom search"` to keep Vitest running and rerun
that interaction on changes. Press `r` to rerun manually or `q` to quit. The combined
`bun run test:rune` command and the regular Vitest run both include these tests.

- Write each interaction as an independent `Effect.gen` in `apps/ui/src/*.play.test.ts`.
  Play tests run concurrently, so keep mutable fixtures inside each test.
  Seed the smallest state that makes the interaction possible. Use `HtmlLocator.role` with
  the control's accessible name where available.
- For a component or sheet, [runPlay](apps/ui/src/test-play.ts) supplies a scoped test host,
  a recording shell, global events and a virtual clock. Use `yield* mountOverlay` or
  `yield* HtmlPlay.make(Component, props)`. Check the command and what the person sees after
  the reply. Advance `TestClock` for delayed actions. See [Popovers](apps/ui/src/Popovers.play.test.ts).
- For changes to browser state, [withBrowserPlay](apps/ui/src/test-browser-play.ts) connects
  the sidebar and overlay to the same temporary profile through separate bridges. Single-session
  tests keep profile saves in memory. Pass `{ storage: "Disk" }` to inspect saved files.
  Restart tests and custom runtimes use their own disk storage by default. Use
  `yield* publish` after a browser change. For asynchronous file operations use `publishUntil`
  with a predicate on the resulting state or view. Keep input outside the predicate so it runs
  once. See [Sidebar flows](apps/ui/src/SidebarFlows.play.test.ts) and [Downloads](apps/ui/src/Downloads.play.test.ts).
- To check persistence, pass an `afterRestart` Effect callback in the third argument to
  `withBrowserPlay`. The first browser quits before the next engine and both views start
  from the same temporary profile. See [First launch](apps/ui/src/FirstLaunch.play.test.ts)
  for an import fixture and [Live folders](apps/ui/src/LiveFolders.play.test.ts) for a GitHub fixture.
- For a delayed or failed service, pass Effect layers in the `services` option or supply a
  layer to `memoryBrowser`. The
  [feedback tests](apps/shell/src/engine/portable/feedback.test.ts) hold a response with `Deferred`
  and wait for the submission fiber to finish before checking the result.
- Run `bun run test:rune` for headless Rune tests. Use [runeFlow](apps/ui/src/rune/flow.ts) to
  exercise both Rune surfaces with the browser and memory engine. See [Checking Rune](docs/engines.md#checking-rune)
  for focused runs, visual captures and example flows.
- For AppKit event routing and native page behavior, extend the Rune smoke run
  ([`rune/Rune.ts`](apps/shell/src/rune/Rune.ts) and [`engine/trial`](apps/shell/src/engine/trial)). Run
  `bun run test:rune:native` on macOS. It uses a disposable profile.

## Rules for tests

[Keeping fixes fixed](docs/testing.md) explains the checks behind these rules.

- **Every bug fix ships with a test, written first and seen failing.** Write the test before the fix and run
  it against the code as it was. A test that never failed may not test the bug. Say in the pull request that
  you saw it fail.
- **Tag the test that proves a closed issue's fix** with `// promise: #12` (an issue on bark-releases),
  `feedback#2`, `bark#70`, or `crash-a-few-words` for a crash fixed without an issue. Then run
  `bun run check:promises --update`. From then on the test can't change without the lock changing too. When
  it must change, regenerate the lock and say in the commit which issue's behaviour changes and why.
- **No sleeps or wall-clock time in decisions.** Code that decides by time takes Effect's `Clock`, or a
  clock it is given, and its tests move a `TestClock`, as `planTabLifecycle` and `trial/invariants.ts` do. A
  test waits for the state it needs, never for a while. Only an outside process the test can't see into may
  be polled, as the trial polls a page and the launcher counts Bark's helpers (`docs/testing.md`, "Waiting
  on processes"): until the state is reached, within a budget, never for a fixed while.
- **Every importer gets made-up test data in the other browser's format.** An importer for Arc, Chrome,
  Safari or Firefox is tested against fixtures written in that browser's own shape, never a real profile:
  see `apps/shell/src/fixtures`.
- **Flaky tests are fixed or deleted, never retried.** A test that passes only sometimes is waiting on time.
  Inject the clock, or wait for the state, or remove it. Don't add retries, longer timeouts or `.skip`.
- **A new way a page reaches its browser gets a row.** A new CEF handler callback or WebKit delegate method
  needs a row in `tests/page-features.tsv` naming its test, or `gap:` or `n/a:` with why. `bun run
  check:page-features` fails without one. A callback checked only by unit tests says `unit` in its `runs`
  column: it counts as checked only once the trial or the smoke run reaches it in Bark.

## License

Bark is [MIT licensed](LICENSE). By contributing, you agree that your contributions are licensed under the
same license.
